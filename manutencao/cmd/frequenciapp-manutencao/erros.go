// Tipos de falha da CLI, com código estável e mensagem curta em português.
package main

const (
	codigoSucesso     = 0
	codigoOperacional = 1
	codigoUso         = 2
	codigoTrava       = 3
	codigoRecusa      = 4
)

type falha struct {
	codigo   int
	motivo   string
	mensagem string
	dica     string
	dados    map[string]any
}

func (f *falha) Error() string {
	return f.mensagem
}

func novaFalha(codigo int, motivo, mensagem string) *falha {
	return &falha{codigo: codigo, motivo: motivo, mensagem: mensagem}
}

func falhaComDica(codigo int, motivo, mensagem, dica string) *falha {
	return &falha{codigo: codigo, motivo: motivo, mensagem: mensagem, dica: dica}
}

func comoFalha(erro error) *falha {
	if f, ok := erro.(*falha); ok {
		return f
	}
	return novaFalha(codigoOperacional, "falha_operacional", erro.Error())
}

func falhaEstadoIncerto(mensagem, dica string) *falha {
	return falhaComDica(codigoOperacional, "estado_incerto", mensagem, dica)
}

func combinarFalha(principal, limpeza error) error {
	if limpeza == nil {
		return principal
	}
	if f, ok := limpeza.(*falha); ok && f.motivo == "estado_incerto" {
		return f
	}
	if principal == nil {
		return limpeza
	}
	return principal
}
