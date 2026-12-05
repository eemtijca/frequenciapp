// Vincula a recuperação Dropbox ao catálogo independente e ao journal comum.
package rotina

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

// CatalogoDropbox descreve exatamente o conjunto confirmado. O chamador guarda
// o catálogo em custódia independente e fixa o digest pelo journal do backup.
type CatalogoDropbox struct {
	Conjunto  copia.Conjunto
	Manifesto espelho.Manifesto
}

// SHA256 projeta a prova de conclusão do backup sobre o catálogo e a autoridade
// estável. Recalcular o digest de um catálogo não o torna confiável.
func (c CatalogoDropbox) SHA256(a Adocao) string {
	return hashJSON(struct {
		Contrato, Alvo, Cluster, Banco, Schema, Destinatario string
		Conta, Aplicativo, PastaID                           string
		Catalogo                                             CatalogoDropbox
	}{"frequenciapp-backup-dropbox-v1", a.Alvo, a.Banco.Cluster, a.Banco.Nome, a.Schema, a.DestinatarioGPG,
		a.Dropbox.Conta, a.Dropbox.Aplicativo, a.Dropbox.PastaID, c})
}

// AdocaoRecuperacao fixa um destino PostgreSQL descartável e custodia o estágio
// cifrado e o chaveiro de recuperação. Não deve vir do catálogo nem do operador.
type AdocaoRecuperacao struct {
	Origem                                Adocao
	Banco                                 copia.Banco
	DiretorioEstagio, ChaveiroRecuperacao string
	Age                                   CifraRecuperacaoAge `json:",omitzero"`
}

// ConferirRecuperacao revalida a autoridade, os recursos protegidos, a
// continuidade do journal, a exclusão de escritores e o alvo físico. Confere
// o pin do catálogo (Dropbox) ou do recibo (local) em fonte independente.
// É somente leitura e executado sob a trava comum.
type ConferirRecuperacao func(context.Context, AdocaoRecuperacao, string) error

// ObservarRecuperacao compara o banco efetivo com uma referência independente
// da restauração e retorna o SHA-256 da observação confirmada.
type ObservarRecuperacao func(context.Context, copia.Banco, string) (string, error)

// baixadorDropbox permite substituir o transporte somente no teste do núcleo
// da recuperação, sem estado global.
type baixadorDropbox interface {
	ConfereAdocao(espelho.AdocaoDropbox) bool
	Baixar(context.Context, string, espelho.Manifesto) (string, error)
}

// restauradorCopia isola a restauração SQL para o mesmo teste de guarda.
type restauradorCopia interface {
	RestaurarAutorizado(context.Context, copia.Banco, copia.Banco, string, string, copia.Conjunto, string, func(context.Context) error) error
}

// RestaurarDropbox usa o digest obtido de fonte confiável, nunca da listagem
// remota ou do catálogo recebido. Não repete escrita com desfecho incerto.
func RestaurarDropbox(ctx context.Context, a AdocaoRecuperacao, c CatalogoDropbox, provaCatalogo string,
	d *espelho.Dropbox, conferir ConferirRecuperacao, observar ObservarRecuperacao) (execucao.Evidencia, error) {
	r, err := restaurarDropbox(ctx, a, c, provaCatalogo, d, conferir, observar, nil)
	return r.Evidencia(), err
}

// RestaurarDropboxAutorizado exige também a guarda de partida do coordenador.
// O download inicia a fase que inclui a restauração SQL. A autoridade continua
// obrigatória antes da escrita SQL e da conclusão, sem nova guarda de partida.
func RestaurarDropboxAutorizado(ctx context.Context, a AdocaoRecuperacao, c CatalogoDropbox, provaCatalogo string,
	d *espelho.Dropbox, conferir ConferirRecuperacao, observar ObservarRecuperacao, partida GuardaPartida) (execucao.Evidencia, error) {
	r, err := RestaurarDropboxConfirmado(ctx, a, c, provaCatalogo, d, conferir, observar, partida)
	return r.Evidencia(), err
}

// RestaurarDropboxConfirmado devolve o registro exato somente após o desfecho
// durável. Preserva as mesmas guardas de RestaurarDropboxAutorizado.
func RestaurarDropboxConfirmado(ctx context.Context, a AdocaoRecuperacao, c CatalogoDropbox, provaCatalogo string,
	d *espelho.Dropbox, conferir ConferirRecuperacao, observar ObservarRecuperacao, partida GuardaPartida) (RegistroDropbox, error) {
	if partida == nil {
		return RegistroDropbox{}, ErrAutoridade
	}
	return restaurarDropbox(ctx, a, c, provaCatalogo, d, conferir, observar, partida)
}

func restaurarDropbox(ctx context.Context, a AdocaoRecuperacao, c CatalogoDropbox, provaCatalogo string,
	d *espelho.Dropbox, conferir ConferirRecuperacao, observar ObservarRecuperacao, partida GuardaPartida) (RegistroDropbox, error) {
	if d == nil {
		return RegistroDropbox{}, ErrAutoridade
	}
	restaurador := copia.Motor{DiretorioPostgres: a.Origem.DiretorioPostgres, BinarioGPG: a.Origem.BinarioGPG, ChaveiroGPG: a.ChaveiroRecuperacao}
	return restaurarDropboxCom(ctx, a, c, provaCatalogo, d, restaurador, conferir, observar, partida)
}

func restaurarDropboxCom(ctx context.Context, a AdocaoRecuperacao, c CatalogoDropbox, provaCatalogo string,
	d baixadorDropbox, restaurador restauradorCopia, conferir ConferirRecuperacao, observar ObservarRecuperacao, partida GuardaPartida) (RegistroDropbox, error) {
	origem := a.Origem
	if d == nil || restaurador == nil || a.Age != (CifraRecuperacaoAge{}) || conferir == nil || observar == nil || !hashValido(origem.RevisaoSHA256) || !hashValido(provaCatalogo) || !d.ConfereAdocao(origem.Dropbox) {
		return RegistroDropbox{}, ErrAutoridade
	}
	c.Manifesto.Membros = slices.Clone(c.Manifesto.Membros)
	if c.SHA256(origem) != provaCatalogo || c.Conjunto.Base != c.Manifesto.Base || c.Manifesto.Destino != origem.Dropbox.Destino() {
		return RegistroDropbox{}, ErrAutoridade
	}
	if ctx == nil || !destinoDistinto(origem) || !estagioDistinto(a) || a.Banco.Cluster == "" || a.Banco.Cluster == origem.Banco.Cluster ||
		(a.Banco.Socket == origem.Banco.Socket && a.Banco.Porta == origem.Banco.Porta) {
		return RegistroDropbox{}, execucao.ErrConfiguracao
	}
	validar := func(ctx context.Context) error {
		if err := conferir(ctx, a, provaCatalogo); err != nil {
			return ErrAutoridade
		}
		return ctx.Err()
	}
	motor, err := abrirMotor(origem, validar)
	if err != nil {
		return RegistroDropbox{}, err
	}
	var tentativa execucao.Tentativa
	var observacao string
	aplicar := func(ctx context.Context, _ execucao.Tentativa) error {
		if err := validar(ctx); err != nil {
			return err
		}
		if partida != nil {
			if err := partida(ctx); err != nil {
				return err
			}
		}
		estagio, err := d.Baixar(ctx, a.DiretorioEstagio, c.Manifesto)
		if err != nil {
			return err
		}
		// A adoção reserva esta raiz exclusivamente ao estágio. Remove somente
		// o diretório aleatório desta tentativa, nunca o armazenamento de cópias.
		defer os.RemoveAll(estagio)
		if err := validar(ctx); err != nil {
			return err
		}
		return restaurador.RestaurarAutorizado(ctx, origem.Banco, a.Banco, origem.Schema, estagio, c.Conjunto, origem.DestinatarioGPG, validar)
	}
	observarEfeito := func(ctx context.Context, t execucao.Tentativa) (execucao.Evidencia, error) {
		if err := validar(ctx); err != nil {
			return execucao.Evidencia{}, err
		}
		observada, err := observar(ctx, a.Banco, origem.Schema)
		if err != nil || !hashValido(observada) {
			return execucao.Evidencia{}, execucao.ErrIncerta
		}
		if err := validar(ctx); err != nil {
			return execucao.Evidencia{}, err
		}
		tentativa, observacao = t, observada
		return evidencia(t, provaRecuperacaoDropbox(provaCatalogo, observada)), nil
	}
	fim, err := motor.ExecutarPreparado(ctx, origem.Alvo, func(ctx context.Context) (execucao.OperacaoPreparada, error) {
		return execucao.OperacaoPreparada{
			Pedido: execucao.Pedido{Acao: execucao.Restaurar, PlanoSHA256: hashPlanoRecuperacao(a, provaCatalogo)},
			ConferirAntesDaIntencao: func() error {
				return ultimaGuardaDaFase(ctx, partida, validar, nil)
			},
			Aplicar: aplicar, Observar: observarEfeito,
		}, nil
	})
	if err != nil {
		return RegistroDropbox{}, err
	}
	return RegistroDropbox{tentativa: tentativa, evidencia: fim, observacao: observacao}, nil
}

func provaRecuperacaoDropbox(catalogo, observacao string) string {
	return hashJSON(struct{ Catalogo, Observacao string }{catalogo, observacao})
}

func hashPlanoRecuperacao(a AdocaoRecuperacao, prova string) string {
	a.Origem.Banco.Senha, a.Banco.Senha = "", ""
	return hashJSON(struct {
		Acao     execucao.Acao
		Adocao   AdocaoRecuperacao
		Catalogo string
	}{execucao.Restaurar, a, prova})
}

func estagioDistinto(a AdocaoRecuperacao) bool {
	p := a.DiretorioEstagio
	if p == "/" || !filepath.IsAbs(p) || filepath.Clean(p) != p {
		return false
	}
	o := a.Origem
	for _, protegido := range []string{o.DiretorioCopia, o.RaizTrava, o.RaizJournal, o.Banco.Socket, a.Banco.Socket,
		o.DiretorioPostgres, o.BinarioGPG, o.ChaveiroGPG, a.ChaveiroRecuperacao, o.Dropbox.ArquivoToken, o.Dropbox.Trava} {
		if strings.HasPrefix(protegido+"/", p+"/") || strings.HasPrefix(p+"/", protegido+"/") {
			return false
		}
	}
	return true
}
