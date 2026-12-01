// Coordena a decisão one-shot de atualização com ou sem migração qualificada.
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
	// Transicao é opcional e vem da configuração protegida do supervisor,
	// não do recibo ou de argumentos do operador.
	Transicao *implantacao.Transicao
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
type implantarTransicao func(context.Context, implantacao.Pedido, runtimecompose.Configuracao, *execucao.Motor, implantacao.Transicao) implantacao.Resultado

// Executar avalia um único candidato e seleciona uma única entrada autenticada
// do runtime Compose. DDL só segue pela entrada composta. Nenhum chamador de
// produção é ligado aqui. Os insumos permanecem imutáveis na chamada.
func Executar(ctx context.Context, p Pedido, a Adocao, c runtimecompose.Configuracao) implantacao.Resultado {
	return executar(ctx, p, a, c, time.Now, runtimecompose.Implantar)
}

// ExecutarAditiva admite exclusivamente o DDL de primeiro pai. A prova e o
// digest esperado já foram recebidos de canais protegidos pelo supervisor.
func ExecutarAditiva(ctx context.Context, p Pedido, a Adocao, c runtimecompose.Configuracao, sequencia uint64, reciboSHA256 string) implantacao.Resultado {
	adm := runtimecompose.AdmissaoAditiva{Historico: p.HistoricoBanco, Sequencia: sequencia, ReciboSHA256: reciboSHA256}
	return executarVia(ctx, p, a, c, time.Now, nil, func(ctx context.Context, p implantacao.Pedido, c runtimecompose.Configuracao, m *execucao.Motor, tr implantacao.Transicao) implantacao.Resultado {
		return runtimecompose.ImplantarComMigracaoAditiva(ctx, p, c, m, tr, adm)
	})
}

func executar(ctx context.Context, p Pedido, a Adocao, c runtimecompose.Configuracao, agora func() time.Time, implantar implantarApp) implantacao.Resultado {
	return executarVia(ctx, p, a, c, agora, implantar, runtimecompose.ImplantarComMigracao)
}

func executarVia(ctx context.Context, p Pedido, a Adocao, c runtimecompose.Configuracao, agora func() time.Time, implantar implantarApp, transicao implantarTransicao) implantacao.Resultado {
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
		if p.Transicao == nil {
			return deferir("migracao_sem_troca_integrada")
		}
	case lote.ForaDaPolitica:
		if p.Transicao != nil && d.Motivo == "primeiro_pai_divergente" {
			return deferir(d.Motivo)
		}
		return deferir(string(d.Classe))
	case lote.SemMigracoesNovas:
		if implantar == nil {
			return deferir("transicao_sem_migracoes")
		}
		// O emissor de referência só prova a passagem do primeiro pai.
		if troca.MigracoesAlvo.PrimeiroPai != v.Base {
			return deferir("primeiro_pai_divergente")
		}
		if p.Transicao != nil {
			return deferir("transicao_sem_migracoes")
		}
	default:
		return deferir(string(d.Classe))
	}
	if c.Executor == nil || a.Motor.ConferirLegado == nil || a.Motor.Alvo != troca.AlvoOperacional || a.Motor.AncoraQualificacaoSHA256 == "" {
		return deferir("autoridade_nao_comprovada")
	}
	troca.Plano = plano
	cfg := a.Motor
	guardas := &partidaConferida{
		Executor: c.Executor, decidir: decidir, conferirLegado: cfg.ConferirLegado, alvo: troca.AlvoOperacional,
	}
	cfg.ConferirLegado = guardas.conferir
	motor, err := execucao.Abrir(cfg)
	if err != nil {
		return deferir("motor_indisponivel")
	}
	c.Executor = guardas
	var r implantacao.Resultado
	if p.Transicao != nil {
		r = transicao(ctx, troca, c, motor, *p.Transicao)
	} else {
		r = implantar(ctx, troca, c, motor)
	}
	if guardas.bloqueio != "" {
		// Se já houve intenção, o resultado permanece incerto e bloqueia
		// novas operações. O motivo da agenda não apaga o journal.
		r.Motivo = string(guardas.bloqueio)
	}
	return r
}

func deferir(motivo string) implantacao.Resultado {
	return implantacao.Resultado{Estado: implantacao.Deferido, Motivo: motivo}
}

// A janela limita os efeitos, inclusive o DDL quando houver. Após a partida
// síncrona, o desfecho dispensa a janela, mas não a observação, a autoridade
// nem a custódia exigida pela operação composta.
type partidaConferida struct {
	runtimecompose.Executor
	decidir          func() agenda.Decisao
	conferirLegado   func(context.Context) (string, error)
	alvo             string
	partidaConcluida bool
	bloqueio         agenda.Decisao
}

func (p *partidaConferida) conferir(ctx context.Context) (string, error) {
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	if !p.conferirJanela() {
		return "", execucao.ErrLegado
	}
	alvo, err := p.conferirLegado(ctx)
	if err != nil || alvo != p.alvo {
		return "", execucao.ErrLegado
	}
	if !p.conferirJanela() {
		return "", execucao.ErrLegado
	}
	return alvo, ctx.Err()
}

func (p *partidaConferida) conferirJanela() bool {
	if p.partidaConcluida {
		return true
	}
	if d := p.decidir(); d != agenda.Executar {
		p.bloqueio = d
		return false
	}
	return true
}

func (p *partidaConferida) ExecutarCompose(ctx context.Context, socket observador.SocketEsperado, partida implantacao.Partida) error {
	if p.partidaConcluida {
		return execucao.ErrIncerta
	}
	if _, err := p.conferir(ctx); err != nil {
		return err
	}
	if err := p.Executor.ExecutarCompose(ctx, socket, partida); err != nil {
		return err
	}
	p.partidaConcluida = ctx.Err() == nil
	return nil
}
