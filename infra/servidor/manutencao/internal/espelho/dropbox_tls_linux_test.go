// Exercita a autoridade e a segunda cópia por HTTPS sintético no loopback.
package espelho

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

const (
	pastaTLS   = "/frequenciapp/banco"
	idPastaTLS = "id:pasta_sintetica"
	baseTLS    = "frequenciapp-20261129T120000Z-01234567"
)

type objetoTLS struct {
	Nome    string `json:"name"`
	Caminho string `json:"path_lower"`
	ID      string `json:"id"`
	Revisao string `json:"rev"`
	Tamanho int    `json:"size"`
	Tag     string `json:".tag,omitempty"`
	Dados   []byte `json:"-"`
}

type provedorTLS struct {
	t                 *testing.T
	mu                sync.Mutex
	objetos           map[string]objetoTLS
	sessoes           map[string][]byte
	chamadas, uploads []string
	modo              string
	marcador          string
	antesUpload       func()
	depoisDownload    func()
	atenderExclusao   http.HandlerFunc
}

func (p *provedorTLS) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.chamadas = append(p.chamadas, r.URL.Path)
	rpcHost := "api.dropboxapi.com"
	if r.URL.Path == "/oauth2/token" {
		rpcHost = "api.dropbox.com"
	}
	if strings.Contains(r.URL.Path, "upload") || r.URL.Path == "/2/files/download" {
		rpcHost = "content.dropboxapi.com"
	}
	if r.Method != "POST" || r.Host != rpcHost || r.TLS == nil || r.TLS.ServerName != rpcHost || r.Header.Get("Accept-Encoding") != "identity" {
		p.t.Error("pedido fora do contrato TLS")
		http.Error(w, "fixture", 400)
		return
	}
	responder := func(v any) { _ = json.NewEncoder(w).Encode(v) }
	raiz := r.Header.Get("Dropbox-API-Path-Root")
	switch r.URL.Path {
	case "/oauth2/token":
		if p.modo == "redireciona" {
			http.Redirect(w, r, "https://redirecionamento.invalid/", http.StatusTemporaryRedirect)
			return
		}
		if r.ParseForm() != nil || r.Form.Get("client_id") != "app-sintetico" || r.Form.Get("grant_type") != "refresh_token" || r.Form.Get("client_secret") != "segredo-sintetico" || r.Form.Get("refresh_token") != "renovacao-sintetica" || raiz != "" {
			p.t.Error("pedido OAuth divergente")
		}
		responder(map[string]any{"access_token": "acesso-sintetico", "token_type": "bearer", "expires_in": 3600})
		return
	}
	if r.Header.Get("Authorization") != "Bearer acesso-sintetico" || (r.URL.Path != "/2/users/get_current_account" && raiz != `{".tag":"namespace_id","namespace_id":"123"}`) {
		p.t.Error("sessão ou namespace divergente")
		http.Error(w, "fixture", 400)
		return
	}
	var args struct {
		Path     string `json:"path"`
		Conteudo string `json:"content_hash"`
		Modo     string `json:"mode"`
		Renomear *bool  `json:"autorename"`
		Estrito  bool   `json:"strict_conflict"`
		Cursor   struct {
			ID     string `json:"session_id"`
			Offset int    `json:"offset"`
		} `json:"cursor"`
		Commit *json.RawMessage `json:"commit"`
	}
	if a := r.Header.Get("Dropbox-API-Arg"); a != "" {
		if json.Unmarshal([]byte(a), &args) != nil {
			p.t.Error("argumentos inválidos")
		}
	}
	switch r.URL.Path {
	case "/2/users/get_current_account":
		conta, ns := "dbid:conta_sintetica", "123"
		if p.modo == "conta" {
			conta = "dbid:outra"
		}
		if p.modo == "namespace" {
			ns = "999"
		}
		responder(map[string]any{"account_id": conta, "root_info": map[string]string{"root_namespace_id": ns}})
	case "/2/files/get_metadata":
		_ = json.NewDecoder(r.Body).Decode(&args)
		if args.Path != idPastaTLS {
			p.t.Error("ID da pasta não fixado")
		}
		caminho := pastaTLS
		if p.modo == "pasta" {
			caminho += "-outra"
		}
		responder(map[string]any{".tag": "folder", "id": idPastaTLS, "path_lower": caminho, "sharing_info": map[string]bool{"read_only": p.modo == "somente-leitura"}})
	case "/2/files/list_folder", "/2/files/list_folder/continue":
		if r.URL.Path == "/2/files/list_folder" {
			_ = json.NewDecoder(r.Body).Decode(&args)
			if args.Path != idPastaTLS {
				p.t.Error("inventário sem o ID da pasta")
			}
		}
		entries := make([]objetoTLS, 0, len(p.objetos))
		for _, o := range p.objetos {
			o.Tag = "file"
			entries = append(entries, o)
		}
		if p.modo == "paginacao" && r.URL.Path == "/2/files/list_folder" {
			responder(map[string]any{"entries": []objetoTLS{}, "has_more": true, "cursor": "pagina-2"})
			return
		}
		responder(map[string]any{"entries": entries, "has_more": p.modo == "cursor-repetido", "cursor": "cursor"})
	case "/2/files/upload", "/2/files/upload_session/start", "/2/files/upload_session/append_v2", "/2/files/upload_session/finish":
		if p.antesUpload != nil {
			p.antesUpload()
		}
		if i, err := os.Stat(p.marcador); err != nil || i.Mode() != 0600 {
			p.t.Error("escrita remota sem intenção privada")
		}
		dados, err := io.ReadAll(r.Body)
		if err != nil || args.Conteudo != hashDropboxFixture(dados) {
			p.t.Error("hash Dropbox do corpo divergente")
		}
		switch r.URL.Path {
		case "/2/files/upload_session/start":
			p.sessoes["sessao-sintetica"] = dados
			responder(map[string]string{"session_id": "sessao-sintetica"})
			return
		case "/2/files/upload_session/append_v2", "/2/files/upload_session/finish":
			anterior, ok := p.sessoes[args.Cursor.ID]
			if !ok || len(anterior) != args.Cursor.Offset {
				p.t.Error("offset de sessão divergente")
			}
			dados = append(anterior, dados...)
			if args.Commit == nil {
				p.sessoes[args.Cursor.ID] = dados
				w.WriteHeader(http.StatusOK)
				return
			}
			if json.Unmarshal(*args.Commit, &args) != nil {
				p.t.Error("commit inválido")
			}
		}
		nome, ok := strings.CutPrefix(args.Path, idPastaTLS+"/")
		if !ok || args.Modo != "add" || args.Renomear == nil || *args.Renomear || !args.Estrito {
			p.t.Error("escrita sem ID fixo e conflito estrito")
		}
		p.uploads = append(p.uploads, nome)
		if p.modo == "colisao" || p.objetos[nome].Nome != "" {
			w.WriteHeader(409)
			return
		}
		o := objetoTLS{Nome: nome, Caminho: pastaTLS + "/" + strings.ToLower(nome), ID: fmt.Sprintf("id:arquivo%d", len(p.uploads)), Revisao: fmt.Sprintf("%012x", len(p.uploads)), Tamanho: len(dados), Dados: dados}
		p.objetos[nome] = o
		if p.modo == "resposta-perdida" || (p.modo == "resposta-recibo" && nome == baseTLS+".confirmado.json") {
			http.Error(w, "fixture", http.StatusServiceUnavailable)
			return
		}
		responder(o)
	case "/2/files/download":
		for _, o := range p.objetos {
			if args.Path != "rev:"+o.Revisao {
				continue
			}
			dados := o.Dados
			switch p.modo {
			case "revisao":
				o.Revisao = "999999999999"
			case "revisao-atual":
				novo := o
				novo.Revisao = "999999999999"
				p.objetos[o.Nome] = novo
			case "bytes":
				dados = append([]byte(nil), dados...)
				dados[0] ^= 1
			case "excesso":
				b, _ := json.Marshal(o)
				w.Header().Set("Dropbox-API-Result", string(b))
				w.WriteHeader(http.StatusOK)
				w.(http.Flusher).Flush()
				_, _ = w.Write(append(append([]byte(nil), dados...), 0))
				return
			case "limite-tempo":
				<-r.Context().Done()
				return
			}
			b, _ := json.Marshal(o)
			w.Header().Set("Dropbox-API-Result", string(b))
			_, _ = w.Write(dados)
			if p.depoisDownload != nil {
				p.depoisDownload()
			}
			return
		}
		w.WriteHeader(409)
	case "/2/files/delete_v2":
		if p.atenderExclusao != nil {
			p.atenderExclusao(w, r)
			return
		}
		p.t.Error("exclusão não prevista neste cenário")
		http.Error(w, "fixture", 400)
	default:
		p.t.Errorf("rota não prevista: %s", r.URL.Path)
		http.Error(w, "fixture", 400)
	}
}

// Calcula pelo particionamento do provedor, independentemente do cliente.
func hashDropboxFixture(b []byte) string {
	const bloco = 4 * 1024 * 1024
	var partes []byte
	for len(b) > 0 {
		n := min(len(b), bloco)
		h := sha256.Sum256(b[:n])
		partes = append(partes, h[:]...)
		b = b[n:]
	}
	return fmt.Sprintf("%x", sha256.Sum256(partes))
}

func cenarioDropbox(t *testing.T, modo string) (*Dropbox, *provedorTLS, string, Manifesto) {
	t.Helper()
	p := &provedorTLS{t: t, modo: modo, objetos: map[string]objetoTLS{}, sessoes: map[string][]byte{}}
	s := httptest.NewUnstartedServer(p)
	cert, raizTLS := certificadoDropbox(t, modo)
	s.TLS = &tls.Config{MinVersion: tls.VersionTLS12, Certificates: []tls.Certificate{cert}}
	s.Config.ErrorLog = log.New(io.Discard, "", 0)
	s.StartTLS()
	t.Cleanup(s.Close)
	ca := x509.NewCertPool()
	ca.AddCert(raizTLS)
	dial := func(ctx context.Context, rede, endereco string) (net.Conn, error) {
		switch endereco {
		case "api.dropbox.com:443", "api.dropboxapi.com:443", "content.dropboxapi.com:443":
			return (&net.Dialer{}).DialContext(ctx, "tcp", s.Listener.Addr().String())
		default:
			t.Error("origem HTTPS inesperada")
			return nil, fmt.Errorf("origem fora da fixture")
		}
	}
	raiz := t.TempDir()
	if err := os.Chmod(raiz, 0700); err != nil {
		t.Fatal(err)
	}
	token := filepath.Join(raiz, "token.json")
	trava := filepath.Join(raiz, "dropbox.lock")
	p.marcador = trava + ".upload.json"
	origem := filepath.Join(raiz, "origem")
	if err := os.Mkdir(origem, 0700); err != nil {
		t.Fatal(err)
	}
	gravarDropboxTeste(t, token, []byte(`{"clientId":"app-sintetico","clientSecret":"segredo-sintetico","refreshToken":"renovacao-sintetica"}`))
	gravarDropboxTeste(t, trava, nil)
	c := AdocaoDropbox{Conta: "dbid:conta_sintetica", Aplicativo: "app-sintetico", Namespace: "123", PastaID: idPastaTLS, Pasta: pastaTLS, ArquivoToken: token, Trava: trava, LimiteBytes: 32 << 20, PrazoPedido: 2 * time.Second}
	if modo == "aplicativo" {
		c.Aplicativo = "outro-app"
	}
	if modo == "certificado" {
		ca = x509.NewCertPool()
	}
	if modo == "limite-tempo" {
		c.PrazoPedido = 100 * time.Millisecond
	}
	d, err := abrirDropbox(c, ca, dial)
	if err != nil {
		t.Fatal(err)
	}
	dump := []byte("bytes cifrados sintéticos")
	if modo == "sessao" {
		dump = []byte(strings.Repeat("0123456789abcdef", 1100000))
	}
	nomeDump := baseTLS + ".dump.age"
	soma := fmt.Sprintf("%x", sha256.Sum256(dump))
	m := Manifesto{Base: baseTLS, Destino: "ns:123" + pastaTLS}
	for _, x := range []struct {
		nome  string
		dados []byte
	}{
		{baseTLS + ".confirmado.json", []byte("{}\n")}, {nomeDump, dump}, {nomeDump + ".sha256", []byte(soma + "  " + nomeDump + "\n")},
	} {
		gravarDropboxTeste(t, filepath.Join(origem, x.nome), x.dados)
		m.Membros = append(m.Membros, Membro{x.nome, fmt.Sprintf("%x", sha256.Sum256(x.dados)), int64(len(x.dados))})
	}
	return d, p, origem, m
}

func certificadoDropbox(t *testing.T, modo string) (tls.Certificate, *x509.Certificate) {
	t.Helper()
	pub, chave, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	nomes := []string{"api.dropbox.com", "api.dropboxapi.com", "content.dropboxapi.com"}
	if modo == "hostname" {
		nomes = []string{"outro.exemplo"}
	}
	agora := time.Now()
	modelo := &x509.Certificate{
		SerialNumber: big.NewInt(1), DNSNames: nomes, NotBefore: agora.Add(-time.Minute), NotAfter: agora.Add(time.Hour),
		KeyUsage: x509.KeyUsageDigitalSignature | x509.KeyUsageCertSign, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true, IsCA: true,
	}
	b, err := x509.CreateCertificate(rand.Reader, modelo, modelo, pub, chave)
	if err != nil {
		t.Fatal(err)
	}
	raiz, err := x509.ParseCertificate(b)
	if err != nil {
		t.Fatal(err)
	}
	return tls.Certificate{Certificate: [][]byte{b}, PrivateKey: chave, Leaf: raiz}, raiz
}

func gravarDropboxTeste(t *testing.T, path string, b []byte) {
	t.Helper()
	if err := os.WriteFile(path, b, 0600); err != nil {
		t.Fatal(err)
	}
}

// CenarioTLS compartilha o provedor com testes externos deste pacote.
// O redirecionamento da discagem não faz parte do binário operacional.
func CenarioTLS(t *testing.T) (*Dropbox, AdocaoDropbox, func(string), func(func()), func() (int, int)) {
	d, p, _, _ := cenarioDropbox(t, "simples")
	return d, d.adocao, func(modo string) {
			p.mu.Lock()
			defer p.mu.Unlock()
			p.modo = modo
		}, func(observar func()) {
			p.mu.Lock()
			defer p.mu.Unlock()
			p.antesUpload = observar
		}, func() (int, int) {
			p.mu.Lock()
			defer p.mu.Unlock()
			return len(p.chamadas), len(p.uploads)
		}
}

func TestDropboxSegundaCopiaTLS(t *testing.T) {
	for _, modo := range []string{"simples", "sessao", "paginacao"} {
		t.Run(modo, func(t *testing.T) {
			t.Setenv("HTTPS_PROXY", "http://proxy-nao-autorizado.invalid:1234")
			t.Setenv("SSL_CERT_FILE", "/ca-nao-autorizada.pem")
			d, p, origem, m := cenarioDropbox(t, modo)
			if err := d.publicarConjunto(t.Context(), origem, m, "", nil); err != nil {
				p.mu.Lock()
				defer p.mu.Unlock()
				t.Fatalf("publicação: %v; etapas: %v", err, p.chamadas)
			}
			if err := d.Verificar(t.Context(), m); err != nil {
				t.Fatal(err)
			}
			if _, err := os.Lstat(p.marcador); !os.IsNotExist(err) {
				t.Fatal("intenção não encerrada após confirmação")
			}
			if err := d.publicarConjunto(t.Context(), origem, m, "", nil); err != nil {
				t.Fatal(err)
			}
			p.mu.Lock()
			defer p.mu.Unlock()
			if len(p.uploads) != 3 || p.uploads[2] != baseTLS+".confirmado.json" {
				t.Fatalf("envios inesperados: %v", p.uploads)
			}
			for _, membro := range m.Membros {
				if fmt.Sprintf("%x", sha256.Sum256(p.objetos[membro.Nome].Dados)) != membro.SHA256 {
					t.Fatal("objeto armazenado divergente")
				}
			}
		})
	}
}
