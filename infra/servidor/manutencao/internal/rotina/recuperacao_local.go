// Coordena a restauração explícita de um conjunto local confirmado.
package rotina

import (
	"context"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

// CifraRecuperacaoAge seleciona age sem fallback. O hash do arquivo de
// destinatário é fixado pela adoção, independentemente do recibo.
type CifraRecuperacaoAge struct {
	Configuracao       copia.ConfiguracaoAge
	DestinatarioSHA256 string
}

// RestaurarLocal exige a escolha explícita de um conjunto v1 e a confirmação
// do seu pin fora do armazenamento. Só o banco descartável pode ser restaurado;
// falha após a intenção deixa pendência, sem rollback, fallback ou repetição.
func RestaurarLocal(ctx context.Context, a AdocaoRecuperacao, c copia.Conjunto,
	conferir ConferirRecuperacao, observar ObservarRecuperacao) (execucao.Evidencia, error) {
	o := a.Origem
	if conferir == nil || observar == nil || o.Pausada || !hashValido(o.RevisaoSHA256) || !hashValido(c.ReciboSHA256) {
		return execucao.Evidencia{}, ErrAutoridade
	}
	if ctx == nil || a.DiretorioEstagio != "" || a.Banco.Cluster == "" || a.Banco.Cluster == o.Banco.Cluster ||
		(a.Banco.Socket == o.Banco.Socket && a.Banco.Porta == o.Banco.Porta) ||
		!diretorioDistinto(o.DiretorioCopia, o.RaizTrava, o.RaizJournal, o.Banco.Socket, a.Banco.Socket) {
		return execucao.Evidencia{}, execucao.ErrConfiguracao
	}
	copiador, destinatario, err := copiadorLocal(a)
	if err != nil {
		return execucao.Evidencia{}, err
	}
	validar := func(ctx context.Context) error {
		if err := conferir(ctx, a, c.ReciboSHA256); err != nil {
			return ErrAutoridade
		}
		return ctx.Err()
	}
	motor, err := abrirMotor(o, validar)
	if err != nil {
		return execucao.Evidencia{}, err
	}
	return motor.ExecutarPreparado(ctx, o.Alvo, func(ctx context.Context) (execucao.OperacaoPreparada, error) {
		// Recibos ausentes, trocados ou incompletos não viram intenções. O
		// aplicador volta a conferir os bytes efetivamente usados na decifra.
		if err := copiador.Conferir(o.Banco, o.Schema, o.DiretorioCopia, c, destinatario); err != nil {
			return execucao.OperacaoPreparada{}, err
		}
		return execucao.OperacaoPreparada{
			Pedido: execucao.Pedido{Acao: execucao.Restaurar, PlanoSHA256: hashPlanoLocal(a, c)},
			Aplicar: func(ctx context.Context, _ execucao.Tentativa) error {
				if err := validar(ctx); err != nil {
					return err
				}
				return copiador.RestaurarAutorizado(ctx, o.Banco, a.Banco, o.Schema, o.DiretorioCopia, c, destinatario, validar)
			},
			Observar: func(ctx context.Context, t execucao.Tentativa) (execucao.Evidencia, error) {
				if err := validar(ctx); err != nil {
					return execucao.Evidencia{}, err
				}
				observada, err := observar(ctx, a.Banco, o.Schema)
				if err != nil || !hashValido(observada) {
					return execucao.Evidencia{}, execucao.ErrIncerta
				}
				if err := validar(ctx); err != nil {
					return execucao.Evidencia{}, err
				}
				return evidencia(t, hashJSON(struct{ Recibo, Observacao string }{c.ReciboSHA256, observada})), nil
			},
		}, nil
	})
}

func copiadorLocal(a AdocaoRecuperacao) (copia.Motor, string, error) {
	o := a.Origem
	if a.Age != (CifraRecuperacaoAge{}) {
		cfg := a.Age.Configuracao
		if !hashValido(a.Age.DestinatarioSHA256) || o.BinarioGPG != "" || o.DestinatarioGPG != "" || o.ChaveiroGPG != "" || a.ChaveiroRecuperacao != "" ||
			!diretorioDistinto(o.DiretorioCopia, cfg.Destinatarios, cfg.Identidade) {
			return copia.Motor{}, "", execucao.ErrConfiguracao
		}
		return copia.Motor{DiretorioPostgres: o.DiretorioPostgres, Age: &cfg}, a.Age.DestinatarioSHA256, nil
	}
	if !caminhosDisjuntos(o.DiretorioCopia, o.ChaveiroGPG) ||
		!diretorioDistinto(a.ChaveiroRecuperacao, o.DiretorioCopia, o.ChaveiroGPG, o.RaizTrava, o.RaizJournal, o.Banco.Socket, a.Banco.Socket) {
		return copia.Motor{}, "", execucao.ErrConfiguracao
	}
	return copia.Motor{DiretorioPostgres: o.DiretorioPostgres, BinarioGPG: o.BinarioGPG, ChaveiroGPG: a.ChaveiroRecuperacao}, o.DestinatarioGPG, nil
}

func hashPlanoLocal(a AdocaoRecuperacao, c copia.Conjunto) string {
	a.Origem.Banco.Senha, a.Banco.Senha = "", ""
	return hashJSON(struct {
		Contrato string
		Adocao   AdocaoRecuperacao
		Conjunto copia.Conjunto
	}{"frequenciapp-restauracao-local-v1", a, c})
}
