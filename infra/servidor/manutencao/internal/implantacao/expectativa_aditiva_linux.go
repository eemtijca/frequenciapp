// Calcula a expectativa offline para DDL aditivo de primeiro pai.
package implantacao

import (
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

// ExpectativaAditiva contém apenas vínculos e o lote esperado, sem SQL, prova
// de ensaio, autorização ou sequência do journal.
type ExpectativaAditiva struct {
	Vinculo autoridade.Vinculo
	Lote    autoridade.Lote
}

// CalcularExpectativaAditiva recebe inventários de objetos Git, na ordem da
// enumeração da árvore, histórico e pins independentes do candidato. A ordem
// das entradas integra o hash para o emissor e o consumidor. O cálculo não
// autentica a prova de configuração nem confirma custódia ou recuperação.
func CalcularExpectativaAditiva(p Pedido, historico []lote.Registro, m migracaooperacional.Plano, provaConfiguracaoSHA256 string) (ExpectativaAditiva, error) {
	if p.Plano.modelo == "" || !hashValido.MatchString(provaConfiguracaoSHA256) {
		return ExpectativaAditiva{}, execucao.ErrQualificacao
	}
	if err := conferirPinsBase(p); err != nil {
		return ExpectativaAditiva{}, err
	}
	i := primeiroPaiAditivo(p, historico)
	if _, err := migracaooperacional.ConferirLoteAditivo(i, m.Aprovacao); err != nil {
		return ExpectativaAditiva{}, recusa(err.Error())
	}
	antes := Observacao{Identidade: p.Identidade, App: p.AppBase, ImagemCandidataID: p.Evidencia.ImagemAlvoID, Historico: historico}
	sha, err := vincularTroca(p, antes, m, provaConfiguracaoSHA256)
	if err != nil {
		return ExpectativaAditiva{}, err
	}
	projetar := func(ms []migrador.Migracao) []autoridade.Migracao {
		out := make([]autoridade.Migracao, len(ms))
		for i, mig := range ms {
			out[i] = autoridade.Migracao{Nome: mig.Nome, SHA256: mig.SHA256}
		}
		return out
	}
	return ExpectativaAditiva{
		Vinculo: m.VinculoAtualizacao(sha),
		Lote:    autoridade.Lote{Anteriores: projetar(m.Aprovacao.Anteriores), Novas: projetar(m.Aprovacao.Novas)},
	}, nil
}

func primeiroPaiAditivo(p Pedido, historico []lote.Registro) migracaooperacional.PrimeiroPaiAditivo {
	return migracaooperacional.PrimeiroPaiAditivo{Base: p.MigracoesBase, Alvo: p.MigracoesAlvo, Historico: historico}
}
