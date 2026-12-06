// Inicia o executor sem capacidades e serve as provas de geração.
package main

import (
	"context"
	"net"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lancador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/sdnotify"
)

func listenersHerdados() (*net.UnixListener, *net.UnixListener, error) {
	arquivos, _, err := sdnotify.Herdados()
	if err != nil {
		return nil, nil, err
	}
	converter := func(nome string) (*net.UnixListener, error) {
		f := arquivos[nome]
		if f == nil {
			return nil, nil
		}
		l, err := net.FileListener(f)
		_ = f.Close()
		if err != nil {
			return nil, err
		}
		unix, ok := l.(*net.UnixListener)
		if !ok {
			_ = l.Close()
			return nil, nil
		}
		return unix, nil
	}
	prova, err := converter("prova")
	if err != nil {
		return nil, nil, err
	}
	journal, err := converter("journal")
	if err != nil {
		if prova != nil {
			_ = prova.Close()
		}
		return nil, nil, err
	}
	return prova, journal, nil
}

func main() {
	if os.Getenv("ZONEINFO") != "" {
		os.Exit(3)
	}
	prova, journal, err := listenersHerdados()
	if err != nil || prova == nil || journal == nil {
		os.Exit(3)
	}
	defer prova.Close()
	defer journal.Close()
	os.Clearenv()
	sinais, parar := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	ctx, cancelar := context.WithTimeout(sinais, 6*time.Minute)
	codigo := lancador.ExecutarLancador(ctx, os.Args[1:], os.Stdout, prova, journal)
	cancelar()
	parar()
	os.Exit(codigo)
}
