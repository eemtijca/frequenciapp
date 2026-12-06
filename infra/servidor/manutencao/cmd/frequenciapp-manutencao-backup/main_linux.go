// Executa somente o backup agendado admitido pela composição candidata.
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
		// A base IANA é fixa no código; nenhuma variável do chamador pode
		// substituir o fuso ou o relógio da decisão.
		os.Exit(3)
	}
	os.Clearenv()
	sinais, parar := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	ctx, cancelar := context.WithTimeout(sinais, 6*time.Minute)
	codigo := lancador.ExecutarBackupAgendado(ctx, os.Args[1:], os.Stdout)
	cancelar()
	parar()
	os.Exit(codigo)
}
