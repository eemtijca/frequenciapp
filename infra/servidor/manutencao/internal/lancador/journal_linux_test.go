package lancador

import (
	"context"
	"crypto/ed25519"
	"net"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/guardiao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/journalrpc"
)

func TestEscritorJournalPublicaBytesCanonicos(t *testing.T) {
	base := t.TempDir()
	if err := os.Chmod(base, 0700); err != nil {
		t.Fatal(err)
	}
	journal := filepath.Join(base, "journal")
	custodia := filepath.Join(base, "custodia")
	catalogo := filepath.Join(base, "catalogo")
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
	_ = time.Now()
	ctx, cancelar := context.WithCancel(t.Context())
	defer cancelar()
	go func() { _ = s.Servir(ctx, l) }()
	cliente, err := execucao.AbrirEscritorJournal(socket, publica, uint32(os.Geteuid()), uint32(os.Getegid()))
	if err != nil {
		t.Fatal(err)
	}
	defer cliente.Close()
	operacao := "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
	em := "2026-12-06T12:00:00Z"
	intencao := []byte(`{"versao":1,"operacao":"` + operacao + `","alvo":"` + alvo + `","pedido":{"acao":"backup-banco","planoSha256":"` + plano + `"},"em":"` + em + `"}` + "\n")
	if err := cliente.PublicarIntencao(t.Context(), operacao, intencao); err != nil {
		t.Fatal(err)
	}
	desfecho := []byte(`{"versao":1,"evidencia":{"intencaoSha256":"` + execucao.DigestPublicado(intencao) + `","desfecho":"sem-efeito","provaSha256":"` + strings.Repeat("c", 64) + `"},"em":"` + em + `"}` + "\n")
	if err := cliente.PublicarDesfecho(t.Context(), execucao.Tentativa{Operacao: operacao}, desfecho); err != nil {
		t.Fatal(err)
	}
	for _, nome := range []string{"intencao.json", "desfecho.json"} {
		i, err := os.Stat(filepath.Join(journal, operacao, nome))
		if err != nil || i.Mode().Perm() != 0640 {
			t.Fatalf("%s: modo %v, erro %v", nome, i.Mode(), err)
		}
	}
	if err := cliente.PublicarDesfecho(t.Context(), execucao.Tentativa{Operacao: operacao}, desfecho); err == nil {
		t.Fatal("segundo desfecho aceito")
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
