// Recupera um conjunto plano legado de origem comprovada sob a trava comum.
package rotina

import (
	"context"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

// ConferirRecuperacaoLegada confirma, sob a trava comum, a adoção, o destino
// físico, a continuidade do journal e a exclusão de outros escritores. Deve
// atestar em fonte independente todos os pinos, incluindo o vínculo entre a
// origem da operação que produziu o dump e o digest do recibo original. Ler os
// próprios arquivos legados não constitui essa prova. A consulta é só leitura
// e não abre conexão com o banco de origem.
type ConferirRecuperacaoLegada func(context.Context, AdocaoRecuperacao, copia.PinosLegado) error

// RestaurarLocalLegado seleciona explicitamente um recibo plano e mantém seus
// bytes originais. Não consulta a origem, não transforma recibos, não tenta
// outro formato ou destino e não repete uma operação pendente.
func RestaurarLocalLegado(ctx context.Context, a AdocaoRecuperacao, p copia.PinosLegado,
	conferir ConferirRecuperacaoLegada, observar ObservarRecuperacao) (execucao.Evidencia, error) {
	o := a.Origem
	if conferir == nil || observar == nil || o.Pausada || !hashValido(o.RevisaoSHA256) || !hashValido(p.ReciboSHA256) ||
		p.Origem == (copia.OrigemLegado{}) || p.Alvo != o.Alvo || p.Cluster != o.Banco.Cluster || p.Banco != o.Banco.Nome || p.Schema != o.Schema {
		return execucao.Evidencia{}, ErrAutoridade
	}
	if ctx == nil || a.DiretorioEstagio != "" || a.Banco.Cluster == "" || a.Banco.Cluster == p.Cluster ||
		(a.Banco.Socket == o.Banco.Socket && a.Banco.Porta == o.Banco.Porta) ||
		!diretorioDistinto(o.DiretorioCopia, o.RaizTrava, o.RaizJournal, o.Banco.Socket, a.Banco.Socket) {
		return execucao.Evidencia{}, execucao.ErrConfiguracao
	}
	copiador, destinatario, err := copiadorLocal(a)
	if err != nil {
		return execucao.Evidencia{}, err
	}
	cifra := "gpg"
	if copiador.Age != nil {
		cifra = "age"
	}
	if p.Criptografia != cifra || p.Destinatario != destinatario {
		return execucao.Evidencia{}, ErrAutoridade
	}
	validar := func(ctx context.Context) error {
		if err := conferir(ctx, a, p); err != nil {
			return ErrAutoridade
		}
		return ctx.Err()
	}
	motor, err := abrirMotor(o, validar)
	if err != nil {
		return execucao.Evidencia{}, err
	}
	return motor.ExecutarPreparado(ctx, o.Alvo, func(ctx context.Context) (execucao.OperacaoPreparada, error) {
		if err := copia.ConferirLegado(ctx, o.DiretorioCopia, p); err != nil {
			return execucao.OperacaoPreparada{}, err
		}
		return execucao.OperacaoPreparada{
			Pedido: execucao.Pedido{Acao: execucao.Restaurar, PlanoSHA256: hashPlanoLegado(a, p)},
			Aplicar: func(ctx context.Context, _ execucao.Tentativa) error {
				if err := validar(ctx); err != nil {
					return err
				}
				return copiador.RestaurarLegadoAutorizado(ctx, a.Banco, o.DiretorioCopia, p, validar)
			},
			Observar: func(ctx context.Context, t execucao.Tentativa) (execucao.Evidencia, error) {
				if err := validar(ctx); err != nil {
					return execucao.Evidencia{}, err
				}
				observacao, err := observar(ctx, a.Banco, o.Schema)
				if err != nil || !hashValido(observacao) {
					return execucao.Evidencia{}, execucao.ErrIncerta
				}
				if err := validar(ctx); err != nil {
					return execucao.Evidencia{}, err
				}
				return evidencia(t, hashJSON(struct{ Recibo, Observacao string }{p.ReciboSHA256, observacao})), nil
			},
		}, nil
	})
}

func hashPlanoLegado(a AdocaoRecuperacao, p copia.PinosLegado) string {
	a.Origem.Banco.Senha, a.Banco.Senha = "", ""
	return hashJSON(struct {
		Contrato string
		Adocao   AdocaoRecuperacao
		Pinos    copia.PinosLegado
	}{"frequenciapp-restauracao-local-legada-v1", a, p})
}
