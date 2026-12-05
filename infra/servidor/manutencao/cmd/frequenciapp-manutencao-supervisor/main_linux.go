// Package main executa uma única operação do supervisor protegido da manutenção em Go.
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
		// Preserva a recusa no supervisor: a escolha do fuso pode já ter
		// ocorrido na inicialização dos pacotes, antes de limpar o ambiente.
		os.Exit(lancador.Executar(context.Background(), os.Args[1:], os.Stdout))
	}
	os.Clearenv()
	sinais, parar := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	ctx, cancelar := context.WithTimeout(sinais, 6*time.Minute)
	codigo := lancador.Executar(ctx, os.Args[1:], os.Stdout)
	cancelar()
	parar()
	os.Exit(codigo)
}
