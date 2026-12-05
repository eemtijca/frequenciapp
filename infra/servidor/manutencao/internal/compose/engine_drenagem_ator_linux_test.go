//go:build integration

// Exercita a retenção da descrição de flock enquanto a partida delegada termina.
package compose

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observacao"
)

func TestDDLPrimeiroPaiDrenarPartida(t *testing.T) {
	if os.Getenv("FA_QA_DRENAGEM_ATOR") != "1" {
		t.Skip("exige a sonda offline de pidfd e flock")
	}
	if os.Geteuid() != uidAtorSocketQA || os.Getegid() != uidAtorSocketQA {
		t.Skip("canal sintético exige UID e GID 1000")
	}
	for _, caso := range []string{"normal", "ator encerrado", "efeito incerto"} {
		t.Run(caso, func(t *testing.T) { testarDrenagemPrimeiroPaiQA(t, caso) })
	}
}

func testarDrenagemPrimeiroPaiQA(t *testing.T, caso string) {
	t.Helper()
	ctx, cancelar := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancelar()
	raiz := t.TempDir()
	caminho := filepath.Join(raiz, "operacoes.lock")
	if err := os.WriteFile(caminho, nil, 0600); err != nil {
		t.Fatal(err)
	}
	trava, err := os.Open(caminho) // Outra abertura do inode, sem flock.
	if err != nil {
		t.Fatal(err)
	}
	defer trava.Close()
	pin, srv := abrirSocketPrivado(t, filepath.Join(raiz, "engine.sock"))
	defer srv.Close()
	pai, filho, err := parAtorPrimeiroPaiQA()
	if err != nil {
		t.Fatal(err)
	}
	defer pai.Close()
	defer filho.Close()
	cmd := exec.CommandContext(ctx, "/proc/self/exe", "-test.run=^TestAuxiliarDrenagemAtorPrimeiroPai$")
	cmd.Env = []string{"FA_QA_DRENAGEM_ATOR=" + caminho, "FA_QA_DRENAGEM_ENGINE=" + string(jsonQA(t, pin))}
	cmd.Stdin = filho
	std, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if cmd.ProcessState == nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	}()
	_ = filho.Close()
	leitura := bufio.NewReader(std)
	if linha, err := leitura.ReadString('\n'); err != nil || linha != "trava pronta\n" {
		t.Fatal("o sub-processo não adquiriu o flock")
	}
	// O kernel deve recusar a descrição destravada do mesmo inode, mesmo
	// quando o processo correto detém outra descrição com flock exclusivo.
	if mesmoFlockAtorQA(trava, int32(cmd.Process.Pid)) {
		t.Fatal("outra descrição do mesmo inode foi aceita")
	}

	efeito := &partidaRetidaQA{trava: trava}
	iniciou, recolher := make(chan struct{}), make(chan struct{})
	defer func() {
		select {
		case <-recolher:
		default:
			close(recolher)
		}
	}()
	s := supervisorPartidaPrimeiroPaiQA{engine: pin, modelo: id("b"),
		conferirSocket: func(_ context.Context, s observacao.SocketEsperado) error { return s.Conferir() },
		fixar: func(_ context.Context, pid int32, _, _ string) error {
			if int(pid) != cmd.Process.Pid || !flockAtorQA(trava, pid) {
				return errAtorPrimeiroPaiQA
			}
			return nil
		},
		conferirPartida: func(_ context.Context, pid int32, _, _ string) error {
			return efeito.fixar(pid)
		},
		partir: efeito.executar(func(ctx context.Context) error {
			close(iniciou)
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-recolher:
				if caso == "efeito incerto" {
					return errAtorPrimeiroPaiQA
				}
				return nil
			}
		}),
	}
	fim := make(chan error, 1)
	go func() { fim <- s.servir(ctx, pai) }()
	select {
	case <-iniciou:
	case err := <-fim:
		t.Fatalf("o supervisor recusou antes da partida: %v", err)
	case <-ctx.Done():
		t.Fatal("a partida não chegou ao supervisor")
	}
	ocupada := func() bool {
		err := syscall.Flock(int(trava.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
		if err == nil {
			_ = syscall.Flock(int(trava.Fd()), syscall.LOCK_UN)
		}
		return errors.Is(err, syscall.EWOULDBLOCK)
	}
	if !ocupada() {
		t.Fatal("a partida começou sem exclusão")
	}
	if caso == "ator encerrado" {
		if cmd.Process.Kill() != nil || cmd.Wait() == nil {
			t.Fatal("não interrompeu e recolheu o ator")
		}
		cancelar()
		if !ocupada() {
			t.Fatal("a morte do ator liberou a trava durante a partida")
		}
		select {
		case <-fim:
			t.Fatal("o cancelamento encerrou a supervisão antes da drenagem")
		default:
		}
	}
	close(recolher)
	if caso != "ator encerrado" {
		// Consome a saída antes do Wait, que fecha o pipe.
		linha, _ := leitura.ReadString('\n')
		errAtor := cmd.Wait()
		if (linha == "partida recebida\n" && errAtor == nil) != (caso != "efeito incerto") {
			t.Fatal("resultado inesperado no ator")
		}
	}
	select {
	case err := <-fim:
		defer efeito.fechar() // Descarte da sonda, não é limpeza de uma rodada.
		if (err == nil) != (caso == "normal") || !ocupada() {
			t.Fatal("ACK, erro ou saída do ator liberou a trava sem quiescência")
		}
	case <-time.After(time.Second):
		t.Fatal("o supervisor não encerrou após a drenagem")
	}
}

func TestAuxiliarDrenagemAtorPrimeiroPai(t *testing.T) {
	caminho := os.Getenv("FA_QA_DRENAGEM_ATOR")
	if caminho == "" {
		t.Skip("sub-processo da drenagem, sem clientes ou SQL")
	}
	trava, err := os.OpenFile(caminho, os.O_RDWR|syscall.O_NOFOLLOW, 0)
	if err != nil || syscall.Flock(int(trava.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil {
		t.Fatal("flock do ator indisponível")
	}
	defer trava.Close()
	// Inclui uma segunda abertura do inode, sem flock, no mesmo processo.
	outro, err := os.Open(caminho)
	if err != nil {
		t.Fatal(err)
	}
	defer outro.Close()
	pin, err := lerQuadroPrimeiroPaiQA[observacao.SocketEsperado](strings.NewReader(os.Getenv("FA_QA_DRENAGEM_ENGINE")), limiteAtorPrimeiroPaiQA)
	if err != nil {
		t.Fatal(err)
	}
	c, err := abrirCanalAtorQA(os.Stdin)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	_ = os.Stdin.Close()
	fmt.Println("trava pronta")
	a := executorAtorPrimeiroPaiQA{canal: c, engine: pin, manifesto: id("b")}
	if err := a.enviar(t.Context(), quadroAtorPrimeiroPaiQA{Acao: "fixar", Engine: pin, IntencaoSHA256: id("a"), ReciboSHA256: id("c")}); err != nil {
		t.Fatal(err)
	}
	if err := a.enviar(t.Context(), quadroAtorPrimeiroPaiQA{Acao: "partir", Engine: pin, IntencaoSHA256: id("a"), ModeloSHA256: id("b")}); err != nil {
		t.Fatal(err)
	}
	fmt.Println("partida recebida")
}
