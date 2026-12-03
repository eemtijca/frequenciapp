//go:build integration

// Exercita a prova física e o ambiente do ator com PostgreSQL 17 em tmpfs, sem Engine.
package compose

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

func TestSocketPostgres17SemEngine(t *testing.T) {
	testarSocketSemEngine(t, false)
}

func TestTransicaoDDLSemEngine(t *testing.T) {
	testarSocketSemEngine(t, true)
}

func testarSocketSemEngine(t *testing.T, ddl bool) {
	t.Helper()
	if os.Getenv("FA_QA_SOCKET_OFFLINE") != "1" {
		t.Skip("exige rootfs PostgreSQL 17 projetado sem daemon")
	}
	redePai := os.Getenv("FA_QA_REDE_SUPERVISOR")
	var fs syscall.Statfs_t
	if !perimetroAtorSocketQA(redePai) || syscall.Statfs("/tmp", &fs) != nil || fs.Type != 0x01021994 {
		t.Fatal("perímetro sem Engine recusado")
	}
	ctx, cancelar := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancelar()
	raiz := t.TempDir()
	dados, socket, auth := filepath.Join(raiz, "dados"), filepath.Join(raiz, "s"), filepath.Join(raiz, "auth")
	for _, p := range []string{socket, auth} {
		if err := os.Mkdir(p, 0700); err != nil {
			t.Fatal(err)
		}
	}
	dadosSocketQA(t, socket)
	var chave [24]byte
	if _, err := rand.Read(chave[:]); err != nil {
		t.Fatal("credencial descartável não gerada")
	}
	senha := hex.EncodeToString(chave[:])
	for nome, conteudo := range map[string]string{"senha": senha + "\n", "pg_hba.conf": hbaSocketQA, "pg_ident.conf": "ator ensaio ensaio\n"} {
		if os.WriteFile(filepath.Join(raiz, nome), []byte(conteudo), 0600) != nil {
			t.Fatal("configuração descartável não gravada")
		}
	}
	const bin = "/usr/lib/postgresql/17/bin/"
	amb := []string{"PATH=" + bin + ":/usr/bin:/bin", "LC_ALL=C", "TZ=UTC", "HOME=/nonexistent"}
	c := exec.CommandContext(ctx, bin+"initdb", "-D", dados, "-U", "postgres", "--locale=C", "--encoding=UTF8", "--auth=scram-sha-256", "--pwfile="+raiz+"/senha")
	c.Env = amb
	if out, err := c.CombinedOutput(); err != nil {
		t.Fatalf("inicialização PostgreSQL 17 recusada: %v\n%s", err, out)
	}
	// O supervisor inicia o postmaster diretamente; o PID esperado não vem de SQL.
	c = exec.Command(bin+"postgres", "-D", dados, "-c", "port=5432", "-c", "listen_addresses=", "-c", "unix_socket_directories="+socket,
		"-c", "unix_socket_permissions=0700", "-c", "shared_buffers=12MB", "-c", "dynamic_shared_memory_type=mmap",
		"-c", "hba_file="+raiz+"/pg_hba.conf", "-c", "ident_file="+raiz+"/pg_ident.conf")
	c.Env = amb
	var log bytes.Buffer
	c.Stdout, c.Stderr = limiteQA{&log}, limiteQA{&log}
	if err := c.Start(); err != nil {
		t.Fatal("postmaster descartável não iniciou:", err)
	}
	fim := make(chan error, 1)
	go func() { fim <- c.Wait() }()
	defer func() {
		_ = c.Process.Signal(syscall.SIGINT)
		select {
		case err := <-fim:
			if err != nil {
				t.Errorf("postmaster não terminou normalmente: %v\n%s", err, log.String())
			}
		case <-time.After(5 * time.Second):
			_ = c.Process.Kill()
			<-fim
			t.Error("postmaster excedeu o prazo de encerramento")
		}
		if _, err := os.Lstat(socket + "/" + nomeSocketQA); !os.IsNotExist(err) {
			t.Error("socket não desapareceu após a parada")
		}
	}()
	i := entradaAtorSocketQA{RedePai: redePai}
	var err error
	for {
		i.Pin, err = pinSocketPGQA(socket + "/" + nomeSocketQA)
		if err == nil && conferirPeerPGQA(ctx, i.Pin, int32(c.Process.Pid)) == nil {
			probe := clienteSocketPGQA(ctx, socket, "postgres", "postgres", senha, "-c", "SELECT 1")
			if probe.Run() == nil {
				break
			}
		}
		select {
		case <-ctx.Done():
			t.Fatal("socket do postmaster descartável não ficou disponível")
		case <-time.After(100 * time.Millisecond):
		}
	}
	exigirControlesPeerQA(t, ctx, i.Pin, int32(c.Process.Pid))
	cmd := clienteSocketPGQA(ctx, socket, "postgres", "postgres", senha, "-c", "CREATE DATABASE "+bancoSocketQA, "-c", sqlPapelSocketQA)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("massa sintética do socket não criada: %v\n%s", err, out)
	}
	i.Identidade, err = consultarSocketPGQA(ctx, socket, "postgres", senha, "")
	if err != nil || i.Identidade.Dados != dados {
		t.Fatal("identidade administrativa não confirmada")
	}
	if _, err := i.sondar(ctx, auth); err != nil {
		t.Fatal(err)
	}
	outro := i
	outro.Identidade.Inicio = "1"
	if _, err := outro.sondar(ctx, auth); err == nil || err.Error() != "sessão Unix não corresponde ao postmaster fixado" {
		t.Fatal("a sonda não identificou outro instante de partida com o mesmo inode:", err)
	}
	if _, err := consultarSocketPGQA(ctx, socket, "postgres", "", ""); err == nil || err.Error() != "sessão psql recusada na autenticação" {
		t.Fatal("a sonda não identificou recusa de autenticação administrativa:", err)
	}
	if _, err := consultarSocketPGQA(ctx, auth, "ensaio", "", ""); err == nil || err.Error() != "cliente psql não alcançou o socket Unix" {
		t.Fatal("a sonda não identificou a ausência do socket:", err)
	}
	if ddl {
		sql := func(banco, texto string) string {
			t.Helper()
			cmd := clienteSocketPGQA(ctx, socket, "postgres", banco, senha, "-f", "-")
			cmd.Stdin = strings.NewReader(texto)
			out, err := cmd.Output()
			if err != nil {
				if erro, ok := err.(*exec.ExitError); ok {
					t.Fatalf("cliente administrativo offline: %v: %s", err, erro.Stderr)
				}
				t.Fatal(err)
			}
			return strings.TrimSpace(string(out))
		}
		p := prepararDDLQA(t, "/runtime/sql", i.Identidade, "", sql, func() []byte {
			cmd := exec.CommandContext(ctx, bin+"pg_dump", "-w", "--format=custom", "-h", socket, "-p", "5432", "-U", "postgres", "-d", bancoSocketQA)
			cmd.Env = append(amb, "PGPASSWORD="+senha, "PGPASSFILE=/dev/null")
			b, err := cmd.Output()
			if err != nil {
				t.Fatal("dump offline da base descartável indisponível:", err)
			}
			return b
		})
		ler := leitorCatalogoQA(i, false)
		conferirCatalogoQA(t, ctx, ler, i, p, migrador.SemCommit)
		for _, alterar := range []func(*migrador.Destino){
			func(d *migrador.Destino) { d.SocketEsperado.UID = 0 },
			func(d *migrador.Destino) { d.SocketEsperado.Inode ^= 1 },
		} {
			d := i.destinoDDL()
			alterar(&d)
			if estado, err := ler(ctx, d, p); estado != migrador.Incerto || err == nil {
				t.Fatal("leitor aceitou UID ou inode divergente")
			}
		}
		// O pin continua válido, mas o banco real não tem o OID solicitado.
		outro, plano := i, p
		outro.Identidade.BancoOID = "1"
		plano.Aprovacao.Identidade = outro.Identidade.identidadeDDL()
		if estado, err := leitorCatalogoQA(outro, false)(ctx, outro.destinoDDL(), plano); estado != migrador.Incerto || err == nil {
			t.Fatal("leitor aceitou identidade SQL divergente")
		}
		medirDDLQA(t, sql, baseMedidaDDLQA, inventarioBaseDDLQA)
		dirMarcador := t.TempDir()
		marcador := filepath.Join(dirMarcador, "autorizar")
		if err := os.WriteFile(marcador, []byte(p.Marcador()), 0400); err != nil {
			t.Fatal(err)
		}
		aplicarDDLQA(t, ctx, i, p, auth, dirMarcador)
		if err := os.Remove(marcador); err != nil {
			t.Fatal(err)
		}
		conferirCatalogoQA(t, ctx, ler, i, p, migrador.JaAplicado)
		medirDDLQA(t, sql, alvoMedidoDDLQA, inventarioDDLQA)
	}
	t.Log("PostgreSQL 17 real: PID, inode, sessão Unix e guarda composta confirmados sem Engine")
}
