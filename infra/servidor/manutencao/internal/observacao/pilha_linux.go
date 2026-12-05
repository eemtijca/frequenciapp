// Projeta os campos do wire do Engine usados nas conferências físicas.
package observacao

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/netip"
	"slices"
	"strconv"
	"strings"
)

type infoEngine struct{ ID, DockerRootDir, OSType string }

type resumoContainer struct {
	ID             string `json:"Id"`
	ImageID, State string
	Labels         map[string]string
}

type container struct {
	ID                     string `json:"Id"`
	Image, Name            string
	Config                 *configContainer
	State                  *estadoContainer
	Mounts                 []montagem
	HostConfig             *configHost
	NetworkSettings        *configRede
	configBruto, hostBruto json.RawMessage
}

func (c *container) UnmarshalJSON(dados []byte) error {
	type camposContainer container
	var bruto struct{ Config, HostConfig json.RawMessage }
	if err := json.Unmarshal(dados, (*camposContainer)(c)); err != nil {
		return err
	}
	if err := json.Unmarshal(dados, &bruto); err != nil {
		return err
	}
	c.configBruto, c.hostBruto = bruto.Config, bruto.HostConfig
	return nil
}

type configContainer struct {
	Labels map[string]string
	Env    []string
}

type estadoContainer struct {
	Status, StartedAt                 string
	Running, Paused, Restarting, Dead *bool
	Health                            *struct{ Status string }
}

type montagem struct {
	Type, Name, Source, Destination, Driver string
	RW                                      *bool
}

type configHost struct {
	Privileged, PublishAllPorts                                       *bool
	NetworkMode                                                       string
	PortBindings                                                      json.RawMessage
	Binds, VolumesFrom, Links, ExtraHosts, DNS, DNSSearch, DNSOptions []string
	Mounts                                                            []json.RawMessage
	Tmpfs                                                             map[string]string
}

type configRede struct {
	Networks map[string]endpoint
	Ports    json.RawMessage
}

type endpoint struct {
	NetworkID, EndpointID, IPAddress, GlobalIPv6Address, MacAddress string
	IPPrefixLen                                                     int
	Aliases, DNSNames                                               []string
}

type imagemEngine struct {
	ID          string `json:"Id"`
	RepoDigests []string
	Config      *struct{ Volumes json.RawMessage }
}

type redeEngine struct {
	ID                  string `json:"Id"`
	Name, Scope, Driver string
	Containers          map[string]membroRede
}

type membroRede struct{ Name, EndpointID, MacAddress, IPv4Address, IPv6Address string }

func falso(v *bool) bool { return v != nil && !*v }

func (c container) instancia() Instancia { return Instancia{c.ID, c.State.StartedAt} }

func (c container) confere(r resumoContainer, e Esperado, servico string) bool {
	previsto := e.Servicos[servico]
	if c.ID != r.ID || c.Image != r.ImageID || !strings.HasPrefix(c.Name, "/") || !nomeValido.MatchString(c.Name[1:]) ||
		c.Config == nil || !rotulosConferem(c.Config.Labels, e.Projeto, servico) ||
		c.State == nil || c.State.Status != "running" || c.State.Running == nil || !*c.State.Running ||
		!falso(c.State.Paused) || !falso(c.State.Restarting) || !falso(c.State.Dead) || !inicioValido(c.State.StartedAt) ||
		(previsto.Inicio != "" && previsto.Inicio != c.State.StartedAt) || c.NetworkSettings == nil || len(c.NetworkSettings.Networks) != len(previsto.Redes) {
		return false
	}
	for _, nome := range previsto.Redes {
		ep := c.NetworkSettings.Networks[nome]
		if ep.NetworkID != e.Redes[nome] || !ep.valido() {
			return false
		}
	}
	return true
}

func semObjeto(raw json.RawMessage) bool {
	var m map[string]json.RawMessage
	return len(raw) > 0 && json.Unmarshal(raw, &m) == nil && len(m) == 0
}

func (c container) semPublicacaoOuAtalhos(e Esperado, servico string) bool {
	h := c.HostConfig
	if h == nil || !falso(h.Privileged) || !falso(h.PublishAllPorts) || !semObjeto(h.PortBindings) ||
		len(h.Links)+len(h.ExtraHosts)+len(h.DNS)+len(h.DNSSearch)+len(h.DNSOptions)+len(h.VolumesFrom) != 0 {
		return false
	}
	modoAprovado := false
	for _, rede := range e.Servicos[servico].Redes {
		modoAprovado = modoAprovado || h.NetworkMode == rede || h.NetworkMode == e.Redes[rede]
	}
	if !modoAprovado {
		return false
	}
	var portas map[string][]json.RawMessage
	if len(c.NetworkSettings.Ports) == 0 || json.Unmarshal(c.NetworkSettings.Ports, &portas) != nil {
		return false
	}
	for _, publicacoes := range portas {
		if len(publicacoes) != 0 {
			return false
		}
	}
	return true
}

func (c container) confereApp(e Esperado) bool {
	if c.Image != e.ImagemAppID || c.State.Health == nil || c.State.Health.Status != "healthy" ||
		!c.semPublicacaoOuAtalhos(e, "app") || c.Mounts == nil || len(c.Mounts) != 0 ||
		len(c.HostConfig.Binds)+len(c.HostConfig.Mounts)+len(c.HostConfig.Tmpfs) != 0 {
		return false
	}
	env := make(map[string]string, len(c.Config.Env))
	for _, item := range c.Config.Env {
		k, v, existe := strings.Cut(item, "=")
		if _, repetida := env[k]; !existe || k == "" || repetida || strings.ContainsRune(item, 0) {
			return false
		}
		env[k] = v
	}
	return env["COMMIT_SHA"] == e.RevisaoApp && env["MIGRAR_NA_PARTIDA"] == "false" && env["MIGRACAO_AUTOMATICA"] == "false" &&
		(env["MIGRACAO_MANUAL_PROTEGIDA"] == "" || env["MIGRACAO_MANUAL_PROTEGIDA"] == "false") && env["MIGRACAO_LOTE_APROVADO"] == "" &&
		env["ADMIN_EMAIL"] == "" && env["ADMIN_SENHA"] == "" && env["ADMIN_NOME"] == ""
}

// O chamador só usa esta projeção depois de recusar ambiente duplicado.
func (c container) revisao() string {
	for _, item := range c.Config.Env {
		if v, ok := strings.CutPrefix(item, "COMMIT_SHA="); ok {
			return v
		}
	}
	return ""
}

func (c container) confereBanco(e Esperado) bool {
	if !c.semPublicacaoOuAtalhos(e, "db") || len(c.Mounts) != 1 || len(c.HostConfig.Tmpfs) != 0 {
		return false
	}
	m, v := c.Mounts[0], e.VolumeBanco
	return m.Type == "volume" && m.Driver == "local" && m.RW != nil && *m.RW && m.Name == v.Nome && m.Source == v.Origem && m.Destination == v.Destino
}

func (ep endpoint) ip() netip.Addr { ip, _ := netip.ParseAddr(ep.IPAddress); return ip }

func (ep endpoint) valido() bool {
	ip := ep.ip()
	mac, err := net.ParseMAC(ep.MacAddress)
	return idValido.MatchString(ep.EndpointID) && ip.Is4() && ip.IsGlobalUnicast() && ep.IPPrefixLen > 0 && ep.IPPrefixLen <= 32 &&
		ep.GlobalIPv6Address == "" && err == nil && len(mac) == 6 && mac.String() == ep.MacAddress
}

func (ep endpoint) confere(m membroRede, nome string) bool {
	return m.Name == nome && m.EndpointID == ep.EndpointID && m.MacAddress == ep.MacAddress &&
		m.IPv4Address == ep.IPAddress+"/"+strconv.Itoa(ep.IPPrefixLen) && m.IPv6Address == ""
}

func (c container) anunciaDB(ep endpoint) bool {
	return strings.EqualFold(c.Name[1:], "db") || slices.ContainsFunc(ep.Aliases, nomeBanco) || slices.ContainsFunc(ep.DNSNames, nomeBanco)
}

func nomeBanco(s string) bool { return strings.EqualFold(strings.TrimSuffix(s, "."), "db") }

func conferirRedes(ctx context.Context, tr *http.Transport, e Esperado, cs map[string]container) (map[string]string, error) {
	redes := make(map[string]string, len(e.Redes))
	for nome, id := range e.Redes {
		var rede redeEngine
		if err := consultar(ctx, tr, "/networks/"+id, nil, &rede); err != nil {
			return nil, err
		}
		if rede.ID != id || rede.Name != nome || rede.Scope != "local" || rede.Driver != "bridge" {
			return nil, errRede
		}
		_, ligadaAoApp := cs["app"].NetworkSettings.Networks[nome]
		ips, endpoints, macs := map[string]bool{}, map[string]bool{}, map[string]bool{}
		total := 0
		for servico, c := range cs {
			ep, ok := c.NetworkSettings.Networks[nome]
			if !ok {
				continue
			}
			m, existe := rede.Containers[c.ID]
			if !existe || !ep.confere(m, c.Name[1:]) || ips[ep.IPAddress] || endpoints[ep.EndpointID] || macs[ep.MacAddress] {
				return nil, errRede
			}
			if ligadaAoApp && c.anunciaDB(ep) != (servico == "db" && nome == e.RedeBanco) {
				return nil, errRede
			}
			ips[ep.IPAddress], endpoints[ep.EndpointID], macs[ep.MacAddress] = true, true, true
			total++
		}
		if total != len(rede.Containers) {
			return nil, errRede
		}
		redes[nome] = rede.ID
	}
	return redes, nil
}
