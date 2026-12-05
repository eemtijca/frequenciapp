// Exercita o descarte com PID 1, flock e recursos sintéticos, sem Engine ou SQL.
package runtimecompose

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/custodiadigital"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
)

func TestDDLPrimeiroPaiFinalizacao(t *testing.T) {
	if os.Getenv("FA_QA_FINALIZACAO_ATOR") != "1" {
		t.Skip("exige um sandbox offline com Bubblewrap")
	}
	for _, caso := range []struct {
		nome                         string
		paradas, terminais, limpezas int
	}{
		{"normal", 1, 1, 1},
		{"ACK sem quiescência", 1, 0, 0},
		{"queda durante a drenagem", 1, 0, 0},
		{"inventário divergente", 0, 0, 0},
		{"flock perdido", 0, 0, 0},
		{"terminal não admitido", 1, 0, 0},
		{"intenção divergente", 1, 1, 0},
		{"terminal indisponível", 1, 1, 0},
		{"resíduo após descarte", 1, 1, 1},
		{"ator não recolhido com sucesso", 0, 0, 0},
		{"broker não recolhido com sucesso", 0, 0, 0},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			ctx, cancelar := context.WithTimeout(t.Context(), 6*time.Second)
			defer cancelar()
			raiz := t.TempDir()
			socket, pid, init, parar := iniciarSondaFinalizacaoQA(t, ctx, raiz)
			verParadas, verTerminais, verLimpezas := 0, 0, 0
			perimetro, err := fixarPerimetroPartidaPrimeiroPaiQA(ctx, socket, pid, init, func(context.Context) error {
				verParadas++
				if caso.nome == "ACK sem quiescência" {
					return nil // O supervisor local retornou; o PID 1 permanece vivo.
				}
				err := parar()
				if caso.nome == "queda durante a drenagem" {
					return errAtorPrimeiroPaiQA
				}
				return err
			})
			if err != nil {
				t.Fatal("não fixou a instância sintética:", err)
			}
			t.Cleanup(func() { _ = perimetro.init.Close() })
			retida, ocupada := prepararTravaFinalizacaoQA(t, raiz)
			if err := retida.executar(func(context.Context) error { return nil })(ctx); err != nil || !ocupada() {
				t.Fatal("o cliente retornou sem preservar o flock")
			}
			recurso := filepath.Join(raiz, "volume")
			if err := os.WriteFile(recurso, nil, 0600); err != nil {
				t.Fatal(err)
			}
			i, err := os.Stat(recurso)
			if err != nil {
				t.Fatal(err)
			}
			st := i.Sys().(*syscall.Stat_t)
			v := inventarioPartidaPrimeiroPaiQA{"engine-sintetico", id("1"), id("2"), id("3"), volumeQA, pinoAtorPrimeiroPaiQA{uint64(st.Dev), st.Ino}}
			operacao, plano, digest := "a1b2c3d4-0000-4000-8000-000000000000", id("a"), id("b")
			f := finalizacaoPartidaPrimeiroPaiQA{partida: retida, perimetro: perimetro, plano: plano,
				admitirTerminal: func(ctx context.Context) error {
					conexao, err := socket.Fixar(ctx, pid)
					if err == nil {
						_ = conexao.Close()
						t.Fatal("leitura terminal pedida antes de parar o Engine sintético")
					}
					if !ocupada() {
						t.Fatal("leitura terminal pedida sem a descrição local")
					}
					if caso.nome == "terminal não admitido" {
						return errAtorPrimeiroPaiQA
					}
					return nil
				},
				vinculo: func(context.Context) (vinculoFinalizacaoPrimeiroPaiQA, error) {
					return vinculoFinalizacaoPrimeiroPaiQA{operacao, digest, v}, nil
				},
				inventario: func(context.Context) (inventarioPartidaPrimeiroPaiQA, error) {
					if !ocupada() {
						t.Fatal("inventário lido sem flock")
					}
					if caso.nome == "inventário divergente" {
						outro := v
						outro.App = id("4")
						return outro, nil
					}
					return v, nil
				},
				terminal: func(_ context.Context, op, pedido string) (custodiadigital.ReciboTerminal, error) {
					verTerminais++
					conexao, errSocket := socket.Fixar(ctx, pid)
					if errSocket == nil {
						_ = conexao.Close()
					}
					if op != operacao || pedido != digest || !ocupada() || errSocket == nil {
						t.Fatal("leitor chamado sem digest esperado, sem flock ou com o Engine vivo")
					}
					if caso.nome == "terminal indisponível" {
						return custodiadigital.ReciboTerminal{}, errAtorPrimeiroPaiQA
					}
					if caso.nome == "intenção divergente" {
						pedido = id("5")
					}
					return custodiadigital.ReciboTerminal{Operacao: operacao, PlanoSHA256: plano, RegistroSHA256: id("c"),
						Desfecho: custodiadigital.Desfecho{IntencaoSHA256: pedido, Situacao: "aplicado", ProvaSHA256: id("d")}}, nil
				},
				descartar: func(_ context.Context, ids inventarioPartidaPrimeiroPaiQA) error {
					verLimpezas++
					atual, err := os.Lstat(recurso)
					if ids != v || err != nil || !os.SameFile(atual, i) || !ocupada() {
						t.Fatal("descarte não recebeu o mesmo inventário")
					}
					if caso.nome == "resíduo após descarte" {
						return nil
					}
					return os.Remove(recurso)
				},
				residuos: func(context.Context) ([]string, error) {
					if _, err := os.Lstat(recurso); errors.Is(err, os.ErrNotExist) {
						return nil, nil
					} else if err != nil {
						return nil, err
					}
					return []string{"volume"}, nil
				},
			}.finalizador()
			var ator, broker error
			if caso.nome == "ator não recolhido com sucesso" {
				ator = errAtorPrimeiroPaiQA
			}
			if caso.nome == "broker não recolhido com sucesso" {
				broker = errAtorPrimeiroPaiQA
			}
			if caso.nome == "flock perdido" && syscall.Flock(retida.descritor, syscall.LOCK_UN) != nil {
				t.Fatal("não soltou a trava para a contraprova")
			}
			err = f.recolher(ctx, digest, ator, broker)
			if (err == nil) != (caso.nome == "normal") || ocupada() != (caso.nome != "flock perdido") {
				t.Fatalf("desfecho ou retenção inesperados: %v", err)
			}
			if ator == nil && broker == nil && f.recolher(ctx, digest, nil, nil) == nil {
				t.Fatal("finalizador permitiu repetição")
			}
			if verParadas != caso.paradas || verTerminais != caso.terminais || verLimpezas != caso.limpezas {
				t.Fatalf("efeitos fora de ordem: paradas=%d, terminais=%d, descartes=%d", verParadas, verTerminais, verLimpezas)
			}
			if _, err := os.Stat(recurso); errors.Is(err, os.ErrNotExist) != (caso.nome == "normal") {
				t.Fatal("o recurso não terminou no estado esperado")
			}
		})
	}
}

func prepararTravaFinalizacaoQA(t *testing.T, raiz string) (*partidaRetidaQA, func() bool) {
	t.Helper()
	nome := filepath.Join(raiz, "operacoes.lock")
	f, err := os.OpenFile(nome, os.O_CREATE|os.O_RDWR|os.O_EXCL, 0600)
	if err != nil || syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil {
		t.Fatal("trava sintética indisponível")
	}
	fd, err := syscall.Dup(int(f.Fd()))
	_ = f.Close()
	if err != nil {
		t.Fatal(err)
	}
	syscall.CloseOnExec(fd)
	p := &partidaRetidaQA{descritor: fd, retida: true}
	t.Cleanup(func() { _ = p.fechar() })
	return p, func() bool {
		outro, err := os.Open(nome)
		if err != nil {
			t.Fatal(err)
		}
		defer outro.Close()
		err = syscall.Flock(int(outro.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
		if err != nil && !errors.Is(err, syscall.EWOULDBLOCK) {
			t.Fatal(err)
		}
		return err != nil
	}
}

func iniciarSondaFinalizacaoQA(t *testing.T, ctx context.Context, raiz string) (observador.SocketEsperado, int32, int32, func() error) {
	t.Helper()
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	defer w.Close()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(ctx, "/usr/bin/bwrap", "--unshare-pid", "--unshare-net", "--die-with-parent", "--as-pid-1", "--info-fd", "3",
		"--proc", "/proc", "--bind", raiz, "/area", "--ro-bind", exe, "/sonda",
		"--clearenv", "--setenv", "FA_QA_SONDA_FINALIZACAO", "1", "--", "/sonda", "-test.run=^TestAuxiliarFinalizacaoPrimeiroPai$")
	cmd.Env, cmd.ExtraFiles = []string{}, []*os.File{w}
	cmd.Stderr = os.Stderr
	stdin, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil || cmd.Start() != nil {
		t.Fatal("sonda não iniciou")
	}
	var fim error
	parou := false
	parar := func() error {
		if !parou {
			parou = true
			_ = stdin.Close()
			_, _ = io.Copy(io.Discard, stdout)
			fim = cmd.Wait()
		}
		return fim
	}
	t.Cleanup(func() { _ = parar() })
	_ = w.Close()
	var dados struct {
		PID int32 `json:"child-pid"`
	}
	if json.NewDecoder(r).Decode(&dados) != nil || dados.PID <= 1 {
		t.Fatal("não leu PID do sandbox de ensaio")
	}
	var local int32
	b, err := bufio.NewReader(stdout).ReadString('\n')
	if _, parseErr := fmt.Sscanf(b, "pronto %d\n", &local); err != nil || parseErr != nil || local <= 1 {
		t.Fatal("socket sintético não ficou pronto")
	}
	ns, err := os.Open(fmt.Sprintf("/proc/%d/ns/pid", dados.PID))
	if err != nil {
		t.Fatal(err)
	}
	defer ns.Close()
	pid, err := traduzirPIDEngineQA(ns, local)
	if err != nil || pid == dados.PID {
		t.Fatal("PID interno não traduziu para o peer")
	}
	nome := filepath.Join(raiz, "engine.sock")
	var st syscall.Stat_t
	if syscall.Lstat(nome, &st) != nil {
		t.Fatal("socket sintético não foi publicado")
	}
	// O socket confirma o PID traduzido a partir do processo cadastrado,
	// sem fornecer a expectativa de identidade.
	// O nome dentro do bind é curto; no supervisor, use um descritor
	// para não depender do limite de sockaddr_un no diretório de teste.
	const oPath = 0x200000
	fd, err := syscall.Open(nome, oPath|syscall.O_CLOEXEC|syscall.O_NOFOLLOW, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer syscall.Close(fd)
	c, err := (&net.Dialer{}).DialContext(ctx, "unix", fmt.Sprintf("/proc/self/fd/%d", fd))
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	raw, err := c.(*net.UnixConn).SyscallConn()
	if err != nil {
		t.Fatal(err)
	}
	var peer *syscall.Ucred
	if err := raw.Control(func(fd uintptr) { peer, _ = syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED) }); err != nil ||
		peer == nil || peer.Pid != pid {
		t.Fatal("o peer não é um filho distinto do init")
	}
	return observador.SocketEsperado{Caminho: nome, UID: st.Uid, Dispositivo: uint64(st.Dev), Inode: st.Ino}, pid, dados.PID, parar
}

func TestAuxiliarFinalizacaoPrimeiroPai(t *testing.T) {
	switch os.Getenv("FA_QA_SONDA_FINALIZACAO") {
	case "1":
		if os.Getpid() != 1 {
			t.Fatal("a sonda não é o init do namespace")
		}
		cmd := exec.Command("/sonda", "-test.run=^TestAuxiliarFinalizacaoPrimeiroPai$")
		cmd.Env = []string{"FA_QA_SONDA_FINALIZACAO=filho"}
		cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		_, _ = io.Copy(io.Discard, os.Stdin)
		// O filho não recebe EOF do supervisor: o kernel o recolhe com o init.
		return
	case "filho":
		if os.Getppid() != 1 {
			t.Fatal("a sonda do Engine não é filha do init")
		}
	default:
		t.Skip("subprocesso da sonda, sem Engine ou SQL")
	}
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: "/area/engine.sock", Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	fmt.Printf("pronto %d\n", os.Getpid())
	for {
		c, err := l.AcceptUnix()
		if err != nil {
			t.Fatal(err)
		}
		_ = c.Close()
	}
}
