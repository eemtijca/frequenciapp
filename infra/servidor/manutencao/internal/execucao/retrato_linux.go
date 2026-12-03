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
	return inspecionarRetrato(ctx, diretorio, alvo, ancora, nil)
}

// DesfechoEsperado vincula a tentativa exata à evidência conhecida pelo chamador.
type DesfechoEsperado struct {
	Tentativa Tentativa
	Evidencia Evidencia
}

// ConferirDesfechos compara os registros na própria leitura canônica, sem
// reabrir arquivos pelo nome. O chamador mantém o flock operacional; a função
// não prova a durabilidade dos registros nem consulta a autoridade.
func ConferirDesfechos(ctx context.Context, diretorio, alvo, ancora string, esperados ...DesfechoEsperado) error {
	if len(esperados) == 0 || len(esperados) > limiteTentativasJournal {
		return ErrConfiguracao
	}
	faltam := make(map[string]DesfechoEsperado, len(esperados))
	for _, e := range esperados {
		id := e.Tentativa.Operacao
		if _, repetido := faltam[id]; repetido || !operacaoValida.MatchString(id) || e.Tentativa.Alvo != alvo || !e.Evidencia.confirma(e.Tentativa) {
			return ErrConfiguracao
		}
		faltam[id] = e
	}
	r, err := inspecionarRetrato(ctx, diretorio, alvo, ancora, func(t Tentativa, e Evidencia) {
		if esperado, ok := faltam[t.Operacao]; ok && esperado == (DesfechoEsperado{Tentativa: t, Evidencia: e}) {
			delete(faltam, t.Operacao)
		}
	})
	if err != nil {
		return err
	}
	if r.Pendente != "" {
		return ErrPendente
	}
	if len(faltam) != 0 {
		return ErrJournal
	}
	return nil
}

func inspecionarRetrato(ctx context.Context, diretorio, alvo, ancora string, observarDesfecho func(Tentativa, Evidencia)) (Retrato, error) {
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
	e, err := j.lerEstado(observarDesfecho)
	if ctx.Err() != nil {
		return Retrato{}, ctx.Err()
	}
	if err != nil {
		return Retrato{}, ErrJournal
	}
	return Retrato{Encerradas: e.encerradas, Pendente: e.pendente.Operacao}, nil
}
