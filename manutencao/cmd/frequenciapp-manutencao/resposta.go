// Envelope de saída estável para humanos e para máquinas.
package main

type resposta struct {
	Esquema  int            `json:"esquema"`
	Ok       bool           `json:"ok"`
	Comando  string         `json:"comando"`
	Codigo   int            `json:"codigo"`
	Motivo   string         `json:"motivo"`
	Mensagem string         `json:"mensagem"`
	Dados    map[string]any `json:"dados,omitempty"`
}

func respostaOk(comando, mensagem string, dados map[string]any) resposta {
	return resposta{
		Esquema:  1,
		Ok:       true,
		Comando:  comando,
		Codigo:   codigoSucesso,
		Motivo:   "ok",
		Mensagem: mensagem,
		Dados:    dados,
	}
}

func respostaFalha(comando string, f *falha) resposta {
	return resposta{
		Esquema:  1,
		Ok:       false,
		Comando:  comando,
		Codigo:   f.codigo,
		Motivo:   f.motivo,
		Mensagem: f.mensagem,
		Dados:    f.dados,
	}
}
