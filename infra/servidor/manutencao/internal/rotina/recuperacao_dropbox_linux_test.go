//go:build linux

package rotina

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/limites"
)

func TestRestaurarDropboxConfirmadoRecusaNaUltimaGuarda(t *testing.T) {
	raiz := t.TempDir()
	criarDir := func(nome string) string {
		t.Helper()
		caminho := filepath.Join(raiz, nome)
		if err := os.Mkdir(caminho, 0700); err != nil {
			t.Fatal(err)
		}
		return caminho
	}
	trava, journal, copiaDir, estagio := criarDir("trava"), criarDir("journal"), criarDir("copia"), criarDir("estagio")
	alvo := strings.Repeat("a", 64)
	if err := os.WriteFile(filepath.Join(trava, "operacoes-"+alvo+".lock"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	adocaoDropbox := espelho.AdocaoDropbox{
		Conta: "dbid:conta", Aplicativo: "token", Namespace: "123", PastaID: "id:pasta", Pasta: "/copias",
		ArquivoToken: filepath.Join(raiz, "token"), Trava: filepath.Join(raiz, "trava-dropbox"),
		LimiteBytes: limites.Cifra, PrazoPedido: time.Second,
	}
	dropbox, err := espelho.AbrirDropbox(adocaoDropbox)
	if err != nil {
		t.Fatal(err)
	}
	origem := Adocao{
		Alvo: alvo, RevisaoSHA256: strings.Repeat("b", 64), RaizTrava: trava, RaizJournal: journal,
		Banco:  copia.Banco{Socket: filepath.Join(raiz, "socket-origem"), Porta: 5432, Usuario: "qa", Nome: "qa", Cluster: "101"},
		Schema: "public", DiretorioCopia: copiaDir, DiretorioPostgres: filepath.Join(raiz, "postgres"),
		BinarioGPG: filepath.Join(raiz, "gpg"), ChaveiroGPG: filepath.Join(raiz, "chaves"),
		DestinatarioGPG: strings.Repeat("A", 40), Dropbox: adocaoDropbox,
	}
	base := "frequenciapp-20260115T000000Z-00000001"
	catalogo := CatalogoDropbox{
		Conjunto:  copia.Conjunto{Base: base, ReciboSHA256: strings.Repeat("c", 64)},
		Manifesto: espelho.Manifesto{Base: base, Destino: adocaoDropbox.Destino(), Membros: []espelho.Membro{{Nome: base + ".dump.gpg", SHA256: strings.Repeat("d", 64), Bytes: 1}}},
	}
	a := AdocaoRecuperacao{
		Origem:           origem,
		Banco:            copia.Banco{Socket: filepath.Join(raiz, "socket-destino"), Porta: 5433, Usuario: "qa", Nome: "qa", Cluster: "202"},
		DiretorioEstagio: estagio, ChaveiroRecuperacao: filepath.Join(raiz, "recuperacao"),
	}
	prova := catalogo.SHA256(origem)
	var eventos []string
	conferir := func(context.Context, AdocaoRecuperacao, string) error {
		eventos = append(eventos, "autoridade")
		return nil
	}
	observarChamado := false
	observar := func(context.Context, copia.Banco, string) (string, error) {
		observarChamado = true
		return strings.Repeat("e", 64), nil
	}
	partidaChamadas := 0
	partida := func(context.Context) error {
		partidaChamadas++
		eventos = append(eventos, "partida")
		if len(eventos) < 2 || eventos[len(eventos)-2] != "autoridade" {
			return errors.New("partida executada antes da última consulta de autoridade")
		}
		return errSemPartida
	}
	if _, err := RestaurarDropboxConfirmado(context.Background(), a, catalogo, prova, dropbox, conferir, observar, partida); !errors.Is(err, errSemPartida) {
		t.Fatalf("erro = %v; esperado recusa da última guarda", err)
	}
	if partidaChamadas != 1 {
		t.Fatalf("partida chamada %d vezes; esperado 1", partidaChamadas)
	}
	if observarChamado {
		t.Fatal("observação foi chamada após a recusa da guarda")
	}
	if len(eventos) < 2 || eventos[len(eventos)-2] != "autoridade" || eventos[len(eventos)-1] != "partida" {
		t.Fatalf("ordem final inesperada: %v", eventos)
	}
	for nome, caminho := range map[string]string{"journal": journal, "estágio": estagio} {
		entradas, err := os.ReadDir(caminho)
		if err != nil || len(entradas) != 0 {
			t.Fatalf("%s deveria permanecer intacto: %v %v", nome, entradas, err)
		}
	}
}
