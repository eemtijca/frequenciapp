// Confere a configuração efetiva e o destino do app sem exportar o ambiente.
package observacao

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

var identificadorPG = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_]{0,62}$`)

func (q ContratoQualificacao) valido() bool {
	return idValido.MatchString(q.ConfigApp) && idValido.MatchString(q.HostConfigApp) &&
		idValido.MatchString(q.ConfigDB) && idValido.MatchString(q.HostConfigDB) && imagemValida.MatchString(q.ImagemDB) &&
		identificadorPG.MatchString(q.Banco) && identificadorPG.MatchString(q.UsuarioApp) && identificadorPG.MatchString(q.Schema) && q.PortaDB != 0
}

func (q ContratoQualificacao) confere(app, db container) bool {
	hostname := ""
	if q.HostnameAppAutomatico {
		if !idValido.MatchString(app.ID) || app.HostConfig == nil || app.HostConfig.NetworkMode == "host" || strings.HasPrefix(app.HostConfig.NetworkMode, "container:") {
			return false
		}
		hostname = app.ID[:12]
	}
	if !q.valido() || db.Image != q.ImagemDB ||
		!confereConfig(app.configBruto, q.ConfigApp, hostname) || !confereConfig(app.hostBruto, q.HostConfigApp, "") ||
		!confereConfig(db.configBruto, q.ConfigDB, "") || !confereConfig(db.hostBruto, q.HostConfigDB, "") {
		return false
	}
	env := make(map[string]string, len(app.Config.Env))
	for _, item := range app.Config.Env {
		k, v, _ := strings.Cut(item, "=")
		env[k] = v
		// O perfil restrito não aceita fallback do pg nem ambiente do carregador.
		if strings.HasPrefix(k, "PG") || strings.HasPrefix(k, "LD_") || k == "NODE_OPTIONS" {
			return false
		}
	}
	if v := env["DATABASE_SCHEMA"]; v != "" && v != q.Schema {
		return false
	}
	return q.confereURL(env["DATABASE_URL"], env["DATABASE_SCHEMA"]) && q.confereURL(env["DIRECT_URL"], env["DATABASE_SCHEMA"])
}

func confereConfig(bruto json.RawMessage, previsto, hostnameAutomatico string) bool {
	hash, ok := hashConfig(bruto, hostnameAutomatico)
	return ok && hash == previsto
}

func hashConfig(bruto json.RawMessage, hostnameAutomatico string) (string, bool) {
	d := json.NewDecoder(bytes.NewReader(bruto))
	d.UseNumber()
	var m map[string]any
	if d.Decode(&m) != nil || m == nil {
		return "", false
	}
	if hostnameAutomatico != "" {
		if observado, ok := m["Hostname"].(string); !ok || observado != hostnameAutomatico {
			return "", false
		}
		m["Hostname"] = ""
	}
	if v, existe := m["Env"]; existe && v != nil {
		raw, ok := v.([]any)
		if !ok {
			return "", false
		}
		env := make([]string, 0, len(raw))
		nomes := map[string]bool{}
		for _, item := range raw {
			s, ok := item.(string)
			k, _, par := strings.Cut(s, "=")
			if !ok || !par || k == "" || nomes[k] || strings.ContainsRune(s, 0) {
				return "", false
			}
			nomes[k] = true
			env = append(env, s)
		}
		slices.Sort(env)
		m["Env"] = env
	}
	b, err := json.Marshal(m)
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:]), err == nil
}

func (q ContratoQualificacao) confereURL(raw, schemaExplicito string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "postgresql" || u.Opaque != "" || u.Fragment != "" || strings.ContainsAny(raw, "#\\\r\n	 ") ||
		u.Host != "db:"+strconv.Itoa(int(q.PortaDB)) || u.EscapedPath() != "/"+q.Banco || u.User == nil || u.User.Username() != q.UsuarioApp {
		return false
	}
	senha, definida := u.User.Password()
	if !definida || senha == "" || strings.ContainsRune(senha, 0) {
		return false
	}
	params, err := url.ParseQuery(u.RawQuery)
	if err != nil {
		return false
	}
	schema := "public"
	for k, v := range params {
		if len(v) != 1 {
			return false
		}
		switch k {
		case "schema":
			if v[0] != q.Schema {
				return false
			}
			schema = v[0]
		default:
			return false
		}
	}
	if schemaExplicito != "" {
		schema = schemaExplicito
	}
	return schema == q.Schema
}
