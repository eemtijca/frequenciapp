package manutencao

import (
	"io"
	"time"
)

type resumoConjunto struct {
	Conjunto           string     `json:"conjunto"`
	Formato            string     `json:"formato"`
	CapturaIniciadaEm  time.Time  `json:"captura_iniciada_em"`
	Local              string     `json:"local"`
	Remoto             string     `json:"remoto"`
	RemotoConfirmadoEm *time.Time `json:"remoto_confirmado_em"`
}

func resumo(e Estado) resumoConjunto {
	return resumoConjunto{Conjunto: e.Conjunto, Formato: e.Formato, CapturaIniciadaEm: e.CapturaIniciadaEm,
		Local: e.Local, Remoto: e.Remoto, RemotoConfirmadoEm: e.RemotoConfirmadoEm}
}

func executarSituacao(args []string, saida, erros io.Writer) int {
	fs := novoFlagSet("situacao")
	jsonSaida := fs.Bool("json", false, "saída JSON")
	if fs.Parse(args) != nil || fs.NArg() != 0 {
		return emitir("situacao", falha(2, "uso_invalido", "Uso: frequenciapp-manutencao situacao [--json]"), *jsonSaida, saida, erros)
	}
	p, err := carregarPerfil()
	if err != nil {
		return emitir("situacao", falha(3, "perfil_nao_autorizado", "Perfil de manutenção inválido ou não autorizado."), *jsonSaida, saida, erros)
	}
	estados, inventario, err := lerEstados(p)
	if err != nil {
		inventario = estadoDesconhecido
		estados = nil
	}
	dados := map[string]any{
		"perfil":            p.Nome,
		"versao_motor":      VersaoMotor,
		"revisao":           Revisao,
		"observado_em":      time.Now().UTC(),
		"ultimo_local":      nil,
		"ultimo_remoto":     nil,
		"estado_inventario": inventario,
		"pendencias":        []string{},
	}
	if u := ultimoConfirmado(estados, "local"); u != nil {
		dados["ultimo_local"] = resumo(*u)
	}
	if u := ultimoConfirmado(estados, "remoto"); u != nil {
		dados["ultimo_remoto"] = resumo(*u)
	}
	var pendencias []string
	for _, e := range estados {
		if e.Conjunto == "" || e.Local == estadoIncerto || e.Remoto == estadoIncerto {
			pendencias = append(pendencias, e.Tentativa)
		}
	}
	dados["pendencias"] = pendencias
	r := resultado{Codigo: 0, Motivo: "situacao", Mensagem: "Situação consultada.", Dados: dados}
	if inventario == estadoDesconhecido {
		r.Codigo = 3
		r.Motivo = "inventario_desconhecido"
		r.Mensagem = "Inventário de backups desconhecido; consulte o perfil e o estado."
	}
	return emitir("situacao", r, *jsonSaida, saida, erros)
}
