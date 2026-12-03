//go:build integration

// Empacota dois apps sem base externa e serve seus bytes por digest no ensaio.
package compose

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
)

func TestRegistroDoEnsaioSoServeArtefatosFixados(t *testing.T) {
	r := registroQA{}
	a := r.empacotar(t, []byte("executável a"), "base", camadaQA{})
	b := r.empacotar(t, []byte("executável b"), "alvo", camadaQA{})
	if a == b || a.config == b.config || a.manifesto == b.manifesto {
		t.Fatal("imagens não são distintas")
	}
	for _, caso := range []struct {
		metodo, rota string
		status       int
	}{
		{"GET", "/v2/", 200}, {"GET", "/v2/qa/app/manifests/" + b.manifesto, 200},
		{"HEAD", "/v2/qa/app/blobs/" + b.config, 200}, {"GET", "/v2/qa/app/manifests/latest", 404},
		{"GET", "/v2/outra/app/blobs/" + b.config, 404}, {"PUT", "/v2/qa/app/blobs/" + b.config, 405},
	} {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(caso.metodo, caso.rota, nil))
		if w.Code != caso.status {
			t.Fatalf("%s %s: código %d", caso.metodo, caso.rota, w.Code)
		}
		if caso.metodo == "HEAD" && w.Body.Len() != 0 {
			t.Fatal("HEAD com corpo")
		}
		if caso.rota == "/v2/qa/app/manifests/"+b.manifesto && digestQA(w.Body.Bytes()) != b.manifesto {
			t.Fatal("bytes do manifesto não conferem")
		}
	}
}

func TestAppsDaTrocaDDLCompartilhamClienteFixado(t *testing.T) {
	r := registroQA{}
	cliente := []byte("camada sintética do cliente")
	descritor := r.adicionar("blobs", "application/vnd.oci.image.layer.v1.tar+gzip", cliente)
	for _, fase := range []string{"base", "alvo"} {
		i := r.selar("app", r.empacotar(t, []byte(fase), fase, camadaQA{descritor, digestQA(cliente)}))
		var m struct{ Layers []descritorQA }
		if !i.conferir(true) || json.Unmarshal(i.Manifesto, &m) != nil || len(m.Layers) != 2 || m.Layers[0] != descritor {
			t.Fatal("a imagem da troca não vinculou o cliente fixado")
		}
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("GET", "/v2/qa/app/blobs/"+descritor.Digest, nil))
	if w.Code != http.StatusOK || !bytes.Equal(w.Body.Bytes(), cliente) || w.Header().Get("Docker-Content-Digest") != descritor.Digest {
		t.Fatal("o registro não serviu os bytes fixados do cliente")
	}
}

func TestRegistroDoBancoServeCamadaDoManifestoOCI(t *testing.T) {
	app := registroQA{}
	i := app.empacotar(t, []byte("camada sintética"), "base", camadaQA{})
	img := app.selar("app", i)
	var m struct{ Layers []descritorQA }
	if err := json.Unmarshal(img.Manifesto, &m); err != nil || len(m.Layers) != 1 {
		t.Fatal("camada sintética ausente")
	}
	l := m.Layers[0]
	dir := t.TempDir()
	dados := app["/v2/qa/app/blobs/"+l.Digest].dados
	for nome, conteudo := range map[string][]byte{"manifest.json": img.Manifesto, strings.TrimPrefix(i.config, "sha256:"): img.Config, strings.TrimPrefix(l.Digest, "sha256:"): dados} {
		if err := os.WriteFile(filepath.Join(dir, nome), conteudo, 0600); err != nil {
			t.Fatal("layout OCI sintético indisponível")
		}
	}
	r := registroQA{}
	banco := r.carregarPostgres(t, dir)
	if !banco.conferir(false) || banco.Identidade.Referencia != enderecoRegistroQA+"/qa/db@"+i.manifesto {
		t.Fatal("a referência do banco não vincula o manifesto do layout OCI")
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("GET", "/v2/qa/db/blobs/"+l.Digest, nil))
	if w.Code != 200 || digestQA(w.Body.Bytes()) != l.Digest || w.Header().Get("Docker-Content-Digest") != l.Digest {
		t.Fatal("o registro não serviu os bytes fixados da camada")
	}
}

type imagemQA struct{ manifesto, config string }
type conteudoOCIQA struct {
	tipo    string
	dados   []byte
	arquivo string
	tamanho int64
}
type registroQA map[string]conteudoOCIQA

type descritorQA struct {
	Tipo    string `json:"mediaType"`
	Digest  string `json:"digest"`
	Tamanho int    `json:"size"`
}

func shaQA(b []byte) string    { return fmt.Sprintf("%x", sha256.Sum256(b)) }
func digestQA(b []byte) string { return "sha256:" + shaQA(b) }

func (r registroQA) adicionar(rota, tipo string, b []byte) descritorQA {
	digest := digestQA(b)
	r["/v2/qa/app/"+rota+"/"+digest] = conteudoOCIQA{tipo: tipo, dados: b}
	return descritorQA{tipo, digest, len(b)}
}

func jsonQA(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal("JSON sintético não serializado")
	}
	return b
}

type camadaQA struct {
	camada descritorQA
	diffID string
}

func (r registroQA) empacotar(t *testing.T, bin []byte, versao string, cliente camadaQA) imagemQA {
	t.Helper()
	var camada, compactada bytes.Buffer
	a := tar.NewWriter(&camada)
	if a.WriteHeader(&tar.Header{Name: "docker/app/entrypoint.sh", Mode: 0555, Size: int64(len(bin))}) != nil {
		t.Fatal("cabeçalho da camada")
	}
	if _, err := a.Write(bin); err != nil || a.Close() != nil {
		t.Fatal("camada incompleta")
	}
	z := gzip.NewWriter(&compactada)
	if _, err := z.Write(camada.Bytes()); err != nil || z.Close() != nil {
		t.Fatal("camada não compactada")
	}
	l := r.adicionar("blobs", "application/vnd.oci.image.layer.v1.tar+gzip", compactada.Bytes())
	camadas, diffIDs := []descritorQA{l}, []string{digestQA(camada.Bytes())}
	if cliente.diffID != "" {
		camadas = append([]descritorQA{cliente.camada}, camadas...)
		diffIDs = append([]string{cliente.diffID}, diffIDs...)
	}
	c := r.adicionar("blobs", "application/vnd.oci.image.config.v1+json", jsonQA(t, map[string]any{
		"architecture": "amd64", "os": "linux",
		"config": map[string]any{"User": "65532:65532", "WorkingDir": "/", "Volumes": map[string]any{}, "Labels": map[string]string{"org.frequenciapp.qa": versao}},
		"rootfs": map[string]any{"type": "layers", "diff_ids": diffIDs},
	}))
	tipo := "application/vnd.oci.image.manifest.v1+json"
	m := r.adicionar("manifests", tipo, jsonQA(t, map[string]any{"schemaVersion": 2, "mediaType": tipo, "config": c, "layers": camadas}))
	return imagemQA{m.Digest, c.Digest}
}

const enderecoRegistroQA = "127.0.0.1:15000"

func (r registroQA) selar(repo string, img imagemQA) ImagemSelada {
	rota := "/v2/qa/" + repo
	return ImagemSelada{
		Identidade: autoridade.Imagem{Referencia: enderecoRegistroQA + "/qa/" + repo + "@" + img.manifesto, Manifesto: img.manifesto, Config: img.config, ID: img.config},
		Manifesto:  r[rota+"/manifests/"+img.manifesto].dados, Config: r[rota+"/blobs/"+img.config].dados,
	}
}

// Skopeo escolhe Linux amd64 na origem fixada e grava um manifesto OCI local.
func (r registroQA) carregarPostgres(t *testing.T, dir string) ImagemSelada {
	t.Helper()
	ler := func(nome string) []byte {
		p := filepath.Join(dir, nome)
		st, err := os.Lstat(p)
		if err != nil || !st.Mode().IsRegular() || st.Size() <= 0 || st.Size() > limiteOCI {
			t.Fatal("metadado OCI do PostgreSQL ausente")
		}
		b, err := os.ReadFile(p)
		if err != nil {
			t.Fatal("metadado OCI do PostgreSQL ilegível")
		}
		return b
	}
	m := ler("manifest.json")
	var doc struct {
		Config descritorOCI
		Layers []descritorOCI
	}
	if json.Unmarshal(m, &doc) != nil || !digestOCI(doc.Config.Digest) {
		t.Fatal("manifesto do PostgreSQL inválido")
	}
	digest := digestQA(m)
	r["/v2/qa/db/manifests/"+digest] = conteudoOCIQA{tipo: tipoManifestoOCI, dados: m}
	r["/v2/qa/db/blobs/"+doc.Config.Digest] = conteudoOCIQA{tipo: tipoConfigOCI, dados: ler(strings.TrimPrefix(doc.Config.Digest, "sha256:"))}
	img := r.selar("db", imagemQA{digest, doc.Config.Digest})
	if !img.conferir(false) {
		t.Fatal("cadeia OCI do PostgreSQL divergente")
	}
	for _, camada := range doc.Layers {
		p := filepath.Join(dir, strings.TrimPrefix(camada.Digest, "sha256:"))
		st, err := os.Lstat(p)
		if err != nil || !st.Mode().IsRegular() || st.Size() != camada.Size {
			t.Fatal("camada OCI do PostgreSQL divergente")
		}
		r["/v2/qa/db/blobs/"+camada.Digest] = conteudoOCIQA{tipo: camada.MediaType, arquivo: p, tamanho: camada.Size}
	}
	return img
}

func (r registroQA) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	if req.Method != "GET" && req.Method != "HEAD" {
		w.WriteHeader(405)
		return
	}
	w.Header().Set("Docker-Distribution-API-Version", "registry/2.0")
	if req.URL.Path == "/v2/" {
		w.Header().Set("Content-Type", "application/json")
		if req.Method == "GET" {
			_, _ = w.Write([]byte("{}"))
		}
		return
	}
	b, ok := r[req.URL.Path]
	if !ok {
		http.NotFound(w, req)
		return
	}
	w.Header().Set("Content-Type", b.tipo)
	if b.arquivo != "" {
		f, err := os.Open(b.arquivo)
		if err != nil {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		defer f.Close()
		w.Header().Set("Docker-Content-Digest", filepath.Base(req.URL.Path))
		w.Header().Set("Content-Length", strconv.FormatInt(b.tamanho, 10))
		http.ServeContent(w, req, "", time.Time{}, f)
		return
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(b.dados)))
	w.Header().Set("Docker-Content-Digest", digestQA(b.dados))
	w.WriteHeader(200)
	if req.Method == "GET" {
		_, _ = w.Write(b.dados)
	}
}
