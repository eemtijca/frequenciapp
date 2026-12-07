// Entrada separada da CLI de laboratório, sem diagnósticos legados.
package main

import (
	"io"
	"os"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/manutencao"
)

func executar(args []string, saida, erros io.Writer) int {
	return manutencao.Executar(args, saida, erros)
}

func main() { os.Exit(executar(os.Args[1:], os.Stdout, os.Stderr)) }
