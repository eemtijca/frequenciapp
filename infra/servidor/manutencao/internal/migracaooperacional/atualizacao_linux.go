// Encadeia o commit PostgreSQL e a partida do app na mesma tentativa Go.
package migracaooperacional

import (
	"context"
	"slices"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional/recuperacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

// VinculoAtualizacao distingue o plano composto do recibo da migração isolada.
// A troca vincula a base, a projeção e a prova administrativa do app.
func (p Plano) VinculoAtualizacao(trocaSHA256 string) autoridade.Vinculo {
	v := p.VinculoQualificacao()
	v.PlanoSHA256 = hashJSON(struct {
		Acao            execucao.Acao
		Migracao, Troca string
	}{execucao.AtualizarComMigracao, v.PlanoSHA256, trocaSHA256})
	return v
}

// TrocaPreparada é fornecida pela implantação administrativa sob a trava.
// Aplicar revalida o estado intermediário e usa a guarda recebida para enviar
// a partida selada, sem separar a conferência de autoridade da partida;
// Observar devolve o hash do retrato final verificado, nunca uma confirmação
// baseada apenas no retorno do cliente Compose. Ambas são síncronas.
type TrocaPreparada struct {
	VinculoSHA256 string
	Conferir      func(context.Context) error
	Aplicar       func(context.Context, execucao.AutorizarEAplicar) error
	Observar      func(context.Context) (string, error)
}

// Atualizar é uma entrada interna de ensaio. O único aplicador admite a partida
// depois de uma leitura independente do commit e da revogação da autorização.
// Nenhuma falha posterior ao registro permite reaplicar ou reverter etapas.
func Atualizar(ctx context.Context, m *execucao.Motor, e Ensaio, p Plano, arquivos []migrador.Arquivo, politica autoridade.Politica, pacote autoridade.Pacote,
	prepararTroca func(context.Context) (TrocaPreparada, error)) (execucao.Evidencia, error) {
	return atualizar(ctx, m, e, p, pedido(p, arquivos), politica, pacote, prepararTroca, viaHistorica)
}

// AtualizarAditiva exige o primeiro pai, blobs e histórico de fontes protegidas
// e a mesma autoridade, recuperação e custódia do motor composto histórico.
// Não recebe SQL já separado nem aceita fallback entre políticas.
func AtualizarAditiva(ctx context.Context, m *execucao.Motor, e Ensaio, p Plano, i PrimeiroPaiAditivo, politica autoridade.Politica, pacote autoridade.Pacote,
	prepararTroca func(context.Context) (TrocaPreparada, error)) (execucao.Evidencia, error) {
	a := pedido(p, nil)
	if a.Base != a.Aprovacao.Base || a.Alvo != a.Aprovacao.Alvo {
		return execucao.Evidencia{}, migrador.ErrLote
	}
	arquivos, err := ConferirLoteAditivo(i, a.Aprovacao)
	if err != nil {
		return execucao.Evidencia{}, err
	}
	a.Arquivos = arquivos
	return atualizar(ctx, m, e, p, a, politica, pacote, prepararTroca, viaAditiva)
}

func atualizar(ctx context.Context, m *execucao.Motor, e Ensaio, p Plano, a migrador.Pedido, politica autoridade.Politica, pacote autoridade.Pacote,
	prepararTroca func(context.Context) (TrocaPreparada, error), via viaMigracao) (execucao.Evidencia, error) {
	if prepararTroca == nil || e.Custodia.Solicitar == nil {
		return execucao.Evidencia{}, execucao.ErrConfiguracao
	}
	p.Aprovacao = a.Aprovacao
	e = insumosCompostos(e)
	var escrita preparoComposto
	defer escrita.fechar()
	return m.ExecutarAtualizacaoComMigracao(ctx, p.Vinculo.AlvoOperacional, politica, pacote, func(ctx context.Context) (op execucao.OperacaoPreparada, esperado execucao.ExpectativaQualificacao, b recuperacao.Comprovada, err error) {
		escrita, err = prepararComposto(e, p, a, via)
		if err != nil {
			return op, esperado, b, err
		}
		if e.AmbienteSHA256() == "" {
			return op, esperado, b, recuperacao.ErrBackup
		}
		b, err = conferirManifesto(ctx, p.Vinculo.AlvoOperacional, a, e.Backup, e.Custodia.Manifesto.Destino, &e.Custodia.Manifesto)
		if err != nil {
			return op, esperado, b, err
		}
		if via == viaAditiva && b.Vinculo(p.Vinculo.AlvoOperacional, a.Base).DumpSHA256 != a.Aprovacao.BackupSHA256 {
			return op, esperado, b, recuperacao.ErrBackup
		}
		troca, err := prepararTroca(ctx)
		if err != nil {
			return op, esperado, b, err
		}
		if !hashValido(troca.VinculoSHA256) || troca.Conferir == nil || troca.Aplicar == nil || troca.Observar == nil {
			return op, esperado, b, execucao.ErrConfiguracao
		}
		v := p.VinculoAtualizacao(troca.VinculoSHA256)
		op.Pedido = execucao.Pedido{Acao: execucao.AtualizarComMigracao, PlanoSHA256: v.PlanoSHA256}
		ambienteValido := func() bool { return e.AmbienteCompostoSHA256() == p.AmbienteSHA256 }
		op.AplicarComAutoridade = func(ctx context.Context, t execucao.Tentativa, guardas execucao.GuardasCompostas) error {
			conferir := func(ctx context.Context, _ execucao.Tentativa) error { return guardas.ConferirEscrita(ctx) }
			if err := aplicarLote(ctx, escrita.raiz, e.RaizAutorizacao, e.Destino, a, t, ambienteValido, conferir, via); err != nil {
				return err
			}
			if _, err := observarLote(escrita.raiz, e, a, true, ambienteValido, conferir, via)(ctx, t); err != nil {
				return err
			}
			return troca.Aplicar(ctx, guardas.Partir)
		}
		op.ComCustodia = func(ctx context.Context, t execucao.Tentativa, usar func(execucao.Observar, func() error) error) error {
			if err := troca.Conferir(ctx); err != nil {
				return err
			}
			pin := e.Custodia.vinculo(t)
			pin.Manifesto.Membros = slices.Clone(pin.Manifesto.Membros)
			if err := e.Custodia.Solicitar(ctx, pin); err != nil {
				return err
			}
			if err := ctx.Err(); err != nil {
				return err
			}
			return escrita.observar(e, p, a, t, via, func(observarBanco execucao.Observar, conferirPin func() error) error {
				return usar(func(ctx context.Context, t execucao.Tentativa) (execucao.Evidencia, error) {
					app, err := troca.Observar(ctx)
					if err != nil || !hashValido(app) {
						return execucao.Evidencia{}, execucao.ErrIncerta
					}
					banco, err := observarBanco(ctx, t)
					if err != nil {
						return execucao.Evidencia{}, err
					}
					return combinarEvidencia(t, banco, app), nil
				}, conferirPin)
			})
		}
		esperado = execucao.ExpectativaQualificacao{Vinculo: v, Lote: autoridade.Lote{Anteriores: lote(a.Aprovacao.Anteriores), Novas: lote(a.Aprovacao.Novas)}}
		return op, esperado, b, nil
	})
}

func combinarEvidencia(t execucao.Tentativa, banco execucao.Evidencia, app string) execucao.Evidencia {
	banco.ProvaSHA256 = hashJSON(struct{ Intencao, Banco, App string }{t.IntencaoSHA256, banco.ProvaSHA256, app})
	return banco
}

func hashValido(s string) bool {
	if len(s) != 64 {
		return false
	}
	for _, c := range s {
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	return true
}
