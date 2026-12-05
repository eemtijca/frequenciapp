// Compara a configuração efetiva do Compose sem expor os valores comparados.
package diagnostico

import (
	"os"
	"reflect"
)

// Compose é o resultado da comparação de modelos resolvidos.
type Compose struct {
	Versao          int    `json:"versao"`
	Resultado       string `json:"resultado"`
	AutorizaMutacao bool   `json:"autoriza_mutacao"`
}

// CompararCompose compara dois modelos resolvidos sem resolver o Compose.
func CompararCompose(base, alvo string) (Compose, int) {
	r := Compose{Versao: 1, Resultado: "entrada_invalida"}
	a, imgA, e := modeloCompose(base)
	if e != nil {
		return r, CodigoInvalido
	}
	b, imgB, e := modeloCompose(alvo)
	if e != nil {
		return r, CodigoInvalido
	}
	if !reflect.DeepEqual(a, b) {
		r.Resultado = "configuracao_diferente"
		return r, CodigoDivergente
	}
	r.Resultado = "igual"
	if imgA != imgB {
		r.Resultado = "imagem_do_app"
	}
	return r, 0
}

func modeloCompose(caminho string) (map[string]any, string, error) {
	b, e := ler(os.OpenFile, caminho, limiteCompose)
	if e != nil {
		return nil, "", e
	}
	m, e := decodificar(b)
	if e != nil {
		return nil, "", e
	}
	nome, _ := m["name"].(string)
	servicos, ok := m["services"].(map[string]any)
	if nome == "" || !ok {
		return nil, "", errEntrada
	}
	for _, servico := range servicos {
		if _, ok = servico.(map[string]any); !ok {
			return nil, "", errEntrada
		}
	}
	app, ok := servicos["app"].(map[string]any)
	if !ok {
		return nil, "", errEntrada
	}
	if _, ok = servicos["db"]; !ok {
		return nil, "", errEntrada
	}
	imagem, ok := app["image"].(string)
	if !ok || imagem == "" {
		return nil, "", errEntrada
	}
	delete(app, "image")
	if env, existe := app["environment"]; existe {
		a, ok := env.(map[string]any)
		if !ok {
			return nil, "", errEntrada
		}
		for _, k := range []string{"FILA_TIPOS_HABILITADOS", "NOMINATIM_URL", "OSRM_URL"} {
			if v, ok := a[k].(string); ok && v == "" {
				delete(a, k)
			}
		}
		if len(a) == 0 {
			delete(app, "environment")
		}
	}
	return m, imagem, nil
}
