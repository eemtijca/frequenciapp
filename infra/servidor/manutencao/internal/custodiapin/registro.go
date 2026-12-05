// Define o formato canônico que o custodiante publica e o leitor verifica.
package custodiapin

import (
	"bytes"
	"encoding/json"
)

const (
	NomeFixacao   = "fixacao.json"
	NomeConclusao = "conclusao.json"
)

// Registro representa os bytes canônicos da fixação ou da conclusão.
type Registro struct {
	Versao   int
	Vinculo  Vinculo
	Desfecho *Desfecho       `json:",omitempty"`
	Terminal *ReciboTerminal `json:",omitempty"`
}

// ReciboTerminal vincula o desfecho aplicado aos bytes exatos do journal. Não
// é uma autorização, nem substitui a leitura protegida numa nova confirmação.
type ReciboTerminal struct {
	Operacao, PlanoSHA256, RegistroSHA256 string
	Desfecho                              Desfecho
}

func (r ReciboTerminal) valido(v Vinculo) bool {
	return operacaoTerminal.MatchString(r.Operacao) && padraoHash.MatchString(r.PlanoSHA256) && padraoHash.MatchString(r.RegistroSHA256) &&
		r.Desfecho.Valido(v) && r.Desfecho.Situacao == "aplicado"
}

func decodificarConclusao(b []byte, v Vinculo) (Estado, error) {
	var r Registro
	if json.Unmarshal(b, &r) != nil {
		return Estado{}, ErrCustodia
	}
	var e Estado
	esperado := Registro{Versao: r.Versao, Vinculo: v}
	switch r.Versao {
	case 1: // Compatibilidade de leitura; não qualifica como recibo terminal.
		if r.Desfecho == nil || !r.Desfecho.Valido(v) {
			return e, ErrCustodia
		}
		esperado.Desfecho, e.Desfecho = r.Desfecho, r.Desfecho
	case 2:
		if r.Terminal == nil || !r.Terminal.valido(v) {
			return e, ErrCustodia
		}
		esperado.Terminal, e.Terminal, e.Desfecho = r.Terminal, r.Terminal, &r.Terminal.Desfecho
	default:
		return e, ErrCustodia
	}
	if canonico, err := json.Marshal(esperado); err != nil || !bytes.Equal(b, canonico) {
		return Estado{}, ErrCustodia
	}
	return e, nil
}
