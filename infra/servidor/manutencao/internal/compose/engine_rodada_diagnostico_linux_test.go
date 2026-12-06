//go:build integration

// Exercita o diagnóstico pós-admissão da rodada sem Engine nem banco.
package compose

import (
	"context"
	"errors"
	"fmt"
	"testing"
)

func TestDiagnosticoRodadaPrimeiroPai(t *testing.T) {
	const bruto = "canário privado de erro, saída e digests"
	const pass = "\n--- PASS: TestAtorRodadaPrimeiroPaiFilho (0.01s)\n"
	errBruto := errors.New(bruto)
	for _, c := range []struct {
		nome, etapa, chamadas                                         string
		ator, broker, confirmar, limpar                               error
		cancelado, semManifesto, semPass, semIntencao, semFinalizador bool
	}{
		{nome: "sucesso", chamadas: "confirmar limpar "},
		{nome: "espera do ator", ator: errBruto, etapa: "ator"},
		{nome: "recusa do broker", broker: errBruto, etapa: "broker"},
		{nome: "cancelamento não apaga sinais", ator: errBruto, broker: errBruto, cancelado: true, semManifesto: true, semPass: true, etapa: "contexto"},
		{nome: "emissão ausente", semManifesto: true, etapa: "ator"},
		{nome: "marcador ausente", semPass: true, etapa: "ator"},
		{nome: "intenção inválida", semIntencao: true, etapa: "intencao"},
		{nome: "finalizador ausente", semFinalizador: true, etapa: "finalizador"},
		{nome: "prova não confirmada", confirmar: errBruto, etapa: "confirmacao", chamadas: "confirmar "},
		{nome: "terminal não confirmado", confirmar: errTerminalPrimeiroPaiQA, etapa: "terminal", chamadas: "confirmar "},
		{nome: "descarte recusado", limpar: errBruto, etapa: "descarte", chamadas: "confirmar limpar "},
	} {
		t.Run(c.nome, func(t *testing.T) {
			ctx, cancelar := context.WithCancel(t.Context())
			defer cancelar()
			if c.cancelado {
				cancelar()
			}
			intencao, manifesto, saida := id("a"), bruto, bruto+pass
			if c.semIntencao {
				intencao = bruto
			}
			if c.semManifesto {
				manifesto = ""
			}
			if c.semPass {
				saida = bruto
			}
			var chamadas string
			final := finalizarAdocaoPrimeiroPaiQA{
				conferir: func(context.Context, string) error { chamadas += "confirmar "; return c.confirmar },
				limpar:   func(context.Context) error { chamadas += "limpar "; return c.limpar },
			}
			if c.semFinalizador {
				final.limpar = nil
			}
			err := concluirRodadaPrimeiroPaiQA(ctx, final, intencao, manifesto, []byte(saida), c.ator, c.broker)
			if chamadas != c.chamadas {
				t.Fatalf("ordem do recolhimento = %q, esperava %q", chamadas, c.chamadas)
			}
			if c.etapa == "" {
				if err != nil {
					t.Fatal("a rodada confirmada foi recusada")
				}
				return
			}
			esperado := fmt.Sprintf("rodada recusada ou efeito incerto; sem reaplicação ou limpeza alternativa: espera_ator_ok=%t broker_ok=%t manifesto_presente=%t marcador_pass=%t etapa=%s",
				c.ator == nil, c.broker == nil, !c.semManifesto, !c.semPass, c.etapa)
			if !errors.Is(err, errAtorPrimeiroPaiQA) || err.Error() != esperado {
				t.Errorf("diagnóstico sanitizado não distingue a etapa %s", c.etapa)
			}
		})
	}
}
