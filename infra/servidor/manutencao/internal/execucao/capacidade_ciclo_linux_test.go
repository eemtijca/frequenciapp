// Exercita o preenchimento do journal entre as fases do ciclo de manutenção.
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

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional/recuperacao"
)

func TestCapacidadeJournalNasFasesDoCiclo(t *testing.T) {
	for _, comAncora := range []bool{false, true} {
		t.Run(fmt.Sprintf("ancora_%t", comAncora), func(t *testing.T) {
			raiz := t.TempDir()
			cfg := Configuracao{Alvo: strings.Repeat("a", 64), RaizTrava: filepath.Join(raiz, "trava"), RaizJournal: filepath.Join(raiz, "journal")}
			cfg.ConferirLegado = func(context.Context) (string, error) { return cfg.Alvo, nil }
			for _, d := range []string{cfg.RaizTrava, cfg.RaizJournal} {
				if err := os.Mkdir(d, 0700); err != nil {
					t.Fatal(err)
				}
			}
			gravar := func(path string, b []byte) {
				t.Helper()
				if err := os.WriteFile(path, b, 0600); err != nil {
					t.Fatal(err)
				}
			}
			gravar(filepath.Join(cfg.RaizTrava, "operacoes-"+cfg.Alvo+".lock"), nil)
			if comAncora {
				ancora := make([]byte, 32)
				gravar(filepath.Join(cfg.RaizJournal, nomeAncoraQualificacao), ancora)
				cfg.AncoraQualificacaoSHA256 = digest(ancora)
			}
			plano := strings.Repeat("b", 64)
			em := time.Unix(1, 0).UTC()
			for i := 1; i <= 9998; i++ {
				id := fmt.Sprintf("00000000-0000-4000-8000-%012x", i)
				pasta := filepath.Join(cfg.RaizJournal, id)
				if err := os.Mkdir(pasta, 0700); err != nil {
					t.Fatal(err)
				}
				i, err := codificar(intencao{Versao: 1, Operacao: id, Alvo: cfg.Alvo, Pedido: Pedido{Acao: BackupBanco, PlanoSHA256: plano}, Em: em})
				if err != nil {
					t.Fatal(err)
				}
				d, err := codificar(conclusao{Versao: 1, Evidencia: Evidencia{IntencaoSHA256: digest(i), Desfecho: Aplicado, ProvaSHA256: plano}, Em: em})
				if err != nil {
					t.Fatal(err)
				}
				gravar(filepath.Join(pasta, nomeIntencao), i)
				gravar(filepath.Join(pasta, nomeDesfecho), d)
			}
			m, err := Abrir(cfg)
			if err != nil {
				t.Fatal(err)
			}
			ler := func() Retrato {
				t.Helper()
				r, err := InspecionarRetrato(cfg.RaizJournal, cfg.Alvo, cfg.AncoraQualificacaoSHA256)
				if err != nil {
					t.Fatal(err)
				}
				return r
			}
			observar := func(_ context.Context, v Tentativa) (Evidencia, error) {
				return Evidencia{IntencaoSHA256: v.IntencaoSHA256, Desfecho: Aplicado, ProvaSHA256: plano}, nil
			}
			var restauracao Tentativa
			preparar := func(acao Acao) func(context.Context) (OperacaoPreparada, error) {
				return func(context.Context) (OperacaoPreparada, error) {
					return OperacaoPreparada{Pedido: Pedido{Acao: acao, PlanoSHA256: plano}, Observar: observar,
						Aplicar: func(_ context.Context, v Tentativa) error {
							if acao == Restaurar {
								restauracao = v
								return errors.New("resposta da restauração incerta")
							}
							return nil
						}}, nil
				}
			}
			if e, err := m.ExecutarPreparado(t.Context(), cfg.Alvo, preparar(BackupBanco)); err != nil || e.Desfecho != Aplicado {
				t.Fatalf("Backup não ocupou a penúltima vaga: %+v, %v", e, err)
			}
			if _, err := m.ExecutarPreparado(t.Context(), cfg.Alvo, preparar(Restaurar)); !errors.Is(err, ErrIncerta) || restauracao.Operacao == "" ||
				ler() != (Retrato{Encerradas: 9999, Pendente: restauracao.Operacao}) {
				t.Fatalf("A última vaga deve comportar uma pendência legível: %v, %+v", err, ler())
			}
			if e, err := m.Retomar(t.Context(), observar); err != nil || e.IntencaoSHA256 != restauracao.IntencaoSHA256 || ler() != (Retrato{Encerradas: 10000}) {
				t.Fatalf("Desfecho deve usar a mesma vaga mesmo no teto: %+v, %v", e, err)
			}
			preparos := 0
			if comAncora {
				e, err := m.ExecutarAtualizacaoComMigracao(t.Context(), cfg.Alvo, autoridade.Politica{}, autoridade.Pacote{},
					func(context.Context) (OperacaoPreparada, ExpectativaQualificacao, recuperacao.Comprovada, error) {
						preparos++
						return OperacaoPreparada{}, ExpectativaQualificacao{}, recuperacao.Comprovada{}, errors.New("preparou atualização sem vaga")
					})
				if !errors.Is(err, ErrJournal) || errors.Is(err, ErrIncerta) || e != (Evidencia{}) {
					t.Errorf("O consumo composto deve recusar capacidade antes do preparo: %+v, %v", e, err)
				}
			}
			for _, acao := range []Acao{BackupBanco, Restaurar} {
				e, err := m.ExecutarPreparado(t.Context(), cfg.Alvo, func(ctx context.Context) (OperacaoPreparada, error) {
					preparos++
					return preparar(acao)(ctx)
				})
				if !errors.Is(err, ErrJournal) || errors.Is(err, ErrIncerta) || e != (Evidencia{}) {
					t.Errorf("%s deve recusar capacidade antes do preparo: %+v, %v", acao, e, err)
				}
			}
			if preparos != 0 {
				t.Errorf("Journal cheio não deve iniciar preparos: %d", preparos)
			}
			if r, err := InspecionarRetrato(cfg.RaizJournal, cfg.Alvo, cfg.AncoraQualificacaoSHA256); err != nil || r != (Retrato{Encerradas: 10000}) {
				t.Errorf("Os escritores não devem modificar nem inutilizar o journal no teto: %+v, %v", r, err)
			}
		})
	}
}
