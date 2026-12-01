// Vincula a observação independente da transição aditiva à prova autenticada.
package runtimecompose

import (
	"context"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
)

// FaseAditiva seleciona somente a instância do app. App base também é a
// fase da leitura após o DDL e antes da partida. O motor confere o histórico
// efetivamente lido em cada chamada, sem deduzi-lo da fase.
type FaseAditiva uint8

const (
	ObservarAppBase FaseAditiva = iota + 1
	ObservarAppAlvo
)

// RetratoAditivo é a projeção do supervisor para o motor, sem IPs, caminhos,
// ambientes ou respostas brutas. O digest vincula os pins usados na leitura.
type RetratoAditivo struct {
	Fase        FaseAditiva
	ProvaSHA256 string
	Estado      implantacao.Observacao
}

// ObservadorAditivo é escolhido pela autoridade local, não pela prova. A
// autoridade mantém os destinos físicos, os pins e o transporte privado.
// Cada chamada mede de novo; indisponibilidade nunca permite leitura direta.
type ObservadorAditivo func(context.Context, FaseAditiva) (RetratoAditivo, error)

func (r *runtime) retratoAditivo(ctx context.Context, fase FaseAditiva, modelo string) (implantacao.Observacao, error) {
	atual, err := r.observarAditiva(ctx, fase)
	if err != nil || ctx.Err() != nil || atual.Fase != fase || atual.ProvaSHA256 != r.provaAditivaSHA256 ||
		atual.Estado.App.SHA256Modelo != modelo || atual.Estado.Banco != r.prova.ImpressaoBanco || atual.Estado.Historico == nil {
		return implantacao.Observacao{}, errRetrato
	}
	return atual.Estado, nil
}
