// Encadeia a nova cópia recuperada, a referência independente e o consumo aditivo.
package ciclomanutencao

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"slices"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/agenda"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/atualizacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional/recuperacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/runtimecompose"
)

// PedidoComposto vem do provisionador. A atualização não traz prova nem
// transição pronta. Backup, manifesto e os quatro pins do plano são derivados
// nesta rodada. Os demais campos são expectativas independentes da referência.
type PedidoComposto struct {
	Preparo     PedidoPreparoComposto
	Atualizacao atualizacao.Pedido
	Plano       migracaooperacional.Plano
	Ensaio      migracaooperacional.Ensaio
	Compose     runtimecompose.Configuracao
	Sequencia   uint64
	Geracao     geracoes.Manifesto
}

// EmitirComposto transporta apenas o plano pinado para a referência irmã. O
// adaptador confiável deve recolhê-la antes de retornar e fixar o SHA-256 dos
// bytes do manifesto no canal privado antes da entrega ao consumidor.
// Não recebe monitor, journal, credenciais, testemunho nem backup adotados.
type EmitirComposto func(context.Context, migracaooperacional.Plano) (runtimecompose.Emissao, string, error)

type ResultadoComposto struct {
	Preparo      ResultadoPreparoComposto
	Atualizacao  implantacao.Resultado
	ReciboSHA256 string
}

// ExecutarComposto é uma entrada interna, não selecionável pela CLI normal.
// Mantém a seleção durante toda a rodada; cada aquisição operacional usa o
// mesmo inode. Não tenta reaplicar, conciliar ou cair na troca exclusiva.
func ExecutarComposto(ctx context.Context, s *geracoes.Supervisor, p PedidoComposto, a AutoridadeElegivel, emitir EmitirComposto) (ResultadoComposto, error) {
	var r ResultadoComposto
	if ctx == nil || ctx.Err() != nil || s == nil || a.Conferir == nil || a.ObservarRecuperacao == nil || emitir == nil || !p.confereEntrada() {
		return r, rotina.ErrAutoridade
	}
	err := s.SobAtivaDiagnosticada(ctx, func(ctx context.Context, m geracoes.Manifesto) error {
		r.Preparo.Geracao = m
		if m != p.Geracao {
			return rotina.ErrAutoridade
		}
		c := novoPreparoComposto(p.Preparo, a, m)
		defer func() { c.pins.fechar() }()
		if d := agenda.Decidir(p.Preparo.Recuperacao.Origem.Janela, time.Now(), c.historico); d != agenda.Executar {
			r.Preparo.Decisao = d
			return nil
		}
		// O consumidor precisa satisfazer sua própria guarda antes de criar cópia.
		p.Ensaio.Backup.Diretorio = p.Preparo.Recuperacao.Origem.DiretorioCopia
		ambiente := p.Ensaio.AmbienteCompostoSHA256()
		if ambiente == "" || migrador.ConferirDestinoAditivo(p.Ensaio.Destino, p.Preparo.Origem) != nil {
			return rotina.ErrAutoridade
		}
		f, err := c.preparar(ctx, &r.Preparo)
		if err != nil || r.Preparo.Material == nil {
			return err
		}
		return c.emitirEConsumir(ctx, p, f, ambiente, emitir, &r)
	})
	return r, err
}

func (p PedidoComposto) confereEntrada() bool {
	at, m, e := p.Atualizacao, p.Plano, p.Ensaio
	t, q, v := at.Troca, at.Troca.Qualificacao, p.Preparo.Plano.Dados()
	if !p.Preparo.origemValida() || t.AlvoOperacional != p.Preparo.Recuperacao.Origem.Alvo || t.Identidade.Banco != p.Preparo.BancoSHA256 ||
		at.Transicao != nil || p.Geracao.Versao == 0 || p.Sequencia == 0 || p.Compose.Executor == nil || len(p.Compose.Prova) != 0 || len(p.Compose.Assinatura) != 0 ||
		p.Compose.ObservadorAditivo == nil ||
		len(q.Pacote.Manifesto) != 0 || len(q.Pacote.Assinatura) != 0 || len(q.Politica.ChavePublica) != ed25519.PublicKeySize ||
		len(p.Compose.Chave) != ed25519.PublicKeySize || bytes.Equal(p.Compose.Chave, q.Politica.ChavePublica) ||
		e.Custodia.Solicitar == nil || e.Backup.Diretorio != "" || e.Backup.Destinatario != "" || e.Backup.TestemunhoSHA256 != "" ||
		len(e.Backup.Testemunho) != 0 || e.Backup.Age || e.Custodia.Manifesto.Base != "" || e.Custodia.Manifesto.Destino != "" || len(e.Custodia.Manifesto.Membros) != 0 ||
		m.Aprovacao.Identidade != p.Preparo.Origem || m.Aprovacao.BackupSHA256 != "" || m.AmbienteSHA256 != "" || m.CustodiaSHA256 != "" || m.TestemunhoSHA256 != "" ||
		t.Evidencia.Vinculo != v || t.MigracoesBase.Revisao != v.Base || t.MigracoesAlvo.Revisao != v.Alvo {
		return false
	}
	if m.Vinculo.AlvoOperacional != t.AlvoOperacional || m.Vinculo.Base != v.Base || m.Vinculo.Alvo != v.Alvo ||
		m.Vinculo.PlanoSHA256 != "" || m.Vinculo.BackupSHA256 != "" {
		return false
	}
	plano, err := implantacao.Preparar(at.Modelos)
	return err == nil && plano.Dados() == v && lote.Classificar(t.MigracoesBase, t.MigracoesAlvo, at.HistoricoBanco).Classe == lote.RequerEnsaio
}

func (c *cicloCopia) emitirEConsumir(ctx context.Context, p PedidoComposto, f conclusaoCopia, ambiente string, emitir EmitirComposto, r *ResultadoComposto) error {
	origem := p.Preparo.Recuperacao.Origem
	material := r.Preparo.Material
	at := p.Atualizacao
	at.Troca.Plano = p.Preparo.Plano
	plano, ensaio := p.Plano, p.Ensaio
	ensaio.Backup = recuperacao.Insumos{Diretorio: origem.DiretorioCopia, Destinatario: origem.DestinatarioGPG,
		Testemunho: slices.Clone(material.Testemunho), TestemunhoSHA256: material.Backup.TestemunhoSHA256}
	ensaio.Custodia.Manifesto = material.Manifesto
	ensaio.Custodia.Manifesto.Membros = slices.Clone(material.Manifesto.Membros)
	plano.Aprovacao.BackupSHA256, plano.TestemunhoSHA256 = material.Backup.DumpSHA256, material.Backup.TestemunhoSHA256
	plano.AmbienteSHA256 = ambiente
	backup := f.backup.RegistroDropbox()
	conferirRegistros := func(ctx context.Context) error {
		if err := c.conferir(ctx); err != nil {
			return err
		}
		if err := rotina.ConferirRegistrosDropbox(ctx, p.Preparo.Recuperacao, p.Preparo.Modo, material.CatalogoSHA256, backup, f.restauracao); err != nil {
			return err
		}
		return c.conferir(ctx)
	}
	var prova runtimecompose.Emissao
	var pin string
	err := c.sobOperacao(ctx, func() error {
		if err := conferirRegistros(ctx); err != nil {
			return err
		}
		if d := agenda.Decidir(origem.Janela, time.Now(), c.historico); d != agenda.Executar {
			r.Preparo.Decisao = d
			return nil
		}
		plano.CustodiaSHA256 = ensaio.Custodia.SHA256()
		if plano.CustodiaSHA256 == "" || ensaio.AmbienteCompostoSHA256() != ambiente {
			return recuperacao.ErrBackup
		}
		// Esta checagem é pura: o digest da configuração só existirá após o ensaio.
		if _, err := implantacao.CalcularExpectativaAditiva(at.Troca, at.HistoricoBanco, plano, material.Backup.TestemunhoSHA256); err != nil {
			return err
		}
		c.vinculo.PlanoComposto = plano.VinculoQualificacao()
		if err := c.conferir(ctx); err != nil {
			return err
		}
		pedidoEmissao := plano
		pedidoEmissao.Aprovacao.Anteriores = slices.Clone(plano.Aprovacao.Anteriores)
		pedidoEmissao.Aprovacao.Novas = slices.Clone(plano.Aprovacao.Novas)
		var err error
		prova, pin, err = emitir(ctx, pedidoEmissao)
		if err != nil {
			return err
		}
		if !digestElegivel.MatchString(pin) || ensaio.Custodia.SHA256() != plano.CustodiaSHA256 || ensaio.AmbienteCompostoSHA256() != ambiente {
			return execucao.ErrQualificacao
		}
		return conferirRegistros(ctx)
	})
	if err != nil || pin == "" {
		return err
	}
	r.ReciboSHA256 = pin
	c.vinculo.Etapa, c.vinculo.ReciboQualificacaoSHA256 = VerificarAtualizacao, pin
	at.Transicao = &implantacao.Transicao{Plano: plano, Ensaio: ensaio}
	at.Troca.Qualificacao.Pacote = prova.Recibo
	p.Compose.Prova, p.Compose.Assinatura = prova.Prova, prova.Assinatura
	p.Compose.Executor = executorConferido{Executor: p.Compose.Executor, conferir: c.conferir}
	primeiro := true
	r.Atualizacao = atualizacao.ExecutarAditiva(ctx, at, atualizacao.Adocao{Janela: origem.Janela, HistoricoAgenda: c.historico, Motor: execucao.Configuracao{
		Alvo: origem.Alvo, RaizTrava: origem.RaizTrava, RaizJournal: origem.RaizJournal, AncoraQualificacaoSHA256: origem.AncoraQualificacaoSHA256,
		ConferirLegado: func(ctx context.Context) (string, error) {
			if primeiro {
				primeiro = false
				return origem.Alvo, conferirRegistros(ctx)
			}
			return origem.Alvo, c.conferir(ctx)
		},
	}}, p.Compose, p.Sequencia, pin)
	return nil
}
