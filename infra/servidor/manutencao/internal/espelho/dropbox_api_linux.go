// Implementa o transporte HTTPS e limita as rotas aceitas pelo cliente Dropbox.
package espelho

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	rotaToken      = "/oauth2/token"
	rotaConta      = "/2/users/get_current_account"
	rotaPasta      = "/2/files/get_metadata"
	rotaLista      = "/2/files/list_folder"
	rotaContinua   = "/2/files/list_folder/continue"
	rotaExclui     = "/2/files/delete_v2"
	rotaDownload   = "/2/files/download"
	rotaUpload     = "/2/files/upload"
	rotaInicia     = "/2/files/upload_session/start"
	rotaAcrescenta = "/2/files/upload_session/append_v2"
	rotaFecha      = "/2/files/upload_session/finish"
)

var erroDropboxTLS = errors.New("Dropbox: pedido HTTPS recusado, interrompido ou acima do limite.")

func hostDropbox(rota string) string {
	switch rota {
	case rotaToken:
		return "api.dropbox.com"
	case rotaConta, rotaPasta, rotaLista, rotaContinua, rotaExclui:
		return "api.dropboxapi.com"
	case rotaDownload, rotaUpload, rotaInicia, rotaAcrescenta, rotaFecha:
		return "content.dropboxapi.com"
	default:
		return ""
	}
}

type sessaoDropbox struct {
	c                AdocaoDropbox
	http             *http.Client
	trava            *travaDropbox
	token            string
	vence            time.Time
	autorizarEscrita func(context.Context) error
}

func (d *Dropbox) sessao(t *travaDropbox) *sessaoDropbox {
	transporte := &http.Transport{
		DialContext:       d.discar,
		TLSClientConfig:   &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: d.tlsRaizes},
		DisableKeepAlives: true, DisableCompression: true, MaxResponseHeaderBytes: 16 << 10,
	}
	return &sessaoDropbox{c: d.adocao, trava: t, http: &http.Client{
		Transport: transporte, Timeout: d.adocao.PrazoPedido,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

func (s *sessaoDropbox) pedido(ctx context.Context, rota, tipo string, dados io.Reader, tamanho int64, args any, limite int64) (*http.Response, error) {
	if rota == rotaExclui && s.autorizarEscrita == nil {
		return nil, erroDropboxEscopo
	}
	if s.autorizarEscrita != nil {
		switch rota {
		case rotaUpload, rotaInicia, rotaAcrescenta, rotaFecha, rotaExclui:
			if err := s.autorizarEscrita(ctx); err != nil {
				return nil, err
			}
		}
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if err := s.trava.conferir(); err != nil {
		return nil, err
	}
	host := hostDropbox(rota)
	if host == "" || (rota != rotaToken && (s.token == "" || !time.Now().Before(s.vence))) {
		return nil, erroDropboxTLS
	}
	var corpo io.Reader
	if tamanho > 0 {
		corpo = io.NopCloser(dados)
	} // Sem GetBody para reproduzir o pedido.
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://"+host+rota, corpo)
	if err != nil {
		return nil, erroDropboxTLS
	}
	req.ContentLength = tamanho
	req.Header.Set("Accept-Encoding", "identity")
	req.Header.Set("Content-Type", tipo)
	if rota != rotaToken {
		req.Header.Set("Authorization", "Bearer "+s.token)
	}
	if rota != rotaToken && rota != rotaConta {
		req.Header.Set("Dropbox-API-Path-Root", `{".tag":"namespace_id","namespace_id":"`+s.c.Namespace+`"}`)
	}
	if args != nil {
		b, err := json.Marshal(args)
		if err != nil || len(b) > 8<<10 {
			return nil, erroDropboxTLS
		}
		req.Header.Set("Dropbox-API-Arg", string(b))
	}
	resp, err := s.http.Do(req)
	if err != nil {
		return nil, erroDropboxTLS
	}
	enc := resp.Header.Values("Content-Encoding")
	if resp.StatusCode != http.StatusOK || resp.ContentLength > limite || (len(enc) != 0 && (len(enc) != 1 || enc[0] != "identity")) {
		_ = resp.Body.Close()
		return nil, erroDropboxTLS
	}
	return resp, nil
}

func decodificarDropbox(b []byte, destino any) error {
	if err := json.Unmarshal(b, destino); err != nil {
		return erroDropboxTLS
	}
	return nil
}

func respostaDropbox(r *http.Response, limite int64, destino any) error {
	defer r.Body.Close()
	b, err := io.ReadAll(io.LimitReader(r.Body, limite+1))
	if err != nil || int64(len(b)) > limite {
		return erroDropboxTLS
	}
	if destino == nil {
		b = bytes.TrimSpace(b)
		if len(b) == 0 || bytes.Equal(b, []byte("null")) {
			return nil
		}
		return erroDropboxTLS
	}
	return decodificarDropbox(b, destino)
}

func (s *sessaoDropbox) autenticar(ctx context.Context, c credencialDropbox) error {
	corpo := url.Values{"grant_type": {"refresh_token"}, "refresh_token": {c.RefreshToken}, "client_id": {c.ClientID}, "client_secret": {c.ClientSecret}}.Encode()
	inicio := time.Now()
	r, err := s.pedido(ctx, rotaToken, "application/x-www-form-urlencoded", strings.NewReader(corpo), int64(len(corpo)), nil, 64<<10)
	if err != nil {
		return err
	}
	var t struct {
		Valor    string `json:"access_token"`
		Tipo     string `json:"token_type"`
		Validade int64  `json:"expires_in"`
	}
	if respostaDropbox(r, 64<<10, &t) != nil || !tokenValidoDropbox(t.Valor) || !strings.EqualFold(t.Tipo, "bearer") || t.Validade <= 60 {
		return erroDropboxEscopo
	}
	s.token = t.Valor
	s.vence = inicio.Add(time.Duration(min(t.Validade-30, 3600)) * time.Second)
	return s.identificar(ctx)
}

func (s *sessaoDropbox) rpc(ctx context.Context, rota string, args, destino any, limite int64) error {
	b, err := json.Marshal(args)
	if err != nil || len(b) > 1<<20 {
		return erroDropboxTLS
	}
	r, err := s.pedido(ctx, rota, "application/json", bytes.NewReader(b), int64(len(b)), nil, limite)
	if err != nil {
		return err
	}
	return respostaDropbox(r, limite, destino)
}

func (s *sessaoDropbox) identificar(ctx context.Context) error {
	var conta struct {
		ID   string `json:"account_id"`
		Raiz struct {
			Namespace string `json:"root_namespace_id"`
			Casa      string `json:"home_namespace_id"`
		} `json:"root_info"`
	}
	if err := s.rpc(ctx, rotaConta, nil, &conta, 64<<10); err != nil {
		return err
	}
	if conta.ID != s.c.Conta || (conta.Raiz.Namespace != s.c.Namespace && conta.Raiz.Casa != s.c.Namespace) {
		return erroDropboxEscopo
	}
	var pasta struct {
		ID               string `json:"id"`
		Caminho          string `json:"path_lower"`
		Tag              string `json:".tag"`
		Compartilhamento struct {
			SomenteLeitura *bool `json:"read_only"`
		} `json:"sharing_info"`
	}
	if err := s.rpc(ctx, rotaPasta, map[string]any{"path": s.c.PastaID, "include_deleted": false}, &pasta, 64<<10); err != nil {
		return err
	}
	if pasta.ID != s.c.PastaID || pasta.Caminho != s.c.Pasta || pasta.Tag != "folder" || (pasta.Compartilhamento.SomenteLeitura != nil && *pasta.Compartilhamento.SomenteLeitura) {
		return erroDropboxEscopo
	}
	return nil
}

type metadadoDropbox struct {
	Nome    string `json:"name"`
	Caminho string `json:"path_lower"`
	ID      string `json:"id"`
	Revisao string `json:"rev"`
	Tamanho int64  `json:"size"`
	Tag     string `json:".tag"`
}

func (s *sessaoDropbox) confereMetadado(o metadadoDropbox, m Membro) bool {
	return (o.Tag == "" || o.Tag == "file") && o.Nome == m.Nome && o.Caminho == s.c.Pasta+"/"+strings.ToLower(m.Nome) && o.Tamanho == m.Bytes &&
		len(o.ID) <= 256 && padraoIDDropbox.MatchString(o.ID) && padraoRevisaoDropbox.MatchString(o.Revisao)
}

func (s *sessaoDropbox) inventario(ctx context.Context, membros []Membro) (map[string]metadadoDropbox, error) {
	const limite = 4 << 20
	previstos := make(map[string]Membro, len(membros))
	for _, m := range membros {
		previstos[strings.ToLower(m.Nome)] = m
	}
	encontrados := make(map[string]metadadoDropbox, len(membros))
	ids := make(map[string]bool, len(membros))
	cursores := make(map[string]bool)
	rota := rotaLista
	args := map[string]any{"path": s.c.PastaID, "recursive": false, "include_deleted": false, "include_mounted_folders": false, "limit": 2000}
	total := 0
	for range 100 {
		var pagina struct {
			Itens  []metadadoDropbox `json:"entries"`
			Mais   *bool             `json:"has_more"`
			Cursor string            `json:"cursor"`
		}
		if err := s.rpc(ctx, rota, args, &pagina, limite); err != nil {
			return nil, err
		}
		total += len(pagina.Itens)
		if pagina.Itens == nil || pagina.Mais == nil || pagina.Cursor == "" || len(pagina.Cursor) > 65536 || total > 100000 {
			return nil, erroDropboxObjeto
		}
		for _, o := range pagina.Itens {
			m, ok := previstos[strings.ToLower(o.Nome)]
			if !ok {
				continue
			}
			if o.Tag != "file" || !s.confereMetadado(o, m) || ids[o.ID] || encontrados[m.Nome].ID != "" {
				return nil, erroDropboxObjeto
			}
			ids[o.ID] = true
			o.Tag = "" // A resposta de upload é FileMetadata, sem a tag da união Metadata.
			encontrados[m.Nome] = o
		}
		if !*pagina.Mais {
			return encontrados, nil
		}
		if cursores[pagina.Cursor] {
			return nil, erroDropboxObjeto
		}
		cursores[pagina.Cursor] = true
		rota = rotaContinua
		args = map[string]any{"cursor": pagina.Cursor}
	}
	return nil, erroDropboxObjeto
}
