// Valida o modelo resolvido e projeta apenas os recursos da partida do app.
package implantacao

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

var (
	projetoValido  = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,62}$`)
	nomeValido     = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$`)
	revisaoValida  = regexp.MustCompile(`^[a-f0-9]{40}$`)
	hashValido     = regexp.MustCompile(`^[a-f0-9]{64}$`)
	imagemIDValido = regexp.MustCompile(`^sha256:[a-f0-9]{64}$`)
	// Exige registry explícito e referência por digest, sem tag nem porta implícita.
	referenciaValida = regexp.MustCompile(`^[a-z0-9][a-z0-9.-]*\.[a-z0-9-]+(?::[0-9]{1,5})?/[a-z0-9]+(?:[._/-][a-z0-9]+)*@sha256:[a-f0-9]{64}$`)
	errModelo        = errors.New("configuração Compose não conferida")
	errDeriva        = errors.New("configuração fora da troca exclusiva do app")
)

// DecodificarConfigCompose obtém o JSON efetivo do renderer qualificado de
// `compose config --format json` sem --no-interpolate. O renderer v5.5.1
// duplica todos os dólares ao reemitir o modelo já interpolado.
func DecodificarConfigCompose(versao string, b []byte) (string, error) {
	if versao != "5.5.1" || len(b) == 0 || len(b) > 8<<20 || !utf8.Valid(b) {
		return "", errModelo
	}
	var efetivo strings.Builder
	efetivo.Grow(len(b))
	for i := 0; i < len(b); i++ {
		efetivo.WriteByte(b[i])
		if b[i] == '$' {
			if i+1 >= len(b) || b[i+1] != '$' {
				return "", errModelo
			}
			i++
		}
	}
	texto := efetivo.String()
	if decodificar(texto) == nil {
		return "", errModelo
	}
	return texto, nil
}

// Preparar compara os modelos e fixa uma projeção somente do app. O modelo
// base é a autoridade confiável, não um arquivo selecionado pela imagem alvo.
func Preparar(c Configuracao) (Plano, error) {
	if !projetoValido.MatchString(c.Projeto) || !revisaoValida.MatchString(c.Base) || !revisaoValida.MatchString(c.Alvo) || c.Base == c.Alvo {
		return Plano{}, errModelo
	}
	base, appBase, _, e := lerModelo(c.BaseJSON, c.Projeto, c.Base)
	if e != nil {
		return Plano{}, e
	}
	alvo, appAlvo, ref, e := lerModelo(c.AlvoJSON, c.Projeto, c.Alvo)
	if e != nil || len(ref) > 255 || !referenciaValida.MatchString(ref) {
		return Plano{}, errModelo
	}
	baseNormal, e := serializar(mapaComApp(base, appBase))
	if e != nil {
		return Plano{}, e
	}
	if !reflect.DeepEqual(mapaComApp(base, appBase), mapaComApp(alvo, appAlvo)) {
		return Plano{}, errDeriva
	}

	// Mesmo recursos inativos podem ser criados se fizerem parte do projeto
	// entregue ao Compose. Não transmitimos volumes ou redes gerenciadas.
	redes, nomes, e := redesExternas(alvo, appAlvo)
	if e != nil {
		return Plano{}, e
	}
	appAlvo["image"] = ref
	appAlvo["environment"].(map[string]any)["COMMIT_SHA"] = c.Alvo
	delete(appAlvo, "depends_on")
	proj := map[string]any{"name": c.Projeto, "services": map[string]any{"app": appAlvo}, "networks": redes}
	bytes, e := serializar(escaparInterpolacao(proj))
	if e != nil {
		return Plano{}, e
	}
	protegidos := []string{"db"}
	servicos := alvo["services"].(map[string]any)
	for _, proxy := range []string{"caddy", "nginx"} {
		if _, existe := servicos[proxy]; existe {
			protegidos = append(protegidos, proxy)
		}
	}
	return Plano{vinculo: Vinculo{Projeto: c.Projeto, Base: c.Base, Alvo: c.Alvo, Referencia: ref, SHA256ModeloBase: soma(baseNormal), SHA256ModeloAlvo: soma(bytes)}, base: string(baseNormal), modelo: string(bytes), redes: nomes, protegidos: protegidos}, nil
}

func mapaComApp(m, app map[string]any) map[string]any {
	r := maps.Clone(m)
	servicos := maps.Clone(m["services"].(map[string]any))
	servicos["app"] = app
	r["services"] = servicos
	return r
}

func lerModelo(texto, projeto, revisao string) (map[string]any, map[string]any, string, error) {
	m := decodificar(texto)
	if m == nil || m["name"] != projeto {
		return nil, nil, "", errModelo
	}
	servicos, ok := m["services"].(map[string]any)
	if !ok {
		return nil, nil, "", errModelo
	}
	for nome, valor := range servicos {
		if _, ok := valor.(map[string]any); !nomeValido.MatchString(nome) || !ok {
			return nil, nil, "", errModelo
		}
	}
	app, ok := servicos["app"].(map[string]any)
	if !ok || servicos["db"] == nil {
		return nil, nil, "", errModelo
	}
	image, _ := app["image"].(string)
	if image == "" {
		return nil, nil, "", errModelo
	}
	// Compose 5.5.1 renderiza o entrypoint omitido como null. Ambos
	// preservam o da imagem; valores explícitos continuam fora da lista.
	if app["entrypoint"] == nil {
		delete(app, "entrypoint")
	}
	for campo := range app {
		switch campo {
		case "image", "build", "command", "environment", "depends_on", "networks", "healthcheck", "restart", "cap_drop", "security_opt", "logging", "stop_grace_period", "platform":
		default:
			return nil, nil, "", errDeriva
		}
	}
	if !reflect.DeepEqual(app["command"], []any{"./docker/app/entrypoint.sh"}) ||
		!reflect.DeepEqual(app["cap_drop"], []any{"ALL"}) ||
		!reflect.DeepEqual(app["security_opt"], []any{"no-new-privileges:true"}) {
		return nil, nil, "", errModelo
	}
	saude, ok := app["healthcheck"].(map[string]any)
	if !ok || (saude["disable"] != nil && saude["disable"] != false) {
		return nil, nil, "", errModelo
	}
	sonda, ok := saude["test"].([]any)
	if !ok || len(sonda) < 2 || (sonda[0] != "CMD" && sonda[0] != "CMD-SHELL") {
		return nil, nil, "", errModelo
	}
	for _, arg := range sonda {
		if s, ok := arg.(string); !ok || s == "" {
			return nil, nil, "", errModelo
		}
	}
	env, ok := app["environment"].(map[string]any)
	if !ok || env["MIGRAR_NA_PARTIDA"] != "false" || env["MIGRACAO_AUTOMATICA"] != "false" || env["COMMIT_SHA"] != revisao {
		return nil, nil, "", errModelo
	}
	for _, v := range env {
		if _, ok := v.(string); !ok {
			return nil, nil, "", errModelo
		}
	}
	for k, v := range map[string]string{"ADMIN_EMAIL": "", "ADMIN_SENHA": "", "ADMIN_NOME": "", "MIGRACAO_LOTE_APROVADO": "", "MIGRACAO_MANUAL_PROTEGIDA": "false"} {
		if atual, existe := env[k]; existe && atual != v {
			return nil, nil, "", errModelo
		}
		env[k] = v
	}
	for _, k := range []string{"FILA_TIPOS_HABILITADOS", "NOMINATIM_URL", "OSRM_URL"} {
		if _, existe := env[k]; !existe {
			// Equivale ao vazio na aplicação e neutraliza defaults OCI do alvo.
			env[k] = ""
		}
	}
	delete(env, "COMMIT_SHA")
	delete(app, "image")
	delete(app, "build") // Nenhuma receita de build entra no comando de aplicação.
	return m, app, image, nil
}

func redesExternas(modelo, app map[string]any) (map[string]any, []string, error) {
	ligacoes, ok := app["networks"].(map[string]any)
	redes, definidas := modelo["networks"].(map[string]any)
	if !ok || !definidas || len(ligacoes) == 0 {
		return nil, nil, errModelo
	}
	externas := make(map[string]any, len(ligacoes))
	nomes := make(map[string]bool, len(ligacoes))
	for chave := range ligacoes {
		rede, ok := redes[chave].(map[string]any)
		nome, _ := rede["name"].(string)
		if !ok || !nomeValido.MatchString(chave) || !nomeValido.MatchString(nome) || nomes[nome] {
			return nil, nil, errModelo
		}
		nomes[nome] = true
		externas[chave] = map[string]any{"name": nome, "external": true}
	}
	return externas, slices.Sorted(maps.Keys(nomes)), nil
}

func serializar(v any) ([]byte, error) {
	b, e := json.Marshal(v)
	if e != nil {
		return nil, errModelo
	}
	return b, nil
}

func soma(b []byte) string {
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

// Compose interpola valores de novo ao receber a projeção. Não interpola
// chaves. Duplica dólares para que valores já resolvidos sejam literais.
func escaparInterpolacao(v any) any {
	switch x := v.(type) {
	case string:
		return strings.ReplaceAll(x, "$", "$$")
	case map[string]any:
		for k, campo := range x {
			x[k] = escaparInterpolacao(campo)
		}
	case []any:
		for i, campo := range x {
			x[i] = escaparInterpolacao(campo)
		}
	}
	return v
}

func decodificar(texto string) map[string]any {
	if len(texto) > 2*1024*1024 || !utf8.ValidString(texto) {
		return nil
	}
	d := json.NewDecoder(strings.NewReader(texto))
	d.UseNumber()
	v, e := valorJSON(d, 0)
	if e != nil {
		return nil
	}
	if _, e = d.Token(); e != io.EOF {
		return nil
	}
	m, _ := v.(map[string]any)
	return m
}

// Impede que chaves duplicadas mudem de significado entre leitores de JSON/YAML.
func valorJSON(d *json.Decoder, profundidade int) (any, error) {
	if profundidade > 40 {
		return nil, errModelo
	}
	t, e := d.Token()
	if e != nil {
		return nil, errModelo
	}
	switch t {
	case json.Delim('{'):
		m := map[string]any{}
		for d.More() {
			chave, e := d.Token()
			k, ok := chave.(string)
			if e != nil || !ok {
				return nil, errModelo
			}
			if _, repetida := m[k]; repetida {
				return nil, errModelo
			}
			if m[k], e = valorJSON(d, profundidade+1); e != nil {
				return nil, e
			}
		}
		if fim, e := d.Token(); e != nil || fim != json.Delim('}') {
			return nil, errModelo
		}
		return m, nil
	case json.Delim('['):
		lista := []any{}
		for d.More() {
			v, e := valorJSON(d, profundidade+1)
			if e != nil {
				return nil, e
			}
			lista = append(lista, v)
		}
		if fim, e := d.Token(); e != nil || fim != json.Delim(']') {
			return nil, errModelo
		}
		return lista, nil
	default:
		return t, nil
	}
}
