// Limita a decisão independente de corte ao despacho de backup agendado.
package lancador

import (
	"context"
	"encoding/json"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/adocao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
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
	// Mesmo contrato da intenção do motor local. O guardião confere o digest
	// no registro observado sob a trava, não aceita o digest só por vir daqui.
	a.Banco.Senha = ""
	plano, _ := json.Marshal(struct {
		Acao   execucao.Acao
		Modo   rotina.Modo
		Adocao rotina.Adocao
	}{execucao.BackupBanco, rotina.Agendado, a})
	return adocao.VinculoBackup{
		Alvo: a.Alvo, ManifestoSHA256: hashBytes(manifesto), PerfilSHA256: c.identidades[1].SHA256,
		PinosSHA256: c.identidades[2].SHA256, PlanoSHA256: hashBytes(plano),
	}
}
