// Exercita a custódia separada, a trava externa e a publicação atômica.
package catalogo

import (
	"context"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"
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
	cfg := ConfiguracaoServidor{
		Socket: socket, Catalogo: catalogoDir, Journal: journal, Trava: trava,
		UIDCliente: uint32(os.Geteuid()), GIDCliente: uint32(os.Getegid()),
		UIDCustodiante: uint32(os.Geteuid()), GIDCustodiante: uint32(os.Getegid()),
		PinoCatalogo: pinoDe(catalogoDir), PinoJournal: pinoDe(journal), PinoTrava: pinoDe(trava),
		MinimoConjuntos: 30,
	}
	s, err := AbrirServidor(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Fechar()
	ctx, cancelar := context.WithCancel(t.Context())
	defer cancelar()
	go func() { _ = s.Servir(ctx) }()
	esperarSocket(t, socket)
	cliente, err := AbrirCliente(socket, uint32(os.Geteuid()), uint32(os.Getegid()))
	if err != nil {
		t.Fatal(err)
	}
	defer cliente.Close()
	lease, err := cliente.Adquirir(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer lease.Close()
	if err := cliente.Conferir(t.Context()); err != nil {
		t.Fatal(err)
	}
	a, cat := cenarioCatalogo(t)
	intencao := []byte(`{"pedido":{"acao":"backup-banco","planoSha256":"` + a.RevisaoSHA256 + `"}}`)
	id := "frequenciapp-20260115T000000Z-00000001"
	dir := filepath.Join(journal, id)
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "intencao.json"), intencao, 0600); err != nil {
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
