// Examina um retrato estável do journal sem travar ou sincronizar os arquivos.
package execucao

import "context"

// Retrato resume só os registros conferidos. Não prova durabilidade, completude
// da exportação, quiescência ou autorização do alvo efetivo.
type Retrato struct {
	Encerradas int
	Pendente   string
}

// InspecionarRetrato abre a raiz privada de uma exportação estável. A âncora,
// quando configurada, é esperada por hash independente. Não use em lugar de
// Executar ou Retomar: nenhuma decisão operacional pode vir deste retrato.
func InspecionarRetrato(diretorio, alvo, ancora string) (Retrato, error) {
	return InspecionarRetratoContexto(context.Background(), diretorio, alvo, ancora)
}

// InspecionarRetratoContexto limita cooperativamente a leitura do retrato, sem
// sincronizar os registros. Um I/O em andamento pode atrasar o retorno.
func InspecionarRetratoContexto(ctx context.Context, diretorio, alvo, ancora string) (Retrato, error) {
	if ctx == nil || !caminhoCanonico(diretorio) || !hashValido(alvo) || (ancora != "" && !hashValido(ancora)) {
		return Retrato{}, ErrConfiguracao
	}
	if err := ctx.Err(); err != nil {
		return Retrato{}, err
	}
	r, _, err := abrirRaizPrivada(diretorio)
	if err != nil {
		return Retrato{}, ErrJournal
	}
	defer r.Close()
	j := journal{raiz: r, alvo: alvo, ancora: ancora, retrato: true, contextoRetrato: ctx}
	e, err := j.lerEstado()
	if ctx.Err() != nil {
		return Retrato{}, ctx.Err()
	}
	if err != nil {
		return Retrato{}, ErrJournal
	}
	return Retrato{Encerradas: e.encerradas, Pendente: e.pendente.Operacao}, nil
}
