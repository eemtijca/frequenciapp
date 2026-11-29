// Verifica a entrega privada de um conjunto baixado e as recusas sem publicação.
package espelho_test

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestBaixaParaEstagioPrivadoSomenteConjuntoIntegro(t *testing.T) {
	for _, falta := range []bool{false, true} {
		nome := "íntegro"
		if falta {
			nome = "sem recibo"
		}
		t.Run(nome, func(t *testing.T) {
			c := preparar(t, "gpg", false)
			ctx := context.Background()
			for nome, dados := range c.bytes {
				if !falta || nome != base+".confirmado.json" {
					gravar(t, c.destino, nome, dados)
				}
			}
			pai := dirPrivado(t)
			estagio, err := c.local.Baixar(ctx, pai, c.manifesto)
			if falta {
				if err == nil || estagio != "" {
					t.Fatalf("Conjunto incompleto aceito: %q, %v", estagio, err)
				}
				conferirArquivos(t, pai, nil)
				return
			}
			if err != nil || filepath.Dir(estagio) != pai {
				t.Fatalf("Estágio não entregue sob o diretório pedido: %q, %v", estagio, err)
			}
			for _, dir := range []string{estagio, filepath.Join(estagio, base)} {
				info, err := os.Lstat(dir)
				if err != nil || !info.IsDir() || info.Mode().Perm() != 0700 {
					t.Fatalf("Estágio não é diretório privado: %v", err)
				}
			}
			conferirArquivos(t, filepath.Join(estagio, base), c.bytes)
			conferirArquivos(t, c.destino, c.bytes)
		})
	}
}
