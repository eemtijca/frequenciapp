// Inicia o executor sem capacidades e serve as provas de geração.
package main

import (
	"context"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lancador"
)

func main() {
	if os.Getenv("ZONEINFO") != "" {
		os.Exit(3)
	}
	os.Clearenv()
	sinais, parar := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	ctx, cancelar := context.WithTimeout(sinais, 6*time.Minute)
	codigo := lancador.ExecutarLancador(ctx, os.Args[1:], os.Stdout)
	cancelar()
	parar()
	os.Exit(codigo)
}
