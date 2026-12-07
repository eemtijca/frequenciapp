// Executa a prova completa da geração candidata como usuário sem privilégios.
package main

import (
	"context"
	"os"
	"syscall"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
)

func main() {
	if len(os.Args) != 1 || os.Geteuid() == 0 {
		os.Exit(3)
	}
	ctx, cancelar := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancelar()
	entrada, artefato, err := geracoes.LerEntradaProva(os.Stdin)
	if err != nil {
		os.Exit(3)
	}
	info, err := os.Stat(entrada.Temporario)
	if err != nil {
		os.Exit(3)
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok || !info.IsDir() || (info.Mode().Perm() != 0700 && info.Mode().Perm() != 0750) || st.Uid != uint32(os.Geteuid()) {
		os.Exit(3)
	}
	if err := geracoes.ProvaDiagnosticoLinux(entrada.Temporario)(ctx, entrada.Ativa, entrada.Candidata, artefato); err != nil {
		os.Exit(3)
	}
}
