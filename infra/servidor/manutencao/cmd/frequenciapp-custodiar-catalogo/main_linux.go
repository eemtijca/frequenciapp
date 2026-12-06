// Mantém a trava e publica o catálogo como custodiante separado.
package main

import (
	"context"
	"encoding/json"
	"io"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/catalogo"
)

func main() {
	if len(os.Args) != 2 {
		os.Exit(3)
	}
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
	if json.Unmarshal(b, &cfg) != nil {
		os.Exit(3)
	}
	servidor, err := catalogo.AbrirServidor(cfg)
	if err != nil {
		os.Exit(3)
	}
	defer servidor.Fechar()
	sinais, parar := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer parar()
	ctx, cancelar := context.WithTimeout(sinais, 30*time.Minute)
	defer cancelar()
	if err := servidor.Servir(ctx); err != nil && ctx.Err() == nil {
		os.Exit(3)
	}
}
