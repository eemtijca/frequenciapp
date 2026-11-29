// Vincula a qualificação assinada à troca já conferida e ao histórico sem migração.
package implantacao

import (
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

// Qualificacao separa os pins e a política administrativos dos bytes recebidos
// do qualificador. A cadeia OCI esperada é conferida fora do recibo; sua
// referência e seu ID ainda precisam coincidir com o Compose e o Engine.
type Qualificacao struct {
	Politica                                autoridade.Politica
	Pacote                                  autoridade.Pacote
	ImagemAlvo                              autoridade.Imagem
	PerfilSHA256, PlanoSHA256, BackupSHA256 string
}

// antes só é aceito após classificação dos inventários completos e comparação
// exata do histórico vivo com os nomes e checksums da base Git, em ordem.
func (p Pedido) expectativaQualificacao(antes Observacao) (execucao.ExpectativaQualificacao, error) {
	v, q := p.Plano.Dados(), p.Qualificacao
	if q.ImagemAlvo.Referencia != v.Referencia || q.ImagemAlvo.ID != antes.ImagemCandidataID {
		return execucao.ExpectativaQualificacao{}, execucao.ErrQualificacao
	}
	anteriores := make([]autoridade.Migracao, 0, len(antes.Historico))
	for _, m := range antes.Historico {
		anteriores = append(anteriores, autoridade.Migracao{Nome: m.Nome, SHA256: m.SHA256})
	}
	return execucao.ExpectativaQualificacao{
		Vinculo: autoridade.Vinculo{
			AlvoOperacional: p.AlvoOperacional, Base: v.Base, Alvo: v.Alvo,
			ImagemBaseID: antes.App.ImagemID, ImagemAlvo: q.ImagemAlvo,
			ModeloBaseSHA256: v.SHA256ModeloBase, ModeloAlvoSHA256: v.SHA256ModeloAlvo,
			PerfilSHA256: q.PerfilSHA256, PlanoSHA256: q.PlanoSHA256, BackupSHA256: q.BackupSHA256,
		},
		Lote: autoridade.Lote{Anteriores: anteriores, Novas: []autoridade.Migracao{}},
	}, nil
}
