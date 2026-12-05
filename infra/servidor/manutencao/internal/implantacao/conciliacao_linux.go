// Verifica a troca já ocorrida sem receber a capacidade de iniciar o app.
package implantacao

import (
	"context"
	"errors"
	"slices"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

// ObservadorTransicao só admite um retrato independente da fase alvo. Nunca
// usa estado em memória do aplicador nem sonda a revisão legada como alternativa.
type ObservadorTransicao interface {
	ObservarAlvo(context.Context, Plano) (Observacao, error)
	ConferirDestinoMigracao(context.Context, migrador.Destino, migrador.Identidade) error
}

// ConciliarComMigracao vincula o retrato adotado da base, a prova de configuração
// autenticada e os inventários Git à intenção já persistida. Não aplica nada.
func ConciliarComMigracao(ctx context.Context, p Pedido, r ObservadorTransicao, m *execucao.Motor, tr Transicao,
	provaConfiguracaoSHA256 string, fim execucao.EncerramentoComposto) Resultado {
	if ctx == nil || ctx.Err() != nil || r == nil || m == nil || p.Plano.modelo == "" ||
		!hashValido.MatchString(p.AlvoOperacional) || !hashValido.MatchString(provaConfiguracaoSHA256) ||
		tr.Plano.Vinculo.AlvoOperacional != p.AlvoOperacional {
		return Resultado{Deferido, "entrada_indisponivel"}
	}
	if err := conferirPinsBase(p); err != nil {
		return resultado(err, "", "")
	}
	a := tr.Plano.Aprovacao
	base := registros(a.Anteriores)
	alvo := slices.Concat(base, registros(a.Novas))
	arquivos, err := arquivosTransicao(p, base, a)
	if err != nil {
		return resultado(err, "", "")
	}
	antes := Observacao{Identidade: p.Identidade.retrato(), App: p.AppBase, ImagemCandidataID: p.Evidencia.ImagemAlvoID, Historico: base}
	sha, err := vincularTroca(p, antes, tr.Plano, provaConfiguracaoSHA256)
	if err != nil {
		return resultado(err, "", "")
	}
	_, err = migracaooperacional.ConciliarAtualizacao(ctx, m, tr.Ensaio, tr.Plano, arquivos, sha, fim, func(ctx context.Context) (string, error) {
		if err := r.ConferirDestinoMigracao(ctx, tr.Ensaio.Destino, a.Identidade); err != nil {
			return "", err
		}
		depois, err := r.ObservarAlvo(ctx, p.Plano)
		if err != nil || ctx.Err() != nil || !finalConfere(p, antes, depois, alvo) {
			return "", execucao.ErrIncerta
		}
		return hashRegistros(execucao.AtualizarComMigracao, depois)
	})
	switch {
	case errors.Is(err, execucao.ErrSemPendencia):
		return Resultado{Deferido, "nenhuma_intencao_pendente"}
	case errors.Is(err, execucao.ErrEncerramento):
		return Resultado{Inconclusivo, "encerramento_dos_executores_nao_comprovado"}
	default:
		return resultado(err, "estado_composto_nao_comprovado", "migracao_e_app_conciliados")
	}
}
