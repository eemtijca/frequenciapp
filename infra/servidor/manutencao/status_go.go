// Expõe a projeção somente leitura do journal próprio do motor Go.
package main

import (
	"errors"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

func statusGo(diretorio, alvo, ancora string) (diagnosticoEstado, int) {
	r := diagnosticoEstado{Versao: 1, Resultado: "entrada_invalida", Pendencias: []pendencia{}}
	e, err := execucao.InspecionarRetrato(diretorio, alvo, ancora)
	switch {
	case errors.Is(err, execucao.ErrConfiguracao):
		return r, invalido
	case err != nil:
		r.Resultado = "incerto"
		r.Pendencias = append(r.Pendencias, pendencia{Motivo: "journal_go_nao_verificado"})
		return r, divergente
	}
	r.Encerradas = e.Encerradas
	if e.Pendente != "" {
		r.Resultado = "incerto"
		r.Pendencias = append(r.Pendencias, pendencia{Operacao: e.Pendente, Motivo: "conclusao_ausente"})
		return r, divergente
	}
	r.Resultado = "sem_pendencia_no_recorte"
	return r, 0
}
