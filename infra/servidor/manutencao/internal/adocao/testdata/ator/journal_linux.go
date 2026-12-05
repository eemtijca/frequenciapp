// Captura o journal da fixture por descritores e valida apenas os bytes capturados.
package main

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"syscall"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

const (
	nomeAncoraJournal  = "ancora-qualificacao"
	maxEntradasJournal = 10001 // Dez mil tentativas e a âncora.
	maxRegistroJournal = 4096
)

var nomeTentativaJournal = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)

type capturaJournal map[string][]byte

func (c capturaJournal) piso() map[string]string {
	piso := make(map[string]string, len(c))
	for nome, b := range c {
		piso[nome] = hash(b)
	}
	return piso
}

func (a *autoridade) lerJournal() (execucao.Retrato, capturaJournal, error) {
	return a.instalacao.lerJournalAdotado(a.s.Journal)
}

func (i instalacao) lerJournalAdotado(adotado identidade) (execucao.Retrato, capturaJournal, error) {
	ctx, cancelar := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancelar()
	c, err := capturarJournal(ctx, journal, adotado)
	if err != nil {
		return execucao.Retrato{}, nil, err
	}
	r, err := i.classificarJournal(ctx, "/estado", c)
	if err != nil {
		return execucao.Retrato{}, nil, err
	}
	return r, c, nil
}

func capturarJournal(ctx context.Context, caminho string, adotado identidade) (capturaJournal, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	raiz, err := execucao.AbrirRaizLeitura(caminho)
	if err != nil {
		return nil, err
	}
	defer raiz.Close()
	f, err := raiz.Open(".")
	if err != nil {
		return nil, err
	}
	defer f.Close()
	antes, err := f.Stat()
	if err != nil {
		return nil, err
	}
	st := antes.Sys().(*syscall.Stat_t)
	if (identidade{st.Dev, st.Ino}) != adotado {
		return nil, execucao.ErrJournal
	}
	entradas, err := listarJournal(ctx, f, maxEntradasJournal)
	if err != nil {
		return nil, err
	}
	captura := make(capturaJournal, len(entradas))
	for _, e := range entradas {
		nome := e.Name()
		switch {
		case nome == nomeAncoraJournal:
			err = captura.lerRegistro(ctx, raiz, nome, nome, 32)
		case nomeTentativaJournal.MatchString(nome):
			err = captura.lerTentativa(ctx, raiz, nome)
		default:
			err = execucao.ErrJournal
		}
		if err != nil {
			return nil, err
		}
	}
	atual, err := os.Lstat(caminho)
	if err != nil || !mesmoEstadoJournal(antes, atual) {
		return nil, execucao.ErrJournal
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return captura, nil
}

func listarJournal(ctx context.Context, f *os.File, limite int) ([]os.DirEntry, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	es, err := f.ReadDir(limite + 1)
	if (err != nil && !errors.Is(err, io.EOF)) || len(es) > limite {
		return nil, execucao.ErrJournal
	}
	return es, ctx.Err()
}

func (c capturaJournal) lerTentativa(ctx context.Context, raiz *os.Root, nome string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	f, err := raiz.OpenFile(nome, syscall.O_DIRECTORY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return err
	}
	defer f.Close()
	antes, err := f.Stat()
	if err != nil || antes.Mode() != os.ModeDir|0700 || antes.Sys().(*syscall.Stat_t).Uid != uint32(os.Geteuid()) {
		return execucao.ErrJournal
	}
	// Abre a raiz da tentativa pelo descritor ainda vivo, nunca pelo seu nome.
	dir, err := os.OpenRoot("/proc/self/fd/" + strconv.FormatUint(uint64(f.Fd()), 10))
	if err != nil {
		return err
	}
	defer dir.Close()
	info, err := dir.Stat(".")
	if err != nil || !mesmoEstadoJournal(antes, info) {
		return execucao.ErrJournal
	}
	entradas, err := listarJournal(ctx, f, 2)
	if err != nil {
		return err
	}
	intencaoLida := false
	for _, e := range entradas {
		base := e.Name()
		if base != "intencao.json" && base != "desfecho.json" {
			return execucao.ErrJournal
		}
		if err := c.lerRegistro(ctx, dir, base, nome+"/"+base, maxRegistroJournal); err != nil {
			return err
		}
		intencaoLida = intencaoLida || base == "intencao.json"
	}
	// A cópia privada é reconstruída a partir dos arquivos e não pode omitir uma tentativa inválida.
	if !intencaoLida {
		return execucao.ErrJournal
	}
	atual, err := raiz.Lstat(nome)
	if err != nil || !mesmoEstadoJournal(antes, atual) {
		return execucao.ErrJournal
	}
	return ctx.Err()
}

func (c capturaJournal) lerRegistro(ctx context.Context, raiz *os.Root, base, chave string, limite int64) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	f, antes, err := execucao.AbrirArquivoLeitura(raiz, base, nil)
	if err != nil {
		return err
	}
	defer f.Close()
	if antes.Size() == 0 || antes.Size() > limite {
		return execucao.ErrJournal
	}
	b, err := io.ReadAll(io.LimitReader(f, limite+1))
	if err != nil || int64(len(b)) != antes.Size() {
		return execucao.ErrJournal
	}
	atual, err := raiz.Lstat(base)
	if err != nil || !mesmoEstadoJournal(antes, atual) {
		return execucao.ErrJournal
	}
	c[chave] = b
	return ctx.Err()
}

func mesmoEstadoJournal(a, b os.FileInfo) bool {
	if !os.SameFile(a, b) || a.Mode() != b.Mode() || a.Size() != b.Size() {
		return false
	}
	x, y := a.Sys().(*syscall.Stat_t), b.Sys().(*syscall.Stat_t)
	return x.Ctim == y.Ctim && x.Mtim == y.Mtim && x.Uid == y.Uid && x.Gid == y.Gid && x.Nlink == y.Nlink
}

// A cópia temporária em área exclusiva do broker permite reutilizar o
// validador canônico sem abrir outra vez a árvore gravável pelo executor.
func (i instalacao) classificarJournal(ctx context.Context, privado string, c capturaJournal) (r execucao.Retrato, erro error) {
	pasta, err := os.MkdirTemp(privado, "retrato-")
	if err != nil {
		return r, err
	}
	defer func() { erro = errors.Join(erro, os.RemoveAll(pasta)) }()
	for nome, b := range c {
		if err := ctx.Err(); err != nil {
			return r, err
		}
		p := filepath.Join(pasta, nome)
		if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
			return r, err
		}
		if err := os.WriteFile(p, b, 0600); err != nil {
			return r, err
		}
	}
	return execucao.InspecionarRetratoContexto(ctx, pasta, i.Alvo, i.Ancora)
}
