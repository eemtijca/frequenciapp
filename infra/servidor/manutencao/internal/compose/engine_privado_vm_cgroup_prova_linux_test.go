//go:build integration

// Exercita a política de admissão com observações sintéticas da VM e do kernel.
package compose

import (
	"errors"
	"testing"
)

func TestDDLPrimeiroPaiPoliticaVMHospedada(t *testing.T) {
	for _, caso := range []struct {
		nome, arch, container, vm, fabricante, modelo, omitir, aceito string
		codigo, codigoVM                                              int
		semCache, erroDMI                                             bool
	}{
		{nome: "azure", vm: "microsoft", fabricante: "Microsoft Corporation", modelo: "Virtual Machine", aceito: "microsoft"},
		{nome: "ec2", vm: "amazon", fabricante: "Amazon EC2", modelo: "m7i-flex.2xlarge", aceito: "amazon"},
		{nome: "metal", vm: "amazon", fabricante: "Amazon EC2", modelo: "m7i.metal"},
		{nome: "metal_variacao", vm: "amazon", fabricante: "Amazon EC2", modelo: "c7i.metal-48xl"},
		{nome: "ec2_generico", vm: "amazon", fabricante: "Amazon EC2", modelo: "Virtual Machine"},
		{nome: "ec2_inconclusivo", vm: "amazon", fabricante: "Amazon EC2", erroDMI: true},
		{nome: "vm_nao_confirmada", vm: "microsoft", fabricante: "Microsoft Corporation", modelo: "Virtual Machine", codigoVM: 1},
		{nome: "contêiner", container: "docker", codigo: 0, vm: "microsoft", fabricante: "Microsoft Corporation", modelo: "Virtual Machine"},
		{nome: "sondagem_inconclusiva", codigo: 2, vm: "microsoft", fabricante: "Microsoft Corporation", modelo: "Virtual Machine"},
		{nome: "fabricante_diverge", vm: "microsoft", fabricante: "Outro", modelo: "Virtual Machine"},
		{nome: "sem_toolcache", vm: "microsoft", fabricante: "Microsoft Corporation", modelo: "Virtual Machine", semCache: true},
		{nome: "sem_versao", vm: "microsoft", fabricante: "Microsoft Corporation", modelo: "Virtual Machine", omitir: "ImageVersion"},
		{nome: "sem_marca_do_github", vm: "microsoft", fabricante: "Microsoft Corporation", modelo: "Virtual Machine", omitir: "GITHUB_ACTIONS"},
		{nome: "arch_real_diverge", vm: "microsoft", fabricante: "Microsoft Corporation", modelo: "Virtual Machine", arch: "arm64"},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			env := map[string]string{"GITHUB_ACTIONS": "true", "RUNNER_ENVIRONMENT": "github-hosted", "RUNNER_OS": "Linux",
				"RUNNER_ARCH": "X64", "ImageOS": "ubuntu24", "ImageVersion": "20260101.1"}
			delete(env, caso.omitir)
			arch := caso.arch
			if arch == "" {
				arch = "amd64"
			}
			vm, err := conferirVMHospedadaCgroupQA(arch, func(k string) string { return env[k] }, !caso.semCache, func(modo string) (string, int) {
				switch modo {
				case "--container":
					if caso.container == "" && caso.codigo == 0 {
						return "none\n", 1
					}
					return caso.container + "\n", caso.codigo
				case "--vm":
					return caso.vm + "\n", caso.codigoVM
				default:
					t.Fatalf("modo inesperado %q", modo)
					return "", -1
				}
			}, func(campo string) (string, error) {
				if caso.erroDMI {
					return "", errors.New("DMI inacessível na fixture")
				}
				switch campo {
				case "sys_vendor":
					return caso.fabricante, nil
				case "product_name":
					return caso.modelo, nil
				default:
					t.Fatalf("campo inesperado %q", campo)
					return "", nil
				}
			})
			if vm != caso.aceito || (err == nil) != (caso.aceito != "") {
				t.Fatalf("decisão de admissão inesperada: %q %v", vm, err)
			}
		})
	}
}
