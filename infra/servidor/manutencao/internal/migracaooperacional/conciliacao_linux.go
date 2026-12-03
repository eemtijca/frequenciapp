// Reconcilia as duas etapas da atualização sem criar autorização nem executar efeitos.
package migracaooperacional

import (
	"context"
	"errors"
	"os"
	"syscall"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional/recuperacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

// ConciliarAtualizacao só observa um commit exato com a troca já confirmada.
// Não publica, revoga ou remove o marcador; um resíduo preserva a pendência.
func ConciliarAtualizacao(ctx context.Context, m *execucao.Motor, e Ensaio, p Plano, arquivos []migrador.Arquivo,
	trocaSHA256 string, fim execucao.EncerramentoComposto, observarApp func(context.Context) (string, error)) (execucao.Evidencia, error) {
	if !hashValido(trocaSHA256) || observarApp == nil {
		return execucao.Evidencia{}, execucao.ErrConfiguracao
	}
	a := pedido(p, arquivos)
	p.Aprovacao = a.Aprovacao
	v := p.VinculoAtualizacao(trocaSHA256)
	e = insumosCompostos(e)
	var c preparoComposto
	defer c.fechar()
	return m.ConciliarAtualizacaoComMigracao(ctx, v.AlvoOperacional, v.PlanoSHA256, fim,
		func(ctx context.Context, t execucao.Tentativa) (recuperacao.Vinculo, execucao.ComCustodia, error) {
			b, err := recuperacao.ConferirTestemunho(ctx, v.AlvoOperacional, a.Base, a.Aprovacao.Identidade, e.Backup)
			if err != nil || b != t.Backup || b.DumpSHA256 != a.Aprovacao.BackupSHA256 {
				return b, nil, recuperacao.ErrBackup
			}
			c, err = prepararComposto(e, p, a, viaHistorica)
			if err != nil {
				return b, nil, err
			}
			return b, func(ctx context.Context, t execucao.Tentativa, usar func(execucao.Observar, func() error) error) error {
				return c.observar(e, p, a, t, viaHistorica, func(observarBanco execucao.Observar, conferirPin func() error) error {
					pasta, err := c.raiz.OpenRoot(t.Operacao)
					if err != nil {
						return migrador.ErrAutorizacao
					}
					defer pasta.Close()
					conferir := func() error {
						if ctx.Err() != nil || e.AmbienteCompostoSHA256() != p.AmbienteSHA256 || !mesmaRaiz(c.raiz, e.RaizAutorizacao) ||
							!autorizacaoAusente(c.raiz, pasta, t.Operacao) {
							return migrador.ErrAutorizacao
						}
						return conferirPin()
					}
					if err := conferir(); err != nil {
						return err
					}
					return usar(func(ctx context.Context, t execucao.Tentativa) (execucao.Evidencia, error) {
						app, err := observarApp(ctx)
						if err != nil || !hashValido(app) {
							return execucao.Evidencia{}, execucao.ErrIncerta
						}
						banco, err := observarBanco(ctx, t)
						if err != nil {
							return execucao.Evidencia{}, err
						}
						return combinarEvidencia(t, banco, app), nil
					}, conferir)
				})
			}, nil
		})
}

func autorizacaoAusente(raiz, pasta *os.Root, operacao string) bool {
	preso, err := pasta.Stat(".")
	if err != nil {
		return false
	}
	i, err := raiz.Lstat(operacao)
	if err != nil || i.Mode() != os.ModeDir|0700 || !os.SameFile(i, preso) {
		return false
	}
	st, ok := i.Sys().(*syscall.Stat_t)
	if !ok || st.Uid != uint32(os.Geteuid()) {
		return false
	}
	_, err = pasta.Lstat("autorizar")
	return errors.Is(err, os.ErrNotExist)
}
