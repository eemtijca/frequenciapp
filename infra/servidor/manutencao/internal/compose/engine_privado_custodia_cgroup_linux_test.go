//go:build integration

// Verifica a posse externa da descrição de flock com seqpacket e processos benignos.
package compose

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func canalCustodiaSinteticaQA(t *testing.T) (*net.UnixConn, *canalRetencaoCgroupQA) {
	t.Helper()
	guardiao, filho, err := parRetencaoPrimeiroPaiQA()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = guardiao.Close() })
	c, err := abrirCanalAtorQA(filho)
	_ = filho.Close()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	cred, err := criadorCanalCgroupQA(c)
	if err != nil || cred != credCustodiaSinteticaQA(os.Getpid()) || credenciaisRetencaoQA(c, true) != nil || credenciaisRetencaoQA(guardiao, true) != nil {
		t.Fatal("credenciais iniciais do canal sintético não confirmadas")
	}
	return guardiao, &canalRetencaoCgroupQA{c, cred}
}

func credCustodiaSinteticaQA(pid int) syscall.Ucred {
	return syscall.Ucred{Pid: int32(pid), Uid: uint32(os.Geteuid()), Gid: uint32(os.Getegid())}
}

func abrirTravaCustodiaSinteticaQA(t *testing.T) *os.File {
	t.Helper()
	f, err := os.OpenFile(filepath.Join(t.TempDir(), "trava"), os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = f.Close() })
	return f
}

func testarPosseCustodiaSinteticaQA(t *testing.T, f *os.File, ocupada bool) {
	t.Helper()
	err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
	if (ocupada && !errors.Is(err, syscall.EWOULDBLOCK)) || (!ocupada && err != nil) {
		t.Fatalf("flock disputado: ocupada esperada %t, erro %v", ocupada, err)
	}
}

func TestDDLPrimeiroPaiSemDevolucaoAntecipada(t *testing.T) {
	if os.Geteuid() != uidAtorSocketQA {
		t.Skip("a trava sintética exige o UID do ator")
	}
	for _, caso := range []string{"nominal", "inode_alheio", "mesmo_inode_sem_descricao", "peer_alheio_em_P", "peer_alheio_em_C", "cargas_vivas", "devolucao_antecipada", "ACK_perdido"} {
		t.Run(caso, func(t *testing.T) {
			ctx, cancelar := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancelar()
			guardiao, c := canalCustodiaSinteticaQA(t)
			pin := abrirTravaCustodiaSinteticaQA(t)
			trava, err := os.Open(pin.Name())
			if err != nil {
				t.Fatal(err)
			}
			defer trava.Close()
			if caso == "inode_alheio" {
				trava = abrirTravaCustodiaSinteticaQA(t)
			}
			outro, err := os.Open(trava.Name())
			if err != nil {
				t.Fatal(err)
			}
			defer outro.Close()
			drenada := make(chan struct{})
			defer func() {
				select {
				case <-drenada:
				default:
					close(drenada)
				}
			}()
			fim := make(chan error, 1)
			var sinais []string // Lidos somente depois de receber fim.
			pRecebido := make(chan struct{})
			tentarACK := make(chan struct{})
			go func() {
				consultas := 0
				fim <- guardarRetencaoCgroupQA(ctx, guardiao, credCustodiaSinteticaQA(os.Getpid()), uint32(os.Geteuid()), func() bool {
					consultas++
					if consultas == 2 && caso == "ACK_perdido" {
						close(pRecebido) // O guardião possui a descrição, mas ainda não escreveu P.
						select {
						case <-tentarACK:
						case <-ctx.Done():
						}
					}
					return true
				}, func() bool { return caso != "cargas_vivas" }, drenada, func(f string, a ...any) {
					sinais = append(sinais, fmt.Sprintf(f, a...))
				})
			}()
			if err := c.transmitir(ctx, 'T', syscall.UnixRights(int(pin.Fd()))); err != nil {
				t.Fatal(err)
			}
			testarPosseCustodiaSinteticaQA(t, trava, false)
			fd := trava.Fd()
			if caso == "mesmo_inode_sem_descricao" {
				fd = outro.Fd()
			}
			direitos := syscall.UnixRights(int(fd))
			reter := true
			esperado := errCgroupQA
			switch caso {
			case "inode_alheio", "mesmo_inode_sem_descricao":
				if c.transmitir(ctx, 'P', direitos) == nil {
					t.Fatal("descrição não autorizada confirmada")
				}
				reter = false
			case "peer_alheio_em_P":
				enviarDeOutroProcessoCustodiaQA(t, ctx, c, 'P', trava)
				reter = false
			case "ACK_perdido":
				if _, _, err := c.WriteMsgUnix([]byte{'P'}, direitos, nil); err != nil {
					t.Fatal(err)
				}
				select {
				case <-pRecebido:
				case <-ctx.Done():
					t.Fatal("não chegou à fronteira do ACK")
				}
				_ = c.Close()
				_ = trava.Close()
				close(tentarACK)
				if !esperarCgroupQA(time.Second, func() bool { return errors.Is(guardiao.SetDeadline(time.Time{}), net.ErrClosed) }) {
					t.Fatal("a falha de ACK não encerrou o canal")
				}
			default:
				if err := c.transmitir(ctx, 'P', direitos); err != nil {
					t.Fatal(err)
				}
				_ = trava.Close()
				if caso == "peer_alheio_em_C" {
					enviarDeOutroProcessoCustodiaQA(t, ctx, c, 'C', nil)
				} else {
					acao := byte('C')
					if caso == "devolucao_antecipada" {
						acao = 'L'
					}
					if err := c.transmitir(ctx, acao, nil); (err == nil) != (caso == "nominal") || ctx.Err() != nil {
						t.Fatal("admissão incorreta da fase terminal")
					}
					if caso == "nominal" {
						esperado = nil
					}
				}
			}
			_ = trava.Close()
			if reter {
				testarPosseCustodiaSinteticaQA(t, outro, true)
				select {
				case <-fim:
					t.Fatal("o guardião retornou antes da drenagem")
				default:
				}
				if caso == "cargas_vivas" {
					vazio := estadoCgroupQA{"populated 1\n", "nr_descendants 6\nnr_dying_descendants 0\n", ""}
					avisos := 0
					aguardarDrenagemCgroupQA(-time.Second, func() string {
						if falta := vazio.faltaVazio(6); falta != "" {
							return "cargas_" + falta
						}
						return ""
					}, func(f string, a ...any) {
						t.Logf(f, a...)
						sinal := fmt.Sprintf(f, a...)
						switch avisos {
						case 0:
							if sinal != "cgroup etapa=drenagem estado=prazo_esgotado primeira_condicao=cargas_populacao acao=manter_perimetro" {
								t.Fatalf("aviso de drenagem incorreto: %s", sinal)
							}
							vazio.eventos = "populated 0\n"
						case 1:
							if sinal != "cgroup etapa=drenagem estado=provada" {
								t.Fatalf("prova de drenagem ausente: %s", sinal)
							}
						default:
							t.Fatal("repetição de sinal da drenagem")
						}
						testarPosseCustodiaSinteticaQA(t, outro, true)
						avisos++
					})
					if avisos != 2 {
						t.Fatal("drenagem sem recibo completo")
					}
				}
				close(drenada)
			}
			select {
			case err := <-fim:
				if !errors.Is(err, esperado) {
					t.Fatalf("desfecho inesperado do guardião: %v", err)
				}
			case <-ctx.Done():
				t.Fatal("o guardião não encerrou após a prova ou a recusa inicial")
			}
			for _, sinal := range sinais {
				t.Log(sinal)
			}
			const pedido = "cgroup etapa=terminal quadro=C estado=pedido_autenticado"
			const ack = "cgroup etapa=terminal quadro=C estado=gravado_no_canal"
			trilha := strings.Join(sinais, "\n")
			switch caso {
			case "nominal":
				if !strings.HasSuffix(trilha, pedido+"\n"+ack) {
					t.Fatal("C confirmado sem trilha de autenticação e gravação")
				}
			case "cargas_vivas":
				if !strings.HasSuffix(trilha, pedido+"\ncgroup etapa=terminal quadro=C estado=recusado motivo=prova_terminal") {
					t.Fatal("recusa de C sem identificação da prova terminal")
				}
			default:
				if strings.Contains(trilha, ack) {
					t.Fatal("C confirmado em cenário de recusa")
				}
			}
			testarPosseCustodiaSinteticaQA(t, outro, false)
		})
	}
}

func enviarDeOutroProcessoCustodiaQA(t *testing.T, ctx context.Context, c *canalRetencaoCgroupQA, acao byte, trava *os.File) {
	t.Helper()
	f, err := c.File()
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	cmd := exec.CommandContext(ctx, "/proc/self/exe", "-test.run=^TestAuxiliarCustodiaCgroupQA$")
	cmd.Env = []string{"FA_QA_CUSTODIA_CGROUP=" + string(acao)}
	cmd.ExtraFiles = []*os.File{f}
	if trava != nil {
		cmd.ExtraFiles = append(cmd.ExtraFiles, trava)
	}
	if b, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("remetente alternativo: %v %s", err, b)
	}
}

func TestAuxiliarCustodiaCgroupQA(t *testing.T) {
	modo := os.Getenv("FA_QA_CUSTODIA_CGROUP")
	if modo == "" {
		t.Skip("subprocesso benigno da custódia offline")
	}
	f := os.NewFile(3, "canal sintético")
	c, err := abrirCanalAtorQA(f)
	_ = f.Close()
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	switch modo {
	case "P", "C":
		var direitos []byte
		if modo == "P" {
			direitos = syscall.UnixRights(4)
		}
		if n, oob, err := c.WriteMsgUnix([]byte(modo), direitos, nil); err != nil || n != 1 || oob != len(direitos) {
			t.Fatal("não enviou quadro de outro processo")
		}
	case "guardiao":
		pid, err := strconv.Atoi(os.Getenv("FA_QA_PID_CUSTODIA"))
		if err != nil || pid <= 1 || credenciaisRetencaoQA(c, true) != nil {
			t.Fatal("não encontrou o provisionador benigno")
		}
		ctx, parar := vigiarSinaisRetencaoCgroupQA()
		defer parar()
		go func() { <-ctx.Done(); fmt.Println("sinal observado") }()
		drenada := make(chan struct{})
		go func() {
			if linha, _ := bufio.NewReader(os.Stdin).ReadString('\n'); linha == "recurso recolhido\n" {
				close(drenada)
			}
		}()
		if err := guardarRetencaoCgroupQA(ctx, c, credCustodiaSinteticaQA(pid), uint32(os.Geteuid()), func() bool { return true }, func() bool { return true }, drenada, t.Logf); err == nil || ctx.Err() == nil {
			t.Fatal("sinal convertido em sucesso")
		}
	default:
		t.Fatal("modo auxiliar inválido")
	}
}

func TestDDLPrimeiroPaiGuardiaoConservaFlockAoSinal(t *testing.T) {
	if os.Geteuid() != uidAtorSocketQA {
		t.Skip("a trava sintética exige o UID do ator")
	}
	for _, sinal := range []syscall.Signal{syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP} {
		t.Run(sinal.String(), func(t *testing.T) {
			ctx, cancelar := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancelar()
			guardiao, c := canalCustodiaSinteticaQA(t)
			f, err := guardiao.File()
			if err != nil {
				t.Fatal(err)
			}
			defer f.Close()
			cmd := exec.CommandContext(ctx, "/proc/self/exe", "-test.run=^TestAuxiliarCustodiaCgroupQA$")
			cmd.Env = []string{"FA_QA_CUSTODIA_CGROUP=guardiao", "FA_QA_PID_CUSTODIA=" + strconv.Itoa(os.Getpid())}
			cmd.ExtraFiles = []*os.File{f}
			entrada, err := cmd.StdinPipe()
			if err != nil {
				t.Fatal(err)
			}
			saida, err := cmd.StdoutPipe()
			if err != nil || cmd.Start() != nil {
				t.Fatal("guardião benigno não iniciado")
			}
			defer func() {
				if cmd.ProcessState == nil {
					_ = cmd.Process.Kill()
					_ = cmd.Wait()
				}
			}()
			_ = f.Close()
			_ = guardiao.Close()
			c.guardiao = credCustodiaSinteticaQA(cmd.Process.Pid)
			pin := abrirTravaCustodiaSinteticaQA(t)
			trava, err := os.Open(pin.Name())
			if err != nil {
				t.Fatal(err)
			}
			defer trava.Close()
			outro, err := os.Open(trava.Name())
			if err != nil {
				t.Fatal(err)
			}
			defer outro.Close()
			direitos := syscall.UnixRights(int(trava.Fd()))
			if c.transmitir(ctx, 'T', syscall.UnixRights(int(pin.Fd()))) != nil || syscall.Flock(int(trava.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil || c.transmitir(ctx, 'P', direitos) != nil {
				t.Fatal("o guardião não assumiu o flock")
			}
			_ = trava.Close()
			// O recibo só é entregue ao guardião depois de a carga viva terminar.
			recurso := exec.CommandContext(ctx, "/bin/bash", "-c", "read -r fim")
			vida, err := recurso.StdinPipe()
			if err != nil || recurso.Start() != nil {
				t.Fatal("recurso benigno não iniciado")
			}
			defer func() {
				if recurso.ProcessState == nil {
					_ = vida.Close()
					_ = recurso.Wait()
				}
			}()
			if cmd.Process.Signal(sinal) != nil {
				t.Fatal("não sinalizou o guardião")
			}
			if linha, err := bufio.NewReader(saida).ReadString('\n'); linha != "sinal observado\n" || err != nil {
				t.Fatalf("sinal não observado pelo guardião: %q %v", linha, err)
			}
			_ = c.Close()

			testarPosseCustodiaSinteticaQA(t, outro, true)
			if _, err := fmt.Fprintln(vida, "fim"); err != nil {
				t.Fatal(err)
			}
			if err := recurso.Wait(); err != nil {
				t.Fatal(err)
			}
			if _, err := fmt.Fprintln(entrada, "recurso recolhido"); err != nil {
				t.Fatal(err)
			}
			if err := cmd.Wait(); err != nil {
				t.Fatal(err)
			}
			testarPosseCustodiaSinteticaQA(t, outro, false)
		})
	}
}
