//go:build integration

// Cruza a identidade do contêiner no Engine privado com a filiação do PID no procfs.
package compose

import (
	"context"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

type containerCgroupQA struct {
	pid    int32
	inicio string
}

func lerContainerCgroupQA(b []byte, id string) (containerCgroupQA, error) {
	v := strings.Fields(string(b))
	if len(v) != 4 || v[0] != id || !hashValido.MatchString(id) || v[2] != "running" {
		return containerCgroupQA{}, errCgroupQA
	}
	pid, err := strconv.ParseInt(v[1], 10, 32)
	inicio, dataErr := time.Parse(time.RFC3339Nano, v[3])
	if err != nil || pid <= 1 || dataErr != nil || inicio.IsZero() {
		return containerCgroupQA{}, errCgroupQA
	}
	return containerCgroupQA{int32(pid), v[3]}, nil
}

func sobPaiDockerCgroupQA(b string, papel papelEngineQA) bool {
	p, err := caminhoProcCgroupQA(b)
	return papel.primeiroPai() && err == nil && strings.HasPrefix(p, "/"+caminhoEngineCgroupQA(papel)+"/docker/")
}

func (e *engineQA) conferirContainerCgroupQA(ctx context.Context, id string, esperado int32, inicio string) error {
	if !hashValido.MatchString(id) || !e.papel.primeiroPai() || !e.papel.aceitaRaiz(e.raiz) ||
		(e.instancia != nil) != (e.papel == engineAdocaoPrimeiroPaiQA) || (esperado == 0) != (inicio == "") {
		return errCgroupQA
	}
	inspecionar := func() (containerCgroupQA, error) {
		const formato = "{{.Id}} {{.State.Pid}} {{.State.Status}} {{.State.StartedAt}}"
		b, err := e.docker(ctx, nil, "inspect", "--type=container", "--format", formato, id)
		if err != nil {
			return containerCgroupQA{}, errCgroupQA
		}
		return lerContainerCgroupQA(b, id)
	}
	a, err := inspecionar()
	if err != nil || (inicio != "" && a.inicio != inicio) {
		return errCgroupQA
	}
	pid := a.pid
	if e.instancia != nil {
		pid, err = traduzirPIDEngineQA(e.instancia.ns, pid)
	}
	if err != nil || (esperado != 0 && pid != esperado) {
		return errCgroupQA
	}
	// O diretório fixado mantém a observação no mesmo processo mesmo que o
	// PID numérico seja reutilizado. A releitura também exige a mesma partida.
	proc, err := os.OpenRoot(fmt.Sprintf("/proc/%d", pid))
	if err != nil {
		return errCgroupQA
	}
	defer proc.Close()
	conferir := func() bool {
		b, err := lerCgroupQA(proc, "cgroup")
		return err == nil && sobPaiDockerCgroupQA(b, e.papel)
	}
	if !conferir() {
		return errCgroupQA
	}
	if b, err := inspecionar(); err != nil || a != b || !conferir() || ctx.Err() != nil {
		return errCgroupQA
	}
	return nil
}
