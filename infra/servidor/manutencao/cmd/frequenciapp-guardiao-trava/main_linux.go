// Entrada do guardião separado da trava operacional.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"os/signal"
	"syscall"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/guardiao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/sdnotify"
)

func carregar(caminho string) (guardiao.Configuracao, error) {
	f, err := os.OpenFile(caminho, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return guardiao.Configuracao{}, err
	}
	defer f.Close()
	i, err := f.Stat()
	if err != nil {
		return guardiao.Configuracao{}, err
	}
	st, ok := i.Sys().(*syscall.Stat_t)
	if !ok || !i.Mode().IsRegular() || i.Mode().Perm() != 0600 || st.Nlink != 1 || (st.Uid != 0 && st.Uid != uint32(os.Geteuid())) {
		return guardiao.Configuracao{}, guardiao.ErrGuardiao
	}
	b, err := io.ReadAll(io.LimitReader(f, 64<<10))
	if err != nil {
		return guardiao.Configuracao{}, err
	}
	var cfg guardiao.Configuracao
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&cfg); err != nil {
		return guardiao.Configuracao{}, guardiao.ErrGuardiao
	}
	if err := dec.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return guardiao.Configuracao{}, guardiao.ErrGuardiao
	}
	return cfg, nil
}

func main() {
	if len(os.Args) != 2 {
		os.Exit(3)
	}
	cfg, err := carregar(os.Args[1])
	if err != nil || cfg.Autorizacao == "" || cfg.Sessao == "" || cfg.Preparacao == "" || cfg.Unidade == "" {
		os.Exit(3)
	}
	notificador, err := sdnotify.Capturar()
	if err != nil {
		os.Exit(3)
	}
	arquivos, _, err := sdnotify.Herdados()
	if err != nil {
		os.Exit(3)
	}
	listenerArquivo, ok := arquivos["guardiao"]
	if !ok || listenerArquivo == nil {
		os.Exit(3)
	}
	l, err := net.FileListener(listenerArquivo)
	_ = listenerArquivo.Close()
	if err != nil {
		os.Exit(3)
	}
	unix, ok := l.(*net.UnixListener)
	if !ok {
		_ = l.Close()
		os.Exit(3)
	}
	travaHerdada := arquivos["trava"]
	if travaHerdada != nil {
		defer travaHerdada.Close()
	}
	servidor, err := guardiao.AbrirServidor(cfg, travaHerdada, unix)
	if err != nil {
		_ = unix.Close()
		os.Exit(3)
	}
	defer servidor.Fechar()
	servidor.DefinirNotificador(notificador)
	if travaHerdada == nil && !servidor.PerdaContinuidade() {
		if err := servidor.ArmazenarNoGerente(); err != nil {
			os.Exit(3)
		}
	}
	if servidor.PerdaContinuidade() {
		_ = notificador.Estado("continuidade perdida; somente diagnostico")
		if err := sdnotify.Pronto(); err != nil {
			os.Exit(3)
		}
	} else if err := servidor.Pronto(); err != nil {
		os.Exit(3)
	}
	ctx, cancelar := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer cancelar()
	if err := servidor.Servir(ctx); err != nil && !errors.Is(err, context.Canceled) && ctx.Err() == nil {
		os.Exit(3)
	}
}
