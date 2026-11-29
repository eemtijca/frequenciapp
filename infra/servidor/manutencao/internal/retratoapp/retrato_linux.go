// Compõe as observações físicas, PostgreSQL e HTTP para qualificar a troca.
package retratoapp

import (
	"context"
	"errors"
	"net/netip"
	"reflect"
	"strings"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
)

// Esperado vem da autoridade do ensaio, não da imagem candidata nem da resposta
// desta chamada. A autoridade controla escritores e a rede em toda a leitura.
type Esperado struct {
	Engine observador.Esperado
	Banco  BancoEsperado
}

// Retrato só pode ser usado no escopo dos pins conferidos. A correspondência
// dos pins efetivos ao plano selado continua sendo responsabilidade do emissor.
type Retrato struct {
	Fisico                       observador.Retrato
	ImpressaoBanco, RevisaoSaude string
	Historico                    []lote.Registro
}

var (
	errEntrada  = errors.New("pins de qualificação incompletos ou divergentes")
	errFisico   = errors.New("estado físico não confirmado para a qualificação")
	errPostgres = errors.New("identidade ou histórico do PostgreSQL não conferidos")
	errSaude    = errors.New("saúde HTTP da revisão não confirmada")
)

// Observar usa somente o Engine físico, uma sessão PostgreSQL de leitura e o
// GET de saúde por IP. Não implementa implantacao.Runtime nem pode iniciar a troca.
func Observar(ctx context.Context, e Esperado) (Retrato, error) {
	return observar(ctx, e, e.Banco.ler, sondarSaude)
}

func observar(ctx context.Context, e Esperado, ler func(context.Context) (string, []lote.Registro, error), saude func(context.Context, netip.Addr, string) (string, error)) (Retrato, error) {
	q := e.Engine.Qualificacao
	destino := e.Engine.VolumeBanco.Destino
	if ctx == nil || ctx.Err() != nil || q == nil || !e.Banco.valido() || q.Banco != e.Banco.Nome || q.Schema != e.Banco.Schema ||
		(e.Banco.DiretorioDados != destino && !strings.HasPrefix(e.Banco.DiretorioDados, destino+"/")) ||
		q.PortaDB != e.Banco.Porta || q.UsuarioApp == e.Banco.UsuarioLeitura {
		return Retrato{}, errEntrada
	}
	ctx, cancelar := context.WithTimeout(ctx, 24*time.Second)
	defer cancelar()
	antes, err := observador.Observar(ctx, e.Engine)
	if err != nil {
		return Retrato{}, errFisico
	}
	impressao, historico, err := ler(ctx)
	if err != nil || ctx.Err() != nil || !hashValido.MatchString(impressao) || historico == nil {
		return Retrato{}, errPostgres
	}
	rev, err := saude(ctx, antes.IPApp, antes.RevisaoApp)
	if err != nil || ctx.Err() != nil || rev != antes.RevisaoApp {
		return Retrato{}, errSaude
	}
	depois, err := observador.Observar(ctx, e.Engine)
	if err != nil || ctx.Err() != nil || !reflect.DeepEqual(antes, depois) {
		return Retrato{}, errFisico
	}
	return Retrato{Fisico: depois, ImpressaoBanco: impressao, RevisaoSaude: rev, Historico: historico}, nil
}
