// Exercita o transporte com arquivos sintéticos e o backend local real do rclone.
package espelho_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
)

const base = "frequenciapp-20261013T093000Z-0123abcd"

type cenario struct {
	origem, destino string
	manifesto       espelho.Manifesto
	bytes           map[string][]byte
	local           *espelho.Local
}

func dirPrivado(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	return dir
}

func gravar(t *testing.T, dir, nome string, b []byte) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, nome), b, 0600); err != nil {
		t.Fatal(err)
	}
}

func preparar(t *testing.T, cifra string, ambiente bool) cenario {
	t.Helper()
	binario := os.Getenv("FREQUENCIAPP_RCLONE_TESTE")
	if binario == "" {
		t.Skip("FREQUENCIAPP_RCLONE_TESTE não aponta para o rclone isolado.")
	}
	for _, caminho := range []string{"/home/ubuntu", "/opt/frequenciapp", "/run/docker.sock", "/var/run/docker.sock", "/etc/resolv.conf"} {
		if _, err := os.Lstat(caminho); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("Sandbox ainda expõe caminhos do ambiente externo.")
		}
	}
	interfaces, err := net.Interfaces()
	status, statusErr := os.ReadFile("/proc/self/status")
	if err != nil || len(interfaces) != 1 || interfaces[0].Flags&net.FlagLoopback == 0 || statusErr != nil || os.Geteuid() == 0 ||
		!strings.Contains(string(status), "CapEff:	0000000000000000\n") || !strings.Contains(string(status), "NoNewPrivs:	1\n") {
		t.Fatal("O ensaio exige rede privada e processo sem privilégios.")
	}
	c := cenario{origem: dirPrivado(t), destino: dirPrivado(t), bytes: make(map[string][]byte)}
	c.manifesto = espelho.Manifesto{Base: base, Destino: c.destino}
	incluir := func(nome string, b []byte) string {
		soma := fmt.Sprintf("%x", sha256.Sum256(b))
		gravar(t, c.origem, nome, b)
		c.bytes[nome] = b
		c.manifesto.Membros = append(c.manifesto.Membros, espelho.Membro{Nome: nome, SHA256: soma, Bytes: int64(len(b))})
		return soma
	}
	incluirPar := func(nome string, b []byte) string {
		sha := incluir(nome, b)
		sidecar := nome + ".sha256"
		soma := incluir(sidecar, []byte(sha+"  "+nome+"\n"))
		return fmt.Sprintf(`{"nome":%q,"sha256":%q},{"nome":%q,"sha256":%q}`, nome, sha, sidecar, soma)
	}
	artefatos := incluirPar(base+".dump."+cifra, bytes.Repeat([]byte("dump sintético\x00\xff"), 4096))
	if ambiente {
		artefatos += "," + incluirPar(base+"-ambiente.env."+cifra, []byte("ambiente sintético\x00"))
	}
	recibo := fmt.Sprintf(`{"versao":1,"base":%q,"em":"2026-10-13T09:30:00Z","escopo":{"tipo":"schema","schema":"public","banco":"qa","alvo":"qa"},"criptografia":%q,"destinatario":"sintetico","remoto":"","etapas":{"local":true,"remotoVerificado":false,"recuperacaoExercitada":false},"artefatos":[%s]}`+"\n", base, cifra, artefatos)
	incluir(base+".confirmado.json", []byte(recibo))
	gravar(t, c.origem, "nao-transferir", []byte("fora do manifesto"))
	c.local, err = espelho.AbrirLocal(binario, c.destino)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.local.Close() })
	return c
}

func conferirArquivos(t *testing.T, dir string, esperados map[string][]byte) {
	t.Helper()
	entradas, err := os.ReadDir(dir)
	if err != nil || len(entradas) != len(esperados) {
		t.Fatalf("Inventário divergente: %v, %v", entradas, err)
	}
	for _, entrada := range entradas {
		nome := entrada.Name()
		info, err := entrada.Info()
		if err != nil || !info.Mode().IsRegular() || info.Mode().Perm() != 0600 {
			t.Fatalf("Tipo ou modo divergente para %s: %v", nome, err)
		}
		obtido, err := os.ReadFile(filepath.Join(dir, nome))
		if esperado, ok := esperados[nome]; !ok || err != nil || !bytes.Equal(obtido, esperado) {
			t.Fatalf("Bytes divergentes para %s: %v", nome, err)
		}
	}
}

func TestPublicaConjuntoExatoEReleEspelho(t *testing.T) {
	c := preparar(t, "age", true)
	ctx := context.Background()
	if err := c.local.Publicar(ctx, c.origem, c.manifesto); err != nil {
		t.Fatal(err)
	}
	conferirArquivos(t, c.destino, c.bytes)
	if err := c.local.Verificar(ctx, c.manifesto); err != nil {
		t.Fatal(err)
	}
	for nome := range c.bytes {
		origem, errOrigem := os.Stat(filepath.Join(c.origem, nome))
		destino, errDestino := os.Stat(filepath.Join(c.destino, nome))
		if errOrigem != nil || errDestino != nil || os.SameFile(origem, destino) {
			t.Fatalf("O arquivo no espelho não é uma cópia independente: %s", nome)
		}
	}
}
