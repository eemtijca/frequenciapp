// Exercita a custódia separada, a trava externa e a publicação atômica.
package catalogo

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/guardiao"
)

func TestCustodianteSeguraTravaEPublicaSemSobrescrita(t *testing.T) {
	raiz := t.TempDir()
	if err := os.Chmod(raiz, 0700); err != nil {
		t.Fatal(err)
	}
	criar := func(nome string) string {
		d := filepath.Join(raiz, nome)
		if err := os.Mkdir(d, 0700); err != nil {
			t.Fatal(err)
		}
		return d
	}
	catalogoDir, journal := criar("catalogo"), criar("journal")
	if err := os.Chmod(journal, 0750); err != nil {
		t.Fatal(err)
	}
	trava := filepath.Join(raiz, "operacoes.lock")
	if err := os.WriteFile(trava, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(trava, 0640); err != nil {
		t.Fatal(err)
	}
	socket := filepath.Join(raiz, "custodia.sock")
	publica, privada, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	chaveCatalogo := filepath.Join(raiz, "catalogo.key")
	if err := os.WriteFile(chaveCatalogo, privada, 0600); err != nil {
		t.Fatal(err)
	}
	chaveGuardiao := filepath.Join(raiz, "guardiao.key")
	publicaGuardiao, privadaGuardiao, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(chaveGuardiao, privadaGuardiao, 0600); err != nil {
		t.Fatal(err)
	}
	guardaSocket := filepath.Join(raiz, "guardiao.sock")
	guardaListener, err := net.ListenUnix("unix", &net.UnixAddr{Name: guardaSocket, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	guarda, err := guardiao.AbrirServidor(guardiao.Configuracao{
		Socket: guardaSocket, Trava: trava, Estado: filepath.Join(raiz, "perda.json"), Pino: pinoDe(trava),
		UIDProprio: uint32(os.Geteuid()), GIDProprio: uint32(os.Getegid()),
		UIDCliente: uint32(os.Geteuid()), GIDCliente: uint32(os.Getegid()),
		ChavePrivada: chaveGuardiao,
	}, nil, guardaListener)
	if err != nil {
		t.Fatal(err)
	}
	defer guarda.Fechar()
	ctxGuarda, pararGuarda := context.WithCancel(t.Context())
	defer pararGuarda()
	go func() { _ = guarda.Servir(ctxGuarda) }()
	cfg := ConfiguracaoServidor{
		Socket: socket, Catalogo: catalogoDir, Journal: journal,
		Destino:    "ns:123/copias",
		UIDCliente: uint32(os.Geteuid()), GIDCliente: uint32(os.Getegid()),
		UIDCustodiante: uint32(os.Geteuid()), GIDCustodiante: uint32(os.Getegid()),
		PinoCatalogo: pinoDe(catalogoDir), PinoJournal: pinoDe(journal), PinoTrava: pinoDe(trava),
		Guardiao: guardaSocket, ChaveGuardiao: base64.StdEncoding.EncodeToString(publicaGuardiao),
		ChavePrivada:    chaveCatalogo,
		MinimoConjuntos: 30,
	}
	s, err := AbrirServidor(cfg)
	if err != nil {
		t.Fatal(err)
	}
	s.escrita = true
	defer s.Fechar()
	ctx, cancelar := context.WithCancel(t.Context())
	defer cancelar()
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: socket, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(socket, 0660); err != nil {
		t.Fatal(err)
	}
	go func() { _ = s.ServirListener(ctx, l) }()
	esperarSocket(t, socket)
	cliente, err := AbrirCliente(socket, uint32(os.Geteuid()), uint32(os.Getegid()), cfg.PinoTrava, cfg.Destino, publica)
	if err != nil {
		t.Fatal(err)
	}
	defer cliente.Close()
	outra, _, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	if intruso, err := AbrirCliente(socket, uint32(os.Geteuid()), uint32(os.Getegid()), cfg.PinoTrava, cfg.Destino, outra); err == nil {
		_ = intruso.Close()
		t.Fatal("respondente com chave não pinada foi aceito")
	}
	a, cat := cenarioCatalogo(t)
	historico := filepath.Join(journal, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb")
	if err := os.Mkdir(historico, 0750); err != nil {
		t.Fatal(err)
	}
	intencaoHistorico := []byte(`{"pedido":{"acao":"backup-banco","planoSha256":"` + strings.Repeat("9", 64) + `"}}`)
	if err := os.WriteFile(filepath.Join(historico, "intencao.json"), intencaoHistorico, 0640); err != nil {
		t.Fatal(err)
	}
	somaHistorico := sha256.Sum256(intencaoHistorico)
	desfechoHistorico := fmt.Sprintf(`{"versao":1,"evidencia":{"intencaoSha256":"%x","desfecho":"aplicado","provaSha256":"%s"}}`, somaHistorico, strings.Repeat("8", 64))
	if err := os.WriteFile(filepath.Join(historico, "desfecho.json"), []byte(desfechoHistorico), 0640); err != nil {
		t.Fatal(err)
	}
	cliente.DefinirPlano(a.RevisaoSHA256)
	lease, err := cliente.Adquirir(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer lease.Close()
	if err := cliente.Conferir(t.Context()); err != nil {
		t.Fatal(err)
	}
	intencao := []byte(`{"pedido":{"acao":"backup-banco","planoSha256":"` + a.RevisaoSHA256 + `"}}`)
	id := "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
	dir := filepath.Join(journal, id)
	if err := os.Mkdir(dir, 0750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "intencao.json"), intencao, 0640); err != nil {
		t.Fatal(err)
	}
	soma := sha256.Sum256(intencao)
	digest, err := cliente.PublicarIntegral(t.Context(), a, cat, fmt.Sprintf("%x", soma))
	if err != nil || len(digest) != 64 {
		t.Fatalf("publicação recusada: %s, %v", digest, err)
	}
	if _, err := os.Stat(filepath.Join(catalogoDir, cat.Conjunto.Base+".catalogo.json")); err != nil {
		t.Fatal(err)
	}
	if _, err := cliente.PublicarIntegral(t.Context(), a, cat, fmt.Sprintf("%x", soma)); err == nil {
		t.Fatal("segunda publicação aceita")
	}
}

func pinoDe(caminho string) Pino {
	i, err := os.Stat(caminho)
	if err != nil {
		panic(err)
	}
	st := i.Sys().(*syscall.Stat_t)
	return Pino{Dispositivo: st.Dev, Inode: st.Ino}
}

func esperarSocket(t *testing.T, caminho string) {
	t.Helper()
	limite := time.Now().Add(2 * time.Second)
	for time.Now().Before(limite) {
		if _, err := os.Stat(caminho); err == nil {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("socket do custodiante não apareceu")
}

func TestVerificarRegistroIndependente(t *testing.T) {
	raiz := t.TempDir()
	if err := os.Chmod(raiz, 0700); err != nil {
		t.Fatal(err)
	}
	journal := filepath.Join(raiz, "journal")
	catalogoDir := filepath.Join(raiz, "catalogo")
	for _, d := range []string{journal, catalogoDir} {
		if err := os.Mkdir(d, 0700); err != nil {
			t.Fatal(err)
		}
	}
	operacao := "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
	alvo := strings.Repeat("a", 64)
	plano := strings.Repeat("b", 64)
	dir := filepath.Join(journal, operacao)
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	em := "2026-12-06T12:00:00Z"
	intencao := []byte(`{"versao":1,"operacao":"` + operacao + `","alvo":"` + alvo + `","pedido":{"acao":"backup-banco","planoSha256":"` + plano + `"},"em":"` + em + `"}`)
	if err := os.WriteFile(filepath.Join(dir, "intencao.json"), intencao, 0600); err != nil {
		t.Fatal(err)
	}
	_, cat := cenarioCatalogo(t)
	registro, err := registroCatalogo(fmt.Sprintf("%x", sha256.Sum256(intencao)), cat)
	if err != nil {
		t.Fatal(err)
	}
	digest := fmt.Sprintf("%x", sha256.Sum256(registro))
	desfecho := []byte(`{"versao":1,"evidencia":{"intencaoSha256":"` + fmt.Sprintf("%x", sha256.Sum256(intencao)) + `","desfecho":"aplicado","provaSha256":"` + digest + `"},"em":"` + em + `"}`)
	if err := os.WriteFile(filepath.Join(dir, "desfecho.json"), desfecho, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(catalogoDir, cat.Conjunto.Base+".catalogo.json"), registro, 0600); err != nil {
		t.Fatal(err)
	}
	v, err := VerificarRegistro(journal, catalogoDir, operacao, alvo, plano)
	if err != nil || v.Base != cat.Conjunto.Base || v.Digest != digest || v.Plano != plano {
		t.Fatalf("registro independente recusado: %+v, %v", v, err)
	}
	if _, err := VerificarRegistro(journal, catalogoDir, operacao, alvo, strings.Repeat("c", 64)); err == nil {
		t.Fatal("plano divergente aceito")
	}
}

func TestServidorCatalogoRecusaEscritaSemCapacidade(t *testing.T) {
	srv := &Servidor{escrita: false}
	sessao := &sessaoServidor{}
	_, err := sessao.executar(srv, t.Context(), pedido{Acao: "publicar"})
	if err == nil {
		t.Fatal("publicação aceita sem capacidade de escrita")
	}
}
