// Coordena a troca exclusiva da imagem e não apaga uma intenção incerta.
package implantacao

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"maps"
	"reflect"
	"slices"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
)

// Instancia identifica um contêiner e a partida observada, inclusive reinícios.
type Instancia struct{ ID, Inicio string }

// Identidade vincula daemon, projeto, impressão do banco/schema e recursos vivos.
// Preservados inclui o db e todos os outros contêineres ativos do projeto.
// Redes mapeia nomes efetivos a IDs completos do daemon, não a aliases DNS.
type Identidade struct {
	Daemon, Projeto, Banco string
	Redes                  map[string]string
	Preservados            map[string]Instancia
}

// App representa a identidade do app e a revisão confirmada pela saúde.
// SHA256Modelo só pode ser preenchido depois de comparar a configuração efetiva
// da instância com o modelo correspondente, inclusive ambiente e defaults da imagem.
type App struct {
	Instancia
	ImagemID, Revisao, RevisaoSaude, SHA256Modelo string
	Saudavel                                      bool
}

// Observacao é produzida pelo adaptador confiável no daemon da operação. A imagem
// candidata é inspecionada pela referência imutável do plano, nunca por tag.
// Histórico nil significa indisponível. A leitura não altera o banco.
type Observacao struct {
	Identidade
	App               App
	ImagemCandidataID string
	Historico         []lote.Registro
}

// EvidenciaAtestada já foi autenticada pelo supervisor independente. Além dos
// bytes da imagem e do modelo, o produtor atesta a ancestralidade, o ensaio de
// transição e a cadeia de partida: a imagem usa a receita revisada, respeita
// as guardas de migração/bootstrapping e não amplia privilégios pelo config OCI.
// Não aceite este tipo de JSON do candidato nem de um recibo não verificado.
type EvidenciaAtestada struct {
	Vinculo
	ImagemBaseID, ImagemAlvoID string
}

// Pedido vincula a base adotada e inventários completos de objetos Git,
// mantidos na autoridade administrativa, e não no checkout da candidata.
// AlvoOperacional identifica a trava adotada, não a revisão alvo nem o banco.
type Pedido struct {
	AlvoOperacional              string
	Plano                        Plano
	Identidade                   Identidade
	AppBase                      App
	Evidencia                    EvidenciaAtestada
	Qualificacao                 Qualificacao
	MigracoesBase, MigracoesAlvo lote.Inventario
}

// Runtime dá acesso apenas à observação e à partida exclusiva do app. O
// adaptador já nasce vinculado à identidade adotada. Observar primeiro atesta
// daemon, pertença, unicidade do app, configuração física e destino; só então
// pode sondar saúde ou autenticar no banco conferido. Não publica nem baixa imagem.
// AplicarApp usa somente o comando do plano e não repete a operação em caso de erro.
type Runtime interface {
	Observar(context.Context, Plano) (Observacao, error)
	AplicarApp(context.Context, Partida) error
}

// Estado separa uma recusa sem efeito de uma tentativa cujo desfecho exige conciliação.
type Estado string

const (
	Deferido     Estado = "deferido"
	Inconclusivo Estado = "inconclusivo"
	Confirmado   Estado = "confirmado"
)

// Resultado contém apenas códigos estáveis, sem saída bruta do Docker ou SQL.
type Resultado struct {
	Estado Estado
	Motivo string
}

// Implantar usa apenas o journal e a trava física do motor de manutenção.
// O Runtime é administrativo e não pode iniciar trabalho assíncrono. Não há
// retentativa, recuperação ou rollback implícitos.
func Implantar(ctx context.Context, p Pedido, runtime Runtime, motor *execucao.Motor) Resultado {
	if ctx == nil || ctx.Err() != nil || runtime == nil || motor == nil || p.Plano.modelo == "" ||
		!hashValido.MatchString(p.AlvoOperacional) {
		return Resultado{Deferido, "entrada_indisponivel"}
	}
	motivo := "intencao_incerta"
	q := p.Qualificacao
	_, err := motor.ExecutarQualificado(ctx, p.AlvoOperacional, q.Politica, q.Pacote, func(ctx context.Context) (execucao.OperacaoPreparada, execucao.ExpectativaQualificacao, error) {
		antes, err := conferirBase(ctx, p, runtime)
		if err != nil {
			return execucao.OperacaoPreparada{}, execucao.ExpectativaQualificacao{}, err
		}
		esperado, err := p.expectativaQualificacao(antes)
		if err != nil {
			return execucao.OperacaoPreparada{}, execucao.ExpectativaQualificacao{}, err
		}
		planoSHA256, err := hashRegistros(p.Evidencia.Vinculo, antes, p.MigracoesBase, p.MigracoesAlvo)
		if err != nil {
			return execucao.OperacaoPreparada{}, execucao.ExpectativaQualificacao{}, recusa("plano_nao_vinculado")
		}
		return execucao.OperacaoPreparada{
			Pedido: execucao.Pedido{Acao: execucao.Atualizar, PlanoSHA256: planoSHA256},
			Aplicar: func(ctx context.Context, _ execucao.Tentativa) error {
				motivo = "partida_nao_confirmada"
				partida, cancelar := context.WithTimeout(ctx, 2*time.Minute)
				defer cancelar()
				if err := runtime.AplicarApp(partida, Partida{plano: p.Plano}); err != nil || partida.Err() != nil {
					return recusa(motivo)
				}
				motivo = "estado_final_nao_confirmado"
				return nil
			},
			Observar: func(ctx context.Context, t execucao.Tentativa) (execucao.Evidencia, error) {
				depois, err := conferirFinal(ctx, p, runtime, antes)
				if err != nil {
					return execucao.Evidencia{}, err
				}
				prova, err := hashRegistros(t, depois)
				if err != nil {
					return execucao.Evidencia{}, err
				}
				motivo = "confirmacao_incerta"
				return execucao.Evidencia{IntencaoSHA256: t.IntencaoSHA256, Desfecho: execucao.Aplicado, ProvaSHA256: prova}, nil
			},
		}, esperado, nil
	})
	return resultado(err, motivo, "app_atualizado")
}

func resultado(err error, motivo, sucesso string) Resultado {
	var negada recusa
	switch {
	case err == nil:
		return Resultado{Confirmado, sucesso}
	case errors.Is(err, execucao.ErrPendente):
		return Resultado{Inconclusivo, "intencao_pendente"}
	case errors.Is(err, execucao.ErrIncerta):
		return Resultado{Inconclusivo, motivo}
	case errors.Is(err, execucao.ErrJournal):
		return Resultado{Inconclusivo, "journal_indisponivel"}
	case errors.Is(err, execucao.ErrOcupado):
		return Resultado{Deferido, "trava_ocupada"}
	case errors.Is(err, execucao.ErrTrava):
		return Resultado{Deferido, "trava_invalida"}
	case errors.Is(err, execucao.ErrLegado):
		return Resultado{Deferido, "legado_nao_confirmado"}
	case errors.Is(err, autoridade.ErrSequencia):
		return Resultado{Deferido, "qualificacao_ja_consumida"}
	case errors.Is(err, execucao.ErrQualificacao):
		return Resultado{Deferido, "qualificacao_nao_confirmada"}
	case errors.As(err, &negada):
		return Resultado{Deferido, string(negada)}
	default:
		return Resultado{Deferido, "entrada_indisponivel"}
	}
}

type recusa string

func (r recusa) Error() string { return string(r) }

func conferirBase(ctx context.Context, p Pedido, runtime Runtime) (Observacao, error) {
	antes, err := conferirBaseFisica(ctx, p, runtime)
	if err != nil {
		return Observacao{}, err
	}
	if lote.Classificar(p.MigracoesBase, p.MigracoesAlvo, antes.Historico).Classe != lote.SemMigracoesNovas {
		return Observacao{}, recusa("historico_ou_migracoes_divergentes")
	}
	return antes, nil
}

func conferirPinsBase(p Pedido) error {
	v := p.Plano.Dados()
	if p.Evidencia.Vinculo != v || p.Evidencia.ImagemBaseID != p.AppBase.ImagemID ||
		!imagemIDValido.MatchString(p.Evidencia.ImagemAlvoID) || p.Evidencia.ImagemAlvoID == p.AppBase.ImagemID ||
		p.MigracoesBase.Revisao != v.Base || p.MigracoesAlvo.Revisao != v.Alvo {
		return recusa("evidencia_divergente")
	}
	if !identidadeValida(p.Plano, p.Identidade, p.AppBase.ID) ||
		!appConfere(p.AppBase, v.Base, p.Evidencia.ImagemBaseID, v.SHA256ModeloBase) {
		return recusa("base_nao_adotada")
	}
	return nil
}

func conferirBaseFisica(ctx context.Context, p Pedido, runtime Runtime) (Observacao, error) {
	if err := conferirPinsBase(p); err != nil {
		return Observacao{}, err
	}
	adotada := p.Identidade.retrato()
	antes, err := runtime.Observar(ctx, p.Plano)
	if err != nil || ctx.Err() != nil || !reflect.DeepEqual(antes.Identidade, adotada) || antes.App != p.AppBase {
		return Observacao{}, recusa("base_divergente")
	}
	if antes.ImagemCandidataID != p.Evidencia.ImagemAlvoID {
		return Observacao{}, recusa("imagem_nao_atestada_no_daemon")
	}
	antes.Historico = slices.Clone(antes.Historico)
	antes.Identidade = adotada
	return antes, nil
}

func (i Identidade) retrato() Identidade {
	i.Redes = maps.Clone(i.Redes)
	i.Preservados = maps.Clone(i.Preservados)
	return i
}

func conferirFinal(ctx context.Context, p Pedido, runtime Runtime, antes Observacao) (Observacao, error) {
	return conferirFinalComHistorico(ctx, p, runtime, antes, antes.Historico)
}

func conferirFinalComHistorico(ctx context.Context, p Pedido, runtime Runtime, antes Observacao, historico []lote.Registro) (Observacao, error) {
	depois, err := runtime.Observar(ctx, p.Plano)
	if err != nil || ctx.Err() != nil || !finalConfere(p, antes, depois, historico) {
		return Observacao{}, recusa("estado_final_nao_confirmado")
	}
	return depois, nil
}

func finalConfere(p Pedido, antes, depois Observacao, historico []lote.Registro) bool {
	v := p.Plano.Dados()
	return reflect.DeepEqual(depois.Identidade, antes.Identidade) && identidadeValida(p.Plano, depois.Identidade, depois.App.ID) &&
		depois.App.ID != antes.App.ID && depois.ImagemCandidataID == antes.ImagemCandidataID &&
		appConfere(depois.App, v.Alvo, antes.ImagemCandidataID, v.SHA256ModeloAlvo) && depois.Historico != nil &&
		slices.Equal(depois.Historico, historico)
}

// Só o hash chega ao journal. Os blobs são vinculados pelos bytes brutos,
// sem normalização de texto pelo codificador JSON.
func hashRegistros(vinculo any, estado Observacao, inventarios ...lote.Inventario) (string, error) {
	h := sha256.New()
	e := json.NewEncoder(h)
	if err := e.Encode(vinculo); err != nil {
		return "", err
	}
	if err := e.Encode(estado); err != nil {
		return "", err
	}
	for _, i := range inventarios {
		if err := e.Encode(struct {
			Revisao     string
			PrimeiroPai []byte
			Entradas    int
		}{i.Revisao, []byte(i.PrimeiroPai), len(i.Entradas)}); err != nil {
			return "", err
		}
		for _, entrada := range i.Entradas {
			if err := e.Encode(struct{ Caminho, Modo, SHA256 string }{entrada.Caminho, entrada.Modo, soma([]byte(entrada.Conteudo))}); err != nil {
				return "", err
			}
		}
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func identidadeValida(p Plano, i Identidade, app string) bool {
	if i.Projeto != p.vinculo.Projeto || !nomeValido.MatchString(i.Daemon) || !hashValido.MatchString(i.Banco) || len(i.Redes) != len(p.redes) {
		return false
	}
	vistos := map[string]bool{app: true}
	for _, rede := range p.redes {
		id := i.Redes[rede]
		if !hashValido.MatchString(id) || vistos[id] {
			return false
		}
		vistos[id] = true
	}
	for _, nome := range p.protegidos {
		if _, existe := i.Preservados[nome]; !existe {
			return false
		}
	}
	for nome, preservado := range i.Preservados {
		if nome == "app" || !nomeValido.MatchString(nome) || !instanciaConfere(preservado) || vistos[preservado.ID] {
			return false
		}
		vistos[preservado.ID] = true
	}
	return true
}

func appConfere(a App, rev, imagem, modelo string) bool {
	return instanciaConfere(a.Instancia) && a.Saudavel && a.Revisao == rev && a.RevisaoSaude == rev &&
		imagemIDValido.MatchString(a.ImagemID) && a.ImagemID == imagem && a.SHA256Modelo == modelo
}

func instanciaConfere(i Instancia) bool {
	inicio, e := time.Parse(time.RFC3339Nano, i.Inicio)
	return hashValido.MatchString(i.ID) && e == nil && !inicio.IsZero()
}
