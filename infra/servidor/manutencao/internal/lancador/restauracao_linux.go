// Admite somente a restauração explicitamente vinculada a uma prova protegida.
package lancador

import (
	"context"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

type pedidoRestauracao struct {
	formato  string
	conjunto copia.Conjunto
}

// O plano é resolvido por uma fonte independente, em leitura, sem abrir
// conexão com a origem ou o destino. A fonte deve conferir o recibo fora
// do armazenamento, os pinos físicos do destino descartável e o material
// de decifra, mantidos sob sua custódia. Em legado, atesta também a origem.
// A primeira resolução só monta o plano; a admissão o relê sob o flock.
type origemRestauracao struct {
	selecionar func(context.Context, rotina.Adocao, pedidoRestauracao) (planoRestauracao, error)
	observar   rotina.ObservarRecuperacao
}

type planoRestauracao struct {
	conjunto copia.Conjunto
	legado   copia.PinosLegado
	banco    copia.Banco
	chaveiro string
	age      rotina.CifraRecuperacaoAge
}

func restaurar(ctx context.Context, pedido pedidoRestauracao, a rotina.Adocao, conferir rotina.ConferirAdocao, origem origemRestauracao) error {
	if a.Pausada || origem.selecionar == nil || origem.observar == nil {
		return rotina.ErrAutoridade
	}
	plano, err := origem.selecionar(ctx, a, pedido)
	if err != nil || plano.conjunto != pedido.conjunto || plano.banco.Senha != "" {
		return rotina.ErrAutoridade
	}
	if pedido.formato == "legado" {
		if plano.legado.Conjunto != plano.conjunto || plano.legado.Origem == (copia.OrigemLegado{}) {
			return rotina.ErrAutoridade
		}
	} else if plano.legado != (copia.PinosLegado{}) {
		return rotina.ErrAutoridade
	}
	recuperacao := rotina.AdocaoRecuperacao{Origem: a, Banco: plano.banco, ChaveiroRecuperacao: plano.chaveiro, Age: plano.age}
	if plano.age != (rotina.CifraRecuperacaoAge{}) {
		// A cifra deste recibo foi escolhida pela autoridade de recuperação,
		// sem trocar a configuração de geração de backup nem tentar fallback.
		recuperacao.Origem.BinarioGPG, recuperacao.Origem.ChaveiroGPG, recuperacao.Origem.DestinatarioGPG = "", "", ""
	}
	validar := func(ctx context.Context, adocao rotina.AdocaoRecuperacao) error {
		if adocao != recuperacao || conferir(ctx, a) != nil {
			return rotina.ErrAutoridade
		}
		atual, err := origem.selecionar(ctx, a, pedido)
		if err != nil || atual != plano {
			return rotina.ErrAutoridade
		}
		return ctx.Err()
	}
	if pedido.formato == "legado" {
		_, err := rotina.RestaurarLocalLegado(ctx, recuperacao, plano.legado, func(ctx context.Context, adotada rotina.AdocaoRecuperacao, p copia.PinosLegado) error {
			if p != plano.legado {
				return rotina.ErrAutoridade
			}
			return validar(ctx, adotada)
		}, origem.observar)
		return err
	}
	_, err = rotina.RestaurarLocal(ctx, recuperacao, plano.conjunto, func(ctx context.Context, adotada rotina.AdocaoRecuperacao, digest string) error {
		if digest != plano.conjunto.ReciboSHA256 {
			return rotina.ErrAutoridade
		}
		return validar(ctx, adotada)
	}, origem.observar)
	return err
}
