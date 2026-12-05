// Combina comparação de Compose com inventários de migração já exportados.
package main

import (
	"bytes"
	"encoding/json"
	"os"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
)

const limiteInventario = 16 << 20

type inventariosDeAtualizacao struct {
	Base      lote.Inventario `json:"base"`
	Alvo      lote.Inventario `json:"alvo"`
	Historico []lote.Registro `json:"historico"`
}

type diagnosticoAtualizacao struct {
	Versao          int         `json:"versao"`
	Resultado       string      `json:"resultado"`
	Compose         string      `json:"compose"`
	Migracoes       lote.Classe `json:"migracoes,omitempty"`
	QuantidadeNovas int         `json:"quantidade_novas"`
	AutorizaMutacao bool        `json:"autoriza_mutacao"`
}

func planejarAtualizacao(base, alvo, inventario string) (diagnosticoAtualizacao, int) {
	c, codigo := compararCompose(base, alvo)
	r := diagnosticoAtualizacao{Versao: 1, Resultado: c.Resultado, Compose: c.Resultado}
	if codigo != 0 {
		return r, codigo
	}
	r.Resultado = "inventario_invalido"
	b, err := ler(os.OpenFile, inventario, limiteInventario)
	if err != nil {
		return r, invalido
	}
	if _, err := decodificar(b); err != nil {
		return r, invalido
	}
	var i inventariosDeAtualizacao
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	if err := d.Decode(&i); err != nil {
		return r, invalido
	}
	m := lote.Classificar(i.Base, i.Alvo, i.Historico)
	r.Migracoes = m.Classe
	r.QuantidadeNovas = len(m.Novas)
	r.Resultado = string(m.Classe)
	switch m.Classe {
	case lote.RevisaoInvalida, lote.InventarioInvalido:
		return r, invalido
	case lote.SemMigracoesNovas:
		return r, 0
	default:
		return r, divergente
	}
}
