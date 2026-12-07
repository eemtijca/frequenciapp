// Exercita as recusas e a gravação do journal pelo servidor restrito.
package lancador

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/adocao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/guardiao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/journalrpc"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

func TestEscritorJournalPublicaBytesCanonicos(t *testing.T) {
	base := t.TempDir()
	if err := os.Chmod(base, 0700); err != nil {
		t.Fatal(err)
	}
	journal := filepath.Join(base, "journal")
	custodia := filepath.Join(base, "custodia")
	catalogo := filepath.Join(base, "catalogo")
	recibos := filepath.Join(base, "recibos")
	if err := os.Mkdir(recibos, 0700); err != nil {
		t.Fatal(err)
	}
	for _, d := range []string{journal, custodia, catalogo} {
		if err := os.Mkdir(d, 0750); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Chmod(catalogo, 0700); err != nil {
		t.Fatal(err)
	}
	socket := filepath.Join(base, "journal.sock")
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: socket, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(socket, 0660); err != nil {
		t.Fatal(err)
	}
	publica, privada, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	raiz, err := os.OpenRoot(journal)
	if err != nil {
		t.Fatal(err)
	}
	cus, err := os.OpenRoot(custodia)
	if err != nil {
		t.Fatal(err)
	}
	cat, err := os.OpenRoot(catalogo)
	if err != nil {
		t.Fatal(err)
	}
	trava := filepath.Join(base, "trava")
	if err := os.WriteFile(trava, nil, 0640); err != nil {
		t.Fatal(err)
	}
	ti, err := os.Stat(trava)
	if err != nil {
		t.Fatal(err)
	}
	st := ti.Sys().(*syscall.Stat_t)
	guardaPublica, guardaPrivada, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	guardaChave := filepath.Join(base, "guardiao.key")
	if err := os.WriteFile(guardaChave, guardaPrivada, 0600); err != nil {
		t.Fatal(err)
	}
	guardaSocket := filepath.Join(base, "guardiao.sock")
	guardaListener, err := net.ListenUnix("unix", &net.UnixAddr{Name: guardaSocket, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	guarda, err := guardiao.AbrirServidor(guardiao.Configuracao{
		Socket: guardaSocket, Trava: trava, Estado: filepath.Join(base, "perda.json"),
		Pino:       guardiao.Pino{Dispositivo: uint64(st.Dev), Inode: st.Ino},
		UIDProprio: uint32(os.Geteuid()), GIDProprio: uint32(os.Getegid()),
		UIDCliente: uint32(os.Geteuid()), GIDCliente: uint32(os.Getegid()),
		ChavePrivada: guardaChave,
	}, nil, guardaListener)
	if err != nil {
		t.Fatal(err)
	}
	defer guarda.Fechar()
	guardaCtx, pararGuarda := context.WithCancel(t.Context())
	defer pararGuarda()
	go func() { _ = guarda.Servir(guardaCtx) }()
	clienteGuarda, err := guardiao.AbrirCliente(guardaSocket, uint32(os.Geteuid()), uint32(os.Getegid()), guardaPublica)
	if err != nil {
		t.Fatal(err)
	}
	alvo := strings.Repeat("a", 64)
	plano := strings.Repeat("b", 64)
	s := &journalServidor{raiz: raiz, custodia: cus, catalogo: cat, alvo: alvo, uidExecutor: uint32(os.Geteuid()),
		gidExecutor: uint32(os.Getegid()), gidCustodia: uint32(os.Getegid()), chave: privada,
		chaveGuardiao: guardaPublica, guarda: clienteGuarda,
		pino:       guardiao.Pino{Dispositivo: uint64(st.Dev), Inode: st.Ino},
		composicao: strings.Repeat("d", 64), unidade: "teste.service", escrita: true, socket: socket}
	defer s.Fechar()
	s.recibos, err = os.OpenRoot(recibos)
	if err != nil {
		t.Fatal(err)
	}
	operacao := "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
	em := "2026-12-06T12:00:00Z"
	intencao := []byte(`{"versao":1,"operacao":"` + operacao + `","alvo":"` + alvo + `","pedido":{"acao":"backup-banco","planoSha256":"` + plano + `"},"em":"` + em + `"}` + "\n")
	bytesRecibo := []byte("{\"versao\":1}\n")
	reciboAlterado := []byte("{\"versao\":2}\n")
	registro, recibo, nome := registroSinteticoJournal(t, intencao, bytesRecibo)
	desfecho := []byte(`{"versao":1,"evidencia":{"intencaoSha256":"` + execucao.DigestPublicado(intencao) + `","desfecho":"aplicado","provaSha256":"` + hashBytes(registro) + `"},"em":"` + em + `"}` + "\n")
	s.vinculo = adocao.VinculoBackup{
		Versao: 1, Alvo: alvo, GeracaoSHA256: alvo, PerfilSHA256: alvo, PinosSHA256: alvo,
		ComposicaoSHA256: s.composicao, PinosComposicaoSHA256: alvo, DestinosSHA256: alvo,
		CatalogoSHA256: alvo, PlanoSHA256: plano,
	}
	corte, privCorte, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	pubCatalogo, privCatalogo, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	var revogada atomic.Bool
	var alterarCatalogo atomic.Bool
	var alterarRecibo atomic.Bool
	var decisaoComReciboAlterado atomic.Bool
	var consultas atomic.Int32
	caminhoDependencia := filepath.Join(custodia, operacao+".json")
	caminhoCatalogo := filepath.Join(catalogo, nome)
	caminhoRecibo := filepath.Join(recibos, strings.TrimSuffix(nome, ".catalogo.json")+".confirmado.json")
	assinador, err := adocao.NovoAssinadorCatalogo(privCatalogo, corte, func(_ context.Context, q adocao.ConsultaCatalogo, desafio [32]byte) (adocao.AtestacaoCatalogo, error) {
		consultas.Add(1)
		entradas, err := os.ReadDir(filepath.Join(journal, operacao))
		if err != nil || len(entradas) != 1 || entradas[0].Name() != "intencao.json" {
			return adocao.AtestacaoCatalogo{}, adocao.ErrCorteCatalogo
		}
		b, err := os.ReadFile(caminhoDependencia)
		if err != nil || q.Fase != adocao.DesfechoCatalogo || q.Vinculo != s.vinculo || q.Tentativa != operacao ||
			q.IntencaoSHA256 != hashBytes(intencao) || q.RegistroSHA256 != hashBytes(registro) || q.CustodiaSHA256 != hashBytes(b) ||
			q.ReciboSHA256 != recibo || q.DesfechoSHA256 != hashBytes(desfecho) {
			return adocao.AtestacaoCatalogo{}, adocao.ErrCorteCatalogo
		}
		publicado, err := os.ReadFile(caminhoCatalogo)
		if err != nil || !bytes.Equal(publicado, registro) {
			return adocao.AtestacaoCatalogo{}, adocao.ErrCorteCatalogo
		}
		if alterarCatalogo.Load() {
			if err := os.WriteFile(caminhoCatalogo, []byte("alterado durante a consulta"), 0600); err != nil {
				return adocao.AtestacaoCatalogo{}, err
			}
		}
		if alterarRecibo.Load() {
			if err := os.WriteFile(caminhoRecibo, reciboAlterado, 0600); err != nil {
				return adocao.AtestacaoCatalogo{}, err
			}
		}
		agora := time.Now().UnixMilli()
		a := adocao.AtestacaoCatalogo{Consulta: q, DesafioAssinador: desafio, Estado: adocao.EstadoCorteCatalogo{
			CorteVigente: !revogada.Load(), LegadoRevogado: true, LegadoDrenado: true, RegistroPublicado: true,
			Epoca: 1, PisoSHA256: alvo, InicioMS: agora, FimMS: agora + 5000, JanelaInicioMS: agora, JanelaFimMS: agora + 60000}}
		copy(a.Assinatura[:], ed25519.Sign(privCorte, a.Mensagem()))
		return a, nil
	}, func(ctx context.Context, vinculo adocao.VinculoBackup) error {
		if vinculo != s.vinculo {
			return adocao.ErrCorteCatalogo
		}
		return clienteGuarda.ConferirCom(ctx, s.pino)
	})
	if err != nil {
		t.Fatal(err)
	}
	s.decisaoFinal, err = adocao.NovoVerificadorCatalogo(pubCatalogo, corte,
		func(ctx context.Context, q adocao.ConsultaCatalogo) (adocao.DecisaoCatalogo, error) {
			decisao, err := assinador.Autorizar(ctx, q)
			if err == nil && alterarRecibo.Load() {
				decisaoComReciboAlterado.Store(true)
			}
			return decisao, err
		})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancelar := context.WithCancel(t.Context())
	defer cancelar()
	go func() { _ = s.Servir(ctx, l) }()
	cliente, err := execucao.AbrirEscritorJournal(socket, publica, uint32(os.Geteuid()), uint32(os.Getegid()))
	if err != nil {
		t.Fatal(err)
	}
	defer cliente.Close()
	if err := cliente.PublicarIntencao(t.Context(), operacao, intencao); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(caminhoCatalogo, registro, 0600); err != nil {
		t.Fatal(err)
	}
	fim := filepath.Join(journal, operacao, "desfecho.json")
	depAnterior, err := os.ReadFile(caminhoDependencia)
	if err != nil {
		t.Fatal(err)
	}
	semEfeito := bytes.Replace(desfecho, []byte(`"aplicado"`), []byte(`"sem-efeito"`), 1)
	tentativa := execucao.Tentativa{Operacao: operacao}
	if err := cliente.PublicarDesfecho(t.Context(), tentativa, semEfeito); err == nil || consultas.Load() != 0 {
		t.Fatal("um desfecho sem-efeito não pode fechar o backup publicado")
	}
	if _, err := os.Stat(fim); !os.IsNotExist(err) {
		t.Fatalf("sem-efeito deixou desfecho: %v", err)
	}
	if err := cliente.PublicarDesfecho(t.Context(), tentativa, desfecho); err == nil || consultas.Load() != 0 {
		t.Fatalf("recibo ausente não foi recusado antes da consulta: %v", err)
	}
	if err := os.WriteFile(caminhoRecibo, bytesRecibo, 0600); err != nil {
		t.Fatal(err)
	}
	revogada.Store(true)
	if err := cliente.PublicarDesfecho(t.Context(), tentativa, desfecho); err == nil || consultas.Load() != 1 {
		t.Fatalf("a decisão final não recusou a revogação: %v", err)
	}
	if _, err := os.Stat(fim); !os.IsNotExist(err) {
		t.Fatalf("desfecho apareceu após recusa: %v", err)
	}
	for p, esperado := range map[string][]byte{filepath.Join(journal, operacao, "intencao.json"): intencao,
		caminhoDependencia: depAnterior, filepath.Join(catalogo, nome): registro} {
		if b, err := os.ReadFile(p); err != nil || !bytes.Equal(b, esperado) {
			t.Fatalf("registro da tentativa alterado após recusa: %v", err)
		}
	}
	revogada.Store(false)
	alterarCatalogo.Store(true)
	if err := cliente.PublicarDesfecho(t.Context(), tentativa, desfecho); err == nil || consultas.Load() != 2 {
		t.Fatalf("alteração durante a consulta não recusou: %v", err)
	}
	if _, err := os.Stat(fim); !os.IsNotExist(err) {
		t.Fatalf("alteração durante a consulta deixou desfecho: %v", err)
	}
	if b, err := os.ReadFile(caminhoCatalogo); err != nil || string(b) != "alterado durante a consulta" {
		t.Fatalf("a fonte sintética não alterou o catálogo: %v", err)
	}
	if err := os.WriteFile(caminhoCatalogo, registro, 0600); err != nil {
		t.Fatal(err)
	}
	alterarCatalogo.Store(false)
	alterarRecibo.Store(true)
	if err := cliente.PublicarDesfecho(t.Context(), tentativa, desfecho); err == nil || consultas.Load() != 3 || !decisaoComReciboAlterado.Load() {
		t.Fatalf("alteração do recibo durante a consulta não recusou: %v", err)
	}
	if _, err := os.Stat(fim); !os.IsNotExist(err) {
		t.Fatalf("recibo alterado deixou desfecho: %v", err)
	}
	if b, err := os.ReadFile(caminhoRecibo); err != nil || !bytes.Equal(b, reciboAlterado) {
		t.Fatalf("a fonte sintética não alterou o recibo: %v", err)
	}
	alterarRecibo.Store(false)
	if err := os.WriteFile(caminhoRecibo, bytesRecibo, 0600); err != nil {
		t.Fatal(err)
	}
	if err := cliente.PublicarDesfecho(t.Context(), tentativa, desfecho); err != nil || consultas.Load() != 4 {
		t.Fatalf("desfecho com decisão válida: %v", err)
	}
	if b, err := os.ReadFile(fim); err != nil || !bytes.Equal(b, desfecho) {
		t.Fatalf("desfecho não preservou os bytes autorizados: %v", err)
	}
	if i, err := os.Stat(fim); err != nil || i.Mode().Perm() != 0640 {
		t.Fatalf("desfecho sem modo esperado: %v", err)
	}
	if err := cliente.PublicarDesfecho(t.Context(), tentativa, desfecho); err == nil || consultas.Load() != 4 {
		t.Fatal("segundo desfecho aceito ou consultado")
	}
}

func registroSinteticoJournal(t *testing.T, intencao, bytesRecibo []byte) ([]byte, string, string) {
	t.Helper()
	base := "frequenciapp-20260115T000000Z-00000001"
	dump := base + ".dump.gpg"
	soma := strings.Repeat("c", 64)
	linha := soma + "  " + dump + "\n"
	recibo := hashBytes(bytesRecibo)
	m := espelho.Manifesto{Base: base, Destino: "ns:123/copias", Membros: []espelho.Membro{
		{Nome: dump, SHA256: soma, Bytes: 10},
		{Nome: dump + ".sha256", SHA256: hashBytes([]byte(linha)), Bytes: int64(len(linha))},
		{Nome: base + ".confirmado.json", SHA256: recibo, Bytes: int64(len(bytesRecibo))},
	}}
	if !m.Valido() {
		t.Fatal("manifesto sintético inválido")
	}
	b, err := json.Marshal(struct {
		Versao         int
		IntencaoSHA256 string
		Catalogo       rotina.CatalogoDropbox
	}{1, hashBytes(intencao), rotina.CatalogoDropbox{Conjunto: copia.Conjunto{Base: base, ReciboSHA256: recibo}, Manifesto: m}})
	if err != nil {
		t.Fatal(err)
	}
	return b, recibo, base + ".catalogo.json"
}

func TestDesfechoPreparaSemEntradaVisivelNoJournal(t *testing.T) {
	pasta := t.TempDir()
	raiz, err := os.OpenRoot(pasta)
	if err != nil {
		t.Fatal(err)
	}
	defer raiz.Close()
	s := &journalServidor{gidCustodia: uint32(os.Getegid())}
	bytesExatos := []byte("desfecho sintético\n")
	conferirPastaVazia := func() error {
		nomes, err := os.ReadDir(pasta)
		if err != nil || len(nomes) != 0 {
			t.Fatalf("o preparo tornou um nome visível no journal: %v, %v", nomes, err)
		}
		return nil
	}
	if err := s.gravarDesfecho(raiz, bytesExatos, conferirPastaVazia); err != nil {
		t.Fatal(err)
	}
	if err := s.gravarDesfecho(raiz, []byte("não sobrescrever\n"), func() error { return nil }); !errors.Is(err, os.ErrExist) {
		t.Fatalf("publicação duplicada: %v", err)
	}
	i, err := raiz.Stat("desfecho.json")
	if err != nil || i.Sys().(*syscall.Stat_t).Nlink != 1 {
		t.Fatalf("desfecho sem link único: %v", err)
	}
	if b, err := raiz.ReadFile("desfecho.json"); err != nil || !bytes.Equal(b, bytesExatos) {
		t.Fatalf("desfecho não preservado: %v", err)
	}
}

func TestJournalRecusaEscritaSemCapacidade(t *testing.T) {
	s := &journalServidor{escrita: false}
	if _, err := s.executar(t.Context(), journalrpc.Pedido{Versao: journalrpc.Versao, Acao: "intencao"}); err == nil {
		t.Fatal("intenção aceita sem capacidade")
	}
	if _, err := s.executar(t.Context(), journalrpc.Pedido{Versao: journalrpc.Versao, Acao: "desfecho"}); err == nil {
		t.Fatal("desfecho aceito sem capacidade")
	}
}
