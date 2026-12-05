// Acrescenta ações sintéticas somente aos dois ELFs do ensaio de gerações.
package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"strings"
	"syscall"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

// O runner injeta a geração no build com overlay. Este arquivo não entra na CLI normal.
var geracaoQA string

func init() {
	if len(os.Args) != 2 {
		return
	}
	switch os.Args[1] {
	case "ensaio-executar", "ensaio-retomar", "ensaio-disparo":
		os.Exit(operacaoQA(os.Args[1]))
	}
}

func isolamentoQA() bool {
	var raiz syscall.Statfs_t
	status, err := os.ReadFile("/proc/self/status")
	interfaces, redeErr := net.Interfaces()
	if os.Geteuid() == 0 || os.Getuid() != os.Geteuid() || syscall.Statfs("/", &raiz) != nil || raiz.Type != 0x01021994 ||
		err != nil || !bytes.Contains(status, []byte("NoNewPrivs:\t1\n")) || !bytes.Contains(status, []byte("CapEff:\t0000000000000000\n")) ||
		redeErr != nil || len(interfaces) != 1 || interfaces[0].Flags&net.FlagLoopback == 0 {
		return false
	}
	for _, nome := range []string{"/etc", "/home", "/opt", "/run", "/var", "/dados", "/usr"} {
		if _, err := os.Lstat(nome); !errors.Is(err, os.ErrNotExist) {
			return false
		}
	}
	return os.Getenv("FREQUENCIAPP_RETOMADA_QA") == "1" && (geracaoQA == "1" || geracaoQA == "2")
}

func operacaoQA(comando string) int {
	if !isolamentoQA() {
		fmt.Fprintln(os.Stderr, "Isolamento do ensaio não comprovado.")
		return 2
	}
	ctx := context.Background()
	alvo := strings.Repeat("b", 64)
	conferir := func(context.Context) (string, error) {
		if comando == "ensaio-disparo" {
			var fs syscall.Statfs_t
			if syscall.Statfs("/observador", &fs) != nil || fs.Flags&1 == 0 { // ST_RDONLY
				return "", errors.New("observador independente não está em montagem somente leitura")
			}
			if b, err := os.ReadFile("/observador/autoridade"); err != nil || string(b) != alvo+"\n" {
				return "", errors.New("autoridade sintética ausente")
			}
		}
		return alvo, nil
	}
	motor, err := execucao.Abrir(execucao.Configuracao{
		Alvo: alvo, RaizTrava: "/trava", RaizJournal: "/journal",
		ConferirLegado: conferir, // Só autoridade sintética.
	})
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 2
	}
	switch comando {
	case "ensaio-executar":
		pedido := execucao.Pedido{Acao: execucao.BackupBanco, PlanoSHA256: strings.Repeat("c", 64)}
		_, err = motor.Executar(ctx, pedido, func(_ context.Context, t execucao.Tentativa) error { return aplicarQA(t, '!') }, func(context.Context, execucao.Tentativa) (execucao.Evidencia, error) {
			return execucao.Evidencia{}, errors.New("aplicação sem testemunho independente")
		})
	case "ensaio-disparo":
		plano := fmt.Sprintf("%x", sha256.Sum256([]byte("disparo sintético "+geracaoQA)))
		_, err = motor.Executar(ctx, execucao.Pedido{Acao: execucao.BackupBanco, PlanoSHA256: plano},
			func(_ context.Context, t execucao.Tentativa) error { return aplicarQA(t, '+') },
			func(_ context.Context, t execucao.Tentativa) (execucao.Evidencia, error) {
				return observarQA(t, geracaoQA)
			})
	case "ensaio-retomar":
		_, err = motor.Retomar(ctx, func(_ context.Context, t execucao.Tentativa) (execucao.Evidencia, error) { return observarQA(t, "1") })
	}
	switch {
	case err == nil:
		fmt.Printf("%s aplicado\n", geracaoQA)
		return 0
	case errors.Is(err, execucao.ErrOcupado):
		fmt.Printf("%s trava_ocupada\n", geracaoQA)
	case errors.Is(err, execucao.ErrIncerta):
		fmt.Printf("%s operacao_incerta\n", geracaoQA)
	case errors.Is(err, execucao.ErrSemPendencia):
		fmt.Printf("%s sem_pendencia\n", geracaoQA)
	default:
		fmt.Fprintln(os.Stderr, err)
		return 2
	}
	return 3
}

func aplicarQA(tentativa execucao.Tentativa, sinal byte) error {
	f, err := os.OpenFile("/aplicador/efeitos", os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	_, err = fmt.Fprintf(f, "%s %s %s\n", geracaoQA, tentativa.Operacao, tentativa.IntencaoSHA256)
	if err = errors.Join(err, f.Sync(), f.Close()); err != nil {
		return err
	}
	d, err := os.Open("/aplicador")
	if err != nil {
		return err
	}
	if err := errors.Join(d.Sync(), d.Close()); err != nil {
		return err
	}
	fmt.Println("aplicador em curso")
	var ordem [1]byte
	if _, err := io.ReadFull(os.Stdin, ordem[:]); err != nil || ordem[0] != sinal {
		return errors.New("ensaio interrompido sem o ponto de corte")
	}
	if sinal == '!' {
		return syscall.Kill(os.Getpid(), syscall.SIGKILL)
	}
	return nil
}

func observarQA(tentativa execucao.Tentativa, versao string) (execucao.Evidencia, error) {
	b, err := os.ReadFile("/observador/testemunho")
	if err != nil || string(b) != fmt.Sprintf("%s %s %s\n", versao, tentativa.Operacao, tentativa.IntencaoSHA256) {
		return execucao.Evidencia{}, errors.New("efeito sintético não vinculado à intenção")
	}
	return execucao.Evidencia{
		IntencaoSHA256: tentativa.IntencaoSHA256, Desfecho: execucao.Aplicado,
		ProvaSHA256: fmt.Sprintf("%x", sha256.Sum256(b)),
	}, nil
}
