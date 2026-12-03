//go:build integration

// Define a mesma admissão de VM para a pré-checagem e a entrada privilegiada.
package compose

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"regexp"
	goruntime "runtime"
	"slices"
	"strings"
	"testing"
	"time"
)

var modeloInstanciaEC2QA = regexp.MustCompile(`^[a-z][a-z0-9-]*[0-9][a-z0-9-]*\.(nano|micro|small|medium|large|[0-9]*xlarge)$`)

func conferirVMHospedadaCgroupQA(arch string, getenv func(string) string, cache bool,
	detectar func(string) (string, int), lerDMI func(string) (string, error)) (string, error) {
	if arch != "amd64" || getenv("GITHUB_ACTIONS") != "true" || getenv("RUNNER_ENVIRONMENT") != "github-hosted" ||
		getenv("RUNNER_OS") != "Linux" || getenv("RUNNER_ARCH") != "X64" || getenv("ImageOS") != "ubuntu24" ||
		strings.TrimSpace(getenv("ImageVersion")) == "" || !cache {
		return "", errors.New("exige imagem Ubuntu 24.04 hospedada do GitHub Actions em Linux x64")
	}
	if nome, codigo := detectar("--container"); nome != "none\n" || codigo != 1 {
		return "", errors.New("contêiner detectado ou sondagem de contêiner inconclusiva")
	}
	vm, codigo := detectar("--vm")
	if codigo != 0 {
		return "", errors.New("virtualização da VM não confirmada")
	}
	fabricante, e1 := lerDMI("sys_vendor")
	modelo, e2 := lerDMI("product_name")
	switch {
	case e1 == nil && e2 == nil && vm == "microsoft\n" && fabricante == "Microsoft Corporation" && modelo == "Virtual Machine":
		return "microsoft", nil
	case e1 == nil && e2 == nil && vm == "amazon\n" && fabricante == "Amazon EC2" && modeloInstanciaEC2QA.MatchString(modelo):
		return "amazon", nil
	default:
		return "", errors.New("fabricante e modelo não confirmam a VM detectada")
	}
}

func vmHospedadaCgroupQA() (string, error) {
	p, err := os.Stat("/opt/hostedtoolcache")
	return conferirVMHospedadaCgroupQA(goruntime.GOARCH, os.Getenv, err == nil && p.IsDir(), func(tipo string) (string, int) {
		ctx, cancelar := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancelar()
		c := exec.CommandContext(ctx, "/usr/bin/systemd-detect-virt", tipo)
		c.Env = []string{"PATH=/usr/bin:/bin", "LC_ALL=C"}
		b, err := c.Output()
		if err == nil {
			return string(b), 0
		}
		var e *exec.ExitError
		if errors.As(err, &e) {
			return string(b), e.ExitCode()
		}
		return "", -1
	}, func(nome string) (string, error) {
		b, err := os.ReadFile("/sys/class/dmi/id/" + nome)
		return strings.TrimSuffix(string(b), "\n"), err
	})
}

func TestAdmissaoVMHospedadaQA(t *testing.T) {
	i := slices.Index(os.Args, "--")
	if i < 0 {
		t.Skip("pré-checagem exclusiva do lançador hospedado")
	}
	if !slices.Equal(os.Args[i+1:], []string{"verificar-vm"}) || os.Geteuid() == 0 {
		t.Fatal("pré-checagem requer o modo fixo e usuário sem privilégios de root")
	}
	vm, err := vmHospedadaCgroupQA()
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("Ambiente hospedado admitido (%s).", vm)
}
