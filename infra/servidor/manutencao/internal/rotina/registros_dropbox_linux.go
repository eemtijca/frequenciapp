// Confere os desfechos exatos produzidos pelo backup e pela recuperação Dropbox.
package rotina

import (
	"context"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

// RegistroDropbox só é produzido pelas rotinas após o desfecho durável. Não
// substitui a releitura do journal nem comprova a autoridade atual.
type RegistroDropbox struct {
	tentativa  execucao.Tentativa
	evidencia  execucao.Evidencia
	observacao string
}

func (r Resultado) RegistroDropbox() RegistroDropbox    { return r.registroDropbox }
func (r RegistroDropbox) Evidencia() execucao.Evidencia { return r.evidencia }
func (r RegistroDropbox) ObservacaoSHA256() string      { return r.observacao }

// ConferirRegistrosDropbox exige a trava operacional ainda adquirida pelo
// chamador. Verifica a continuidade estrutural do journal e os dois registros
// exatos da rodada, contra o catálogo e o plano de restauração adotados.
func ConferirRegistrosDropbox(ctx context.Context, a AdocaoRecuperacao, modo Modo, catalogo string, backup, restauracao RegistroDropbox) error {
	origem := a.Origem
	if !hashValido(catalogo) || !hashValido(restauracao.observacao) ||
		!backup.corresponde(origem.Alvo, execucao.BackupBanco, DigestPlanoBackup(origem, modo), catalogo) ||
		!restauracao.corresponde(origem.Alvo, execucao.Restaurar, hashPlanoRecuperacao(a, catalogo), provaRecuperacaoDropbox(catalogo, restauracao.observacao)) ||
		backup.tentativa.Operacao == restauracao.tentativa.Operacao {
		return ErrAutoridade
	}
	return execucao.ConferirDesfechos(ctx, origem.RaizJournal, origem.Alvo, origem.AncoraQualificacaoSHA256,
		execucao.DesfechoEsperado{Tentativa: backup.tentativa, Evidencia: backup.evidencia},
		execucao.DesfechoEsperado{Tentativa: restauracao.tentativa, Evidencia: restauracao.evidencia})
}

func (r RegistroDropbox) corresponde(alvo string, acao execucao.Acao, plano, prova string) bool {
	t, e := r.tentativa, r.evidencia
	return t.Operacao != "" && t.Alvo == alvo && t.Pedido == (execucao.Pedido{Acao: acao, PlanoSHA256: plano}) &&
		hashValido(t.IntencaoSHA256) && e == evidencia(t, prova)
}
