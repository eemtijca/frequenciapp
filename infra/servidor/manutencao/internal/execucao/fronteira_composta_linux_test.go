// Exercita a revogação nas fronteiras do motor composto sem iniciar clientes externos.
package execucao_test

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	motor "github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional/recuperacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

func TestMotorCompostoRevogacao(t *testing.T) {
	for _, antes := range []bool{true, false} {
		nome := "apos_intencao"
		if antes {
			nome = "antes_intencao"
		}
		t.Run(nome, func(t *testing.T) {
			cfg, lock := fixture(t)
			ancora := make([]byte, 32)
			arq := filepath.Join(cfg.RaizJournal, "ancora-qualificacao")
			if err := os.WriteFile(arq, ancora, 0600); err != nil {
				t.Fatal(err)
			}
			cfg.AncoraQualificacaoSHA256 = fmt.Sprintf("%x", sha256.Sum256(ancora))
			ler := func() motor.Retrato {
				t.Helper()
				r, err := motor.InspecionarRetrato(cfg.RaizJournal, alvo, cfg.AncoraQualificacaoSHA256)
				if err != nil {
					t.Fatal(err)
				}
				return r
			}
			var revogada, revogou, conferiuRecusa bool
			emPreparo := false
			cfg.ConferirLegado = func(ctx context.Context) (string, error) {
				f, err := os.Open(lock)
				if err != nil {
					t.Fatal(err)
				}
				defer f.Close()
				if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); !errors.Is(err, syscall.EWOULDBLOCK) {
					t.Fatalf("Autoridade consultada fora da trava: %v", err)
				}
				if revogada {
					conferiuRecusa = true
					return "", motor.ErrLegado
				}
				if emPreparo && ler().Pendente == "" {
					if _, ok := ctx.Deadline(); !ok {
						t.Error("A reconfirmação não recebeu o prazo da qualificação.")
					}
				}
				return alvo, nil
			}
			m := abrir(t, cfg)
			politica, pacote, esperado, prova := provaMotorCompostoQA(t)
			preparos, custodias, escritas, partidas := 0, 0, 0, 0
			executar := func() (motor.Evidencia, error) {
				return m.ExecutarAtualizacaoComMigracao(t.Context(), alvo, politica, pacote,
					func(context.Context) (motor.OperacaoPreparada, motor.ExpectativaQualificacao, recuperacao.Comprovada, error) {
						preparos++
						emPreparo = true
						if antes && !revogou {
							revogada, revogou = true, true
						}
						return motor.OperacaoPreparada{
							Pedido: motor.Pedido{Acao: motor.AtualizarComMigracao, PlanoSHA256: esperado.Vinculo.PlanoSHA256},
							ComCustodia: func(_ context.Context, tent motor.Tentativa, usar func(motor.Observar, func() error) error) error {
								custodias++
								if tent.Operacao == "" || ler().Pendente != tent.Operacao || tent.Qualificacao.ManifestoSHA256 != fmt.Sprintf("%x", sha256.Sum256(pacote.Manifesto)) {
									t.Fatal("Custódia sem a intenção durável para os bytes assinados.")
								}
								return usar(observar, func() error { return nil })
							},
							AplicarComAutoridade: func(ctx context.Context, _ motor.Tentativa, g motor.GuardasCompostas) error {
								if !antes && !revogou {
									revogada, revogou = true, true
								}
								if err := g.ConferirEscrita(ctx); err != nil {
									return err
								}
								escritas++
								return g.Partir(func() error { partidas++; return nil })
							},
						}, esperado, prova, nil
					})
			}
			e, err := executar()
			r := ler()
			if !conferiuRecusa || e != (motor.Evidencia{}) || escritas != 0 || partidas != 0 {
				t.Fatalf("Revogação não confirmada sem efeitos: %v, journal=%+v, escritas=%d, partidas=%d", err, r, escritas, partidas)
			}
			revogada, emPreparo = false, false
			if antes {
				entradas, erroLeitura := os.ReadDir(cfg.RaizJournal)
				atual, erroAncora := os.ReadFile(arq)
				if !errors.Is(err, motor.ErrLegado) || errors.Is(err, motor.ErrIncerta) || r != (motor.Retrato{}) || custodias != 0 ||
					erroLeitura != nil || len(entradas) != 1 || entradas[0].Name() != filepath.Base(arq) || erroAncora != nil || string(atual) != string(ancora) {
					t.Errorf("Revogação pré-intenção alterou o journal: %v, retrato=%+v, entradas=%d, custódias=%d", err, r, len(entradas), custodias)
				}
				if e, err := executar(); err != nil || e.Desfecho != motor.Aplicado || ler() != (motor.Retrato{Encerradas: 1}) ||
					preparos != 2 || custodias != 1 || escritas != 1 || partidas != 1 {
					t.Fatalf("A mesma prova deve concluir uma vez após restabelecer a autoridade: %v, %+v", err, ler())
				}
				return
			}
			if !errors.Is(err, motor.ErrIncerta) || r.Pendente == "" || r.Encerradas != 0 || custodias != 1 {
				t.Fatalf("Revogação posterior deve preservar a intenção: %v, %+v", err, r)
			}
			if _, err := executar(); !errors.Is(err, motor.ErrPendente) || ler() != r || preparos != 1 || custodias != 1 || escritas != 0 || partidas != 0 {
				t.Fatalf("A operação pendente não deve ser repetida: %v, %+v", err, ler())
			}
		})
	}
}

func provaMotorCompostoQA(t *testing.T) (autoridade.Politica, autoridade.Pacote, motor.ExpectativaQualificacao, recuperacao.Comprovada) {
	t.Helper()
	sha := strings.Repeat("b", 64)
	dig := "sha256:" + sha
	v := autoridade.Vinculo{AlvoOperacional: alvo, Base: strings.Repeat("a", 40), Alvo: strings.Repeat("b", 40), ImagemBaseID: dig,
		ImagemAlvo:       autoridade.Imagem{Referencia: "example.test/app@" + dig, Manifesto: dig, Config: dig, ID: dig},
		ModeloBaseSHA256: sha, ModeloAlvoSHA256: sha, PerfilSHA256: sha, PlanoSHA256: sha, BackupSHA256: strings.Repeat("c", 64)}
	l := autoridade.Lote{Anteriores: []autoridade.Migracao{{Nome: "20260101000000_base", SHA256: sha}},
		Novas: []autoridade.Migracao{{Nome: "20260102000000_aditiva", SHA256: sha}}}
	chave, assinante, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	agora := time.Now()
	b, err := json.Marshal(autoridade.Manifesto{Formato: autoridade.Formato, Papel: autoridade.Papel, Aplicativo: autoridade.Aplicativo,
		Epoca: 1, Sequencia: 1, EmitidaEm: agora.Add(-time.Second).Unix(), ExpiraEm: agora.Add(time.Minute).Unix(), Vinculo: v, Lote: l,
		Ensaios: autoridade.Ensaios{App: true, Migracoes: true}})
	if err != nil {
		t.Fatal(err)
	}
	s, err := assinante.Sign(nil, b, &ed25519.Options{Context: autoridade.ContextoAssinatura})
	if err != nil {
		t.Fatal(err)
	}
	origem := migrador.Identidade{Cluster: "1", Banco: "sintetico", Usuario: "qa", Schema: "public", BancoOID: "3", SchemaOID: "4"}
	conjunto := recuperacao.Conjunto{Base: "frequenciapp-20260102T000000Z-00000001", ReciboSHA256: sha}
	w, err := json.Marshal(recuperacao.Testemunho{Versao: 1, AlvoOperacional: alvo, RevisaoBase: v.Base, Origem: origem, Conjunto: conjunto,
		DumpSHA256: v.BackupSHA256, ClusterRestaurado: "2", RetratoOrigemSHA256: sha, RetratoRestauradoSHA256: sha})
	if err != nil {
		t.Fatal(err)
	}
	prova, err := recuperacao.Conferir(t.Context(), alvo, v.Base, origem,
		recuperacao.Insumos{Testemunho: w, TestemunhoSHA256: fmt.Sprintf("%x", sha256.Sum256(w))},
		func(c recuperacao.Conjunto) (string, error) {
			if c != conjunto {
				t.Fatal("Conjunto fora da fixture.")
			}
			return v.BackupSHA256, nil
		})
	if err != nil {
		t.Fatal(err)
	}
	return autoridade.Politica{ChavePublica: chave, Epoca: 1, ValidadeMaxima: 2 * time.Minute}, autoridade.Pacote{Manifesto: b, Assinatura: s}, motor.ExpectativaQualificacao{Vinculo: v, Lote: l}, prova
}
