//go:build integration

// Supervisiona o dockerd da adoção em um namespace PID dedicado à rodada.
package compose

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"syscall"
	"testing"
	"time"
)

const modoInitEnginePrimeiroPaiQA = "FA_QA_INIT_ENGINE_PRIMEIRO_PAI"

type instanciaEnginePrimeiroPaiQA struct {
	pidInit int32
	ns      *os.File
	parar   func(context.Context) error
}

// Traduz PID registrado pelo init ou pelo Engine, sem tomar o peer do socket
// como origem da expectativa. O fd aponta para o namespace original mesmo
// se seu PID numérico vier a ser reutilizado.
func traduzirPIDEngineQA(ns *os.File, interno int32) (int32, error) {
	if ns == nil || interno <= 0 {
		return 0, errEngineQA
	}
	const nsGetPIDFromPIDNS = 0x8004b706 // _IOR(NSIO, 6, int), Linux amd64.
	externo, _, errno := syscall.Syscall(syscall.SYS_IOCTL, ns.Fd(), nsGetPIDFromPIDNS, uintptr(interno))
	if errno != 0 || externo <= 1 || externo > 1<<31-1 {
		return 0, errEngineQA
	}
	return int32(externo), nil
}

// Recolhe tarefas que o daemon possa ter deixado em namespaces PID
// descendentes. Não toca no PID 1 nem no processo que faz a coleta.
func recolherTarefasDescendentesQA(proprio int) {
	prazo := time.Now().Add(10 * time.Second)
	for {
		// O PID 1 do namespace precisa ceifar os órfãos; sem isso, um zumbi
		// permanece visível e a coleta nunca termina.
		for {
			var estado syscall.WaitStatus
			pid, err := syscall.Wait4(-1, &estado, syscall.WNOHANG, nil)
			if pid <= 0 || err != nil {
				break
			}
		}
		entradas, err := os.ReadDir("/proc")
		if err != nil {
			return
		}
		restantes := 0
		for _, e := range entradas {
			pid, err := strconv.Atoi(e.Name())
			if err != nil || pid <= 1 || pid == proprio {
				continue
			}
			b, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
			if err == nil {
				if i := bytes.LastIndexByte(b, ')'); i >= 0 && len(b) > i+2 && b[i+2] == 'Z' {
					continue
				}
			}
			restantes++
			_ = syscall.Kill(pid, syscall.SIGKILL)
		}
		if restantes == 0 || time.Now().After(prazo) {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func iniciarInstanciaEnginePrimeiroPaiQA(t *testing.T, ctx context.Context, log *diagnosticoEngineQA) (*instanciaEnginePrimeiroPaiQA, int32) {
	t.Helper()
	pedido, enviar, err := os.Pipe()
	exigirEtapaPrimeiroPaiQA(t, "controle do init dedicado", err)
	defer pedido.Close()
	t.Cleanup(func() { _ = enviar.Close() })
	ler, relatar, err := os.Pipe()
	exigirEtapaPrimeiroPaiQA(t, "registro do daemon no init", err)
	defer ler.Close()
	defer relatar.Close()
	cmd := exec.Command(ferramentasQA+"/ensaio", "-test.run=^TestInitEnginePrimeiroPaiQA$")
	cmd.Dir, cmd.Env = "/", []string{modoInitEnginePrimeiroPaiQA + "=1"}
	cmd.SysProcAttr = &syscall.SysProcAttr{Cloneflags: syscall.CLONE_NEWPID | syscall.CLONE_NEWNS}
	cmd.Stdin, cmd.ExtraFiles, cmd.Stdout, cmd.Stderr = pedido, []*os.File{relatar}, log, log
	cmd.WaitDelay = 2 * time.Second
	leaf, err := colocarEngineCgroupQA(cmd, engineAdocaoPrimeiroPaiQA)
	exigirEtapaPrimeiroPaiQA(t, "cgroup fixado do init da adoção", err)
	defer leaf.fechar()
	exigirEtapaPrimeiroPaiQA(t, "partida do init dedicado", cmd.Start())
	if !conferirMembroEngineCgroupQA(cmd.Process.Pid, engineAdocaoPrimeiroPaiQA) {
		t.Fatal(errCgroupQA)
	}
	_ = relatar.Close()
	fim := make(chan error, 1)
	go func() { fim <- cmd.Wait() }()
	// Sem parada de conveniência em Cleanup: EOF não é autorização de descarte.
	// Em falha, só o PID 1 externo do runner recolhe o perímetro inteiro.
	pidInit := int32(cmd.Process.Pid)
	ns, err := os.Open(fmt.Sprintf("/proc/%d/ns/pid", pidInit))
	exigirEtapaPrimeiroPaiQA(t, "namespace cadastrado do init", err)
	t.Cleanup(func() { _ = ns.Close() })
	traduzido, err := traduzirPIDEngineQA(ns, 1)
	if err != nil || traduzido != pidInit {
		t.Fatal("tradução do namespace dedicado indisponível")
	}
	mnt, err := os.Stat(fmt.Sprintf("/proc/%d/ns/mnt", pidInit))
	localMnt, localErr := os.Stat("/proc/self/ns/mnt")
	if err != nil || localErr != nil || os.SameFile(mnt, localMnt) {
		t.Fatal("montagem do init não é dedicada")
	}
	prazo := time.Now().Add(15 * time.Second)
	if d, ok := ctx.Deadline(); ok && d.Before(prazo) {
		prazo = d
	}
	exigirEtapaPrimeiroPaiQA(t, "prazo de registro do init", ler.SetReadDeadline(prazo))
	exigirEtapaPrimeiroPaiQA(t, "prazo de liberação do init", enviar.SetWriteDeadline(prazo))
	_, err = enviar.Write([]byte{'I'})
	exigirEtapaPrimeiroPaiQA(t, "liberação do init dedicado", err)
	b, err := io.ReadAll(io.LimitReader(ler, 17))
	local, numErr := strconv.ParseInt(string(b), 10, 32)
	pid, tradErr := traduzirPIDEngineQA(ns, int32(local))
	if err != nil || numErr != nil || tradErr != nil || local <= 1 || pid == pidInit || !mesmoPerimetroPartidaQA(pidInit, pid) ||
		!conferirMembroEngineCgroupQA(int(pid), engineAdocaoPrimeiroPaiQA) {
		t.Fatal("daemon não cadastrado pelo init dedicado")
	}
	solicitada := false
	parar := func(ctx context.Context) error {
		if ctx.Err() != nil || solicitada {
			return errEngineQA
		}
		solicitada = true
		prazo := time.Now().Add(25 * time.Second)
		if d, ok := ctx.Deadline(); ok && d.Before(prazo) {
			prazo = d
		}
		if enviar.SetWriteDeadline(prazo) != nil {
			return errEngineQA
		}
		if n, err := enviar.Write([]byte{'P'}); err != nil || n != 1 || enviar.Close() != nil {
			return errEngineQA
		}
		espera := time.NewTimer(time.Until(prazo))
		defer espera.Stop()
		select {
		case err := <-fim:
			if err != nil || ctx.Err() != nil {
				return errEngineQA
			}
			return nil
		case <-ctx.Done():
			return errEngineQA
		case <-espera.C:
			return errEngineQA
		}
	}
	return &instanciaEnginePrimeiroPaiQA{pidInit, ns, parar}, pid
}

func TestInitEnginePrimeiroPaiQA(t *testing.T) {
	if os.Getenv(modoInitEnginePrimeiroPaiQA) != "1" {
		t.Skip("init da adoção hospedada")
	}
	if os.Getpid() != 1 || os.Geteuid() != 0 || syscall.Mount("", "/", "", syscall.MS_REC|syscall.MS_PRIVATE, "") != nil ||
		syscall.Mount("proc", "/proc", "proc", syscall.MS_NOSUID|syscall.MS_NODEV|syscall.MS_NOEXEC, "") != nil {
		t.Fatal("namespace PID e montagem privados indisponíveis")
	}
	if p, err := os.Readlink("/proc/self"); err != nil || p != "1" {
		t.Fatal("proc não pertence ao init")
	}
	registro := os.NewFile(3, "registro-do-daemon")
	syscall.CloseOnExec(3)
	var fs syscall.Statfs_t
	area, areaErr := os.Lstat(adocaoQA)
	rel, relErr := registro.Stat()
	controle, ctrlErr := os.Stdin.Stat()
	var b [1]byte
	if syscall.Statfs(adocaoQA, &fs) != nil || fs.Type != 0x01021994 || areaErr != nil || area.Mode() != os.ModeDir|0700 ||
		area.Sys().(*syscall.Stat_t).Uid != 0 || relErr != nil || rel.Mode()&os.ModeNamedPipe == 0 ||
		ctrlErr != nil || controle.Mode()&os.ModeNamedPipe == 0 {
		t.Fatal("raiz ou descritores do provisionador não confirmados")
	}
	if _, err := io.ReadFull(os.Stdin, b[:]); err != nil || b[0] != 'I' {
		t.Fatal("init não liberado pelo provisionador")
	}
	c := comandoDaemonQA(adocaoQA, adocaoQA+"/dados", adocaoQA+"/engine.sock")
	info, err := os.ReadFile("/proc/self/mountinfo")
	if err != nil || !montagemUnicaCgroupQA(string(info)) || !conferirMembroEngineCgroupQA(os.Getpid(), engineAdocaoPrimeiroPaiQA) {
		t.Fatal(errCgroupQA)
	}
	c.Args = append(c.Args, "--live-restore=false", paiDockerCgroupQA(engineAdocaoPrimeiroPaiQA))
	c.Stdout, c.Stderr = os.Stdout, os.Stderr
	exigirEtapaPrimeiroPaiQA(t, "partida do daemon dedicado", c.Start())
	_, err = fmt.Fprint(registro, c.Process.Pid)
	if err != nil || registro.Close() != nil {
		t.Fatal("registro do daemon não entregue")
	}
	// O daemon nunca herda o canal de controle. Perda do supervisor não
	// autoriza parada normal, emissão de recibo ou descarte do armazenamento.
	if _, err := io.ReadFull(os.Stdin, b[:]); err != nil || b[0] != 'P' {
		_ = c.Wait()
		t.Fatal("parada do init não solicitada pelo provisionador")
	}
	if c.Process.Signal(syscall.SIGTERM) != nil || c.Wait() != nil {
		t.Fatal("daemon dedicado não encerrou normalmente")
	}
	// O daemon pode devolver antes de uma tarefa em namespace PID filho.
	// Como PID 1, o init recolhe o que restar antes de sair.
	recolherTarefasDescendentesQA(1)
}
