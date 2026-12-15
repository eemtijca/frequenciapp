// Executa Compose, PostgreSQL, cifra e rclone sem passar segredos pela linha de comando.
package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"sync"
	"syscall"
	"time"
)

type Comando struct {
	Nome        string
	Args        []string
	Dir         string
	Env         []string
	Stdin       io.Reader
	Stdout      io.Writer
	Stderr      io.Writer
	SemTerminal bool
}

type Processo interface {
	Stdin() io.WriteCloser
	Stdout() io.ReadCloser
	Stderr() io.Reader
	Wait() error
}

type Executor interface {
	Executar(ctx context.Context, c Comando) error
	Iniciar(ctx context.Context, c Comando) (Processo, error)
}

type executorReal struct {
	atrasoEspera time.Duration
}

func (e executorReal) atraso() time.Duration {
	if e.atrasoEspera > 0 {
		return e.atrasoEspera
	}
	return 10 * time.Second
}

func (e executorReal) Executar(ctx context.Context, c Comando) error {
	cmd := exec.CommandContext(ctx, c.Nome, c.Args...)
	cmd.Dir = c.Dir
	if c.Env != nil {
		cmd.Env = c.Env
	}
	if c.SemTerminal {
		cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	}
	cmd.Stdout = c.Stdout
	cmd.Stderr = c.Stderr
	cmd.WaitDelay = e.atraso()
	var (
		leitura *os.File
		escrita *os.File
		espera  sync.WaitGroup
	)
	if c.Stdin != nil {
		var err error
		leitura, escrita, err = os.Pipe()
		if err != nil {
			return &erroExecucao{nome: c.Nome, err: err}
		}
		cmd.Stdin = leitura
		espera.Add(1)
		go func() {
			defer espera.Done()
			defer escrita.Close()
			_, _ = io.Copy(escrita, c.Stdin)
		}()
	}
	err := cmd.Run()
	if _, arquivo := c.Stdin.(*os.File); !arquivo {
		if fechavel, ok := c.Stdin.(io.Closer); ok {
			_ = fechavel.Close()
		}
	}
	if leitura != nil {
		_ = leitura.Close()
	}
	espera.Wait()
	if err != nil {
		return &erroExecucao{nome: c.Nome, err: err}
	}
	return nil
}

func (e executorReal) Iniciar(ctx context.Context, c Comando) (Processo, error) {
	cmd := exec.CommandContext(ctx, c.Nome, c.Args...)
	cmd.Dir = c.Dir
	if c.Env != nil {
		cmd.Env = c.Env
	}
	if c.SemTerminal {
		cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	}
	cmd.WaitDelay = e.atraso()
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, &erroExecucao{nome: c.Nome, err: err}
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, &erroExecucao{nome: c.Nome, err: err}
	}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		return nil, &erroExecucao{nome: c.Nome, err: err}
	}
	return &processoReal{cmd: cmd, stdin: stdin, stdout: stdout, stderr: &stderr, nome: c.Nome}, nil
}

type erroExecucao struct {
	nome string
	err  error
}

func (e *erroExecucao) Error() string {
	return fmt.Sprintf("O comando %s falhou: %v", e.nome, e.err)
}

func (e *erroExecucao) Unwrap() error {
	return e.err
}

type processoReal struct {
	cmd    *exec.Cmd
	stdin  io.WriteCloser
	stdout io.ReadCloser
	stderr *bytes.Buffer
	nome   string
}

func (p *processoReal) Stdin() io.WriteCloser { return p.stdin }
func (p *processoReal) Stdout() io.ReadCloser { return p.stdout }
func (p *processoReal) Stderr() io.Reader     { return p.stderr }
func (p *processoReal) Wait() error {
	if err := p.cmd.Wait(); err != nil {
		return &erroExecucao{nome: p.nome, err: err}
	}
	return nil
}

type resultadoFluxo struct {
	ErroProdutor          error
	ErroConsumidor        error
	LadoPrincipal         string
	CanceladoExternamente bool
}

func executarFluxo(ctx context.Context, ex Executor, produtor, consumidor Comando) resultadoFluxo {
	ctxFluxo, cancelar := context.WithCancel(ctx)
	defer cancelar()
	leitura, escrita := io.Pipe()
	produtor.Stdout = escrita
	consumidor.Stdin = leitura
	var (
		espera    sync.WaitGroup
		mu        sync.Mutex
		principal string
		resultado resultadoFluxo
	)
	marcarPrincipal := func(lado string) {
		mu.Lock()
		defer mu.Unlock()
		if principal == "" && ctx.Err() == nil {
			principal = lado
		}
	}
	espera.Add(2)
	go func() {
		defer espera.Done()
		resultado.ErroProdutor = ex.Executar(ctxFluxo, produtor)
		if resultado.ErroProdutor != nil {
			marcarPrincipal("produtor")
		}
		_ = escrita.CloseWithError(resultado.ErroProdutor)
		if resultado.ErroProdutor != nil {
			cancelar()
		}
	}()
	go func() {
		defer espera.Done()
		resultado.ErroConsumidor = ex.Executar(ctxFluxo, consumidor)
		if resultado.ErroConsumidor != nil {
			marcarPrincipal("consumidor")
		}
		_ = leitura.CloseWithError(resultado.ErroConsumidor)
		if resultado.ErroConsumidor != nil {
			cancelar()
		}
	}()
	espera.Wait()
	mu.Lock()
	resultado.LadoPrincipal = principal
	mu.Unlock()
	if resultado.LadoPrincipal == "" && ctx.Err() != nil {
		resultado.CanceladoExternamente = true
	}
	return resultado
}

type controleProcesso struct {
	token   string
	pidfile string
}

const (
	scriptExecucaoNoBanco = `umask 077
pidfile="$1"
token="$2"
shift 2
export FREQUENCIAPP_MANUTENCAO_TOKEN="$token"
printf '%s\n' "$$" > "$pidfile"
trap 'rm -f "$pidfile"' EXIT
"$@"
status=$?
exit "$status"`
	scriptEncerrarNoBanco = `token="$1"
pidfile="$2"
procurar() {
  achados=""
  for arq in /proc/[0-9]*/environ; do
    [ -r "$arq" ] || continue
    pid=${arq#/proc/}
    pid=${pid%/environ}
    if tr '\0' '\n' < "$arq" 2>/dev/null | grep -Fxq "FREQUENCIAPP_MANUTENCAO_TOKEN=$token"; then
      achados="$achados $pid"
    fi
  done
  printf '%s' "$achados"
}
pids=$(procurar)
if [ -n "$pids" ]; then
  kill -TERM $pids 2>/dev/null || true
  i=0
  while [ "$i" -lt 50 ]; do
    sleep 0.1
    pids=$(procurar)
    [ -z "$pids" ] && break
    i=$((i + 1))
  done
  if [ -n "$pids" ]; then
    kill -KILL $pids 2>/dev/null || true
    sleep 0.2
  fi
fi
pids=$(procurar)
rm -f "$pidfile" 2>/dev/null || true
[ -z "$pids" ] || exit 1
exit 0`
)

func novoControleProcesso() (*controleProcesso, error) {
	var aleatorio [8]byte
	if _, err := rand.Read(aleatorio[:]); err != nil {
		return nil, err
	}
	token := hex.EncodeToString(aleatorio[:])
	return &controleProcesso{
		token:   token,
		pidfile: "/tmp/frequenciapp-manutencao-" + token + ".pid",
	}, nil
}

func (c *config) argumentosNoBanco(controle *controleProcesso, programa string, args ...string) []string {
	internos := []string{
		"exec", "-T", c.ServicoBanco,
		"sh", "-c", scriptExecucaoNoBanco, "sh",
		controle.pidfile, controle.token, programa,
	}
	internos = append(internos, args...)
	return c.argumentosCompose(internos...)
}

func (c *config) encerrarProcesso(ex Executor, controle *controleProcesso) error {
	if controle == nil {
		return nil
	}
	ctx, cancelar := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancelar()
	var stdout, stderr bytes.Buffer
	err := ex.Executar(ctx, Comando{
		Nome: "docker",
		Args: c.argumentosCompose(
			"exec", "-T", c.ServicoBanco,
			"sh", "-c", scriptEncerrarNoBanco, "sh",
			controle.token, controle.pidfile,
		),
		Dir:         c.DiretorioCompose,
		Env:         ambienteCompose(),
		Stdout:      &stdout,
		Stderr:      &stderr,
		SemTerminal: true,
	})
	if err != nil {
		return falhaEstadoIncerto(
			"Não foi possível confirmar o término do processo no contêiner; o estado é incerto.",
			"Inspecione o serviço do banco antes de repetir a operação.",
		)
	}
	return nil
}

func (c *config) executarNoBanco(ctx context.Context, ex Executor, stdin io.Reader, stdout, stderr io.Writer, programa string, args ...string) error {
	controle, err := novoControleProcesso()
	if err != nil {
		return novaFalha(codigoOperacional, "falha_operacional", "Não foi possível preparar o controle do processo no contêiner.")
	}
	erro := ex.Executar(ctx, Comando{
		Nome:        "docker",
		Args:        c.argumentosNoBanco(controle, programa, args...),
		Dir:         c.DiretorioCompose,
		Env:         ambienteCompose(),
		Stdin:       stdin,
		Stdout:      stdout,
		Stderr:      stderr,
		SemTerminal: true,
	})
	if erro == nil {
		return nil
	}
	erroLimpeza := c.encerrarProcesso(ex, controle)
	return combinarFalha(erro, erroLimpeza)
}

func (c *config) iniciarNoBanco(ctx context.Context, ex Executor, programa string, args ...string) (Processo, *controleProcesso, error) {
	controle, err := novoControleProcesso()
	if err != nil {
		return nil, nil, novaFalha(codigoOperacional, "falha_operacional", "Não foi possível preparar o controle do processo no contêiner.")
	}
	processo, err := ex.Iniciar(ctx, Comando{
		Nome:        "docker",
		Args:        c.argumentosNoBanco(controle, programa, args...),
		Dir:         c.DiretorioCompose,
		Env:         ambienteCompose(),
		SemTerminal: true,
	})
	if err != nil {
		return nil, nil, err
	}
	return processo, controle, nil
}

func (c *config) argumentosCompose(subcomando ...string) []string {
	args := []string{"compose", "--project-name", c.Projeto, "--project-directory", c.DiretorioCompose}
	args = append(args, "--env-file", c.ArquivoEnvCompose, "--env-file", c.ArquivoEnvOperacao)
	for _, arquivo := range c.arquivosComposeAbsolutos() {
		args = append(args, "-f", arquivo)
	}
	return append(args, subcomando...)
}

func ambienteCompose() []string {
	caminho := os.Getenv("PATH")
	if caminho == "" {
		caminho = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
	}
	casa := os.Getenv("HOME")
	if casa == "" {
		casa = "/root"
	}
	temporario := os.Getenv("TMPDIR")
	if temporario == "" {
		temporario = "/tmp"
	}
	return []string{
		"PATH=" + caminho,
		"HOME=" + casa,
		"TMPDIR=" + temporario,
		"DOCKER_HOST=unix:///var/run/docker.sock",
		"DOCKER_CONTEXT=default",
		"LANG=C",
		"LC_ALL=C",
	}
}

func (c *config) executarCompose(ctx context.Context, ex Executor, stdin io.Reader, stdout, stderr io.Writer, subcomando ...string) error {
	return ex.Executar(ctx, Comando{
		Nome:        "docker",
		Args:        c.argumentosCompose(subcomando...),
		Dir:         c.DiretorioCompose,
		Env:         ambienteCompose(),
		Stdin:       stdin,
		Stdout:      stdout,
		Stderr:      stderr,
		SemTerminal: true,
	})
}

func classificarErroCompose(err error, stderr, mensagemConfig string) error {
	if errors.Is(err, exec.ErrNotFound) || errors.Is(err, os.ErrNotExist) {
		return falhaComDica(codigoOperacional, "falha_compose", "Não foi possível executar o Docker Compose.", "Confira a instalação do Docker e do Compose.")
	}
	texto := strings.ToLower(stderr)
	if strings.Contains(texto, "cannot connect") || strings.Contains(texto, "permission denied") ||
		strings.Contains(texto, "daemon") || strings.Contains(texto, "connection refused") ||
		strings.Contains(texto, "error during connect") || strings.Contains(texto, "failed to connect") {
		return falhaComDica(codigoOperacional, "falha_compose", "Não foi possível consultar o Docker Compose.", "Confira o serviço do Docker e as permissões do socket.")
	}
	return novaFalha(codigoUso, "configuracao_invalida", mensagemConfig)
}

func (c *config) validarCompose(ctx context.Context, ex Executor) error {
	var modeloBuf, stderr bytes.Buffer
	if err := c.executarCompose(ctx, ex, nil, &modeloBuf, &stderr, "config", "--format", "json"); err != nil {
		return classificarErroCompose(err, stderr.String(), "A configuração do Compose não é válida.")
	}
	var modelo struct {
		Nome     string                     `json:"name"`
		Services map[string]json.RawMessage `json:"services"`
	}
	if err := json.Unmarshal(modeloBuf.Bytes(), &modelo); err != nil {
		return novaFalha(codigoUso, "configuracao_invalida", "A configuração renderizada do Compose não é um JSON válido.")
	}
	if modelo.Nome != "" && modelo.Nome != c.Projeto {
		return novaFalha(codigoUso, "configuracao_invalida", "O projeto Compose renderizado diverge do configurado.")
	}
	if _, existe := modelo.Services[c.ServicoBanco]; !existe {
		return novaFalha(codigoUso, "servico_ausente", fmt.Sprintf("O serviço %s não existe no Compose efetivo.", c.ServicoBanco))
	}
	var hashBuf, hashErr bytes.Buffer
	if err := c.executarCompose(ctx, ex, nil, &hashBuf, &hashErr, "config", "--hash", c.ServicoBanco); err != nil {
		return classificarErroCompose(err, hashErr.String(), "Não foi possível calcular o hash do Compose efetivo.")
	}
	camposHash := strings.Fields(hashBuf.String())
	if len(camposHash) == 0 || !regexSha256.MatchString(camposHash[len(camposHash)-1]) {
		return novaFalha(codigoUso, "configuracao_invalida", "O hash do serviço Compose efetivo é inválido.")
	}
	hashEsperado := camposHash[len(camposHash)-1]
	var psBuf, psErr bytes.Buffer
	if err := c.executarCompose(ctx, ex, nil, &psBuf, &psErr, "ps", "-q", "--status", "running", c.ServicoBanco); err != nil {
		return classificarErroCompose(err, psErr.String(), "Não foi possível consultar a instalação Compose no daemon.")
	}
	ids := strings.Fields(psBuf.String())
	if len(ids) == 0 {
		return novaFalha(codigoUso, "instalacao_ausente", fmt.Sprintf("O serviço %s não está em execução na instalação Compose.", c.ServicoBanco))
	}
	if len(ids) > 1 {
		return novaFalha(codigoUso, "instalacao_incompativel", "Há mais de um contêiner em execução para o serviço configurado.")
	}
	var inspectBuf, inspectErr bytes.Buffer
	formato := `{{index .Config.Labels "com.docker.compose.config-hash"}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}`
	if err := ex.Executar(ctx, Comando{
		Nome:        "docker",
		Args:        []string{"inspect", "--format", formato, ids[0]},
		Dir:         c.DiretorioCompose,
		Env:         ambienteCompose(),
		Stdout:      &inspectBuf,
		Stderr:      &inspectErr,
		SemTerminal: true,
	}); err != nil {
		return classificarErroCompose(err, inspectErr.String(), "Não foi possível inspecionar o contêiner em execução.")
	}
	partes := strings.Split(strings.TrimSpace(inspectBuf.String()), "|")
	if len(partes) != 3 || partes[0] != hashEsperado || partes[1] != c.Projeto || partes[2] != c.ServicoBanco {
		return novaFalha(codigoUso, "instalacao_incompativel", "O contêiner em execução não corresponde ao Compose efetivo e ao serviço configurado.")
	}
	return nil
}

func (c *config) argumentosRclone(subcomando ...string) []string {
	args := []string{}
	if c.ArquivoRclone != "" {
		args = append(args, "--config", c.ArquivoRclone)
	}
	return append(args, subcomando...)
}

func (c *config) executarRclone(ctx context.Context, ex Executor, stdin io.Reader, stdout, stderr io.Writer, subcomando ...string) error {
	return ex.Executar(ctx, Comando{
		Nome:   "rclone",
		Args:   c.argumentosRclone(subcomando...),
		Stdin:  stdin,
		Stdout: stdout,
		Stderr: stderr,
	})
}
