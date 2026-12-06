//go:build integration

// Sonda a partida do ator e um único diálogo Unix após a admissão cgroup, sem Engine ou SQL.
package compose

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net"
	"os"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observacao"
)

const prefixoEtapaContatoQA = "contato-ator: "

func TestContatoCgroupPrimeiroPai(t *testing.T) {
	// O lançador hospedado seleciona este teste nominalmente; o ambiente não
	// substitui a admissão pelo guardião nem aciona o Engine nesta sonda.
	if os.Getenv("FA_QA_CONTATO_CGROUP") != "1" {
		t.Skip("sonda opt-in do provisionador hospedado")
	}
	admissao, err := admitirRodadaPrimeiroPaiQA()
	if err != nil {
		t.Fatalf("admissão cgroup da sonda: %v", err)
	}
	defer admissao.Close()
	t.Log("contato: admissão cgroup confirmada; nenhum Engine ou SQL")
	base, _, err := abrirDirAtorQA(raizQA, 0)
	if err != nil {
		t.Fatal("contato: raiz descartável não confirmada")
	}
	_ = base.Close()
	if _, err := os.Lstat("/run/docker.sock"); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("contato: socket padrão não está oculto")
	}
	raiz, err := os.MkdirTemp(raizQA, "contato-")
	if err != nil {
		t.Fatal("contato: diretório descartável indisponível")
	}
	t.Cleanup(func() {
		if err := os.RemoveAll(raiz); err != nil {
			t.Error("contato: remoção da fixture descartável falhou")
		}
	})
	ctx, cancelar := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancelar()

	pg, pgPin := listenerContatoQA(t, raiz+"/"+nomeSocketQA)
	pgFD, err := pgPin.Fixar(ctx, int32(os.Getpid()))
	if err != nil {
		t.Fatal("contato: fixação física do socket inerte de origem")
	}
	defer pgFD.Close()
	// Só o inode é projetado no ator; o listener não é um postmaster.
	if os.Chown(pgPin.Caminho, uidAtorSocketQA, uidAtorSocketQA) != nil {
		t.Fatal("contato: propriedade do alias inerte")
	}
	var st syscall.Stat_t
	if syscall.Fstat(int(pgFD.Fd()), &st) != nil || st.Uid != uidAtorSocketQA || st.Ino != pgPin.Inode || uint64(st.Dev) != pgPin.Dispositivo {
		t.Fatal("contato: pin do alias inerte mudou")
	}
	pgPin.UID, pgPin.Caminho = st.Uid, socketAdocaoPrimeiroPaiQA
	engine, enginePin := listenerContatoQA(t, raiz+"/broker.sock")
	cofre := raiz + "/cofre"
	criarDirPrimeiroPaiQA(t, cofre, uidAtorSocketQA, 0700)
	vault, vaultPin, err := abrirDirAtorQA(cofre, uidAtorSocketQA)
	if err != nil {
		t.Fatal("contato: fixação física do cofre vazio")
	}
	defer vault.Close()
	pai, filho, err := parAtorPrimeiroPaiQA()
	if err != nil {
		t.Fatal("contato: canal privado unixpacket")
	}
	defer pai.Close()
	defer filho.Close()
	i := entradaAdocaoQA{PG: pgPin, Engine: enginePin, Cofre: vaultPin, Banco: "qa_contato", ModeloSHA256: shaQA([]byte("contato inerte"))}
	cmd, fechar := projetarComandoAtorAdocaoQA(t, ctx, i, pgFD, vault, filho, nil, raiz, ferramentasQA+"/ensaio", true)
	defer fechar()
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = limiteComMaxQA{&out, 8 << 10}, io.Discard
	if cmd.Start() != nil {
		t.Fatal("contato: chamada do lançador não iniciada")
	}
	_ = filho.Close()
	t.Log("contato: chamada do lançador iniciada")
	fim := make(chan string, 1)
	go func() { fim <- primeiroContatoBrokerQA(ctx, pai, enginePin, int32(os.Getpid())) }()
	wait := cmd.Wait()
	broker := <-fim
	etapa := etapaAtorContatoQA(out.String())
	pass := strings.Contains(out.String(), "\n--- PASS: TestContatoCgroupPrimeiroPaiFilho (")
	t.Logf("contato: espera_ator_ok=%t etapa_ator=%s etapa_broker=%s marcador_pass=%t", wait == nil, etapa, broker, pass)
	if wait != nil || !pass || etapa != "ack-recebido" || broker != "encerrado-apos-ack" || ctx.Err() != nil {
		t.Fatal("contato: primeiro diálogo não confirmado")
	}
	exigirSondagemSemDadosContatoQA(t, pg)
	exigirSondagemSemDadosContatoQA(t, engine)
	t.Log("contato: UID/GID do sandbox, ACK único e saída confirmados; listeners sem dados")
	sondarDrenagemContatoQA(t)
}

func TestContatoCgroupPrimeiroPaiFilho(t *testing.T) {
	if os.Getenv("FA_QA_CONTATO_CGROUP_FILHO") != "1" {
		t.Skip("filho exclusivo da sonda de contato")
	}
	servirAtorAdocaoComEtapasQA(t, nil, func(etapa string) { t.Log(prefixoEtapaContatoQA + etapa) })
}

// Exercita apenas o transporte e o broker, sem admissão ou transição de UID.
func TestContatoCgroupPrimeiroPaiIPC(t *testing.T) {
	if os.Geteuid() != uidAtorSocketQA || os.Getegid() != uidAtorSocketQA {
		t.Skip("controle local do IPC exige UID/GID 1000")
	}
	// Mantém o nome AF_UNIX abaixo do limite mesmo quando o nome do teste cresce.
	raiz, err := os.MkdirTemp("", "ipc-")
	if err != nil {
		t.Fatal("diretório da fixture IPC indisponível")
	}
	t.Cleanup(func() { _ = os.RemoveAll(raiz) })
	for _, caso := range []struct {
		nome, etapa string
		ack         bool
	}{
		{"ack", "encerrado-apos-ack", true},
		{"pin_divergente", "pin-ou-peer", false},
		{"peer_divergente", "pin-ou-peer", false},
		{"sem_credencial", "quadro-ou-credencial", false},
		{"eof_sem_quadro", "eof-antes-do-quadro", false},
		{"quadro_extra", "ack-sem-encerramento-limpo", true},
		{"quadro_vazio_extra", "ack-sem-encerramento-limpo", true},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			ctx, cancelar := context.WithTimeout(t.Context(), 3*time.Second)
			defer cancelar()
			l, pin := listenerContatoQA(t, raiz+"/"+caso.nome)
			pai, filho, err := parAtorPrimeiroPaiQA()
			if err != nil {
				t.Fatal("par IPC indisponível")
			}
			defer pai.Close()
			defer filho.Close()
			c, err := abrirCanalAtorQA(filho)
			if err != nil {
				t.Fatal("canal IPC indisponível")
			}
			defer c.Close()
			_ = filho.Close()
			pid, enviado := int32(os.Getpid()), pin
			switch caso.nome {
			case "sem_credencial":
				if credenciaisRetencaoQA(pai, false) != nil {
					t.Fatal("não foi possível suprimir a credencial no controle")
				}
			case "pin_divergente":
				_, outro := listenerContatoQA(t, raiz+"/alternativo")
				enviado.Inode = outro.Inode
			case "peer_divergente":
				pid = 1
			}
			fim := make(chan string, 1)
			go func() { fim <- primeiroContatoBrokerQA(ctx, pai, pin, pid) }()
			if caso.nome != "eof_sem_quadro" {
				ator := executorAtorPrimeiroPaiQA{canal: c, engine: enviado}
				if ack := ator.ConferirSocket(ctx, enviado) == nil; ack != caso.ack {
					t.Errorf("ACK inesperado: %t", ack)
				}
				if caso.nome == "quadro_extra" && ator.ConferirSocket(ctx, enviado) == nil {
					t.Error("segundo conferir recebeu ACK")
				}
				if caso.nome == "quadro_vazio_extra" {
					if n, oob, err := c.WriteMsgUnix(nil, nil, nil); err != nil || n != 0 || oob != 0 {
						t.Fatal("não foi possível enviar o quadro vazio de controle")
					}
				}
			}
			_ = c.Close()
			if etapa := <-fim; etapa != caso.etapa || ctx.Err() != nil {
				t.Fatalf("etapa do broker: %s; esperada: %s", etapa, caso.etapa)
			}
			if caso.ack || caso.nome == "peer_divergente" {
				exigirSondagemSemDadosContatoQA(t, l)
			}
		})
	}
}

// Só emite etapas conhecidas; nunca propaga argumentos ou saída bruta do filho.
func etapaAtorContatoQA(out string) string {
	etapa := "sem-marcador-do-filho"
	for linha := range strings.SplitSeq(out, "\n") {
		_, nome, ok := strings.Cut(linha, prefixoEtapaContatoQA)
		if !ok {
			continue
		}
		switch nome {
		case "uid-gid", "entrada", "stdin-unixpacket", "perimetro-pin-montagens", "namespaces", "credencial-supervisor",
			"cofre-autorizacao", "ambiente-composto", "primeiro-conferir", "ack-recebido":
			etapa = nome
		}
	}
	return etapa
}

// Usa o decodificador, a prova do socket e o ACK do broker. Não tem despacho
// posterior: exige EOF depois do único ACK e recusa qualquer quadro adicional.
func primeiroContatoBrokerQA(ctx context.Context, c *net.UnixConn, pin observacao.SocketEsperado, pid int32) string {
	defer c.Close()
	prazo, ok := ctx.Deadline()
	if !ok || c.SetDeadline(prazo) != nil {
		return "prazo"
	}
	q, _, err := receberAtorQA(c, uidAtorSocketQA)
	if errors.Is(err, io.EOF) {
		return "eof-antes-do-quadro"
	}
	if err != nil || ctx.Err() != nil {
		return "quadro-ou-credencial"
	}
	exec := ExecutorLinux{socket: pin, pid: pid, artefatos: []artefatoIsolado{{}, {}}}
	s := supervisorPartidaPrimeiroPaiQA{engine: pin, conferirSocket: exec.ConferirSocket}
	if q.Acao != "conferir" {
		return "acao-inesperada"
	}
	if !s.conferirVinculoAtor(ctx, q) {
		return "pin-ou-peer"
	}
	if q != quadroConferenciaAtorQA(pin) {
		return "quadro-divergente"
	}
	if !confirmarQuadroAtorQA(ctx, c) {
		return "ack-nao-enviado"
	}
	if _, _, err := receberAtorQA(c, uidAtorSocketQA); !errors.Is(err, io.EOF) || ctx.Err() != nil {
		return "ack-sem-encerramento-limpo"
	}
	return "encerrado-apos-ack"
}

func listenerContatoQA(t *testing.T, caminho string) (*net.UnixListener, observacao.SocketEsperado) {
	t.Helper()
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: caminho, Net: "unix"})
	if err != nil {
		t.Fatal("contato: listener Unix inerte indisponível")
	}
	t.Cleanup(func() { _ = l.Close() })
	var st syscall.Stat_t
	if syscall.Lstat(caminho, &st) != nil || st.Mode&syscall.S_IFMT != syscall.S_IFSOCK {
		t.Fatal("contato: inode do listener Unix não confirmado")
	}
	return l, observacao.SocketEsperado{Caminho: caminho, UID: st.Uid, Dispositivo: uint64(st.Dev), Inode: st.Ino}
}

func exigirSondagemSemDadosContatoQA(t *testing.T, l *net.UnixListener) {
	t.Helper()
	prazo := time.Now().Add(time.Second)
	if l.SetDeadline(prazo) != nil {
		t.Fatal("contato: prazo do listener indisponível")
	}
	c, err := l.AcceptUnix()
	if err != nil {
		t.Fatal("contato: conexão de pinagem ausente")
	}
	defer c.Close()
	if c.SetDeadline(prazo) != nil {
		t.Fatal("contato: prazo da conexão indisponível")
	}
	if n, err := c.Read(make([]byte, 1)); n != 0 || !errors.Is(err, io.EOF) {
		t.Fatal("contato: troca de dados no listener inerte")
	}
	// Confere a fila sem esperar por conexões futuras.
	raw, err := l.SyscallConn()
	if err != nil {
		t.Fatal("contato: listener não inspecionável")
	}
	var aceite error
	if raw.Control(func(fd uintptr) {
		extra, _, err := syscall.Accept4(int(fd), syscall.SOCK_NONBLOCK|syscall.SOCK_CLOEXEC)
		aceite = err
		if err == nil {
			_ = syscall.Close(extra)
		}
	}) != nil || !errors.Is(aceite, syscall.EAGAIN) {
		t.Fatal("contato: conexão extra no listener inerte")
	}
}
