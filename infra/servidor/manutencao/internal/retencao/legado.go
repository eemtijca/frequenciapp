// Planeja candidatos dos conjuntos planos legados sem realizar I/O.
package retencao

import (
	"errors"
	"slices"
	"strings"
	"time"
)

// EstadoLegado é a projeção independente da autoridade administrativa no mesmo
// retrato do catálogo e da observação. SemPendencias deve ser comprovado, não
// inferido da ausência de arquivos no diretório das cópias. Vigente referencia
// o nome e o SHA-256 do recibo vigente, não os bytes do ponteiro de estado.
type EstadoLegado struct {
	Escopo        Escopo
	SemPendencias bool
	Pins          Pins
	Vigente       Artefato
}

// PlanejarLegado compara um catálogo exclusivamente do produtor legado com
// os filhos diretos do diretório plano local. A autoridade deve comprovar o
// domínio do catálogo; a forma da data não identifica o produtor. Não passe
// um catálogo misto nem omita seus recibos para obter um plano. O resultado
// é diagnóstico e não autoriza expurgo.
func PlanejarLegado(p Politica, c Catalogo, o Observacao, e EstadoLegado) (Plano, error) {
	if err := validarPolitica(p); err != nil {
		return Plano{}, err
	}
	if p.Copia != Local || !e.SemPendencias || e.Escopo != p.Escopo || !e.Pins.Completos || !c.Completo {
		return Plano{}, errors.New("Estado administrativo, pins ou catálogo plano não comprovados.")
	}
	registros := make(map[string]registro, len(c.Recibos))
	for _, recibo := range c.Recibos {
		r, err := lerReciboNoFormato(recibo, true)
		if err != nil {
			return Plano{}, err
		}
		if _, existe := registros[r.Base]; existe {
			return Plano{}, errors.New("Catálogo plano contém base repetida.")
		}
		registros[r.Base] = r
	}
	return planejarRegistrosLegados(p, registros, o, e)
}

// Decide sobre o catálogo já validado, indexado pela base canônica de cada recibo.
func planejarRegistrosLegados(p Politica, registros map[string]registro, o Observacao, e EstadoLegado) (Plano, error) {
	membros, err := validarObservacao(p, o)
	if err != nil {
		return Plano{}, err
	}
	var confirmados []registro
	for _, r := range registros {
		if r.escopo == p.Escopo && !r.em.After(o.Em) && r.disponivel(membros) {
			confirmados = append(confirmados, r)
		}
	}
	for nome := range membros {
		if base, ok := strings.CutSuffix(nome, sufixoRecibo); ok && baseValida(base) {
			if _, existe := registros[base]; !existe {
				return Plano{}, errors.New("Recibo observado sem referência no catálogo plano.")
			}
		}
	}
	base, _ := strings.CutSuffix(e.Vigente.Nome, sufixoRecibo)
	v, existe := registros[base]
	if !existe || v.escopo != p.Escopo || v.em.After(o.Em) ||
		v.Membros[len(v.Membros)-1] != e.Vigente || !v.disponivel(membros) {
		return Plano{}, errors.New("Conjunto vigente não comprovado pelo catálogo e pela observação.")
	}
	// O vigente comprovado garante que há pelo menos um registro confirmado.
	maisRecente := slices.MinFunc(confirmados, compararMaisRecentes)
	protegidos := map[string]bool{base: true, maisRecente.Base: true}
	for _, base := range e.Pins.Bases {
		r, existe := registros[base]
		if !existe || r.escopo != p.Escopo {
			return Plano{}, errors.New("Pin sem referência no escopo do catálogo plano.")
		}
		protegidos[base] = true
	}
	// Date.now() e os recibos do produtor legado têm precisão de milissegundo.
	p.Agora = p.Agora.Truncate(time.Millisecond)
	return selecionar(p, confirmados, protegidos), nil
}
