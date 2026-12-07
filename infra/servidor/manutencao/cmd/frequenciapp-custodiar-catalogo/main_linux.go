// Mantém a trava e publica o catálogo como custodiante separado.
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
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/catalogo"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/sdnotify"
)

func listenerHerdado() (*net.UnixListener, error) {
	arquivos, _, err := sdnotify.Herdados()
	if err != nil {
		return nil, err
	}
	f := arquivos["catalogo"]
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

func main() {
	if len(os.Args) != 2 {
		os.Exit(3)
	}
	notificador, err := sdnotify.Capturar()
	if err != nil {
		os.Exit(3)
	}
	l, err := listenerHerdado()
	if err != nil || l == nil {
		os.Exit(3)
	}
	defer l.Close()
	f, err := os.OpenFile(os.Args[1], os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		os.Exit(3)
	}
	defer f.Close()
	i, err := f.Stat()
	if err != nil {
		os.Exit(3)
	}
	st, ok := i.Sys().(*syscall.Stat_t)
	if !ok || !i.Mode().IsRegular() || i.Mode().Perm() != 0600 || st.Nlink != 1 ||
		st.Uid != uint32(os.Geteuid()) || i.Size() < 1 || i.Size() > 64<<10 {
		os.Exit(3)
	}
	b, err := io.ReadAll(io.LimitReader(f, 64<<10+1))
	if err != nil || int64(len(b)) != i.Size() {
		os.Exit(3)
	}
	var cfg catalogo.ConfiguracaoServidor
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	if dec.Decode(&cfg) != nil || !errors.Is(dec.Decode(&struct{}{}), io.EOF) {
		os.Exit(3)
	}
	os.Clearenv()
	servidor, err := catalogo.AbrirServidor(cfg)
	if err != nil {
		os.Exit(3)
	}
	defer servidor.Fechar()
	servidor.DefinirNotificador(notificador)
	sinais, parar := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer parar()
	ctx, cancelar := context.WithTimeout(sinais, 30*time.Minute)
	defer cancelar()
	if err := servidor.Pronto(ctx); err != nil {
		os.Exit(3)
	}
	if err := servidor.ServirListener(ctx, l); err != nil && ctx.Err() == nil {
		os.Exit(3)
	}
}
