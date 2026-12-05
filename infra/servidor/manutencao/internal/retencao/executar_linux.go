// Executa retenção de conjuntos locais sob a trava e o journal comuns.
package retencao

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

// EstadoLocal vem da autoridade da instalação, sob a trava comum. Armazenamento
// é o descritor já autorizado da raiz exclusiva dos conjuntos publicados por Go.
// A autoridade mantém o descritor aberto e fornece política, catálogo e pins
// independentes do conteúdo do armazenamento, sem mutar o alvo.
type EstadoLocal struct {
	AlvoOperacional string
	Armazenamento   *os.Root
	Politica        Politica
	Catalogo        Catalogo
	Pins            Pins
	// Preservar exige que o backup recém-concluído conste no catálogo e na
	// releitura física. É um pin adicional, nunca substitui os pins adotados.
	Preservar ReferenciaLocal
	// ConferirVigencia revalida a autoridade sob a trava antes da intenção,
	// antes da quarentena e antes do desfecho. É obrigatório: sem ele, a
	// primitiva não pode expurgar. Nenhuma chamada pode mutar o alvo.
	ConferirVigencia func(context.Context) error
}

type ReferenciaLocal struct{ Base, ReciboSHA256 string }

var (
	errAutoridadeLocal = errors.New("autoridade de retenção local inválida ou indisponível")
	errArmazenamento   = errors.New("armazenamento local incompleto, divergente ou indisponível")
	errSemCandidato    = errors.New("nenhum conjunto local elegível")
)

const prazoLocal = 5 * time.Minute
const prefixoQuarentena = ".retencao-"

// ExecutarLocal recalcula a seleção sob a trava comum e remove no máximo um
// conjunto. Sem candidato, retorna evidência vazia e não cria uma tentativa.
// Não admite escritores fora da trava, nem repete um expurgo interrompido.
func ExecutarLocal(ctx context.Context, motor *execucao.Motor, alvo string, consultar func(context.Context) (EstadoLocal, error)) (execucao.Evidencia, error) {
	if ctx == nil || consultar == nil {
		return execucao.Evidencia{}, errAutoridadeLocal
	}
	if prazo, ok := ctx.Deadline(); !ok || time.Until(prazo) > prazoLocal {
		var cancelar context.CancelFunc
		ctx, cancelar = context.WithTimeout(ctx, prazoLocal)
		defer cancelar()
	}
	var raiz *diretorioLocal
	defer func() {
		if raiz != nil {
			raiz.fechar()
		}
	}()
	e, err := motor.ExecutarPreparado(ctx, alvo, func(ctx context.Context) (execucao.OperacaoPreparada, error) {
		var op execucao.OperacaoPreparada
		estado, err := consultar(ctx)
		if err != nil || estado.AlvoOperacional != alvo || estado.Armazenamento == nil || estado.Politica.Copia != Local ||
			!estado.Catalogo.Completo || !estado.Pins.Completos || estado.Politica.Minimo == nil || estado.Politica.Dias == nil ||
			estado.ConferirVigencia == nil {
			return op, errAutoridadeLocal
		}
		// O plano usa o instante da observação física desta operação, não o de um plano entregue pelo chamador.
		em := time.Now().UTC()
		raiz, err = abrirDiretorioLocal(estado.Armazenamento, ".", 0)
		if err != nil {
			return op, err
		}
		if err := raiz.semResiduos(ctx); err != nil {
			return op, err
		}
		o := Observacao{Completa: true, Copia: Local, Escopo: estado.Politica.Escopo, Em: em}
		presentes := make(map[string]conjuntoLocal)
		protegido := estado.Preservar
		confirmouProtegido := protegido == (ReferenciaLocal{})
		for _, entrada := range estado.Catalogo.Recibos {
			r, err := lerRecibo(entrada)
			if err != nil {
				return op, err
			}
			if r.escopo != o.Escopo {
				continue
			}
			if ausente(raiz.r, r.Base) {
				continue // O catálogo de referência não é apagado pelo expurgo.
			}
			l, err := raiz.observarConjunto(ctx, r.Conjunto)
			if err != nil {
				return op, err
			}
			presentes[r.Base] = l
			if r.Base == protegido.Base && entrada.SHA256 == protegido.ReciboSHA256 && !r.em.After(em) {
				confirmouProtegido = true
			}
			for _, membro := range l.Conjunto.Membros {
				o.Membros = append(o.Membros, MembroObservado{membro.Nome, membro.SHA256, true})
			}
		}
		if !confirmouProtegido {
			return op, errAutoridadeLocal
		}
		pins := estado.Pins
		if protegido != (ReferenciaLocal{}) {
			pins.Bases = append(slices.Clone(pins.Bases), protegido.Base)
		}
		p := estado.Politica
		p.Agora = time.Now().UTC()
		plano, err := Planejar(p, estado.Catalogo, o, pins)
		if err != nil {
			return op, err
		}
		if len(plano.Candidatos) == 0 {
			return op, errSemCandidato
		}
		vigente := func(ctx context.Context) error {
			if estado.ConferirVigencia(ctx) != nil {
				return errAutoridadeLocal
			}
			return ctx.Err()
		}
		if err := vigente(ctx); err != nil {
			return op, err
		}
		candidato := presentes[plano.Candidatos[0].Base]
		planoBytes, err := json.Marshal(struct {
			Versao   int
			Raiz     identidadeLocal
			Escopo   Escopo
			Conjunto conjuntoLocal
		}{1, raiz.id, p.Escopo, candidato})
		if err != nil {
			return op, err
		}
		op.Pedido = execucao.Pedido{Acao: execucao.Reter, PlanoSHA256: hash(planoBytes)}
		op.Aplicar = func(ctx context.Context, t execucao.Tentativa) error {
			if t.Pedido != op.Pedido || !padraoOperacao.MatchString(t.Operacao) || !raiz.vigente() {
				return errArmazenamento
			}
			for _, visto := range presentes {
				if err := raiz.conferirConjunto(ctx, visto); err != nil {
					return err
				}
			}
			if err := vigente(ctx); err != nil {
				return err
			}
			return raiz.expurgar(ctx, t.Operacao, candidato, vigente)
		}
		op.Observar = func(ctx context.Context, t execucao.Tentativa) (execucao.Evidencia, error) {
			if !raiz.vigente() || !ausente(raiz.r, candidato.Conjunto.Base) || !ausente(raiz.r, prefixoQuarentena+t.Operacao) {
				return execucao.Evidencia{}, errArmazenamento
			}
			for base, visto := range presentes {
				if base != candidato.Conjunto.Base {
					if err := raiz.conferirConjunto(ctx, visto); err != nil {
						return execucao.Evidencia{}, err
					}
				}
			}
			if err := raiz.f.Sync(); err != nil {
				return execucao.Evidencia{}, err
			}
			if err := vigente(ctx); err != nil {
				return execucao.Evidencia{}, err
			}
			return execucao.Evidencia{IntencaoSHA256: t.IntencaoSHA256, Desfecho: execucao.Aplicado,
				ProvaSHA256: hash([]byte(t.IntencaoSHA256 + ":" + op.Pedido.PlanoSHA256 + ":ausente-da-raiz-e-da-quarentena"))}, nil
		}
		return op, nil
	})
	if errors.Is(err, errSemCandidato) {
		return e, nil
	}
	return e, err
}

func (d *diretorioLocal) expurgar(ctx context.Context, operacao string, c conjuntoLocal, vigente func(context.Context) error) error {
	nome := prefixoQuarentena + operacao
	if err := ctx.Err(); err != nil {
		return err
	}
	if !d.vigente() {
		return errArmazenamento
	}
	if err := d.r.Mkdir(nome, 0700); err != nil {
		return err
	}
	q, err := abrirDiretorioLocal(d.r, nome, d.id.Montagem)
	if err != nil {
		return err
	}
	defer q.fechar()
	base := c.Conjunto.Base
	if !ausente(q.r, base) {
		return errArmazenamento
	}
	if err := syscall.Renameat(int(d.f.Fd()), base, int(q.f.Fd()), base); err != nil {
		return err
	}
	if err := errors.Join(q.f.Sync(), d.f.Sync()); err != nil {
		return err
	}
	s, err := q.abrirConjunto(c.Conjunto)
	if err != nil {
		return err
	}
	defer s.fechar()
	if s.id != c.Diretorio || !q.vigente() || !d.vigente() {
		return errArmazenamento
	}
	// A releitura na quarentena confirma os mesmos inodes e hashes antes do primeiro unlink.
	for i, a := range c.Conjunto.Membros {
		if atual, err := s.conferirMembro(ctx, a, true); err != nil || atual != c.Membros[i] {
			return errArmazenamento
		}
	}
	// A autorização ainda pode ser revogada entre a intenção e a quarentena.
	// Revalida depois da releitura e antes de qualquer remoção.
	if err := vigente(ctx); err != nil {
		return err
	}
	for i, a := range c.Conjunto.Membros {
		if err := ctx.Err(); err != nil {
			return err
		}
		if atual, err := s.conferirMembro(ctx, a, false); err != nil || atual != c.Membros[i] || !s.vigente() {
			return errArmazenamento
		}
		if err := syscall.Unlinkat(int(s.f.Fd()), a.Nome); err != nil {
			return err
		}
	}
	if err := s.f.Sync(); err != nil {
		return err
	}
	if !s.vigente() || !q.vigente() {
		return errArmazenamento
	}
	// Rmdir não remove um arquivo inesperado substituído no nome do diretório.
	if err := syscall.Rmdir(caminhoNoDescritor(q.f, base)); err != nil {
		return err
	}
	if err := q.f.Sync(); err != nil {
		return err
	}
	if !q.vigente() || !d.vigente() {
		return errArmazenamento
	}
	if err := syscall.Rmdir(caminhoNoDescritor(d.f, nome)); err != nil {
		return err
	}
	return d.f.Sync()
}

func (d *diretorioLocal) semResiduos(ctx context.Context) error {
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		nomes, err := d.f.Readdirnames(128)
		for _, nome := range nomes {
			if strings.HasPrefix(nome, prefixoQuarentena) || strings.HasPrefix(nome, ".parcial-") {
				return errArmazenamento
			}
		}
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return errArmazenamento
		}
	}
}
