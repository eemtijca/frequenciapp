// Sonda exclusivamente o GET de saúde no endereço observado do app.
package retratoapp

import (
	"context"
	"encoding/json"
	"io"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"
)

func sondarSaude(ctx context.Context, ip netip.Addr, revisao string) (string, error) {
	if !ip.Is4() || !ip.IsGlobalUnicast() {
		return "", errSaude
	}
	ctx, cancelar := context.WithTimeout(ctx, 4*time.Second)
	defer cancelar()
	destino := netip.AddrPortFrom(ip, 3000).String()
	tr := &http.Transport{DisableKeepAlives: true, DisableCompression: true, MaxResponseHeaderBytes: 8 << 10, ResponseHeaderTimeout: 2 * time.Second,
		DialContext: func(ctx context.Context, rede, endereco string) (net.Conn, error) {
			if rede != "tcp" || endereco != destino {
				return nil, errSaude
			}
			return (&net.Dialer{Timeout: 2 * time.Second}).DialContext(ctx, "tcp4", destino)
		}}
	defer tr.CloseIdleConnections()
	u := url.URL{Scheme: "http", Host: destino, Path: "/api/saude"}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return "", errSaude
	}
	res, err := tr.RoundTrip(req)
	if err != nil {
		return "", errSaude
	}
	defer res.Body.Close()
	return lerSaude(res, revisao)
}

func lerSaude(res *http.Response, revisao string) (string, error) {
	tipo, _, err := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if err != nil || tipo != "application/json" || len(res.Header.Values("Content-Type")) != 1 || len(res.Header.Values("Content-Encoding")) != 0 || res.StatusCode != http.StatusOK {
		return "", errSaude
	}
	const limite = 4096
	b, err := io.ReadAll(io.LimitReader(res.Body, limite+1))
	if err != nil || len(b) > limite || !utf8.Valid(b) {
		return "", errSaude
	}
	d := json.NewDecoder(strings.NewReader(string(b)))
	inicio, err := d.Token()
	if err != nil || inicio != json.Delim('{') {
		return "", errSaude
	}
	campos := map[string]any{}
	for d.More() {
		chave, err := d.Token()
		k, ok := chave.(string)
		if err != nil || !ok || (k != "ok" && k != "commit" && k != "versao") {
			return "", errSaude
		}
		if _, duplicado := campos[k]; duplicado {
			return "", errSaude
		}
		v, err := d.Token()
		if err != nil {
			return "", errSaude
		}
		campos[k] = v
	}
	fim, err := d.Token()
	if err != nil || fim != json.Delim('}') {
		return "", errSaude
	}
	if _, err = d.Token(); err != io.EOF {
		return "", errSaude
	}
	versao, ok := campos["versao"].(string)
	if !ok || versao == "" || len(versao) > 128 || campos["ok"] != true || campos["commit"] != revisao {
		return "", errSaude
	}
	return campos["commit"].(string), nil
}
