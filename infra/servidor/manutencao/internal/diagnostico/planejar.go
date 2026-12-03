// Combina comparação de Compose com inventários de migração já exportados.
package diagnostico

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

// Atualizacao é o diagnóstico de configuração e migrações de uma atualização.
type Atualizacao struct {
	Versao          int         `json:"versao"`
	Resultado       string      `json:"resultado"`
	Compose         string      `json:"compose"`
	Migracoes       lote.Classe `json:"migracoes,omitempty"`
	QuantidadeNovas int         `json:"quantidade_novas"`
	AutorizaMutacao bool        `json:"autoriza_mutacao"`
}

// PlanejarAtualizacao combina a comparação de Compose com o inventário exportado.
func PlanejarAtualizacao(base, alvo, inventario string) (Atualizacao, int) {
	c, codigo := CompararCompose(base, alvo)
	r := Atualizacao{Versao: 1, Resultado: c.Resultado, Compose: c.Resultado}
	if codigo != 0 {
		return r, codigo
	}
	r.Resultado = "inventario_invalido"
	b, err := ler(os.OpenFile, inventario, limiteInventario)
	if err != nil {
		return r, CodigoInvalido
	}
	if _, err := decodificar(b); err != nil {
		return r, CodigoInvalido
	}
	var i inventariosDeAtualizacao
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	if err := d.Decode(&i); err != nil {
		return r, CodigoInvalido
	}
	m := lote.Classificar(i.Base, i.Alvo, i.Historico)
	r.Migracoes = m.Classe
	r.QuantidadeNovas = len(m.Novas)
	r.Resultado = string(m.Classe)
	switch m.Classe {
	case lote.RevisaoInvalida, lote.InventarioInvalido:
		return r, CodigoInvalido
	case lote.SemMigracoesNovas:
		return r, 0
	default:
		return r, CodigoDivergente
	}
}
