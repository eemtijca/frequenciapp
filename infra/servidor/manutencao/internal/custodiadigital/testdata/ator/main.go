// Exercita a interface de custódia em processos descartáveis, sem entrada operacional.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"syscall"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/custodiadigital"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

type pedido struct {
	Vinculo         custodiadigital.Vinculo
	Desfecho        custodiadigital.Desfecho
	Operacao, Plano string
}

func sondaEscrita(v custodiadigital.Vinculo) error {
	pasta := filepath.Join("/cofre", v.IntencaoSHA256)
	membro := filepath.Join(pasta, v.Manifesto.Membros[0].Nome)
	for _, tentativa := range []func() error{
		func() error {
			f, err := os.OpenFile(membro, os.O_WRONLY, 0)
			if err == nil {
				_ = f.Close()
			}
			return err
		},
		func() error { return os.Truncate(membro, 0) },
		func() error { return os.Chmod(membro, 0700) },
		func() error { return os.Remove(membro) },
		func() error { return os.Rename(membro, membro+".novo") },
		func() error { return os.Rename(pasta, pasta+".novo") },
		func() error { return os.WriteFile(filepath.Join(pasta, "conclusao.json"), []byte("falso"), 0600) },
		func() error { return os.Remove(filepath.Join(pasta, "fixacao.json")) },
	} {
		if err := tentativa(); !errors.Is(err, syscall.EROFS) {
			return fmt.Errorf("O kernel não recusou escrita no mount: %v.", err)
		}
	}
	for _, nome := range []string{"/home", "/run/docker.sock", "/var/run/docker.sock", "/etc"} {
		if _, err := os.Lstat(nome); !errors.Is(err, os.ErrNotExist) {
			return errors.New("Projeção inesperada no executor.")
		}
	}
	// A origem realmente é gravável neste mesmo processo. Deve ficar longe do pin.
	return os.WriteFile(filepath.Join("/origem", v.Manifesto.Membros[0].Nome), []byte("mudança tardia"), 0600)
}

func parar() error {
	var comando [1]byte
	if _, err := io.ReadFull(os.Stdin, comando[:]); err != nil || comando[0] != '!' {
		return errors.New("Interrupção do ator não confirmada.")
	}
	return syscall.Kill(os.Getpid(), syscall.SIGKILL)
}

func rodar(acao string, p pedido) (string, error) {
	c, err := custodiadigital.Abrir("/cofre")
	if err != nil {
		return "", err
	}
	defer c.Close()
	v := p.Vinculo
	switch acao {
	case "fixar", "fixar-interromper":
		if err := c.Fixar("/origem", v); err != nil {
			return "", err
		}
		if acao == "fixar-interromper" {
			fmt.Println("fixado")
			return "", parar()
		}
		return "fixado", nil
	case "consultar", "consultar-interromper":
		e, err := c.Consultar(v)
		if err != nil {
			return "", err
		}
		if e.Desfecho != nil {
			if *e.Desfecho != p.Desfecho {
				return "", errors.New("Desfecho diferente do esperado.")
			}
			return "encerrado", nil
		}
		if acao == "consultar-interromper" {
			fmt.Println("pendente")
			return "", parar()
		}
		return "pendente", nil
	case "concluir":
		return "encerrado", c.Concluir(v, p.Desfecho)
	case "confirmar", "confirmar-interromper", "confirmar-journal-gravavel":
		f, err := os.Open("/fonte-confiavel.json")
		if err != nil {
			return "", err
		}
		defer f.Close()
		var fonte execucao.FonteTerminal
		if err := json.NewDecoder(io.LimitReader(f, 4096)).Decode(&fonte); err != nil {
			return "", err
		}
		fonte.RaizTrava, fonte.RaizJournal = "/trava", "/journal"
		l, err := execucao.AbrirLeitorTerminal(fonte)
		if err != nil {
			return "", err
		}
		r, err := c.ConfirmarTerminal(context.Background(), l, v, p.Operacao, p.Plano)
		if err != nil {
			return "", err
		}
		if acao == "confirmar-interromper" {
			fmt.Println("confirmado")
			return "", parar()
		}
		b, err := json.Marshal(r)
		return string(b), err
	case "sondar-escrita":
		return "somente-leitura", sondaEscrita(v)
	default:
		return "", errors.New("Ação de ensaio inválida.")
	}
}

func main() {
	if len(os.Args) != 2 {
		os.Exit(2)
	}
	var p pedido
	if err := json.NewDecoder(io.LimitReader(os.Stdin, 16<<10)).Decode(&p); err != nil {
		os.Exit(2)
	}
	s, err := rodar(os.Args[1], p)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Println(s)
}
