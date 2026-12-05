//go:build linux

package rotina

import (
	"context"
	"errors"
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
	catalogo := CatalogoDropbox{
		Conjunto:  copia.Conjunto{Base: base, ReciboSHA256: strings.Repeat("c", 64)},
		Manifesto: espelho.Manifesto{Base: base, Destino: adocaoDropbox.Destino(), Membros: []espelho.Membro{{Nome: base + ".dump.gpg", SHA256: strings.Repeat("d", 64), Bytes: 1}}},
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

func guardaComJanela(aberta *bool, eventos *[]string, partidas *int) GuardaPartida {
	return func(context.Context) error {
		*partidas++
		*eventos = append(*eventos, "partida")
		if len(*eventos) < 2 || (*eventos)[len(*eventos)-2] != "autoridade" {
			return errors.New("partida executada antes da última consulta de autoridade")
		}
		if *aberta {
			return nil
		}
		return errSemPartida
	}
}

func TestRestaurarDropboxConfirmadoPreservaJournalNaUltimaGuarda(t *testing.T) {
	cenario := prepararRecuperacaoDropbox(t)
	semearJournal(t, cenario.a)
	antes := retratoJournal(t, cenario.journal)
	janelaAberta := true
	var eventos []string
	conferir := func(context.Context, AdocaoRecuperacao, string) error {
		eventos = append(eventos, "autoridade")
		janelaAberta = false
		return nil
	}
	observarChamado := false
	observar := func(context.Context, copia.Banco, string) (string, error) {
		observarChamado = true
		return strings.Repeat("e", 64), nil
	}
	partidas := 0
	partida := guardaComJanela(&janelaAberta, &eventos, &partidas)
	if _, err := RestaurarDropboxConfirmado(context.Background(), cenario.a, cenario.catalogo, cenario.prova, cenario.dropbox, conferir, observar, partida); !errors.Is(err, errSemPartida) {
		t.Fatalf("erro = %v; esperado recusa da última guarda", err)
	}
	if partidas != 1 {
		t.Fatalf("partida chamada %d vezes; esperado 1", partidas)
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

type dublêBaixador struct{ chamadas int }

func (d *dublêBaixador) ConfereAdocao(espelho.AdocaoDropbox) bool { return true }
func (d *dublêBaixador) Baixar(context.Context, string, espelho.Manifesto) (string, error) {
	d.chamadas++
	return "", errors.New("download inesperado")
}

type dublêRestaurador struct{ chamadas int }

func (d *dublêRestaurador) RestaurarAutorizado(context.Context, copia.Banco, copia.Banco, string, string, copia.Conjunto, string, func(context.Context) error) error {
	d.chamadas++
	return nil
}

func TestRestaurarDropboxComNaoBaixaNemRestauraNaUltimaGuarda(t *testing.T) {
	cenario := prepararRecuperacaoDropbox(t)
	semearJournal(t, cenario.a)
	antes := retratoJournal(t, cenario.journal)
	janelaAberta := true
	var eventos []string
	conferir := func(context.Context, AdocaoRecuperacao, string) error {
		eventos = append(eventos, "autoridade")
		janelaAberta = false
		return nil
	}
	observarChamado := false
	observar := func(context.Context, copia.Banco, string) (string, error) {
		observarChamado = true
		return strings.Repeat("e", 64), nil
	}
	partidas := 0
	partida := guardaComJanela(&janelaAberta, &eventos, &partidas)
	baixador, restaurador := &dublêBaixador{}, &dublêRestaurador{}
	if _, err := restaurarDropboxCom(context.Background(), cenario.a, cenario.catalogo, cenario.prova, baixador, restaurador, conferir, observar, partida); !errors.Is(err, errSemPartida) {
		t.Fatalf("erro = %v; esperado recusa da última guarda", err)
	}
	if partidas != 1 || baixador.chamadas != 0 || restaurador.chamadas != 0 || observarChamado {
		t.Fatalf("chamadas inesperadas: partida=%d, download=%d, restauração=%d, observação=%t", partidas, baixador.chamadas, restaurador.chamadas, observarChamado)
	}
	if !reflect.DeepEqual(antes, retratoJournal(t, cenario.journal)) {
		t.Fatal("o journal preexistente foi alterado")
	}
}
