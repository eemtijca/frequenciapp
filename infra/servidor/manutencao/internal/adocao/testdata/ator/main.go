// Executa os atores descartáveis da prova de corte, fora da compilação normal.
package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

const journal = "/journal"
const trava = "/trava"

type instalacao struct{ Alvo, Ancora string }

func hash(b []byte) string { return fmt.Sprintf("%x", sha256.Sum256(b)) }

func main() {
	if err := isolado(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
	if len(os.Args) < 4 {
		os.Exit(2)
	}
	i := instalacao{os.Args[2], os.Args[3]}
	if len(i.Alvo) != 64 || len(i.Ancora) != 64 {
		os.Exit(2)
	}
	args := os.Args[4:]
	var err error
	if os.Args[1] != "autoridade" {
		for _, p := range []string{"/estado", "/antigo", "/novo", "/admin"} {
			if _, err := os.Lstat(p); !os.IsNotExist(err) {
				fmt.Fprintln(os.Stderr, "capacidade de outro papel visível")
				os.Exit(2)
			}
		}
	}
	if os.Args[1] != "autoridade" && os.Args[1] != "expurgo" {
		for _, path := range []string{"/banco", "/dados", "/referencias", "/registro-expurgo", "/expurgo-canal"} {
			if _, err := os.Lstat(path); !os.IsNotExist(err) {
				fmt.Fprintln(os.Stderr, "armazenamento do expurgo visível a outro papel")
				os.Exit(2)
			}
		}
	}
	switch os.Args[1] {
	case "autoridade":
		err = i.servir()
	case "admin", "legado":
		if len(args) != 1 {
			os.Exit(2)
		}
		var r resposta
		r, err = consultar("/canal", pedido{Acao: args[0], Alvo: i.Alvo})
		if err == nil {
			err = json.NewEncoder(os.Stdout).Encode(r)
		}
	case "arvore", "pai", "filho", "sondar":
		err = i.legado(os.Args[1])
	case "retrato":
		var r execucao.Retrato
		r, err = execucao.InspecionarRetrato(journal, i.Alvo, i.Ancora)
		if err == nil {
			fmt.Printf("%d %t\n", r.Encerradas, r.Pendente != "")
		}
	case "expurgo":
		if len(args) != 1 {
			os.Exit(2)
		}
		err = i.executarExpurgo(args[0])
	case "novo":
		if len(args) != 1 {
			os.Exit(2)
		}
		err = i.novo(args[0])
	default:
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
}

func isolado() error {
	for _, p := range []string{"/run/docker.sock", "/var/run/docker.sock", "/etc/frequenciapp", "/opt/frequenciapp", "/home/ubuntu"} {
		if _, e := os.Lstat(p); !os.IsNotExist(e) {
			return errors.New("recurso externo visível")
		}
	}
	s, err := os.ReadFile("/proc/self/status")
	ifs, erede := net.Interfaces()
	if err != nil || erede != nil || len(ifs) != 1 || ifs[0].Flags&net.FlagLoopback == 0 || os.Geteuid() == 0 || os.Getuid() != os.Geteuid() ||
		!bytes.Contains(s, []byte("CapEff:\t0000000000000000\n")) || !bytes.Contains(s, []byte("NoNewPrivs:\t1\n")) {
		return errors.New("isolamento não confirmado")
	}
	return nil
}

func (i instalacao) caminhoTrava() string { return filepath.Join(trava, "operacoes-"+i.Alvo+".lock") }

func (i instalacao) bloquear() (*os.File, error) {
	f, err := os.Open(i.caminhoTrava())
	if err != nil {
		return nil, err
	}
	if err = syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}

func (i instalacao) iniciar(papel string) *exec.Cmd {
	cmd := exec.Command("/ator", papel, i.Alvo, i.Ancora)
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	return cmd
}

func aguardar(p string) error {
	limite := time.Now().Add(10 * time.Second)
	for time.Now().Before(limite) {
		if _, err := os.Stat(p); err == nil {
			return nil
		} else if !os.IsNotExist(err) {
			return err
		}
		time.Sleep(10 * time.Millisecond)
	}
	return errors.New("sinal não recebido")
}

func (i instalacao) legado(papel string) error {
	if papel == "arvore" {
		cmd := i.iniciar("pai")
		if err := cmd.Run(); err != nil {
			return err
		}
		fmt.Println("pai_saiu")
		return aguardar("/sinais/filho_colhido")
	}
	if papel == "filho" {
		// A conexão fica viva depois de o pai sair e seu descritor de flock fechar.
		c, err := discar("/canal")
		if err != nil {
			return err
		}
		defer c.Close()
		d := json.NewDecoder(io.LimitReader(c, 4096))
		if r, err := trocar(c, d, pedido{Acao: "abrir", Alvo: i.Alvo}); err != nil || r.Estado != "aberto" {
			return fmt.Errorf("filho não obteve a operação anterior ao corte: %v / %v", r, err)
		}
		fmt.Println("filho_em_curso")
		if err := aguardar("/sinais/filho_escreve"); err != nil {
			return err
		}
		r, err := trocar(c, d, pedido{Acao: "escrever", Alvo: i.Alvo})
		if err == nil {
			fmt.Println("filho_" + r.Estado)
		}
		return err
	}
	f, err := i.bloquear()
	if papel == "sondar" && errors.Is(err, syscall.EWOULDBLOCK) {
		fmt.Println("trava_ocupada")
		return nil
	}
	if err != nil {
		return err
	}
	defer f.Close()
	if papel == "sondar" {
		if len(os.Args) == 5 && os.Args[4] == "reter-expurgo" {
			fmt.Println("trava_retida")
			return aguardarExpurgo()
		}
		fmt.Println("trava_livre")
		return nil
	}
	// O filho não herda a trava de os.Open; o efeito foi delegado ao broker.
	fmt.Println("pai_trancado")
	cmd := i.iniciar("filho")
	if err = cmd.Start(); err != nil {
		return err
	}
	if err = cmd.Process.Release(); err != nil {
		return err
	}
	return aguardar("/sinais/pai_sai")
}

func (i instalacao) novo(modo string) error {
	ctx, cancelar := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancelar()
	chamar := func(acao, intencao string) (resposta, error) {
		return consultar("/canal", pedido{Acao: acao, Alvo: i.Alvo, Intencao: intencao})
	}
	m, err := execucao.Abrir(execucao.Configuracao{
		Alvo: i.Alvo, RaizTrava: trava, RaizJournal: journal, AncoraQualificacaoSHA256: i.Ancora,
		ConferirLegado: func(context.Context) (string, error) {
			r, err := chamar("provar", "")
			if err != nil || r.Estado != "autorizado" || r.Alvo != i.Alvo {
				return "", execucao.ErrLegado
			}
			return r.Alvo, nil
		},
	})
	if err != nil {
		return err
	}
	observar := func(_ context.Context, t execucao.Tentativa) (execucao.Evidencia, error) {
		id := t.IntencaoSHA256
		if modo == "retomar-divergente" {
			id = hash([]byte("outra tentativa"))
		}
		r, err := chamar("observar", id)
		if err != nil || r.Estado != "aplicado" || r.Evidencia.IntencaoSHA256 != t.IntencaoSHA256 {
			return execucao.Evidencia{}, execucao.ErrIncerta
		}
		return r.Evidencia, nil
	}
	if modo == "retomar" || modo == "retomar-divergente" {
		_, err = m.Retomar(ctx, observar)
	} else if modo == "aplicar" || modo == "interromper" {
		// O efeito sintético não produz dump nem consome a agenda de backup.
		p := execucao.Pedido{Acao: execucao.Restaurar, PlanoSHA256: hash([]byte("efeito local sintético"))}
		_, err = m.Executar(ctx, p, func(_ context.Context, t execucao.Tentativa) error {
			r, err := chamar("aplicar", t.IntencaoSHA256)
			if err != nil || r.Estado != "aplicado" {
				return execucao.ErrIncerta
			}
			if modo == "interromper" {
				fmt.Println("efeito_duravel")
				if _, err := bufio.NewReader(os.Stdin).ReadByte(); err != nil {
					return err
				}
				return syscall.Kill(os.Getpid(), syscall.SIGKILL)
			}
			return nil
		}, observar)
	} else {
		return errors.New("modo inválido")
	}
	switch {
	case err == nil:
		fmt.Println("confirmado")
	case errors.Is(err, execucao.ErrOcupado):
		fmt.Println("trava_ocupada")
	case errors.Is(err, execucao.ErrLegado):
		fmt.Println("autoridade_recusada")
	case errors.Is(err, execucao.ErrPendente):
		fmt.Println("journal_pendente")
	case errors.Is(err, execucao.ErrIncerta):
		fmt.Println("operacao_incerta")
	default:
		return err
	}
	return nil
}
