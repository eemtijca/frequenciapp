// Reúne qualificação, recuperação e DDL no mesmo journal do ensaio Go.
package migracaooperacional

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional/recuperacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

// Plano vem do supervisor, que confere os objetos Git, a imagem e os modelos
// resolvidos independentemente do manifesto. Não contém chaves nem caminhos.
type Plano struct {
	Vinculo          autoridade.Vinculo // PlanoSHA256 e BackupSHA256 devem estar vazios aqui.
	Aprovacao        migrador.Aprovacao
	TestemunhoSHA256 string
	AmbienteSHA256   string
	CustodiaSHA256   string `json:",omitempty"`
}

func hashJSON(v any) string {
	b, _ := json.Marshal(v)
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}

// VinculoQualificacao fixa a aprovação inteira, inclusive a origem, o digest
// cifrado e o pin do testemunho de recuperação, no plano assinado.
func (p Plano) VinculoQualificacao() autoridade.Vinculo {
	v := p.Vinculo
	v.PlanoSHA256 = hashJSON(p)
	v.BackupSHA256 = p.Aprovacao.BackupSHA256
	return v
}

// Ensaio recebe somente caminhos de um lançamento descartável custodiado pelo
// supervisor. A raiz privada de autorização é dedicada a este ensaio.
type Ensaio struct {
	Destino                     migrador.Destino
	RaizAutorizacao, RedeDoHost string
	Backup                      recuperacao.Insumos
	Custodia                    CustodiaComposta
}

func pedido(p Plano, arquivos []migrador.Arquivo) migrador.Pedido {
	a := p.Aprovacao
	a.Anteriores, a.Novas = slices.Clone(a.Anteriores), slices.Clone(a.Novas)
	return migrador.Pedido{Base: p.Vinculo.Base, Alvo: p.Vinculo.Alvo, Aprovacao: a, Arquivos: slices.Clone(arquivos)}
}

func lote(ms []migrador.Migracao) []autoridade.Migracao {
	r := make([]autoridade.Migracao, len(ms))
	for i, m := range ms {
		r[i] = autoridade.Migracao(m)
	}
	return r
}

func preparar(ctx context.Context, e Ensaio, p Plano, a migrador.Pedido) (*os.Root, recuperacao.Comprovada, error) {
	var zero recuperacao.Comprovada
	if err := migrador.ValidarTransicao(a); err != nil {
		return nil, zero, err
	}
	if p.Vinculo.PlanoSHA256 != "" || p.Vinculo.BackupSHA256 != "" || p.TestemunhoSHA256 != e.Backup.TestemunhoSHA256 {
		return nil, zero, execucao.ErrQualificacao
	}
	if p.AmbienteSHA256 == "" || e.AmbienteSHA256() != p.AmbienteSHA256 ||
		e.Destino.Banco != a.Aprovacao.Identidade.Banco || e.Destino.Usuario != a.Aprovacao.Identidade.Usuario {
		return nil, zero, migrador.ErrDestino
	}
	b, err := conferirBackup(ctx, p.Vinculo.AlvoOperacional, a, e.Backup)
	if err != nil {
		return nil, zero, err
	}
	if b.Vinculo(p.Vinculo.AlvoOperacional, a.Base).DumpSHA256 != a.Aprovacao.BackupSHA256 {
		return nil, zero, recuperacao.ErrBackup
	}
	raiz, err := os.OpenRoot(e.RaizAutorizacao)
	if err != nil {
		return nil, zero, migrador.ErrAutorizacao
	}
	return raiz, b, nil
}

type preparoCustodiado struct {
	raiz   *os.Root
	backup *recuperacao.Custodia
}

func prepararCustodia(ctx context.Context, e Ensaio, p Plano, a migrador.Pedido) (preparoCustodiado, recuperacao.Comprovada, error) {
	raiz, b, err := preparar(ctx, e, p, a)
	if err != nil {
		return preparoCustodiado{}, b, err
	}
	c, err := recuperacao.Custodiar(e.Backup, b.Vinculo(p.Vinculo.AlvoOperacional, a.Base))
	if err != nil {
		raiz.Close()
		return preparoCustodiado{}, recuperacao.Comprovada{}, err
	}
	return preparoCustodiado{raiz, c}, b, nil
}

func (p *preparoCustodiado) fechar() {
	if p.raiz != nil {
		p.backup.Fechar()
		p.raiz.Close()
	}
}

// Executar é uma entrada interna de ensaio. Não é chamada pelo app, Compose,
// CLI ou scripts legados. Não cria backup, não restaura e não repete a escrita.
func Executar(ctx context.Context, m *execucao.Motor, e Ensaio, p Plano, arquivos []migrador.Arquivo, politica autoridade.Politica, pacote autoridade.Pacote) (execucao.Evidencia, error) {
	a := pedido(p, arquivos)
	p.Aprovacao = a.Aprovacao
	v := p.VinculoQualificacao()
	e.Backup.Testemunho = slices.Clone(e.Backup.Testemunho)
	var escrita preparoCustodiado
	defer escrita.fechar()
	return m.ExecutarMigracaoQualificada(ctx, v.AlvoOperacional, politica, pacote, func(ctx context.Context) (op execucao.OperacaoPreparada, esperado execucao.ExpectativaQualificacao, b recuperacao.Comprovada, err error) {
		escrita, b, err = prepararCustodia(ctx, e, p, a)
		if err != nil {
			return op, esperado, b, err
		}
		op.Pedido = execucao.Pedido{Acao: execucao.Migrar, PlanoSHA256: v.PlanoSHA256}
		op.Aplicar = func(ctx context.Context, t execucao.Tentativa) error {
			return aplicar(ctx, m, escrita, e, p.AmbienteSHA256, a, t)
		}
		op.Observar = observador(escrita.raiz, e, p.AmbienteSHA256, a, true)
		esperado = execucao.ExpectativaQualificacao{Vinculo: v, Lote: autoridade.Lote{Anteriores: lote(a.Aprovacao.Anteriores), Novas: lote(a.Aprovacao.Novas)}}
		return op, esperado, b, nil
	})
}

// Retomar nunca publica ou remove autorização. Uma autorização residual ou
// estado ambíguo conserva a pendência para investigação administrativa.
func Retomar(ctx context.Context, m *execucao.Motor, e Ensaio, p Plano, arquivos []migrador.Arquivo) (execucao.Evidencia, error) {
	a := pedido(p, arquivos)
	p.Aprovacao = a.Aprovacao
	v := p.VinculoQualificacao()
	e.Backup.Testemunho = slices.Clone(e.Backup.Testemunho)
	var raiz *os.Root
	defer func() {
		if raiz != nil {
			raiz.Close()
		}
	}()
	return m.RetomarMigracao(ctx, v.AlvoOperacional, a.Base, v.PlanoSHA256, func(ctx context.Context) (b recuperacao.Comprovada, obs execucao.Observar, err error) {
		raiz, b, err = preparar(ctx, e, p, a)
		if err == nil {
			obs = observador(raiz, e, p.AmbienteSHA256, a, false)
		}
		return b, obs, err
	})
}

type conferirCopia func(context.Context, execucao.Tentativa) error

// conferirAntesDoCommit ordena a guarda final do lote: autoridade, custódia,
// releitura integral do backup e, por fim, autoridade outra vez. A última
// consulta ocorre sob a mesma trava operacional e cobre a revogação durante a
// releitura, imediatamente antes do COMMIT.
func conferirAntesDoCommit(ctx context.Context, t execucao.Tentativa,
	conferirAutoridade func(context.Context, execucao.Tentativa) error,
	conferirCustodia func() error,
	relerBackup func(context.Context, execucao.Tentativa) error) error {
	if err := conferirAutoridade(ctx, t); err != nil {
		return err
	}
	if err := conferirCustodia(); err != nil {
		return err
	}
	if err := relerBackup(ctx, t); err != nil {
		return err
	}
	if err := conferirCustodia(); err != nil {
		return err
	}
	return conferirAutoridade(ctx, t)
}

type viaMigracao uint8

const (
	viaHistorica viaMigracao = iota
	viaAditiva
)

func (via viaMigracao) observar(ctx context.Context, d migrador.Destino, a migrador.Pedido) (migrador.Estado, error) {
	if via == viaAditiva {
		return migrador.ObservarAditiva(ctx, d, a)
	}
	return migrador.ObservarTransicao(ctx, d, a)
}

func (via viaMigracao) executar(ctx context.Context, d migrador.Destino, a migrador.Pedido, conferir func(context.Context) error) (migrador.Resultado, error) {
	if via == viaAditiva {
		return migrador.ExecutarAditivaVinculada(ctx, d, a, conferir)
	}
	return migrador.ExecutarVinculado(ctx, d, a, conferir)
}

func aplicar(ctx context.Context, m *execucao.Motor, escrita preparoCustodiado, e Ensaio, ambiente string, a migrador.Pedido, t execucao.Tentativa) error {
	conferir := func(ctx context.Context, t execucao.Tentativa) error {
		return conferirAntesDoCommit(ctx, t, m.ConferirAutoridade, escrita.backup.Conferir,
			func(ctx context.Context, t execucao.Tentativa) error {
				b, err := conferirBackup(ctx, t.Alvo, a, e.Backup)
				if err != nil || b.Vinculo(t.Alvo, a.Base) != t.Backup {
					return recuperacao.ErrBackup
				}
				return nil
			})
	}
	return aplicarLote(ctx, escrita.raiz, e.RaizAutorizacao, e.Destino, a, t, func() bool {
		return e.AmbienteSHA256() == ambiente
	}, conferir, viaHistorica)
}

func aplicarLote(ctx context.Context, raiz *os.Root, caminhoAutorizacao string, destino migrador.Destino, a migrador.Pedido, t execucao.Tentativa,
	ambienteValido func() bool, conferir conferirCopia, via viaMigracao) (err error) {
	if ctx.Err() != nil || !ambienteValido() || !mesmaRaiz(raiz, caminhoAutorizacao) {
		return migrador.ErrDestino
	}
	// A sessão de conferência não envia SQL mutante. Só uma base exata e
	// quiescente pode receber uma autorização nova.
	estado, err := via.observar(ctx, destino, a)
	if err != nil || estado != migrador.SemCommit {
		return errors.Join(migrador.ErrAutorizacao, err)
	}
	if err := conferir(ctx, t); err != nil {
		return err
	}
	if ctx.Err() != nil || !ambienteValido() || !mesmaRaiz(raiz, caminhoAutorizacao) {
		return migrador.ErrDestino
	}
	if err := raiz.Mkdir(t.Operacao, 0700); err != nil {
		return migrador.ErrAutorizacao
	}
	pasta, err := raiz.OpenRoot(t.Operacao)
	if err != nil {
		return migrador.ErrAutorizacao
	}
	defer pasta.Close()
	a.Autorizacao, a.IntencaoSHA256 = pasta, t.IntencaoSHA256
	if err := conferir(ctx, t); err != nil {
		return err
	}
	f, err := pasta.OpenFile("autorizar", os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return migrador.ErrAutorizacao
	}
	// Mesmo cancelado, o filho é recolhido pelo migrador antes da revogação.
	defer func() {
		if pasta.Remove("autorizar") != nil || sincronizar(pasta) != nil {
			err = errors.Join(err, migrador.ErrAutorizacao)
		}
	}()
	_, errMarcador := f.WriteString(a.Marcador())
	if errors.Join(errMarcador, f.Close()) != nil || ctx.Err() != nil {
		return migrador.ErrAutorizacao
	}
	if err := conferir(ctx, t); err != nil {
		return err
	}
	r, err := via.executar(ctx, destino, a, func(ctx context.Context) error {
		if !ambienteValido() || !mesmaRaiz(raiz, caminhoAutorizacao) ||
			!mesmaRaiz(pasta, filepath.Join(caminhoAutorizacao, t.Operacao)) {
			return migrador.ErrDestino
		}
		return conferir(ctx, t)
	})
	if err != nil || r.Estado != migrador.Aplicado || r.Aplicadas != len(a.Aprovacao.Novas) {
		return errors.Join(migrador.ErrHistorico, err)
	}
	return conferir(ctx, t)
}

func sincronizar(r *os.Root) error {
	f, err := r.Open(".")
	if err != nil {
		return err
	}
	return errors.Join(f.Sync(), f.Close())
}

func observador(raiz *os.Root, e Ensaio, ambiente string, a migrador.Pedido, aplicado bool) execucao.Observar {
	return observarLote(raiz, e, a, aplicado, func() bool { return e.AmbienteSHA256() == ambiente },
		func(ctx context.Context, t execucao.Tentativa) error {
			b, err := conferirBackup(ctx, t.Alvo, a, e.Backup)
			if err != nil || b.Vinculo(t.Alvo, a.Base) != t.Backup {
				return recuperacao.ErrBackup
			}
			return nil
		}, viaHistorica)
}

func observarLote(raiz *os.Root, e Ensaio, a migrador.Pedido, aplicado bool, ambienteValido func() bool, conferir conferirCopia, via viaMigracao) execucao.Observar {
	return func(ctx context.Context, t execucao.Tentativa) (execucao.Evidencia, error) {
		var zero execucao.Evidencia
		if !ambienteValido() || !mesmaRaiz(raiz, e.RaizAutorizacao) {
			return zero, migrador.ErrDestino
		}
		if _, err := raiz.Lstat(t.Operacao + "/autorizar"); !errors.Is(err, os.ErrNotExist) {
			return zero, migrador.ErrAutorizacao
		}
		if err := conferir(ctx, t); err != nil {
			return zero, err
		}
		estado, err := via.observar(ctx, e.Destino, a)
		if err != nil {
			return zero, err
		}
		if !ambienteValido() || !mesmaRaiz(raiz, e.RaizAutorizacao) {
			return zero, migrador.ErrDestino
		}
		var d execucao.Desfecho
		switch {
		case estado == migrador.JaAplicado:
			d = execucao.Aplicado
		case estado == migrador.SemCommit && !aplicado:
			d = execucao.SemEfeito
		default:
			return zero, execucao.ErrIncerta
		}
		prova := hashJSON(struct {
			Intencao   string
			Desfecho   execucao.Desfecho
			Identidade migrador.Identidade
		}{t.IntencaoSHA256, d, a.Aprovacao.Identidade})
		return execucao.Evidencia{IntencaoSHA256: t.IntencaoSHA256, Desfecho: d, ProvaSHA256: prova}, nil
	}
}

func conferirBackup(ctx context.Context, alvo string, p migrador.Pedido, i recuperacao.Insumos) (recuperacao.Comprovada, error) {
	return conferirManifesto(ctx, alvo, p, i, "", nil)
}

func conferirManifesto(ctx context.Context, alvo string, p migrador.Pedido, i recuperacao.Insumos, destino string, esperado *espelho.Manifesto) (recuperacao.Comprovada, error) {
	motor := copia.Motor{}
	if i.Age {
		motor.Age = &copia.ConfiguracaoAge{}
	}
	origem := p.Aprovacao.Identidade
	// Conferir não abre o banco. Socket e porta só satisfazem seu tipo de entrada;
	// cluster, banco e schema são as expectativas independentes do recibo.
	banco := copia.Banco{Cluster: origem.Cluster, Nome: origem.Banco, Usuario: origem.Usuario, Socket: "/sem-conexao", Porta: 1}
	return recuperacao.Conferir(ctx, alvo, p.Base, origem, i, func(c recuperacao.Conjunto) (string, error) {
		m, digest, err := motor.ConferirManifestoComDigestDoDump(banco, origem.Schema, i.Diretorio, copia.Conjunto(c), i.Destinatario, destino)
		if err == nil && esperado != nil && hashJSON(m) != hashJSON(*esperado) {
			return "", recuperacao.ErrBackup
		}
		return digest, err
	})
}
