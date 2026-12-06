// Limita a decisão independente de corte ao despacho de backup agendado.
package lancador

import (
	"context"
	"encoding/json"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/adocao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

func (p *autoridade) admite(op operacao) bool {
	if p == nil || p.selecao == nil {
		return false
	}
	if p.backupAgendado != nil {
		return op == (operacao{modo: rotina.Agendado})
	}
	return p.conferir != nil
}

func (p *autoridade) conferirDespacho(ctx context.Context, m geracoes.Manifesto, op operacao, c configuracao, a rotina.Adocao) error {
	if p.backupAgendado == nil {
		return p.conferir(ctx, m, op, a)
	}
	if op != (operacao{modo: rotina.Agendado}) {
		return rotina.ErrAutoridade
	}
	return p.backupAgendado.Conferir(ctx, vinculoBackupAgendado(m, c, a))
}

func vinculoBackupAgendado(m geracoes.Manifesto, c configuracao, a rotina.Adocao) adocao.VinculoBackup {
	manifesto, _ := json.Marshal(m)
	return adocao.VinculoBackup{
		Versao: 1, Alvo: a.Alvo, GeracaoSHA256: hashBytes(manifesto),
		PerfilSHA256: c.identidades[1].SHA256, PinosSHA256: c.identidades[2].SHA256,
		ComposicaoSHA256: c.identidadesComposicao[0].SHA256, PinosComposicaoSHA256: c.identidadesComposicao[1].SHA256,
		DestinosSHA256: hashJSON(estruturaDestinos{DiretorioCopia: a.DiretorioCopia, Dropbox: a.Dropbox}),
		CatalogoSHA256: hashJSON(c.composicao.Catalogo),
		PlanoSHA256:    rotina.DigestPlanoBackup(a, rotina.Agendado),
	}
}

type estruturaDestinos struct {
	DiretorioCopia string
	Dropbox        espelho.AdocaoDropbox
}

func hashJSON(v any) string {
	b, _ := json.Marshal(v)
	return hashBytes(b)
}

// insumosBackupAgendado fixa os insumos conhecidos antes do efeito no plano
// gravado na intenção, sem alterar o digest histórico dos demais fluxos.
func insumosBackupAgendado(m geracoes.Manifesto, c configuracao, a rotina.Adocao) string {
	manifesto, _ := json.Marshal(m)
	return hashJSON(struct {
		GeracaoSHA256         string
		PerfilSHA256          string
		PinosSHA256           string
		ComposicaoSHA256      string
		PinosComposicaoSHA256 string
		DestinosSHA256        string
		CatalogoSHA256        string
	}{
		hashBytes(manifesto), c.identidades[1].SHA256, c.identidades[2].SHA256,
		c.identidadesComposicao[0].SHA256, c.identidadesComposicao[1].SHA256,
		hashJSON(estruturaDestinos{DiretorioCopia: a.DiretorioCopia, Dropbox: a.Dropbox}),
		hashJSON(c.composicao.Catalogo),
	})
}
