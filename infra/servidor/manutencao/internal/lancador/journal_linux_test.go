package lancador

import (
	"context"
	"crypto/ed25519"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

func TestEscritorJournalPublicaBytesCanonicos(t *testing.T) {
	base := t.TempDir()
	if err := os.Chmod(base, 0700); err != nil {
		t.Fatal(err)
	}
	journal := filepath.Join(base, "journal")
	if err := os.Mkdir(journal, 0750); err != nil {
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
	alvo := strings.Repeat("a", 64)
	plano := strings.Repeat("b", 64)
	s := &journalServidor{raiz: raiz, alvo: alvo, uidExecutor: uint32(os.Geteuid()),
		gidExecutor: uint32(os.Getegid()), gidCustodia: uint32(os.Getegid()), chave: privada, socket: socket}
	defer s.Fechar()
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
	desfecho := []byte(`{"versao":1,"evidencia":{"intencaoSha256":"` + execucao.DigestPublicado(intencao) + `","desfecho":"aplicado","provaSha256":"` + strings.Repeat("c", 64) + `"},"em":"` + em + `"}` + "\n")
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
