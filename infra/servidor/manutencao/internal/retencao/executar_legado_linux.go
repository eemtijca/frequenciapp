// Expurga um único conjunto plano comprovado sob as guardas do motor Go.
package retencao

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

// AutoridadeExpurgoLegado separa a coleta do inventário da confirmação de
// escrita. Confirmar deve atestar as duas autoridades numa única decisão
// síncrona sobre o mesmo estado vigente, com a trava adotada ainda adquirida.
// O guardião deve verificar alvo, adoção, prova, plano, etapa e tentativa com
// fontes próprias e excluir os outros escritores. Não deve devolver valores
// copiados da consulta sem essa verificação nem reaproveitar um aceite anterior.
// Se não puder confirmar as duas autoridades no mesmo estado, deve recusar.
// Neste recorte só os testes fornecem esse guardião.
type AutoridadeExpurgoLegado struct {
	Observar  ConferirFonteLegada
	Confirmar func(context.Context, ConsultaExpurgoLegado) (ConfirmacaoExpurgoLegado, error)
}

// ConsultaExpurgoLegado indica o efeito pedido, não é uma prova. A tentativa
// é vazia antes da intenção; depois, o journal histórico atestado pode excluir
// somente essa tentativa, que o motor confere separadamente.
type ConsultaExpurgoLegado struct {
	Origem      OrigemLegada
	Escopo      Escopo
	PlanoSHA256 [sha256.Size]byte
	Fronteira   execucao.FronteiraRetencao
	Tentativa   execucao.Tentativa
}

// ConfirmacaoExpurgoLegado é uma decisão de tamanho fixo. ProvaSHA256 é o
// digest do JSON canônico (encoding/json) do inventário ProvaLegada atestado.
// AdocaoSHA256 vincula origem e escopo. Os outros hashes são SHA-256 binários;
// IntencaoSHA256 é zero exclusivamente antes de publicar a intenção.
type ConfirmacaoExpurgoLegado struct {
	Alvo, AdocaoSHA256, ProvaSHA256, PlanoSHA256, IntencaoSHA256 [sha256.Size]byte
	Fronteira                                                    execucao.FronteiraRetencao
	Manutencao, ExpurgoSemOutrosEscritores                       bool
}

// DigestAdocaoExpurgoLegado calcula o vínculo a partir das referências da
// própria autoridade durante a preparação, não a partir do pedido final.
func DigestAdocaoExpurgoLegado(origem OrigemLegada, escopo Escopo) ([sha256.Size]byte, error) {
	b, err := json.Marshal(struct {
		Origem OrigemLegada
		Escopo Escopo
	}{origem, escopo})
	return sha256.Sum256(b), err
}

func sha256Binario(hexadecimal string) (digest [sha256.Size]byte) {
	// Nos chamadores, os hashes já foram validados ou produzidos pelo motor.
	_, _ = hex.Decode(digest[:], []byte(hexadecimal))
	return digest
}

// ExecutarLegadoLocal planeja sob a mesma trava usada para escrever a intenção
// e expurgar. Não aceita um plano anterior, não retoma e não tem ligação com a CLI.
func ExecutarLegadoLocal(ctx context.Context, motor *execucao.Motor, origem OrigemLegada, p Politica, fonte AutoridadeExpurgoLegado) (execucao.Evidencia, error) {
	if ctx == nil || fonte.Observar == nil || fonte.Confirmar == nil || p.Copia != Local || !origem.valida() || p.Minimo == nil || p.Dias == nil {
		return execucao.Evidencia{}, ErrRetratoLegado
	}
	minimo, dias := *p.Minimo, *p.Dias
	p.Minimo, p.Dias, p.Agora = &minimo, &dias, time.Now().UTC()
	if err := validarPolitica(p); err != nil {
		return execucao.Evidencia{}, err
	}
	if fim, ok := ctx.Deadline(); !ok || time.Until(fim) > p.ValidadeObservacao {
		var cancelar context.CancelFunc
		ctx, cancelar = context.WithTimeout(ctx, p.ValidadeObservacao)
		defer cancelar()
	}
	adocao := execucao.OrigemRetencao{RaizTrava: origem.Travas, RaizJournal: origem.JournalGo, AncoraSHA256: origem.AncoraGo, Trava: origem.Trava}
	e, err := motor.ExecutarRetencaoAdotada(ctx, p.Escopo.Alvo, adocao, func(ctx context.Context) (execucao.RetencaoPreparada, error) {
		var foto fotoLegada
		plano, err := coletarLegado(ctx, origem, p, fonte.Observar, &foto)
		if err != nil {
			return execucao.RetencaoPreparada{}, err
		}
		banco := foto.pasta(origem.Banco)
		journal := foto.pasta(origem.JournalGo)
		if banco == nil || journal == nil {
			return execucao.RetencaoPreparada{}, ErrRetratoLegado
		}
		for nome := range banco.entradas {
			if strings.HasPrefix(nome, prefixoQuarentena) || strings.HasPrefix(nome, ".parcial-") {
				return execucao.RetencaoPreparada{}, ErrRetratoLegado
			}
		}
		if len(plano.Candidatos) == 0 {
			return execucao.RetencaoPreparada{}, errSemCandidato
		}
		x := expurgoPlano{foto: &foto, banco: banco, journal: journal, conjunto: plano.Candidatos[0]}
		for _, caminho := range []string{origem.Estado, filepath.Join(origem.Estado, "recibos"),
			filepath.Join(origem.Dados, "pins"), filepath.Join(origem.Dados, "journal")} {
			pasta := foto.pasta(caminho)
			if pasta == nil {
				return execucao.RetencaoPreparada{}, ErrRetratoLegado
			}
			x.referencias = append(x.referencias, pasta)
		}
		return x.preparar(origem, p.Escopo, fonte)
	})
	if errors.Is(err, errSemCandidato) {
		return execucao.Evidencia{}, nil
	}
	return e, err
}

func (f *fotoLegada) pasta(caminho string) *pastaLegada {
	for _, pasta := range f.dirs {
		if pasta.caminho == caminho {
			return pasta
		}
	}
	return nil
}

type expurgoPlano struct {
	foto           *fotoLegada
	banco, journal *pastaLegada
	referencias    []*pastaLegada // Estado primeiro, seguido pelos três inventários.
	conjunto       Conjunto
}

func (x expurgoPlano) preparar(origem OrigemLegada, escopo Escopo, fonte AutoridadeExpurgoLegado) (execucao.RetencaoPreparada, error) {
	var op execucao.RetencaoPreparada
	ids := make([]identidadeLocal, 0, len(x.conjunto.Membros))
	remover := make(map[string]bool, len(x.conjunto.Membros))
	for _, a := range x.conjunto.Membros {
		id := x.banco.lidos[a.Nome]
		if id.Inode == 0 || id.Montagem != x.banco.id.Montagem || remover[a.Nome] {
			return op, ErrRetratoLegado
		}
		ids = append(ids, id)
		remover[a.Nome] = true
	}
	adocao, err := DigestAdocaoExpurgoLegado(origem, escopo)
	if err != nil {
		return op, ErrRetratoLegado
	}
	prova := sha256.Sum256(x.foto.prova)
	b, err := json.Marshal(struct {
		Versao      int
		Tipo        string
		Escopo      Escopo
		Raiz        identidadeLocal
		Conjunto    Conjunto
		Inodes      []identidadeLocal
		ProvaSHA256 string
	}{1, "legado-plano", escopo, x.banco.id, x.conjunto, ids, hex.EncodeToString(prova[:])})
	if err != nil {
		return op, err
	}
	plano := sha256.Sum256(b)
	op.PlanoSHA256 = hex.EncodeToString(plano[:])
	op.ConferirRetrato = x.foto.conferir
	esperada := ConfirmacaoExpurgoLegado{
		Alvo: sha256Binario(escopo.Alvo), AdocaoSHA256: adocao, ProvaSHA256: prova, PlanoSHA256: plano,
		Manutencao: true, ExpurgoSemOutrosEscritores: true,
	}
	op.Confirmar = func(ctx context.Context, f execucao.FronteiraRetencao, t execucao.Tentativa) error {
		vinculo := esperada
		vinculo.Fronteira = f
		if t.Operacao != "" {
			vinculo.IntencaoSHA256 = sha256Binario(t.IntencaoSHA256)
		}
		confirmada, err := fonte.Confirmar(ctx, ConsultaExpurgoLegado{origem, escopo, vinculo.PlanoSHA256, f, t})
		if err != nil {
			return errors.Join(ErrRetratoLegado, err)
		}
		if !confirmada.Manutencao || confirmada.Alvo != vinculo.Alvo {
			return execucao.ErrLegado
		}
		if confirmada != vinculo {
			return ErrRetratoLegado
		}
		return ctx.Err()
	}
	var bancoFinal, journalFinal os.FileInfo
	op.ConferirFisico = func(t execucao.Tentativa) error {
		if t.Operacao != "" && (!x.banco.mesmaPasta(bancoFinal) || !x.journal.mesmaPasta(journalFinal)) {
			return ErrRetratoLegado
		}
		return x.conferirFisico(t)
	}
	op.Aplicar = func(ctx context.Context, t execucao.Tentativa, consultar func(execucao.FronteiraRetencao) error) error {
		conferir := func(q string, movidos map[string]bool) error { return x.conferir(t, q, movidos) }
		vigente := func(f execucao.FronteiraRetencao) error {
			if err := consultar(f); err != nil {
				return err
			}
			return x.conferirReferencias()
		}
		return x.expurgar(ctx, prefixoQuarentena+t.Operacao, remover, conferir, vigente)
	}
	op.Observar = func(_ context.Context, t execucao.Tentativa) (execucao.Evidencia, error) {
		bancoFinal = x.banco.observarPasta()
		journalFinal = x.journal.observarPasta()
		if bancoFinal == nil || journalFinal == nil {
			return execucao.Evidencia{}, ErrRetratoLegado
		}
		if err := x.conferir(t, "", remover); err != nil {
			return execucao.Evidencia{}, err
		}
		return execucao.Evidencia{IntencaoSHA256: t.IntencaoSHA256, Desfecho: execucao.Aplicado,
			ProvaSHA256: hash([]byte(t.IntencaoSHA256 + ":" + op.PlanoSHA256 + ":plano-ausente-da-raiz-e-da-quarentena"))}, nil
	}
	return op, nil
}

func (x expurgoPlano) conferir(t execucao.Tentativa, quarentena string, movidos map[string]bool) error {
	return x.foto.conferirComMudancas(map[string]mudancaLegada{
		x.journal.caminho: {incluir: t.Operacao},
		x.banco.caminho:   {incluir: quarentena, remover: movidos},
	})
}

// Confere as referências críticas sem repetir o inventário depois da consulta.
// A exclusão de outros escritores é parte da prova síncrona da fonte.
func (x expurgoPlano) conferirReferencias() error {
	for _, p := range x.referencias {
		if !p.mesmaPasta(p.info) {
			return ErrRetratoLegado
		}
	}
	p := x.referencias[0]
	d, err := abrirPastaLegada(p.caminho)
	if err != nil {
		return err
	}
	defer d.fechar()
	const nome = "ultimo-backup.json"
	if d.id != p.id || !d.mesmoMembroLegado(nome, p.lidos[nome], p.entradas[nome], false) {
		return ErrRetratoLegado
	}
	return x.foto.ctx.Err()
}

func (p *pastaLegada) observarPasta() os.FileInfo {
	d, err := abrirPastaLegada(p.caminho)
	if err != nil {
		return nil
	}
	defer d.fechar()
	i, err := d.f.Stat()
	if err != nil || d.id != p.id {
		return nil
	}
	return i
}

func (p *pastaLegada) mesmaPasta(antes os.FileInfo) bool {
	return mesmaEntradaLegada(antes, p.observarPasta())
}

func (x expurgoPlano) conferirFisico(t execucao.Tentativa) error {
	if err := x.conferirReferencias(); err != nil {
		return err
	}
	banco, err := abrirPastaLegada(x.banco.caminho)
	if err != nil {
		return err
	}
	defer banco.fechar()
	if banco.id != x.banco.id || !banco.vigente() {
		return ErrRetratoLegado
	}
	if t.Operacao == "" {
		if !x.journal.mesmaPasta(x.journal.info) || !x.banco.mesmaPasta(x.banco.info) {
			return ErrRetratoLegado
		}
		return x.conferirCandidato(banco)
	}
	if !ausente(banco.r, prefixoQuarentena+t.Operacao) {
		return ErrRetratoLegado
	}
	for _, a := range x.conjunto.Membros {
		if !ausente(banco.r, a.Nome) {
			return ErrRetratoLegado
		}
	}
	return x.foto.ctx.Err()
}

func (x expurgoPlano) conferirCandidato(banco *diretorioLocal) error {
	for _, a := range x.conjunto.Membros {
		if !banco.mesmoMembroLegado(a.Nome, x.banco.lidos[a.Nome], x.banco.entradas[a.Nome], false) {
			return ErrRetratoLegado
		}
	}
	return x.foto.ctx.Err()
}

func sincronizarAlterado(d *diretorioLocal, alterado *bool) error {
	if !*alterado {
		return nil
	}
	*alterado = false
	return d.f.Sync()
}

func (x expurgoPlano) expurgar(ctx context.Context, nome string, remover map[string]bool, conferir func(string, map[string]bool) error, vigente func(execucao.FronteiraRetencao) error) (err error) {
	banco, err := abrirPastaLegada(x.banco.caminho)
	if err != nil {
		return err
	}
	defer banco.fechar()
	alterouBanco := false
	defer func() { err = errors.Join(err, sincronizarAlterado(banco, &alterouBanco)) }()
	if err := conferir("", nil); err != nil {
		return err
	}
	if err := vigente(execucao.FronteiraRetencao{Etapa: execucao.CriarQuarentenaRetencao}); err != nil {
		return err
	}
	if banco.id != x.banco.id || !banco.vigente() {
		return ErrRetratoLegado
	}
	if !x.banco.mesmaPasta(x.banco.info) {
		return ErrRetratoLegado
	}
	if err := x.conferirCandidato(banco); err != nil {
		return err
	}
	if err := banco.r.Mkdir(nome, 0700); err != nil {
		return err
	}
	alterouBanco = true
	q, err := abrirDiretorioLocal(banco.r, nome, banco.id.Montagem)
	if err != nil {
		return err
	}
	defer q.fechar()
	alterouQ := false
	defer func() { err = errors.Join(err, sincronizarAlterado(q, &alterouQ)) }()
	if err := sincronizarAlterado(banco, &alterouBanco); err != nil {
		return err
	}
	for i, a := range x.conjunto.Membros {
		if err := vigente(execucao.FronteiraRetencao{Etapa: execucao.MoverMembroRetencao, Membro: uint8(i + 1)}); err != nil {
			return err
		}
		if !banco.vigente() || !q.vigente() || !ausente(q.r, a.Nome) ||
			!banco.mesmoMembroLegado(a.Nome, x.banco.lidos[a.Nome], x.banco.entradas[a.Nome], false) {
			return ErrRetratoLegado
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := syscall.Renameat(int(banco.f.Fd()), a.Nome, int(q.f.Fd()), a.Nome); err != nil {
			return err
		}
		alterouBanco, alterouQ = true, true
	}
	if err := errors.Join(sincronizarAlterado(q, &alterouQ), sincronizarAlterado(banco, &alterouBanco)); err != nil {
		return err
	}
	return x.excluirQuarentena(ctx, banco, q, nome, remover, conferir, vigente)
}

func (x expurgoPlano) excluirQuarentena(ctx context.Context, banco, q *diretorioLocal, nome string, remover map[string]bool, conferir func(string, map[string]bool) error, vigente func(execucao.FronteiraRetencao) error) (err error) {
	alterouQ := false
	defer func() { err = errors.Join(err, sincronizarAlterado(q, &alterouQ)) }()
	info, err := q.f.Stat()
	if err != nil {
		return err
	}
	entradas, err := inventarioLegado(ctx, q, len(remover))
	if err != nil || len(entradas) != len(remover) {
		return ErrRetratoLegado
	}
	vista := pastaLegada{diretorioLocal: q, info: info, entradas: entradas, lidos: make(map[string]identidadeLocal)}
	for _, a := range x.conjunto.Membros {
		if !q.mesmoMembroLegado(a.Nome, x.banco.lidos[a.Nome], x.banco.entradas[a.Nome], true) {
			return ErrRetratoLegado
		}
		sha, err := vista.ler(ctx, a.Nome, nil, limiteCifraLegada)
		if err != nil || sha != a.SHA256 || vista.lidos[a.Nome] != x.banco.lidos[a.Nome] {
			return ErrRetratoLegado
		}
	}
	if err := conferir(nome, remover); err != nil {
		return err
	}
	atual, err := abrirDiretorioLocal(banco.r, nome, banco.id.Montagem)
	if err != nil {
		return err
	}
	err = vista.conferir(ctx, atual, mudancaLegada{})
	atual.fechar()
	if err != nil {
		return err
	}
	for i, a := range x.conjunto.Membros {
		if err := vigente(execucao.FronteiraRetencao{Etapa: execucao.ExcluirMembroRetencao, Membro: uint8(i + 1)}); err != nil {
			return err
		}
		if !banco.vigente() || !q.vigente() || !q.mesmoMembroLegado(a.Nome, vista.lidos[a.Nome], entradas[a.Nome], false) {
			return ErrRetratoLegado
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := syscall.Unlinkat(int(q.f.Fd()), a.Nome); err != nil {
			return err
		}
		alterouQ = true
	}
	if err := sincronizarAlterado(q, &alterouQ); err != nil {
		return err
	}
	if err := vigente(execucao.FronteiraRetencao{Etapa: execucao.RemoverQuarentenaRetencao}); err != nil {
		return err
	}
	if !banco.vigente() || !q.vigente() {
		return ErrRetratoLegado
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	// Remove somente o diretório vazio que pertence à tentativa.
	if err := syscall.Rmdir(caminhoNoDescritor(banco.f, nome)); err != nil {
		return err
	}
	return banco.f.Sync()
}
