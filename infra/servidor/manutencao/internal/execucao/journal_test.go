// Verifica a ordem durável da tentativa, o bloqueio e a retomada somente por evidência.
package execucao_test

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	motor "github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

func TestRetomadaConfereEvidenciaDaTentativaSemReaplicar(t *testing.T) {
	cfg, _ := fixture(t)
	ctx := t.Context()
	m := abrir(t, cfg)
	var tentativa motor.Tentativa
	var intencao []byte
	var caminho string
	aplicacoes := 0
	efeito := func(_ context.Context, v motor.Tentativa) error {
		aplicacoes++
		tentativa = v
		caminho = filepath.Join(cfg.RaizJournal, v.Operacao, "intencao.json")
		var err error
		intencao, err = os.ReadFile(caminho)
		if err != nil || v.Alvo != alvo || v.Pedido != pedido || v.Operacao == "" || fmt.Sprintf("%x", sha256.Sum256(intencao)) != v.IntencaoSHA256 {
			t.Fatalf("intenção não publicada antes do efeito: %+v, %v", v, err)
		}
		return errors.New("resposta do efeito perdida")
	}
	naoObservar := func(context.Context, motor.Tentativa) (motor.Evidencia, error) {
		t.Fatal("observou após efeito com falha")
		return motor.Evidencia{}, nil
	}
	if _, err := m.Executar(ctx, pedido, efeito, naoObservar); !errors.Is(err, motor.ErrIncerta) {
		t.Fatalf("efeito incerto tratado como concluído: %v", err)
	}
	m = abrir(t, cfg)
	for _, acao := range []motor.Acao{motor.BackupBanco, motor.Restaurar, motor.Reter, motor.Atualizar} {
		if _, err := m.Executar(ctx, motor.Pedido{Acao: acao, PlanoSHA256: pedido.PlanoSHA256}, efeito, naoObservar); !errors.Is(err, motor.ErrIncerta) {
			t.Fatalf("ação %s não foi bloqueada: %v", acao, err)
		}
	}
	for nome, invalida := range map[string]motor.Evidencia{
		"faltante":       {},
		"outra intenção": {IntencaoSHA256: strings.Repeat("d", 64), Desfecho: motor.Aplicado, ProvaSHA256: strings.Repeat("c", 64)},
		"inconclusiva":   {IntencaoSHA256: tentativa.IntencaoSHA256, Desfecho: "incerto", ProvaSHA256: strings.Repeat("c", 64)},
		"sem prova":      {IntencaoSHA256: tentativa.IntencaoSHA256, Desfecho: motor.SemEfeito},
	} {
		t.Run(nome, func(t *testing.T) {
			if _, err := m.Retomar(t.Context(), func(_ context.Context, v motor.Tentativa) (motor.Evidencia, error) {
				if v != tentativa {
					t.Fatalf("outra tentativa apresentada: %+v", v)
				}
				return invalida, nil
			}); !errors.Is(err, motor.ErrIncerta) {
				t.Fatalf("evidência não conclusiva aceita: %v", err)
			}
		})
	}
	conclusao := motor.Evidencia{IntencaoSHA256: tentativa.IntencaoSHA256, Desfecho: motor.SemEfeito, ProvaSHA256: strings.Repeat("e", 64)}
	if resultado, err := m.Retomar(ctx, func(_ context.Context, v motor.Tentativa) (motor.Evidencia, error) {
		if v != tentativa {
			t.Fatalf("outra tentativa apresentada: %+v", v)
		}
		return conclusao, nil
	}); err != nil || resultado != conclusao {
		t.Fatalf("desfecho comprovado não registrado: %+v, %v", resultado, err)
	}
	depois, err := os.ReadFile(caminho)
	if err != nil || string(depois) != string(intencao) || aplicacoes != 1 {
		t.Fatalf("intenção modificada ou efeito repetido: partidas=%d, %v", aplicacoes, err)
	}
	m = abrir(t, cfg)
	if _, err := m.Retomar(ctx, naoObservar); !errors.Is(err, motor.ErrSemPendencia) {
		t.Fatalf("desfecho não persistiu: %v", err)
	}
	if resultado, err := m.Executar(ctx, pedido, semEfeitos, observar); err != nil || resultado.Desfecho != motor.Aplicado {
		t.Fatalf("nova operação não liberada: %+v, %v", resultado, err)
	}
}

func TestRetornoSemErroNaoSubstituiEvidencia(t *testing.T) {
	cfg, _ := fixture(t)
	m := abrir(t, cfg)
	var observada motor.Tentativa
	if _, err := m.Executar(t.Context(), pedido, semEfeitos, func(_ context.Context, v motor.Tentativa) (motor.Evidencia, error) {
		observada = v
		return motor.Evidencia{}, nil
	}); !errors.Is(err, motor.ErrIncerta) || observada.Operacao == "" {
		t.Fatalf("falta de prova não preservou a tentativa: %+v, %v", observada, err)
	}
	if _, err := os.Lstat(filepath.Join(cfg.RaizJournal, observada.Operacao, "desfecho.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("desfecho escrito sem evidência: %v", err)
	}
}
