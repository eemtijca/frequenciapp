// Expõe a projeção somente leitura do journal próprio do motor Go.
package diagnostico

import (
	"errors"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

// StatusGo inspeciona a projeção somente leitura do journal próprio do motor.
func StatusGo(diretorio, alvo, ancora string) (Estado, int) {
	r := Estado{Versao: 1, Resultado: "entrada_invalida", Pendencias: []Pendencia{}}
	e, err := execucao.InspecionarRetrato(diretorio, alvo, ancora)
	switch {
	case errors.Is(err, execucao.ErrConfiguracao):
		return r, CodigoInvalido
	case err != nil:
		r.Resultado = "incerto"
		r.Pendencias = append(r.Pendencias, Pendencia{Motivo: "journal_go_nao_verificado"})
		return r, CodigoDivergente
	}
	r.Encerradas = e.Encerradas
	if e.Pendente != "" {
		r.Resultado = "incerto"
		r.Pendencias = append(r.Pendencias, Pendencia{Operacao: e.Pendente, Motivo: "conclusao_ausente"})
		return r, CodigoDivergente
	}
	r.Resultado = "sem_pendencia_no_recorte"
	return r, 0
}
