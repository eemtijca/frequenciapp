// Exercita o limite real de tentativas pela entrada de retenção, com journal sintético.
package execucao

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestP2ExpurgoLegadoReservaJournal(t *testing.T) {
	for _, comAncora := range []bool{false, true} {
		t.Run(fmt.Sprintf("âncora=%t", comAncora), func(t *testing.T) {
			raiz := t.TempDir()
			trava, journalGo := filepath.Join(raiz, "trava"), filepath.Join(raiz, "journal")
			for _, d := range []string{trava, journalGo} {
				if err := os.Mkdir(d, 0700); err != nil {
					t.Fatal(err)
				}
			}
			alvo, plano := strings.Repeat("a", 64), strings.Repeat("b", 64)
			cfg := Configuracao{Alvo: alvo, RaizTrava: trava, RaizJournal: journalGo,
				ConferirLegado: func(context.Context) (string, error) { return alvo, nil }}
			if comAncora {
				b := make([]byte, 32)
				arquivo := filepath.Join(journalGo, nomeAncoraQualificacao)
				if err := os.WriteFile(arquivo, b, 0600); err != nil {
					t.Fatal(err)
				}
				if err := os.Chmod(arquivo, 0600); err != nil {
					t.Fatal(err)
				}
				cfg.AncoraQualificacaoSHA256 = digest(b)
			}
			lock := filepath.Join(trava, "operacoes-"+alvo+".lock")
			if err := os.WriteFile(lock, nil, 0600); err != nil {
				t.Fatal(err)
			}
			if err := os.Chmod(lock, 0600); err != nil {
				t.Fatal(err)
			}
			m, err := Abrir(cfg)
			if err != nil {
				t.Fatal(err)
			}
			origem := OrigemRetencao{RaizTrava: trava, RaizJournal: journalGo, AncoraSHA256: cfg.AncoraQualificacaoSHA256, Trava: identidade(m.trava.arquivo)}
			for i := 1; i <= 9999; i++ {
				id := fmt.Sprintf("00000000-0000-4000-8000-%012x", i)
				d := filepath.Join(journalGo, id)
				if err := os.Mkdir(d, 0700); err != nil {
					t.Fatal(err)
				}
				em := time.Unix(1, 0).UTC()
				b, err := codificar(intencao{Versao: versaoJournal, Operacao: id, Alvo: alvo, Pedido: Pedido{Acao: BackupBanco, PlanoSHA256: plano}, Em: em})
				if err != nil {
					t.Fatal(err)
				}
				e := Evidencia{IntencaoSHA256: digest(b), Desfecho: Aplicado, ProvaSHA256: plano}
				fim, err := codificar(conclusao{Versao: versaoJournal, Evidencia: e, Em: em})
				if err != nil {
					t.Fatal(err)
				}
				for n, dados := range map[string][]byte{nomeIntencao: b, nomeDesfecho: fim} {
					arq := filepath.Join(d, n)
					if err := os.WriteFile(arq, dados, 0600); err != nil {
						t.Fatal(err)
					}
					if err := os.Chmod(arq, 0600); err != nil {
						t.Fatal(err)
					}
				}
			}
			preparos, efeitos := 0, 0
			preparar := func(context.Context) (RetencaoPreparada, error) {
				preparos++
				return RetencaoPreparada{PlanoSHA256: plano, ConferirRetrato: func() error { return nil },
					Confirmar:      func(context.Context, FronteiraRetencao, Tentativa) error { return nil },
					ConferirFisico: func(Tentativa) error { return nil },
					Aplicar: func(_ context.Context, _ Tentativa, conferir func(FronteiraRetencao) error) error {
						efeitos++
						return conferir(FronteiraRetencao{Etapa: CriarQuarentenaRetencao})
					},
					Observar: func(_ context.Context, tent Tentativa) (Evidencia, error) {
						return Evidencia{IntencaoSHA256: tent.IntencaoSHA256, Desfecho: Aplicado, ProvaSHA256: plano}, nil
					}}, nil
			}
			if e, err := m.ExecutarRetencaoAdotada(t.Context(), alvo, origem, preparar); err != nil || e.Desfecho != Aplicado {
				t.Fatalf("Com 9999 tentativas, o último lugar deve ser gravável: %+v, %v", e, err)
			}
			r, err := InspecionarRetratoContexto(t.Context(), journalGo, alvo, cfg.AncoraQualificacaoSHA256)
			if err != nil || r.Encerradas != 10000 || r.Pendente != "" {
				t.Fatalf("Journal no teto deve ser legível: %+v, %v", r, err)
			}
			e, err := m.ExecutarRetencaoAdotada(t.Context(), alvo, origem, preparar)
			if !errors.Is(err, ErrJournal) || e != (Evidencia{}) || preparos != 1 || efeitos != 1 {
				t.Errorf("Com 10000 tentativas, não deve preparar nem aplicar: preparos=%d efeitos=%d erro=%v", preparos, efeitos, err)
			}
			entradas, err := os.ReadDir(journalGo)
			esperado := 10000
			if comAncora {
				esperado++
			}
			if err != nil || len(entradas) != esperado {
				t.Errorf("A recusa não deve criar intenção: entradas=%d, %v", len(entradas), err)
			}
		})
	}
}
