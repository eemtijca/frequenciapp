// Exercita a fronteira de vigência de uma migração qualificada antes da intenção.
package execucao_test

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	motor "github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional/recuperacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

func sha256Hex(s string) string {
	soma := sha256.Sum256([]byte(s))
	return hex.EncodeToString(soma[:])
}

func configuracaoVigencia(t *testing.T) (motor.Configuracao, string) {
	t.Helper()
	raiz := t.TempDir()
	trava, journal := filepath.Join(raiz, "trava"), filepath.Join(raiz, "journal")
	for _, d := range []string{trava, journal} {
		if err := os.Mkdir(d, 0700); err != nil {
			t.Fatal(err)
		}
	}
	alvo := strings.Repeat("a", 64)
	if err := os.WriteFile(filepath.Join(trava, "operacoes-"+alvo+".lock"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	ancora := bytes.Repeat([]byte{9}, 32)
	if err := os.WriteFile(filepath.Join(journal, "ancora-qualificacao"), ancora, 0600); err != nil {
		t.Fatal(err)
	}
	soma := sha256.Sum256(ancora)
	cfg := motor.Configuracao{Alvo: alvo, RaizTrava: trava, RaizJournal: journal,
		AncoraQualificacaoSHA256: hex.EncodeToString(soma[:]),
		ConferirLegado:           func(context.Context) (string, error) { return alvo, nil }}
	return cfg, alvo
}

func qualificacaoVigencia(t *testing.T, alvo string, agora time.Time) (autoridade.Politica, autoridade.Pacote, motor.ExpectativaQualificacao, string) {
	t.Helper()
	base, candidato := strings.Repeat("a", 40), strings.Repeat("b", 40)
	plano, dump := sha256Hex("plano"), sha256Hex("dump")
	imagem := autoridade.Imagem{
		Referencia: "ghcr.io/eemtijca/frequenciapp@sha256:" + sha256Hex("indice"),
		Indice:     "sha256:" + sha256Hex("indice"),
		Manifesto:  "sha256:" + sha256Hex("manifesto"),
		Config:     "sha256:" + sha256Hex("config"),
		ID:         "sha256:" + sha256Hex("id"),
	}
	vinculo := autoridade.Vinculo{
		AlvoOperacional: alvo, Base: base, Alvo: candidato,
		ImagemBaseID: "sha256:" + sha256Hex("imagem-base"), ImagemAlvo: imagem,
		ModeloBaseSHA256: sha256Hex("modelo-base"), ModeloAlvoSHA256: sha256Hex("modelo-alvo"),
		PerfilSHA256: sha256Hex("perfil"), PlanoSHA256: plano, BackupSHA256: dump,
	}
	lote := autoridade.Lote{
		Anteriores: []autoridade.Migracao{{Nome: "20261001000000_inicial", SHA256: sha256Hex("inicial")}},
		Novas:      []autoridade.Migracao{{Nome: "20261101000000_coluna", SHA256: sha256Hex("coluna")}},
	}
	manifesto := autoridade.Manifesto{
		Formato: autoridade.Formato, Papel: autoridade.Papel, Aplicativo: autoridade.Aplicativo,
		Epoca: 1, Sequencia: 1, EmitidaEm: agora.Unix(), ExpiraEm: agora.Add(time.Second).Unix(),
		Vinculo: vinculo, Lote: lote, Ensaios: autoridade.Ensaios{App: true, Migracoes: true},
	}
	chave := ed25519.NewKeyFromSeed(bytes.Repeat([]byte{7}, ed25519.SeedSize))
	b, err := json.Marshal(manifesto)
	if err != nil {
		t.Fatal(err)
	}
	assinatura, err := chave.Sign(nil, b, &ed25519.Options{Context: autoridade.ContextoAssinatura})
	if err != nil {
		t.Fatal(err)
	}
	politica := autoridade.Politica{ChavePublica: chave.Public().(ed25519.PublicKey), Epoca: 1, ValidadeMaxima: time.Minute}
	pacote := autoridade.Pacote{Manifesto: b, Assinatura: assinatura}
	esperado := motor.ExpectativaQualificacao{Vinculo: vinculo, Lote: lote}
	return politica, pacote, esperado, plano
}

func comprovadaVigencia(t *testing.T, alvo, revisao string) recuperacao.Comprovada {
	t.Helper()
	origem := migrador.Identidade{Cluster: "101", Banco: "qa", Usuario: "qa", Schema: "public"}
	backupBase := "frequenciapp-20261129T020000Z-0123abcd"
	dump := sha256Hex("dump")
	testemunho := recuperacao.Testemunho{
		Versao: 1, AlvoOperacional: alvo, RevisaoBase: revisao, Origem: origem,
		Conjunto:   recuperacao.Conjunto{Base: backupBase, ReciboSHA256: sha256Hex("recibo")},
		DumpSHA256: dump, ClusterRestaurado: "202",
		RetratoOrigemSHA256: sha256Hex("retrato"), RetratoRestauradoSHA256: sha256Hex("retrato"),
	}
	b, err := json.Marshal(testemunho)
	if err != nil {
		t.Fatal(err)
	}
	i := recuperacao.Insumos{Diretorio: t.TempDir(), Destinatario: "qa", Testemunho: b, TestemunhoSHA256: sha256Hex(string(b))}
	p, err := recuperacao.Conferir(t.Context(), alvo, revisao, origem, i, func(recuperacao.Conjunto) (string, error) {
		return dump, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func TestMigracaoQualificadaExpiraAntesDaIntencao(t *testing.T) {
	for _, onde := range []string{"autoridade", "conferir-antes-da-intencao"} {
		t.Run(onde, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				cfg, alvo := configuracaoVigencia(t)
				agora := time.Now()
				politica, pacote, esperado, plano := qualificacaoVigencia(t, alvo, agora)
				comprovada := comprovadaVigencia(t, alvo, esperado.Vinculo.Base)
				chamadas := 0
				cfg.ConferirLegado = func(context.Context) (string, error) {
					chamadas++
					if onde == "autoridade" && chamadas == 2 {
						time.Sleep(2 * time.Second)
					}
					return alvo, nil
				}
				m, err := motor.Abrir(cfg)
				if err != nil {
					t.Fatal(err)
				}
				aplicou := false
				_, err = m.ExecutarMigracaoQualificada(t.Context(), alvo, politica, pacote, func(context.Context) (motor.OperacaoPreparada, motor.ExpectativaQualificacao, recuperacao.Comprovada, error) {
					op := motor.OperacaoPreparada{
						Pedido: motor.Pedido{Acao: motor.Migrar, PlanoSHA256: plano},
						Aplicar: func(context.Context, motor.Tentativa) error {
							aplicou = true
							return nil
						},
						Observar: func(context.Context, motor.Tentativa) (motor.Evidencia, error) {
							return motor.Evidencia{}, nil
						},
					}
					if onde == "conferir-antes-da-intencao" {
						op.ConferirAntesDaIntencao = func() error {
							time.Sleep(2 * time.Second)
							return nil
						}
					}
					return op, esperado, comprovada, nil
				})
				if !errors.Is(err, motor.ErrQualificacao) || aplicou {
					t.Fatalf("vigência expirada não recusou antes da intenção: aplicou=%t, chamadas=%d, erro=%v", aplicou, chamadas, err)
				}
				if chamadas != 2 {
					t.Fatalf("reconferência de autoridade não foi alcançada: %d chamadas", chamadas)
				}
				r, err := motor.InspecionarRetrato(cfg.RaizJournal, cfg.Alvo, cfg.AncoraQualificacaoSHA256)
				if err != nil || r != (motor.Retrato{}) {
					t.Fatalf("a recusa deixou intenção ou desfecho: %+v, %v", r, err)
				}
			})
		})
	}
}
