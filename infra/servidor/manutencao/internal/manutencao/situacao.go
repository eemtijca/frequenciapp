// Consulta o perfil e o estado conhecido sem efeito.
package manutencao

import (
	"fmt"
	"io"
	"time"
)

type pendencia struct {
	Tentativa      string `json:"tentativa"`
	Operacao       string `json:"operacao"`
	Conjunto       string `json:"conjunto,omitempty"`
	Origem         string `json:"origem,omitempty"`
	Destino        string `json:"destino,omitempty"`
	DestinoBanco   string `json:"destinoBanco,omitempty"`
	DestinoCluster string `json:"destinoCluster,omitempty"`
	Efeito         string `json:"efeito,omitempty"`
	Erro           string `json:"erro,omitempty"`
}

type resumoConjunto struct {
	Tentativa          string     `json:"tentativa"`
	Operacao           string     `json:"operacao"`
	Conjunto           string     `json:"conjunto"`
	ReciboSHA256       string     `json:"reciboSha256,omitempty"`
	Formato            string     `json:"formato"`
	CapturaIniciadaEm  time.Time  `json:"captura_iniciada_em"`
	IdadeSegundos      int64      `json:"idade_segundos"`
	Local              string     `json:"local"`
	Remoto             string     `json:"remoto"`
	RemotoConfirmadoEm *time.Time `json:"remoto_confirmado_em"`
	Conciliado         bool       `json:"conciliado,omitempty"`
	Efeito             string     `json:"efeito,omitempty"`
}

func resumo(e Estado, agora time.Time) resumoConjunto {
	idade := int64(0)
	if !e.CapturaIniciadaEm.IsZero() && agora.After(e.CapturaIniciadaEm) {
		idade = int64(agora.Sub(e.CapturaIniciadaEm).Seconds())
	}
	return resumoConjunto{Tentativa: e.Tentativa, Operacao: operacaoDe(e), Conjunto: e.Conjunto,
		ReciboSHA256: e.ReciboSHA256, Formato: e.Formato, CapturaIniciadaEm: e.CapturaIniciadaEm, IdadeSegundos: idade,
		Local: e.Local, Remoto: e.Remoto, RemotoConfirmadoEm: e.RemotoConfirmadoEm, Conciliado: e.Conciliado, Efeito: e.Efeito}
}

func executarSituacao(args []string, saida, erros io.Writer) int {
	fs := novoFlagSet("situacao")
	fs.Bool("json", false, "saída JSON")
	jsonSaida := contemJSON(args)
	if fs.Parse(args) != nil || fs.NArg() != 0 {
		return emitir("situacao", falha(2, "uso_invalido", "Uso: frequenciapp-manutencao-lab situacao [--json]"), jsonSaida, saida, erros)
	}
	p, err := carregarPerfil()
	if err != nil {
		return emitir("situacao", falha(3, "perfil_nao_autorizado", "Perfil de manutenção inválido ou não autorizado."), jsonSaida, saida, erros)
	}
	estados, inventario, err := lerEstados(p)
	if err != nil {
		inventario = estadoDesconhecido
		estados = nil
	}
	agora := time.Now().UTC()
	dados := map[string]any{
		"perfil":            p.Nome,
		"versao_motor":      VersaoMotor,
		"revisao":           Revisao,
		"estado_build":      estadoBuild(),
		"observado_em":      agora,
		"ultimo_local":      nil,
		"ultimo_remoto":     nil,
		"estado_inventario": inventario,
		"pendencias":        make([]pendencia, 0),
	}
	ultimoLocal := ultimoConfirmado(estados, "local")
	if ultimoLocal != nil {
		dados["ultimo_local"] = resumo(*ultimoLocal, agora)
	}
	ultimoRemoto := ultimoConfirmado(estados, "remoto")
	if ultimoRemoto != nil {
		dados["ultimo_remoto"] = resumo(*ultimoRemoto, agora)
	}
	pendencias := make([]pendencia, 0)
	for _, e := range estados {
		if !e.emPendencia() {
			continue
		}
		pendencias = append(pendencias, pendencia{Tentativa: e.Tentativa, Operacao: operacaoDe(e),
			Conjunto: e.Conjunto, Origem: e.Origem, Destino: e.Destino, DestinoBanco: e.DestinoBanco,
			DestinoCluster: e.DestinoCluster, Efeito: e.Efeito, Erro: e.Erro})
	}
	dados["pendencias"] = pendencias
	conciliadas := make([]pendencia, 0)
	for _, e := range estados {
		if !e.Conciliado {
			continue
		}
		conciliadas = append(conciliadas, pendencia{Tentativa: e.Tentativa, Operacao: operacaoDe(e),
			Conjunto: e.Conjunto, Origem: e.Origem, Destino: e.Destino, DestinoBanco: e.DestinoBanco,
			DestinoCluster: e.DestinoCluster, Efeito: e.Efeito, Erro: e.Erro})
	}
	dados["conciliadas"] = conciliadas
	mensagem := fmt.Sprintf("Situação de %s: inventário %s; %d pendência(s).", p.Nome, inventario, len(pendencias))
	if ultimoLocal != nil {
		mensagem += fmt.Sprintf(" Último local: %s (%ds).", ultimoLocal.Conjunto, resumo(*ultimoLocal, agora).IdadeSegundos)
	}
	if ultimoRemoto != nil {
		mensagem += fmt.Sprintf(" Último remoto: %s (%ds).", ultimoRemoto.Conjunto, resumo(*ultimoRemoto, agora).IdadeSegundos)
	}
	r := resultado{Codigo: 0, Motivo: "situacao", Mensagem: mensagem, Dados: dados}
	if inventario == estadoDesconhecido {
		r.Codigo = 3
		r.Motivo = "inventario_desconhecido"
		r.Mensagem = "Inventário de backups desconhecido; consulte o perfil e o estado."
	}
	return emitir("situacao", r, jsonSaida, saida, erros)
}
