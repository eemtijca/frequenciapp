// Exercita a publicação integral e sem sobrescrita do catálogo.
package catalogo

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/limites"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

func TestListarRegistrosNaoContabilizaReservasNoLimite(t *testing.T) {
	raiz, err := os.OpenRoot(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer raiz.Close()
	if err := raiz.Mkdir(pastaReservas, 0700); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < limiteRegistros; i++ {
		nome := fmt.Sprintf("frequenciapp-20261206T000000Z-%08x.catalogo.json", i)
		if err := raiz.WriteFile(nome, nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := raiz.WriteFile(".frequenciapp-20261206T000000Z-00000001.tmp-00000001", nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := raiz.WriteFile(".frequenciapp-20261206T000000Z-00000002.tmp-00000002", nil, 0600); err != nil {
		t.Fatal(err)
	}
	if nomes, err := ListarRegistros(raiz); err != nil || len(nomes) != limiteRegistros {
		t.Fatalf("listagem do catálogo lotado: registros=%d, erro=%v", len(nomes), err)
	}
	excedente := "frequenciapp-20261206T000000Z-ffffffff.catalogo.json"
	if err := raiz.WriteFile(excedente, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if nomes, err := ListarRegistros(raiz); err == nil || len(nomes) != 0 {
		t.Fatalf("listagem acima do limite: registros=%d, erro=%v", len(nomes), err)
	}
	if err := raiz.Remove(excedente); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < limiteVarredura-limiteRegistros-2; i++ {
		if err := raiz.WriteFile(fmt.Sprintf(".residuo-%d", i), nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	if nomes, err := ListarRegistros(raiz); err == nil || len(nomes) != 0 {
		t.Fatalf("varredura acima do teto: registros=%d, erro=%v", len(nomes), err)
	}
}

func cenarioCatalogo(t *testing.T) (rotina.Adocao, rotina.CatalogoDropbox) {
	t.Helper()
	base := "frequenciapp-20260115T000000Z-00000001"
	dumpNome := base + ".dump.gpg"
	dumpSHA := strings.Repeat("d", 64)
	linha := dumpSHA + "  " + dumpNome + "\n"
	sidecarSHA := fmt.Sprintf("%x", sha256.Sum256([]byte(linha)))
	reciboSHA := strings.Repeat("c", 64)
	manifesto := espelho.Manifesto{
		Base: base, Destino: "ns:123/copias",
		Membros: []espelho.Membro{
			{Nome: dumpNome, SHA256: dumpSHA, Bytes: 10},
			{Nome: dumpNome + ".sha256", SHA256: sidecarSHA, Bytes: int64(len(linha))},
			{Nome: base + ".confirmado.json", SHA256: reciboSHA, Bytes: 1},
		},
	}
	if !manifesto.Valido() {
		t.Fatal("manifesto de teste inválido")
	}
	a := rotina.Adocao{
		Alvo: strings.Repeat("a", 64), RevisaoSHA256: strings.Repeat("b", 64),
		Banco:  copia.Banco{Cluster: "1", Nome: "qa", Usuario: "qa", Socket: "/socket"},
		Schema: "public", DiretorioCopia: "/copia", DiretorioPostgres: "/pg",
		BinarioGPG: "/gpg", ChaveiroGPG: "/chaves", DestinatarioGPG: strings.Repeat("A", 40),
		Dropbox: espelho.AdocaoDropbox{Conta: "dbid:conta", Aplicativo: "token", Namespace: "123", PastaID: "id:pasta", Pasta: "/copias", ArquivoToken: "/token", Trava: "/trava", LimiteBytes: limites.Cifra, PrazoPedido: time.Second},
	}
	return a, rotina.CatalogoDropbox{Conjunto: copia.Conjunto{Base: base, ReciboSHA256: reciboSHA}, Manifesto: manifesto}
}

func TestPublicarIntegralSemSobrescrita(t *testing.T) {
	a, cat := cenarioCatalogo(t)
	dir := t.TempDir()
	// O diretório do teste nasce com o umask do processo; Abrir exige 0700.
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	c, err := Abrir(dir, uint32(os.Geteuid()))
	if err != nil {
		t.Fatal(err)
	}
	c.escrita = true
	defer c.Fechar()
	for _, destino := range []string{"", " ns:123/copias", strings.Repeat("x", 257)} {
		invalido := cat
		invalido.Manifesto.Destino = destino
		if _, err := c.PublicarIntegral(t.Context(), a, invalido, strings.Repeat("e", 64)); err == nil {
			t.Fatal("publicação aceitou destino inválido")
		}
	}
	if entradas, err := os.ReadDir(dir); err != nil || len(entradas) != 0 {
		t.Fatalf("destino inválido deixou arquivos no catálogo: %v", err)
	}
	digest, err := c.PublicarIntegral(context.Background(), a, cat, strings.Repeat("e", 64))
	if err != nil {
		t.Fatal(err)
	}
	if len(digest) != 64 || digest == cat.SHA256(a) {
		t.Fatalf("digest do custodiante inesperado: %s", digest)
	}
	b, err := os.ReadFile(filepath.Join(dir, cat.Conjunto.Base+".catalogo.json"))
	if err != nil {
		t.Fatal(err)
	}
	var lido struct {
		Versao         int
		IntencaoSHA256 string
		Catalogo       rotina.CatalogoDropbox
	}
	if json.Unmarshal(b, &lido) != nil || lido.Versao != 1 || lido.IntencaoSHA256 != strings.Repeat("e", 64) ||
		lido.Catalogo.Conjunto != cat.Conjunto || lido.Catalogo.Manifesto.Base != cat.Manifesto.Base {
		t.Fatal("catálogo publicado não confere")
	}
	antes := append([]byte(nil), b...)
	if _, err := c.PublicarIntegral(context.Background(), a, cat, strings.Repeat("e", 64)); err == nil {
		t.Fatal("segunda publicação sobrescreveu o catálogo")
	}
	b, err = os.ReadFile(filepath.Join(dir, cat.Conjunto.Base+".catalogo.json"))
	if err != nil || string(b) != string(antes) {
		t.Fatal("catálogo foi alterado após a recusa")
	}
}

func TestCustodianteRecusaEscritaSemCapacidade(t *testing.T) {
	dir := t.TempDir()
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	c, err := Abrir(dir, uint32(os.Geteuid()))
	if err != nil {
		t.Fatal(err)
	}
	defer c.Fechar()
	a, cat := cenarioCatalogo(t)
	if _, err := c.PublicarIntegral(t.Context(), a, cat, strings.Repeat("e", 64)); err == nil {
		t.Fatal("custodiante publicou sem capacidade")
	}
}
