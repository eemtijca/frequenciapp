//go:build integration

// Verifica a primeira conexão da consulta de recuperação com um cliente Unix sintético.
package compose

import (
	"context"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observacao"
)

func TestDDLPrimeiroPaiRecuperacaoSocketFixado(t *testing.T) {
	t.Setenv("PGPASSWORD", "marcador-sintetico")
	t.Setenv("PGHOST", "/nao-herdar")
	dir := t.TempDir()
	cliente := filepath.Join(dir, "cliente")
	// O cliente não interpreta SQL. A marca registra inicialização antes de I/O.
	marca := filepath.Join(dir, "iniciado")
	script := []byte(fmt.Sprintf("#!/bin/sh\n: > %q\nexec /proc/$PPID/exe -test.run='^TestClienteSocketRecuperacaoQA$' -- \"$@\"\n", marca))
	if err := os.WriteFile(cliente, script, 0500); err != nil {
		t.Fatal(err)
	}
	sha := shaQA(script)
	b := copia.Banco{Socket: dir, Porta: 5432, Nome: "qa_primeiro_pai", Usuario: "qa_leitura"}
	caminho := filepath.Join(dir, ".s.PGSQL.5432")
	l, err := net.ListenUnix("unix", &net.UnixAddr{Net: "unix", Name: caminho})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = l.Close() })
	var st syscall.Stat_t
	if err := syscall.Lstat(caminho, &st); err != nil {
		t.Fatal(err)
	}
	pin := observacao.SocketEsperado{Caminho: caminho, UID: st.Uid, Dispositivo: uint64(st.Dev), Inode: uint64(st.Ino)}

	t.Run("primeira conexão pelo descritor", func(t *testing.T) {
		s, err := consultarRecuperacaoPrimeiroPaiQA(t.Context(), b, pin, cliente, sha)
		if err != nil || s != "conectado" {
			t.Fatalf("a primeira conexão não usou o descritor conferido: %q, %v", s, err)
		}
		if err := l.SetDeadline(time.Now().Add(time.Second)); err != nil {
			t.Fatal(err)
		}
		c, err := l.AcceptUnix()
		if err != nil {
			t.Fatal("o listener conferido não recebeu a conexão sintética")
		}
		_ = c.Close()
	})

	if err := os.Remove(marca); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "link-cliente")
	if err := os.Symlink(cliente, link); err != nil {
		t.Fatal(err)
	}
	gravavel := filepath.Join(dir, "cliente-gravavel")
	if err := os.WriteFile(gravavel, script, 0500); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(gravavel, 0520); err != nil {
		t.Fatal(err)
	}
	for _, caso := range []struct{ nome, caminho, hash string }{
		{"sem hash", cliente, ""},
		{"hash divergente", cliente, strings.Repeat("a", 64)},
		{"link simbólico", link, sha},
		{"gravável por grupo", gravavel, sha},
	} {
		t.Run("recusa cliente/"+caso.nome, func(t *testing.T) {
			if s, err := consultarRecuperacaoPrimeiroPaiQA(t.Context(), b, pin, caso.caminho, caso.hash); err == nil || s != "" {
				t.Fatal("aceitou cliente não autenticado")
			}
			if _, err := os.Lstat(marca); !os.IsNotExist(err) {
				t.Fatal("iniciou cliente não autenticado")
			}
			semConexaoRecuperacaoQA(t, l)
		})
	}
	for _, caso := range []struct {
		nome  string
		mudar func(*copia.Banco, *observacao.SocketEsperado)
	}{
		{"inode", func(_ *copia.Banco, p *observacao.SocketEsperado) { p.Inode++ }},
		{"proprietário", func(_ *copia.Banco, p *observacao.SocketEsperado) { p.UID++ }},
		{"dispositivo", func(_ *copia.Banco, p *observacao.SocketEsperado) { p.Dispositivo++ }},
		{"caminho", func(_ *copia.Banco, p *observacao.SocketEsperado) { p.Caminho += ".outro" }},
		{"nome do banco", func(b *copia.Banco, _ *observacao.SocketEsperado) { b.Nome = "outro" }},
		{"banco legado", func(b *copia.Banco, _ *observacao.SocketEsperado) { b.Nome = "qa" }},
		{"papel administrativo", func(b *copia.Banco, _ *observacao.SocketEsperado) { b.Usuario = "postgres" }},
		{"papel do aplicador", func(b *copia.Banco, _ *observacao.SocketEsperado) { b.Usuario = "ensaio" }},
		{"credencial", func(b *copia.Banco, _ *observacao.SocketEsperado) { b.Senha = "nao-herdar" }},
	} {
		t.Run("recusa destino divergente/"+caso.nome, func(t *testing.T) {
			banco, p := b, pin
			caso.mudar(&banco, &p)
			if s, err := consultarRecuperacaoPrimeiroPaiQA(t.Context(), banco, p, cliente, sha); err == nil || s != "" {
				t.Fatal("aceitou destino divergente")
			}
			if _, err := os.Lstat(marca); !os.IsNotExist(err) {
				t.Fatal("iniciou cliente com destino divergente ou não pôde confirmar sua ausência")
			}
			semConexaoRecuperacaoQA(t, l)
		})
	}
}

func semConexaoRecuperacaoQA(t *testing.T, l *net.UnixListener) {
	t.Helper()
	if err := l.SetDeadline(time.Now().Add(25 * time.Millisecond)); err != nil {
		t.Fatal(err)
	}
	c, err := l.AcceptUnix()
	if err == nil {
		_ = c.Close()
		t.Fatal("listener recebeu conexão de uma leitura recusada")
	}
	if e, ok := err.(net.Error); !ok || !e.Timeout() {
		t.Fatal("ausência de conexão não comprovada")
	}
}

func TestClienteSocketRecuperacaoQA(t *testing.T) {
	var pasta, banco, usuario string
	var sql []string
	for i, arg := range os.Args[:len(os.Args)-1] {
		switch arg {
		case "-h":
			pasta = os.Args[i+1]
		case "-d":
			banco = os.Args[i+1]
		case "-U":
			usuario = os.Args[i+1]
		case "-c":
			sql = append(sql, os.Args[i+1])
		}
	}
	if pasta == "" {
		t.Skip("cliente sintético executado pelo ensaio de recuperação")
	}
	if pasta != "/proc/self/fd/3" || banco != "qa_primeiro_pai" || usuario != "qa_leitura" ||
		!slices.Equal(sql, []string{"BEGIN READ ONLY;", sqlRecuperacaoPrimeiroPaiQA, "ROLLBACK;"}) ||
		os.Getenv("PGREQUIREAUTH") != "none" || os.Getenv("PGPASSFILE") != "/dev/null" || os.Getenv("PGPASSWORD") != "" || os.Getenv("PGHOST") != "" {
		os.Exit(1)
	}
	alvo := filepath.Join(pasta, ".s.PGSQL.5432")
	var st syscall.Stat_t
	var fd, exe syscall.Stat_t
	if syscall.Fstat(5, &exe) != nil || exe.Mode&syscall.S_IFMT != syscall.S_IFREG || syscall.Fstat(4, &fd) != nil || syscall.Stat(alvo, &st) != nil || st.Mode&syscall.S_IFMT != syscall.S_IFSOCK || fd.Dev != st.Dev || fd.Ino != st.Ino {
		os.Exit(1)
	}
	ctx, cancelar := context.WithTimeout(t.Context(), time.Second)
	defer cancelar()
	c, err := (&net.Dialer{}).DialContext(ctx, "unix", alvo)
	if err != nil {
		os.Exit(1)
	}
	if slices.Contains(os.Args, "--retrato-sintetico") {
		_ = c.SetReadDeadline(time.Now().Add(time.Second))
		_, err := io.Copy(os.Stdout, io.LimitReader(c, 8192))
		_ = c.Close()
		if err != nil {
			os.Exit(1)
		}
		os.Exit(0)
	}
	_ = c.Close()
	fmt.Println("conectado")
	os.Exit(0)
}
