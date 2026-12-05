// Vincula a visão independente e o manifesto autenticado ao plano composto.
package migracaooperacional

import (
	"context"
	"os"
	"slices"
	"strings"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/custodiapin"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional/recuperacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

// CustodiaComposta vem do supervisor. Destino e membros são obtidos do produtor
// oficial e nunca lidos da fixação. Raiz é a projeção sem acesso de escrita.
type CustodiaComposta struct {
	Raiz      string
	Manifesto espelho.Manifesto
	// Solicitar entrega o vínculo ao custodiante por um canal do supervisor.
	// Seu retorno não autoriza nada: só a releitura da projeção autoriza o SQL.
	// Não é usado na conciliação e não recebe acesso gravável ao cofre.
	Solicitar func(context.Context, custodiapin.Vinculo) error
}

func (c CustodiaComposta) abrir() (*custodiapin.Leitura, string) {
	l, err := custodiapin.AbrirLeitura(c.Raiz)
	if err != nil {
		return nil, ""
	}
	dev, ino := l.Identidade()
	return l, hashJSON(struct {
		Raiz      string
		Dev, Ino  uint64
		Manifesto espelho.Manifesto
	}{c.Raiz, dev, ino, c.Manifesto})
}

// SHA256 fixa a raiz física, seu nome e o manifesto no plano assinado.
func (c CustodiaComposta) SHA256() string {
	l, pin := c.abrir()
	if l != nil {
		l.Close()
	}
	return pin
}

func (c CustodiaComposta) vinculo(t execucao.Tentativa) custodiapin.Vinculo {
	return custodiapin.Vinculo{Alvo: t.Alvo, IntencaoSHA256: t.IntencaoSHA256,
		ReciboSHA256: t.Backup.ReciboSHA256, Manifesto: c.Manifesto}
}

type preparoComposto struct {
	raiz    *os.Root
	leitura *custodiapin.Leitura
}

func (c *preparoComposto) fechar() {
	if c.raiz != nil {
		c.raiz.Close()
	}
	if c.leitura != nil {
		c.leitura.Close()
	}
}

func prepararComposto(e Ensaio, p Plano, a migrador.Pedido, via viaMigracao) (preparoComposto, error) {
	validar := migrador.ValidarTransicao
	if via == viaAditiva {
		validar = migrador.ValidarAditiva
	}
	if err := validar(a); err != nil {
		return preparoComposto{}, err
	}
	// A validação do manifesto ocorre no preparo, antes de qualquer intenção.
	// Um conjunto cujo dump ou metadados não cabem no contrato da custódia é
	// recusado sem deixar pendência no journal.
	if p.Vinculo.PlanoSHA256 != "" || p.Vinculo.BackupSHA256 != "" || p.TestemunhoSHA256 != e.Backup.TestemunhoSHA256 ||
		!hashValido(p.CustodiaSHA256) || !e.Custodia.Manifesto.DestinoValido() {
		return preparoComposto{}, execucao.ErrQualificacao
	}
	if p.AmbienteSHA256 == "" || e.AmbienteCompostoSHA256() != p.AmbienteSHA256 ||
		e.Destino.Banco != a.Aprovacao.Identidade.Banco || e.Destino.Usuario != a.Aprovacao.Identidade.Usuario {
		return preparoComposto{}, migrador.ErrDestino
	}
	if via == viaAditiva {
		if err := migrador.ConferirDestinoAditivo(e.Destino, a.Aprovacao.Identidade); err != nil {
			return preparoComposto{}, err
		}
	}
	for _, outra := range []string{e.RaizAutorizacao, e.Backup.Diretorio, e.Destino.Socket} {
		if strings.HasPrefix(outra+"/", e.Custodia.Raiz+"/") || strings.HasPrefix(e.Custodia.Raiz+"/", outra+"/") {
			return preparoComposto{}, recuperacao.ErrBackup
		}
	}
	l, pin := e.Custodia.abrir()
	if l == nil {
		return preparoComposto{}, recuperacao.ErrBackup
	}
	if !e.Custodia.Manifesto.Valido() {
		l.Close()
		return preparoComposto{}, execucao.ErrQualificacao
	}
	if pin != p.CustodiaSHA256 {
		l.Close()
		return preparoComposto{}, recuperacao.ErrBackup
	}
	raiz, err := os.OpenRoot(e.RaizAutorizacao)
	if err != nil {
		l.Close()
		return preparoComposto{}, migrador.ErrAutorizacao
	}
	return preparoComposto{raiz, l}, nil
}

func insumosCompostos(e Ensaio) Ensaio {
	e.Backup.Testemunho = slices.Clone(e.Backup.Testemunho)
	e.Custodia.Manifesto.Membros = slices.Clone(e.Custodia.Manifesto.Membros)
	return e
}

func (c preparoComposto) observar(e Ensaio, p Plano, a migrador.Pedido, t execucao.Tentativa, via viaMigracao,
	uso func(execucao.Observar, func() error) error) error {
	return c.leitura.ComPinAberto(e.Custodia.vinculo(t), func(conferir func() error) error {
		obs := observarLote(c.raiz, e, a, true, func() bool { return e.AmbienteCompostoSHA256() == p.AmbienteSHA256 },
			func(context.Context, execucao.Tentativa) error { return conferir() }, via)
		return uso(obs, conferir)
	})
}
