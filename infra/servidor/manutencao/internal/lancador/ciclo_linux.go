// Liga a atualização sem DDL ao provisionador protegido e projeta seu desfecho.
package lancador

import (
	"context"
	"errors"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/agenda"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/ciclomanutencao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

// O supervisor confiável fornece um único pedido imutável durante a chamada.
// A CLI escolhe só o modo. O provedor da etapa atesta o plano, a origem física,
// o receptor, o catálogo e o desfecho vinculados, sob as duas travas.
type cicloProtegido struct {
	pedido     ciclomanutencao.PedidoElegivel
	autoridade ciclomanutencao.AutoridadeElegivel
}

type retratoCiclo struct {
	RecuperacaoConfirmada bool               `json:"recuperacaoConfirmada"`
	Estado                implantacao.Estado `json:"estado,omitempty"`
	Motivo                string             `json:"motivo,omitempty"`
}

func despacharCiclo(ctx context.Context, f fonte, c configuracao, prova *autoridade, op operacao) (resposta, int) {
	if prova.ciclo == nil || prova.ciclo.autoridade.Conferir == nil || prova.ciclo.autoridade.ObservarRecuperacao == nil {
		return respostaDaFalha(rotina.ErrAutoridade), 3
	}
	p, a := prova.ciclo.pedido, prova.ciclo.autoridade
	adotada := c.adocao()
	origem := adotada
	// Só a adoção do espelho vem do provisionador. Todo recurso da origem
	// PostgreSQL e da cópia local tem de coincidir com o perfil pinado.
	origem.Dropbox = p.Recuperacao.Origem.Dropbox
	if p.Recuperacao.Origem != origem {
		return respostaDaFalha(rotina.ErrAutoridade), 3
	}
	p.Modo = op.modo
	conferirEtapa := a.Conferir
	a.Conferir = func(ctx context.Context, v ciclomanutencao.VinculoElegivel) error {
		if v.Modo != op.modo || v.Recuperacao != p.Recuperacao || ctx.Err() != nil || !f.revalidar(c, false) {
			return rotina.ErrAutoridade
		}
		if prova.conferir(ctx, v.Geracao, op, adotada) != nil || ctx.Err() != nil || !f.revalidar(c, false) {
			return rotina.ErrAutoridade
		}
		if conferirEtapa(ctx, v) != nil || !f.revalidar(c, false) {
			return rotina.ErrAutoridade
		}
		return ctx.Err()
	}
	r, err := ciclomanutencao.ExecutarElegivel(ctx, prova.selecao, p, a)
	if err != nil && r.Geracao == (geracoes.Manifesto{}) {
		return falhaSelecao(ctx, err)
	}
	return respostaDoCiclo(r, err)
}

func respostaDoCiclo(r ciclomanutencao.ResultadoElegivel, err error) (resposta, int) {
	s := resposta{Atualizacao: &retratoCiclo{
		RecuperacaoConfirmada: r.Recuperacao.Desfecho == execucao.Aplicado,
		Estado:                r.Atualizacao.Estado, Motivo: r.Atualizacao.Motivo,
	}}
	if r.Backup.CatalogoDropbox != nil {
		s.Conjunto = &r.Backup.Conjunto
	}
	if err != nil {
		s.Resultado = respostaDaFalha(err).Resultado
		if errors.Is(err, execucao.ErrPendente) {
			s.Resultado = "operacao_incerta"
		}
		return s, 3
	}
	switch r.Atualizacao.Estado {
	case implantacao.Confirmado:
		s.Resultado = "atualizacao_confirmada"
		return s, 0
	case implantacao.Inconclusivo:
		s.Resultado = "operacao_incerta"
	case implantacao.Deferido:
		s.Resultado = "atualizacao_deferida"
		if s.Conjunto == nil {
			switch agenda.Decisao(r.Atualizacao.Motivo) {
			case agenda.ForaDaJanela, agenda.Encerrada, agenda.Aguardar:
				s.Resultado = r.Atualizacao.Motivo
				return s, 0
			}
		}
	default:
		s.Resultado = "operacao_recusada"
	}
	return s, 3
}
