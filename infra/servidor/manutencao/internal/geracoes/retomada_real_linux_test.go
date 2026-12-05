// Exercita o journal e a trava reais ao trocar entre duas gerações assinadas em sandbox.
package geracoes_test

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
)

const alvoRetomadaQA = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

func TestRetomadaEntreGeracoesAssinadasQA(t *testing.T) {
	builds := os.Getenv("FREQUENCIAPP_PROVA_GERACOES_QA")
	if builds == "" {
		t.Skip("Ensaio opt-in com binários compilados e isolamento Linux.")
	}
	if os.Geteuid() == 0 {
		t.Fatal("Ensaio não deve ser executado como root.")
	}
	ctx, cancelar := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancelar()
	ler := func(caminho string) []byte {
		b, err := os.ReadFile(caminho)
		precisaRetomada(t, err)
		return b
	}
	raiz := raizFixture(t)
	provar := geracoes.ProvaDiagnosticoLinux(builds)
	s := abrirFixture(t, raiz, provar)
	v1 := pacoteFixture(t, 1, string(ler(filepath.Join(builds, "retomada-v1"))), nil)
	v2 := pacoteFixture(t, 2, string(ler(filepath.Join(builds, "retomada-v2"))), nil)
	if bytes.Equal(v1.Binario, v2.Binario) {
		t.Fatal("O ensaio exige dois executáveis distintos.")
	}
	precisaRetomada(t, s.Inicializar(ctx, v1))
	motor1 := materializarSelecionada(t, s, 1, v1)
	p := t.TempDir()
	dir := func(nome string) string {
		c := filepath.Join(p, nome)
		precisaRetomada(t, os.Mkdir(c, 0700))
		return c
	}
	qa := ambienteRetomada{trava: dir("trava"), journal: dir("journal"), efeito: dir("aplicador"), prova: dir("observador")}
	lock := filepath.Join(qa.trava, "operacoes-"+alvoRetomadaQA+".lock")
	f, err := os.OpenFile(lock, os.O_CREATE|os.O_EXCL|os.O_RDONLY, 0600)
	precisaRetomada(t, err)
	defer f.Close()
	inode, err := f.Stat()
	precisaRetomada(t, err)
	pin := filepath.Join(p, "pin-qa")
	precisaRetomada(t, os.WriteFile(pin, []byte("conjunto fixado antes da troca"), 0600))
	status := func(motor string, codigo int, esperado string) {
		t.Helper()
		qa.conferir(t, ctx, motor, codigo, esperado, "status-go", "--diretorio", "/journal", "--alvo", alvoRetomadaQA)
	}
	status(motor1, 0, `{"versao":1,"resultado":"sem_pendencia_no_recorte","autoriza_mutacao":false,"encerradas_no_recorte":0,"pendencias":[]}`+"\n")

	var id, pendente, pasta string
	var intencao, testemunho []byte
	efeito := filepath.Join(qa.efeito, "efeitos")
	qa.interromper(t, ctx, motor1, func() {
		// Observação fora da geração: para o ponto de corte, há um único
		// registro persistido e o aplicador ainda detém o inode original.
		itens, err := os.ReadDir(qa.journal)
		precisaRetomada(t, err)
		if len(itens) != 1 || !itens[0].IsDir() {
			t.Fatal("Aplicador avançou sem uma única intenção persistida.")
		}
		id = itens[0].Name()
		pasta = filepath.Join(qa.journal, id)
		intencao = ler(filepath.Join(pasta, "intencao.json"))
		testemunho = ler(efeito)
		if string(testemunho) != fmt.Sprintf("1 %s %x\n", id, sha256.Sum256(intencao)) {
			t.Fatal("Efeito sintético não corresponde aos bytes persistidos da intenção.")
		}
		pendente = fmt.Sprintf(`{"versao":1,"resultado":"incerto","autoriza_mutacao":false,"encerradas_no_recorte":0,"pendencias":[{"operacao":%q,"motivo":"conclusao_ausente"}]}`+"\n", id)
		status(motor1, 3, pendente)
		if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); !errors.Is(err, syscall.EWOULDBLOCK) {
			t.Fatalf("A geração 1 não detém a trava original: %v", err)
		}
	})
	t.Log("Geração 1 morta por SIGKILL após sincronizar o efeito; journal pendente e flock em uso antes da morte.")

	// A promoção só diagnostica uma fixture. A próxima partida seleciona de
	// novo os bytes autenticados; o journal operacional nunca entra na prova.
	trocado := v2
	trocado.Binario = v1.Binario
	if err := s.Promover(ctx, trocado); !errors.Is(err, geracoes.ErrRelease) {
		t.Fatalf("A assinatura da geração 2 não protegeu os bytes: %v", err)
	}
	materializarSelecionada(t, s, 1, v1)
	precisaRetomada(t, s.Promover(ctx, v2))
	s = abrirFixture(t, raiz, provar)
	precisaRetomada(t, s.Recuperar())
	motor2 := materializarSelecionada(t, s, 2, v2)
	status(motor2, 3, pendente)
	precisaRetomada(t, syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB))
	qa.conferir(t, ctx, motor2, 3, "2 trava_ocupada\n", "ensaio-retomar")
	precisaRetomada(t, syscall.Flock(int(f.Fd()), syscall.LOCK_UN))
	qa.conferir(t, ctx, motor2, 3, "2 operacao_incerta\n", "ensaio-executar")

	// Um testemunho com o mesmo ID, mas outro SHA, não pode encerrar a ação.
	prova := filepath.Join(qa.prova, "testemunho")
	precisaRetomada(t, os.WriteFile(prova, []byte(fmt.Sprintf("1 %s %s\n", id, alvoRetomadaQA)), 0600))
	qa.conferir(t, ctx, motor2, 3, "2 operacao_incerta\n", "ensaio-retomar")
	fim := filepath.Join(pasta, "desfecho.json")
	if _, err := os.Lstat(fim); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("Uma recusa gravou desfecho: %v", err)
	}
	status(motor2, 3, pendente)

	// O supervisor de ensaio entrega em montagem RO a observação feita fora
	// do aplicador, só depois de obter seu desfecho por sinal.
	precisaRetomada(t, os.WriteFile(prova, testemunho, 0600))
	qa.conferir(t, ctx, motor2, 0, "2 aplicado\n", "ensaio-retomar")
	qa.conferir(t, ctx, motor2, 3, "2 sem_pendencia\n", "ensaio-retomar")
	encerrada := `{"versao":1,"resultado":"sem_pendencia_no_recorte","autoriza_mutacao":false,"encerradas_no_recorte":1,"pendencias":[]}` + "\n"
	status(motor2, 0, encerrada)
	desfecho := ler(fim)
	var registro struct{ Evidencia execucao.Evidencia }
	precisaRetomada(t, json.Unmarshal(desfecho, &registro))
	e := registro.Evidencia
	if e.Desfecho != execucao.Aplicado || e.IntencaoSHA256 != fmt.Sprintf("%x", sha256.Sum256(intencao)) || e.ProvaSHA256 != fmt.Sprintf("%x", sha256.Sum256(testemunho)) {
		t.Fatal("O desfecho não foi vinculado ao testemunho e à intenção originais.")
	}
	t.Log("Geração 2 diagnosticou a mesma intenção, recusou novo disparo e testemunho divergente e reconciliou sem reaplicar.")

	controle := pacoteFixture(t, 3, string(ler(filepath.Join(builds, "motor-defeituoso"))), nil)
	if err := s.Promover(ctx, controle); !errors.Is(err, geracoes.ErrProva) {
		t.Fatalf("Candidata incompatível não foi recusada pela prova real: %v", err)
	}
	materializarSelecionada(t, s, 2, v2)
	precisaRetomada(t, s.Reverter())
	status(materializarSelecionada(t, s, 1, v1), 0, encerrada)
	if err := s.Promover(ctx, v2); !errors.Is(err, geracoes.ErrRepeticao) {
		t.Fatalf("O retorno baixou o piso: %v", err)
	}
	itens, err := os.ReadDir(qa.journal)
	precisaRetomada(t, err)
	atual, err := os.Stat(lock)
	precisaRetomada(t, err)
	if !os.SameFile(inode, atual) || len(itens) != 1 || itens[0].Name() != id ||
		!bytes.Equal(intencao, ler(filepath.Join(pasta, "intencao.json"))) || !bytes.Equal(desfecho, ler(fim)) ||
		!bytes.Equal(testemunho, ler(efeito)) || !bytes.Equal(testemunho, ler(prova)) || string(ler(pin)) != "conjunto fixado antes da troca" {
		t.Fatal("Troca/retorno alterou a trava, o journal, a contagem de efeitos, a evidência ou o pin.")
	}
	t.Log("Bytes trocados e candidata incompatível não tomaram a seleção; o retorno leu o desfecho da geração 2 com inode, journal, pin e evidência preservados.")
}

func precisaRetomada(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func materializarSelecionada(t *testing.T, s *geracoes.Supervisor, versao uint64, pacote geracoes.Pacote) string {
	t.Helper()
	m, b, err := s.Selecionada()
	precisaRetomada(t, err)
	if m.Versao != versao || !bytes.Equal(b, pacote.Binario) {
		t.Fatal("A geração selecionada não corresponde aos bytes assinados.")
	}
	c := filepath.Join(t.TempDir(), "motor")
	precisaRetomada(t, os.WriteFile(c, b, 0500))
	return c
}

type ambienteRetomada struct{ trava, journal, efeito, prova string }

func (q ambienteRetomada) comando(ctx context.Context, motor string, args ...string) *exec.Cmd {
	bwrap := []string{"--no-new-privs", "/usr/bin/bwrap", "--unshare-all", "--unshare-user", "--disable-userns", "--cap-drop", "ALL",
		"--clearenv", "--die-with-parent", "--new-session", "--proc", "/proc", "--dev", "/dev", "--ro-bind", motor, "/motor", "--chdir", "/"}
	if args[0] == "status-go" {
		bwrap = append(bwrap, "--ro-bind", q.journal, "/journal")
	} else {
		bwrap = append(bwrap, "--bind", q.journal, "/journal", "--ro-bind", q.trava, "/trava", "--setenv", "FREQUENCIAPP_RETOMADA_QA", "1")
		if args[0] == "ensaio-executar" || args[0] == "ensaio-disparo" {
			bwrap = append(bwrap, "--bind", q.efeito, "/aplicador")
		}
		if args[0] == "ensaio-retomar" || args[0] == "ensaio-disparo" {
			bwrap = append(bwrap, "--ro-bind", q.prova, "/observador")
		}
	}
	cmd := exec.CommandContext(ctx, "/usr/bin/setpriv", append(bwrap, append([]string{"/motor"}, args...)...)...)
	cmd.Dir = "/"
	cmd.Env = []string{"PATH=/usr/bin:/bin"}
	cmd.WaitDelay = time.Second
	return cmd
}

func (q ambienteRetomada) conferir(t *testing.T, ctx context.Context, motor string, codigo int, esperado string, args ...string) {
	t.Helper()
	cmd := q.comando(ctx, motor, args...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	b, err := cmd.Output()
	var saida *exec.ExitError
	if (codigo == 0 && err != nil) || (codigo != 0 && (!errors.As(err, &saida) || saida.ExitCode() != codigo)) || string(b) != esperado || stderr.Len() != 0 || ctx.Err() != nil {
		t.Fatalf("%s: esperava %d/%q, recebeu %v/%q (%s)", args[0], codigo, esperado, err, b, &stderr)
	}
}

func (q ambienteRetomada) interromper(t *testing.T, ctx context.Context, motor string, observar func()) {
	t.Helper()
	cmd := q.comando(ctx, motor, "ensaio-executar")
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	stdout, err := cmd.StdoutPipe()
	precisaRetomada(t, err)
	stdin, err := cmd.StdinPipe()
	precisaRetomada(t, err)
	defer stdin.Close()
	precisaRetomada(t, cmd.Start())
	esperou := false
	defer func() {
		if !esperou {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	}()
	linha, err := bufio.NewReader(stdout).ReadString('\n')
	if err != nil || linha != "aplicador em curso\n" {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		esperou = true
		t.Fatalf("Aplicador não alcançou o ponto de corte: %q, %v (%s)", linha, err, strings.TrimSpace(stderr.String()))
	}
	observar()
	_, err = stdin.Write([]byte{'!'})
	precisaRetomada(t, err)
	var saida *exec.ExitError
	// O Bubblewrap devolve 128+sinal do processo isolado.
	err = cmd.Wait()
	esperou = true
	if !errors.As(err, &saida) || saida.ExitCode() != 128+int(syscall.SIGKILL) || ctx.Err() != nil || stderr.Len() != 0 {
		t.Fatalf("SIGKILL do aplicador não comprovado: %v (%s)", err, stderr.String())
	}
}
