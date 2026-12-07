// Liga a entrada one-shot de backup à autoridade e ao motor de manutenção.
package rotina

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/agenda"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

type Modo string

const (
	Manual   Modo = "manual"
	Agendado Modo = "agendado"
)

var ErrAutoridade = errors.New("autoridade da rotina não confirmada")

// Adocao é fornecida pelo lançador protegido, não pelos argumentos do operador.
// Uma adoção Dropbox não vazia exige a segunda cópia, sem fallback local.
// ArquivoAmbiente não vazio exige cifrar o arquivo privado junto com o dump.
type Adocao struct {
	Alvo, RevisaoSHA256                              string
	RaizTrava, RaizJournal, AncoraQualificacaoSHA256 string
	Pausada                                          bool
	Janela                                           agenda.Politica
	Banco                                            copia.Banco
	Schema, DiretorioCopia, DiretorioPostgres        string
	BinarioGPG, ChaveiroGPG, DestinatarioGPG         string
	ArquivoAmbiente                                  string `json:",omitempty"`
	Dropbox                                          espelho.AdocaoDropbox
	// InsumosSHA256 é preenchido apenas pelo candidato com geração,
	// composição, destinos e política de catálogo. Vazio preserva o
	// digest histórico dos demais fluxos.
	InsumosSHA256 string `json:",omitempty"`
	// TravaExterna é usada somente pelo candidato; não participa do JSON
	// nem do digest histórico.
	TravaExterna execucao.TravaExterna `json:"-"`
	// JournalCompartilhado permite journal 0750 para o custodiante ler.
	JournalCompartilhado bool `json:"-"`
	// EscritorJournal é o lançador restrito do candidato; nil preserva o
	// comportamento histórico dos demais fluxos.
	EscritorJournal execucao.EscritorJournal `json:"-"`
}

// ConferirAdocao é obrigatório, somente leitura e executado sob a trava comum.
// O adaptador independente deve revalidar a revisão vigente, as identidades
// físicas e o escopo, confirmar continuidade do journal e exclusão de todo
// escritor legado (inclusive marcadores e operações anteriores). Se houver
// ArquivoAmbiente, deve conferir também a origem adotada desse arquivo. Os
// recursos e a autoridade não podem ser substituídos enquanto a operação detém a trava.
type ConferirAdocao func(context.Context, Adocao) error

// GuardaPartida é somente leitura. A rotina a chama sob a trava comum,
// imediatamente antes de publicar a intenção e novamente entre a intenção e o
// primeiro efeito. Ela não participa das verificações depois que a fase parte.
type GuardaPartida func(context.Context) error

// CustodianteCatalogo publica o catálogo depois da releitura das duas cópias
// e antes de o motor selar o desfecho. A publicação é integral e sem
// sobrescrita; o custodiante usa a trava já mantida.
type CustodianteCatalogo interface {
	PublicarIntegral(context.Context, Adocao, CatalogoDropbox, string) (string, error)
}

type Resultado struct {
	Decisao  agenda.Decisao
	Conjunto copia.Conjunto
	// Quando Dropbox for obrigatório, guardar o catálogo fora dos dois destinos.
	CatalogoDropbox *CatalogoDropbox    `json:",omitempty"`
	RetencaoLocal   *execucao.Evidencia `json:",omitempty"`
	registroDropbox RegistroDropbox
}

var errSemPartida = errors.New("política não permite iniciar o backup")

// Executar avalia uma única partida e só devolve o conjunto depois de reler
// seus artefatos e confirmar o desfecho no journal comum. Uma decisão de não
// executar não grava intenção. Não retoma nem repete operações incertas.
func Executar(ctx context.Context, modo Modo, a Adocao, conferir ConferirAdocao) (Resultado, error) {
	return executar(ctx, modo, a, conferir, nil, nil, nil, nil)
}

// ExecutarComDropbox exige a adoção protegida do mesmo adaptador e confirma
// as duas cópias na mesma tentativa. Não habilita o transporte no lançador.
func ExecutarComDropbox(ctx context.Context, modo Modo, a Adocao, conferir ConferirAdocao, d *espelho.Dropbox) (Resultado, error) {
	if d == nil {
		return Resultado{}, ErrAutoridade
	}
	return executar(ctx, modo, a, conferir, d, nil, nil, nil)
}

// ExecutarComDropboxAutorizado exige também uma guarda de partida fornecida
// pelo coordenador. A guarda vale para os dois modos, sem substituir a adoção.
func ExecutarComDropboxAutorizado(ctx context.Context, modo Modo, a Adocao, conferir ConferirAdocao, d *espelho.Dropbox, partida GuardaPartida) (Resultado, error) {
	if d == nil || partida == nil {
		return Resultado{}, ErrAutoridade
	}
	return executar(ctx, modo, a, conferir, d, nil, partida, nil)
}

// ExecutarComDropboxCustodiado exige o custodiante do catálogo. A publicação
// acontece em Observar, depois das duas releituras e antes da autoridade final.
func ExecutarComDropboxCustodiado(ctx context.Context, modo Modo, a Adocao, conferir ConferirAdocao, d *espelho.Dropbox, custodiante CustodianteCatalogo) (Resultado, error) {
	if d == nil || custodiante == nil {
		return Resultado{}, ErrAutoridade
	}
	return executar(ctx, modo, a, conferir, d, nil, nil, custodiante)
}

func executar(ctx context.Context, modo Modo, a Adocao, conferir ConferirAdocao, d *espelho.Dropbox, consultar ConsultarRetencaoLocal, partida GuardaPartida, custodiante CustodianteCatalogo) (Resultado, error) {
	if conferir == nil || !hashValido(a.RevisaoSHA256) {
		return Resultado{}, ErrAutoridade
	}
	if (d == nil && a.Dropbox != (espelho.AdocaoDropbox{})) || (d != nil && !d.ConfereAdocao(a.Dropbox)) {
		return Resultado{}, ErrAutoridade
	}
	if ctx == nil || (modo != Manual && modo != Agendado) || !destinoDistinto(a) {
		return Resultado{}, execucao.ErrConfiguracao
	}
	validar := func(ctx context.Context) error {
		if err := conferir(ctx, a); err != nil {
			return ErrAutoridade
		}
		return ctx.Err()
	}
	motor, err := abrirMotor(a, validar)
	if err != nil {
		return Resultado{}, err
	}
	var r Resultado
	var conjunto copia.Conjunto
	var catalogo *CatalogoDropbox
	var tentativa execucao.Tentativa
	copiador := copia.Motor{DiretorioPostgres: a.DiretorioPostgres, BinarioGPG: a.BinarioGPG, ChaveiroGPG: a.ChaveiroGPG}
	provaBackup, err := motor.ExecutarPreparado(ctx, a.Alvo, func(ctx context.Context) (execucao.OperacaoPreparada, error) {
		agora := time.Now()
		r.Decisao = decidir(a, modo, agora)
		if r.Decisao != agenda.Executar {
			return execucao.OperacaoPreparada{}, errSemPartida
		}
		conferirHorario := func() agenda.Decisao {
			atual := time.Now()
			decisao := decidir(a, modo, atual)
			if decisao == agenda.Executar && (dia(agora) != dia(atual) || atual.Before(agora)) {
				return agenda.HistoricoInvalido
			}
			return decisao
		}
		var conferirAntesDaIntencao func() error
		if modo == Agendado || partida != nil {
			conferirAntesDaIntencao = func() error {
				var janela func() error
				if modo == Agendado {
					janela = func() error {
						r.Decisao = conferirHorario()
						if r.Decisao != agenda.Executar {
							return errSemPartida
						}
						return nil
					}
				}
				// A autoridade é a leitura longa; a guarda de partida e a
				// janela são as últimas decisões antes de publicar a intenção.
				return ultimaGuardaDaFase(ctx, partida, validar, janela)
			}
		}
		if modo == Agendado {
			jaTentou, err := tentouHoje(ctx, a.RaizJournal, agora)
			if err != nil {
				return execucao.OperacaoPreparada{}, err
			}
			if jaTentou {
				r.Decisao = agenda.Encerrada
				return execucao.OperacaoPreparada{}, errSemPartida
			}
		}
		return execucao.OperacaoPreparada{
			Pedido:                  execucao.Pedido{Acao: execucao.BackupBanco, PlanoSHA256: DigestPlanoBackup(a, modo)},
			ConferirAntesDaIntencao: conferirAntesDaIntencao,
			Aplicar: func(ctx context.Context, t execucao.Tentativa) error {
				if err := validar(ctx); err != nil {
					return err
				}
				// A janela pode fechar enquanto o motor sincroniza a intenção.
				// Depois da intenção, uma recusa não apaga a pendência.
				if modo == Agendado && conferirHorario() != agenda.Executar {
					return errSemPartida
				}
				if partida != nil {
					if err := partida(ctx); err != nil {
						return err
					}
				}
				var err error
				if a.ArquivoAmbiente == "" {
					conjunto, err = copiador.Gerar(ctx, a.Banco, a.Schema, a.DiretorioCopia, a.DestinatarioGPG)
				} else {
					conjunto, err = copiador.GerarComAmbiente(ctx, a.Banco, a.Schema, a.DiretorioCopia, a.DestinatarioGPG, a.ArquivoAmbiente)
				}
				if err != nil || d == nil {
					return err
				}
				m, err := copiador.ConferirManifesto(a.Banco, a.Schema, a.DiretorioCopia, conjunto, a.DestinatarioGPG, a.Dropbox.Destino())
				if err != nil {
					return err
				}
				if err := validar(ctx); err != nil {
					return err
				}
				catalogo = &CatalogoDropbox{Conjunto: conjunto, Manifesto: m}
				tentativa = t
				return d.PublicarAutorizado(ctx, filepath.Join(a.DiretorioCopia, conjunto.Base), m, t.IntencaoSHA256, validar)
			},
			Observar: func(ctx context.Context, t execucao.Tentativa) (execucao.Evidencia, error) {
				if d != nil {
					if catalogo == nil {
						return execucao.Evidencia{}, ErrAutoridade
					}
					if err := validar(ctx); err != nil {
						return execucao.Evidencia{}, err
					}
					if err := d.Verificar(ctx, catalogo.Manifesto); err != nil {
						return execucao.Evidencia{}, err
					}
				}
				if err := copiador.Conferir(a.Banco, a.Schema, a.DiretorioCopia, conjunto, a.DestinatarioGPG); err != nil {
					return execucao.Evidencia{}, err
				}
				prova := conjunto.ReciboSHA256
				if d != nil {
					if catalogo == nil {
						return execucao.Evidencia{}, ErrAutoridade
					}
					if err := validar(ctx); err != nil {
						return execucao.Evidencia{}, err
					}
					prova = catalogo.SHA256(a)
					if custodiante != nil {
						digest, err := custodiante.PublicarIntegral(ctx, a, *catalogo, t.IntencaoSHA256)
						if err != nil || digest == "" {
							return execucao.Evidencia{}, ErrAutoridade
						}
						prova = digest
					}
				}
				// A integridade dos artefatos e do catálogo não confirma a
				// vigência da adoção. A última consulta de autoridade precede
				// a publicação do desfecho.
				if err := validar(ctx); err != nil {
					return execucao.Evidencia{}, err
				}
				return evidencia(t, prova), nil
			},
		}, nil
	})
	if errors.Is(err, errSemPartida) {
		return r, nil
	}
	if err != nil {
		return Resultado{}, err
	}
	r.Conjunto = conjunto
	r.CatalogoDropbox = catalogo
	if catalogo != nil {
		r.registroDropbox = RegistroDropbox{tentativa: tentativa, evidencia: provaBackup}
	}
	if consultar != nil {
		e, err := reterAposBackup(ctx, motor, a, validar, consultar, BackupConfirmado{Conjunto: conjunto, Evidencia: provaBackup})
		if err != nil {
			return r, errors.Join(ErrRetencaoLocal, err)
		}
		if e != (execucao.Evidencia{}) {
			r.RetencaoLocal = &e
		}
	}
	return r, nil
}

// ultimaGuardaDaFase concentra as decisões finais antes da intenção: primeiro
// a autoridade, depois a guarda de partida do coordenador e, por fim, a janela
// opcional da fase. O backup manual avulso passa janela nula.
func ultimaGuardaDaFase(ctx context.Context, partida GuardaPartida, validar func(context.Context) error, janela func() error) error {
	if err := validar(ctx); err != nil {
		return err
	}
	if partida != nil {
		if err := partida(ctx); err != nil {
			return err
		}
	}
	if janela != nil {
		return janela()
	}
	return nil
}

func abrirMotor(a Adocao, validar func(context.Context) error) (*execucao.Motor, error) {
	return execucao.Abrir(execucao.Configuracao{
		Alvo: a.Alvo, RaizTrava: a.RaizTrava, RaizJournal: a.RaizJournal, AncoraQualificacaoSHA256: a.AncoraQualificacaoSHA256,
		TravaExterna: a.TravaExterna, JournalCompartilhado: a.JournalCompartilhado,
		EscritorJournal: a.EscritorJournal,
		ConferirLegado:  func(ctx context.Context) (string, error) { return a.Alvo, validar(ctx) },
	})
}

func evidencia(t execucao.Tentativa, prova string) execucao.Evidencia {
	return execucao.Evidencia{IntencaoSHA256: t.IntencaoSHA256, Desfecho: execucao.Aplicado, ProvaSHA256: prova}
}

func decidir(a Adocao, modo Modo, agora time.Time) agenda.Decisao {
	d := agenda.Decidir(a.Janela, agora, agenda.Historico{Completo: true, Pausada: a.Pausada})
	if modo == Manual && d == agenda.ForaDaJanela {
		return agenda.Executar
	}
	return d
}

func hashValido(s string) bool { return len(s) == 64 && strings.Trim(s, "abcdef0123456789") == "" }

func destinoDistinto(a Adocao) bool {
	return diretorioDistinto(a.DiretorioCopia, a.RaizTrava, a.RaizJournal, a.ChaveiroGPG, a.Banco.Socket)
}

func diretorioDistinto(destino string, protegidos ...string) bool {
	if destino == "/" || !filepath.IsAbs(destino) || filepath.Clean(destino) != destino {
		return false
	}
	for _, raiz := range protegidos {
		if !caminhosDisjuntos(destino, raiz) {
			return false
		}
	}
	return true
}

func caminhosDisjuntos(a, b string) bool {
	return !strings.HasPrefix(a+"/", b+"/") && !strings.HasPrefix(b+"/", a+"/")
}

// DigestPlanoBackup vincula a decisão de autoridade à intenção do backup.
// Preserva o JSON histórico do plano, incluindo o campo Senha sempre vazio.
func DigestPlanoBackup(a Adocao, modo Modo) string {
	a.Banco.Senha = ""
	return hashJSON(struct {
		Acao   execucao.Acao
		Modo   Modo
		Adocao Adocao
	}{execucao.BackupBanco, modo, a})
}

func hashJSON(v any) string {
	b, _ := json.Marshal(v)
	soma := sha256.Sum256(b)
	return hex.EncodeToString(soma[:])
}
