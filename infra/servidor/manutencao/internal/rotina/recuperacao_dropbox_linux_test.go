//go:build linux

package rotina

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/limites"
)

type cenarioRecuperacao struct {
	a        AdocaoRecuperacao
	catalogo CatalogoDropbox
	prova    string
	dropbox  *espelho.Dropbox
	journal  string
	estagio  string
}

func prepararRecuperacaoDropbox(t *testing.T) cenarioRecuperacao {
	t.Helper()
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
	dumpNome := base + ".dump.gpg"
	dumpSHA := strings.Repeat("d", 64)
	sidecarLinha := dumpSHA + "  " + dumpNome + "\n"
	sidecarSHA := fmt.Sprintf("%x", sha256.Sum256([]byte(sidecarLinha)))
	reciboSHA := strings.Repeat("c", 64)
	manifesto := espelho.Manifesto{
		Base: base, Destino: adocaoDropbox.Destino(),
		Membros: []espelho.Membro{
			{Nome: dumpNome, SHA256: dumpSHA, Bytes: 10},
			{Nome: dumpNome + ".sha256", SHA256: sidecarSHA, Bytes: int64(len(sidecarLinha))},
			{Nome: base + ".confirmado.json", SHA256: reciboSHA, Bytes: 1},
		},
	}
	if !manifesto.Valido() {
		t.Fatal("manifesto sintético inválido")
	}
	catalogo := CatalogoDropbox{
		Conjunto:  copia.Conjunto{Base: base, ReciboSHA256: reciboSHA},
		Manifesto: manifesto,
	}
	a := AdocaoRecuperacao{
		Origem:           origem,
		Banco:            copia.Banco{Socket: filepath.Join(raiz, "socket-destino"), Porta: 5433, Usuario: "qa", Nome: "qa", Cluster: "202"},
		DiretorioEstagio: estagio, ChaveiroRecuperacao: filepath.Join(raiz, "recuperacao"),
	}
	return cenarioRecuperacao{a: a, catalogo: catalogo, prova: catalogo.SHA256(origem), dropbox: dropbox, journal: journal, estagio: estagio}
}

func semearJournal(t *testing.T, a AdocaoRecuperacao) {
	t.Helper()
	motor, err := execucao.Abrir(execucao.Configuracao{
		Alvo: a.Origem.Alvo, RaizTrava: a.Origem.RaizTrava, RaizJournal: a.Origem.RaizJournal,
		ConferirLegado: func(context.Context) (string, error) { return a.Origem.Alvo, nil },
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = motor.Executar(context.Background(), execucao.Pedido{Acao: execucao.Restaurar, PlanoSHA256: strings.Repeat("9", 64)},
		func(context.Context, execucao.Tentativa) error { return nil },
		func(_ context.Context, tentativa execucao.Tentativa) (execucao.Evidencia, error) {
			return execucao.Evidencia{IntencaoSHA256: tentativa.IntencaoSHA256, Desfecho: execucao.Aplicado, ProvaSHA256: strings.Repeat("f", 64)}, nil
		})
	if err != nil {
		t.Fatal(err)
	}
}

func retratoJournal(t *testing.T, raiz string) map[string]string {
	t.Helper()
	retrato := make(map[string]string)
	err := filepath.WalkDir(raiz, func(caminho string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		b, err := os.ReadFile(caminho)
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(raiz, caminho)
		if err != nil {
			return err
		}
		retrato[rel] = string(b)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return retrato
}

// estadoGuarda modela a janela e a ordem das consultas de autoridade. A janela
// só fecha na consulta indicada; a primeira partida precisa ocorrer com
// exatamente três consultas concluídas.
type estadoGuarda struct {
	consultas                int
	aberta                   bool
	abertaPorConsulta        []bool
	fecharNaConsulta         int
	partidas                 int
	consultasPrimeiraPartida int
	inversao                 bool
}

func (g *estadoGuarda) conferir(context.Context, AdocaoRecuperacao, string) error {
	g.consultas++
	g.abertaPorConsulta = append(g.abertaPorConsulta, g.aberta)
	if g.fecharNaConsulta > 0 && g.consultas == g.fecharNaConsulta {
		g.aberta = false
	}
	return nil
}

func (g *estadoGuarda) partida(context.Context) error {
	g.partidas++
	if g.partidas == 1 {
		g.consultasPrimeiraPartida = g.consultas
		if g.consultas != 3 {
			g.inversao = true
			return nil
		}
	}
	if g.aberta {
		return nil
	}
	return errSemPartida
}

func TestRestaurarDropboxConfirmadoPreservaJournalNaUltimaGuarda(t *testing.T) {
	cenario := prepararRecuperacaoDropbox(t)
	semearJournal(t, cenario.a)
	antes := retratoJournal(t, cenario.journal)
	guarda := &estadoGuarda{aberta: true, fecharNaConsulta: 3}
	observarChamado := false
	observar := func(context.Context, copia.Banco, string) (string, error) {
		observarChamado = true
		return strings.Repeat("e", 64), nil
	}
	_, err := RestaurarDropboxConfirmado(context.Background(), cenario.a, cenario.catalogo, cenario.prova, cenario.dropbox, guarda.conferir, observar, guarda.partida)
	if guarda.consultasPrimeiraPartida != 3 {
		t.Fatalf("primeira partida com %d consultas; esperado exatamente 3", guarda.consultasPrimeiraPartida)
	}
	if guarda.inversao {
		t.Fatal("a primeira partida ocorreu antes da consulta final")
	}
	if !errors.Is(err, errSemPartida) {
		t.Fatalf("erro = %v; esperado recusa da última guarda", err)
	}
	if guarda.partidas != 1 {
		t.Fatalf("partida chamada %d vezes; esperado 1", guarda.partidas)
	}
	if len(guarda.abertaPorConsulta) < 3 || !guarda.abertaPorConsulta[0] || !guarda.abertaPorConsulta[1] {
		t.Fatalf("as duas consultas anteriores deveriam manter a janela aberta: %v", guarda.abertaPorConsulta)
	}
	if observarChamado {
		t.Fatal("observação foi chamada após a recusa da guarda")
	}
	if !reflect.DeepEqual(antes, retratoJournal(t, cenario.journal)) {
		t.Fatal("o journal preexistente foi alterado")
	}
	if entradas, err := os.ReadDir(cenario.estagio); err != nil || len(entradas) != 0 {
		t.Fatalf("o estágio não deveria ter sido usado: %v %v", entradas, err)
	}
}

type dublêBaixador struct {
	chamadas int
	estagio  string
	falhar   bool
}

func (d *dublêBaixador) ConfereAdocao(espelho.AdocaoDropbox) bool { return true }
func (d *dublêBaixador) Baixar(context.Context, string, espelho.Manifesto) (string, error) {
	d.chamadas++
	if d.falhar {
		return "", errors.New("download inesperado")
	}
	return d.estagio, nil
}

type dublêRestaurador struct{ chamadas int }

func (d *dublêRestaurador) RestaurarAutorizado(context.Context, copia.Banco, copia.Banco, string, string, copia.Conjunto, string, func(context.Context) error) error {
	d.chamadas++
	return nil
}

func TestRestaurarDropboxComJanelaAbertaConfirmaDesfecho(t *testing.T) {
	cenario := prepararRecuperacaoDropbox(t)
	semearJournal(t, cenario.a)
	antes, err := execucao.InspecionarRetrato(cenario.journal, cenario.a.Origem.Alvo, "")
	if err != nil {
		t.Fatal(err)
	}
	guarda := &estadoGuarda{aberta: true}
	observarChamado := false
	observar := func(context.Context, copia.Banco, string) (string, error) {
		observarChamado = true
		return strings.Repeat("e", 64), nil
	}
	baixador := &dublêBaixador{estagio: t.TempDir()}
	restaurador := &dublêRestaurador{}
	if _, err := restaurarDropboxCom(context.Background(), cenario.a, cenario.catalogo, cenario.prova, baixador, restaurador, guarda.conferir, observar, guarda.partida); err != nil {
		t.Fatalf("controle com janela aberta falhou: %v", err)
	}
	if guarda.inversao || guarda.consultasPrimeiraPartida != 3 || guarda.partidas != 2 {
		t.Fatalf("ordem inesperada no controle: inversao=%t, primeira=%d, partidas=%d", guarda.inversao, guarda.consultasPrimeiraPartida, guarda.partidas)
	}
	if baixador.chamadas != 1 || restaurador.chamadas != 1 || !observarChamado {
		t.Fatalf("chamadas inesperadas: download=%d, restauração=%d, observação=%t", baixador.chamadas, restaurador.chamadas, observarChamado)
	}
	depois, err := execucao.InspecionarRetrato(cenario.journal, cenario.a.Origem.Alvo, "")
	if err != nil {
		t.Fatal(err)
	}
	if depois.Pendente != "" || depois.Encerradas != antes.Encerradas+1 {
		t.Fatalf("desfecho não confirmado no journal: pendente=%q, encerradas=%d -> %d", depois.Pendente, antes.Encerradas, depois.Encerradas)
	}
}
