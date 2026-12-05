// Coordena um disparo de backup Go pela geração ativa e pela autoridade da instalação.
package ciclomanutencao

import (
	"context"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

// Conferir é a autoridade independente, somente leitura. Deve vincular a
// geração exata e o modo à adoção vigente e cumprir o contrato de ConferirAdocao,
// inclusive continuidade do journal e exclusão de escritores legados. É chamada
// sob as duas travas antes da intenção e novamente antes do efeito.
type Conferir func(context.Context, geracoes.Manifesto, rotina.Modo, rotina.Adocao) error

type Resultado struct {
	Geracao geracoes.Manifesto
	Backup  rotina.Resultado
}

// Backup executa somente o backup local. O chamador confiável escolhe o modo e
// a adoção, nunca a release. O probador do supervisor só recebe o executável e
// os manifestos, não os dados da operação. Ordem de trava: seleção, operação.
// Não há fallback, reconciliação, retentativa nem promoção automática.
func Backup(ctx context.Context, s *geracoes.Supervisor, modo rotina.Modo, adocao rotina.Adocao, conferir Conferir) (Resultado, error) {
	if conferir == nil {
		return Resultado{}, rotina.ErrAutoridade
	}
	var resultado Resultado
	err := s.SobAtivaDiagnosticada(ctx, func(ctx context.Context, m geracoes.Manifesto) error {
		r, err := rotina.Executar(ctx, modo, adocao, func(ctx context.Context, observada rotina.Adocao) error {
			return conferir(ctx, m, modo, observada)
		})
		if err == nil {
			resultado = Resultado{Geracao: m, Backup: r}
		}
		return err
	})
	return resultado, err
}
