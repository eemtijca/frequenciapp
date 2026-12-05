// Examina um retrato estável do journal sem travar ou sincronizar os arquivos.
package execucao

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
	if !caminhoCanonico(diretorio) || !hashValido(alvo) || (ancora != "" && !hashValido(ancora)) {
		return Retrato{}, ErrConfiguracao
	}
	r, _, err := abrirRaizPrivada(diretorio)
	if err != nil {
		return Retrato{}, ErrJournal
	}
	defer r.Close()
	j := journal{raiz: r, alvo: alvo, ancora: ancora, retrato: true}
	e, err := j.lerEstado()
	if err != nil {
		return Retrato{}, ErrJournal
	}
	return Retrato{Encerradas: e.encerradas, Pendente: e.pendente.Operacao}, nil
}
