// Coordena uma decisão one-shot de troca do app, sem autorizar migração.
package atualizacao

import (
	"context"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/agenda"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/runtimecompose"
)

// Pedido reúne os insumos protegidos de uma transição, nunca extraídos do
// recibo candidato. O plano de Troca é substituído pelo cálculo dos Modelos.
// HistoricoBanco serve apenas para barrar cedo: o motor volta a conferir o
// histórico efetivo e a identidade do banco sob a trava antes de consumir a prova.
type Pedido struct {
	Modelos        implantacao.Configuracao
	Troca          implantacao.Pedido
	HistoricoBanco []lote.Registro
}

// Adocao é do supervisor confiável. HistoricoAgenda é a projeção já conferida
// para o dia corrente, não um contador paralelo nem prova de continuidade.
// ConferirLegado deve confirmar a autoridade vigente, inclusive a exclusão
// de outros escritores e a continuidade do journal, sob a mesma trava.
type Adocao struct {
	Motor           execucao.Configuracao
	Janela          agenda.Politica
	HistoricoAgenda agenda.Historico
}

type implantarApp func(context.Context, implantacao.Pedido, runtimecompose.Configuracao, *execucao.Motor) implantacao.Resultado

// Executar avalia um único candidato e só encaminha a troca exclusiva do app
// ao runtime Compose autenticado. Nenhum chamador de produção é ligado aqui.
// Mudanças com DDL não têm fallback: migração isolada mais troca não constitui
// uma operação atômica de atualização. Os insumos permanecem imutáveis na chamada.
func Executar(ctx context.Context, p Pedido, a Adocao, c runtimecompose.Configuracao) implantacao.Resultado {
	return executar(ctx, p, a, c, time.Now, runtimecompose.Implantar)
}

func executar(ctx context.Context, p Pedido, a Adocao, c runtimecompose.Configuracao, agora func() time.Time, implantar implantarApp) implantacao.Resultado {
	if ctx == nil || ctx.Err() != nil {
		return deferir("entrada_indisponivel")
	}
	decidir := func() agenda.Decisao { return agenda.Decidir(a.Janela, agora(), a.HistoricoAgenda) }
	if d := decidir(); d != agenda.Executar {
		return deferir(string(d))
	}
	plano, err := implantacao.Preparar(p.Modelos)
	if err != nil {
		return deferir("compose_fora_da_troca_exclusiva")
	}
	v := plano.Dados()
	troca := p.Troca
	if troca.MigracoesBase.Revisao != v.Base || troca.MigracoesAlvo.Revisao != v.Alvo {
		return deferir("inventario_fora_do_plano")
	}
	switch d := lote.Classificar(troca.MigracoesBase, troca.MigracoesAlvo, p.HistoricoBanco); d.Classe {
	case lote.RequerEnsaio:
		return deferir("migracao_sem_troca_integrada")
	case lote.SemMigracoesNovas:
		// O emissor de referência só prova a passagem do primeiro pai.
		if troca.MigracoesAlvo.PrimeiroPai != v.Base {
			return deferir("primeiro_pai_divergente")
		}
	default:
		return deferir(string(d.Classe))
	}
	if c.Executor == nil || a.Motor.ConferirLegado == nil || a.Motor.Alvo != troca.AlvoOperacional || a.Motor.AncoraQualificacaoSHA256 == "" {
		return deferir("autoridade_nao_comprovada")
	}
	troca.Plano = plano
	cfg := a.Motor
	var bloqueio agenda.Decisao
	conferir := func(ctx context.Context) (string, error) {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		if d := decidir(); d != agenda.Executar {
			bloqueio = d
			return "", execucao.ErrLegado
		}
		alvo, err := a.Motor.ConferirLegado(ctx)
		if err != nil || alvo != troca.AlvoOperacional {
			return "", execucao.ErrLegado
		}
		if d := decidir(); d != agenda.Executar {
			bloqueio = d
			return "", execucao.ErrLegado
		}
		return alvo, ctx.Err()
	}
	cfg.ConferirLegado = conferir
	motor, err := execucao.Abrir(cfg)
	if err != nil {
		return deferir("motor_indisponivel")
	}
	c.Executor = partidaConferida{c.Executor, conferir}
	r := implantar(ctx, troca, c, motor)
	if bloqueio != "" {
		// Se já houve intenção, o resultado permanece incerto e bloqueia
		// novas operações. O motivo da agenda não apaga o journal.
		r.Motivo = string(bloqueio)
	}
	return r
}

func deferir(motivo string) implantacao.Resultado {
	return implantacao.Resultado{Estado: implantacao.Deferido, Motivo: motivo}
}

// A reconferência ocorre antes de entregar a partida ao executor selado,
// depois da intenção durável. O observador final pode concluir fora da janela.
type partidaConferida struct {
	runtimecompose.Executor
	conferir func(context.Context) (string, error)
}

func (p partidaConferida) ExecutarCompose(ctx context.Context, socket observador.SocketEsperado, partida implantacao.Partida) error {
	if _, err := p.conferir(ctx); err != nil {
		return err
	}
	return p.Executor.ExecutarCompose(ctx, socket, partida)
}
