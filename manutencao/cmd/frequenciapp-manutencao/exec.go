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
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

type Comando struct {
	Nome           string
	Args           []string
	Dir            string
	Env            []string
	Stdin          io.Reader
	Stdout         io.Writer
	Stderr         io.Writer
	SemTerminal    bool
	Recibo         *reciboSubida
	ArquivosExtras []*os.File
}

const scriptReciboSubida = `umask 077
recibo="$1"
temporario="$2"
diretorio="$3"
transacao="$4"
fase="$5"
tentativa="$6"
servico="$7"
shift 7
status=0
"$@" || status=$?
if ! printf '{"esquema":1,"transacao":"%s","fase":"%s","tentativa":"%s","servico":"%s","status":%s}\n' "$transacao" "$fase" "$tentativa" "$servico" "$status" > "$temporario"; then
  rm -f -- "$temporario"
  exit 1
fi
if ! sync -f -- "$temporario" >/dev/null 2>&1; then
  rm -f -- "$temporario"
  exit 1
fi
if ! mv -f -- "$temporario" "$recibo"; then
  rm -f -- "$temporario"
  exit 1
fi
if ! sync -f -- "$diretorio" >/dev/null 2>&1; then
  rm -f -- "$recibo"
  exit 1
fi
exit "$status"`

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
	nome := c.Nome
	args := c.Args
	ctxComando := ctx
	if c.Recibo != nil {
		recibo := c.Recibo
		args = append([]string{
			"-c", scriptReciboSubida, "sh",
			recibo.Caminho, recibo.Caminho + ".tmp", filepath.Dir(recibo.Caminho),
			recibo.Transacao, recibo.Fase, recibo.Tentativa, recibo.Servico,
			c.Nome,
		}, c.Args...)
		nome = "/bin/sh"
		// Depois do despacho, o invólucro deve esperar o resultado real e
		// publicar o recibo antes que o atualizador solte a trava.
		ctxComando = context.WithoutCancel(ctx)
	}
	cmd := exec.CommandContext(ctxComando, nome, args...)
	cmd.Dir = c.Dir
	cmd.ExtraFiles = c.ArquivosExtras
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
			return &erroExecucao{nome: c.Nome, err: err, semInicio: true}
		}
		cmd.Stdin = leitura
		espera.Add(1)
		go func() {
			defer espera.Done()
			defer escrita.Close()
			_, _ = io.Copy(escrita, c.Stdin)
		}()
	}
	err := ctx.Err()
	if c.Recibo == nil || err == nil {
		err = cmd.Run()
	}
	if _, arquivo := c.Stdin.(*os.File); !arquivo {
		if fechavel, ok := c.Stdin.(io.Closer); ok {
			_ = fechavel.Close()
		}
	}
	if leitura != nil {
		_ = leitura.Close()
	}
	espera.Wait()
	if err == nil && c.Recibo != nil {
		// Um recibo válido não autoriza continuar uma atualização cancelada.
		err = ctx.Err()
	}
	if err != nil {
		return &erroExecucao{nome: c.Nome, err: err, semInicio: cmd.Process == nil}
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
	nome      string
	err       error
	semInicio bool
}

func (e *erroExecucao) Error() string {
	return fmt.Sprintf("O comando %s falhou: %v", e.nome, e.err)
}

func (e *erroExecucao) Unwrap() error {
	return e.err
}

func comandoNaoIniciado(err error) bool {
	var exec *erroExecucao
	return errors.As(err, &exec) && exec.semInicio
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
		prazo     *time.Timer
		resultado resultadoFluxo
	)
	marcarPrincipal := func(lado string) {
		mu.Lock()
		defer mu.Unlock()
		if principal == "" && ctx.Err() == nil {
			principal = lado
			// O fechamento do pipe vem primeiro: EOF permite que o Docker conclua
			// o trabalho delegado e o wrapper grave o recibo, inclusive sem bytes.
			prazo = time.AfterFunc(2*time.Second, cancelar)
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
	}()
	go func() {
		defer espera.Done()
		resultado.ErroConsumidor = ex.Executar(ctxFluxo, consumidor)
		if resultado.ErroConsumidor != nil {
			marcarPrincipal("consumidor")
		}
		_ = leitura.CloseWithError(resultado.ErroConsumidor)
	}()
	espera.Wait()
	if prazo != nil {
		prazo.Stop()
	}
	resultado.LadoPrincipal = principal
	if resultado.LadoPrincipal == "" && ctx.Err() != nil {
		resultado.CanceladoExternamente = true
	}
	return resultado
}

type controleProcesso struct {
	token string
	pasta string
}

const (
	scriptExecucaoNoBanco = `umask 077
pasta="$1"
shift
mkdir "$pasta" || exit 1
"$@"
status=$?
printf '%s\n' "$status" > "$pasta/.fim" && mv "$pasta/.fim" "$pasta/fim" || exit 1
exit "$status"`
	scriptConferirTerminoNoBanco = `pasta="$1"
token="$2"
usuario="$3"
banco="$4"
i=0
while [ "$i" -lt 50 ]; do
  if [ -f "$pasta/fim" ]; then
    sessoes=$(psql -X -w -At -U "$usuario" -d "$banco" -v ON_ERROR_STOP=1 -v token="$token" <<'SQL'
SELECT count(*) FROM pg_catalog.pg_stat_activity WHERE application_name = :'token';
SQL
    ) || exit 1
    if [ "$sessoes" = 0 ]; then
      IFS= read -r status < "$pasta/fim" || exit 1
      case "$status" in ''|*[!0-9]*) exit 1 ;; esac
      printf '%s\n' "$status"
      exit 0
    fi
  fi
  i=$((i+1))
  sleep 0.1
done
exit 1`
)

func novoTokenControle() (string, error) {
	var aleatorio [8]byte
	if _, err := rand.Read(aleatorio[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(aleatorio[:]), nil
}

const prefixoControleBanco = "frequenciapp-man-"

func (c *config) novoControleProcesso() (*controleProcesso, error) {
	sufixo, err := novoTokenControle()
	if err != nil {
		return nil, err
	}
	token := prefixoControleBanco + sufixo
	if c.tentativaBanco != nil {
		token = c.tentativaBanco.token + "-" + sufixo
		c.tentativaBanco.recibos = append(c.tentativaBanco.recibos, "/tmp/"+token)
	}
	return &controleProcesso{
		token: token,
		pasta: "/tmp/" + token,
	}, nil
}

func (c *config) argumentosExecFixado(aplicacao string, args ...string) []string {
	base := []string{
		"exec", "-i", "--env", "PGHOST=/var/run/postgresql",
		"--env", "PGPORT=5432", "--env", "PGOPTIONS=", "--env", "PGCONNECT_TIMEOUT=5", "--env", "PGAPPNAME=" + aplicacao, c.alvoBanco,
		"env", "-u", "PGSERVICE", "-u", "PGHOSTADDR",
	}
	return append(base, args...)
}

func (c *config) argumentosNoBanco(controle *controleProcesso, programa string, args ...string) []string {
	internos := []string{"sh", "-c", scriptExecucaoNoBanco, "sh", controle.pasta, programa}
	return c.argumentosExecFixado(controle.token, append(internos, args...)...)
}

func (c *config) confirmarTermino(ex Executor, controle *controleProcesso) (int, error) {
	ctx, cancelar := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancelar()
	var stdout, stderr bytes.Buffer
	err := ex.Executar(ctx, Comando{
		Nome: "docker",
		Args: c.argumentosExecFixado("frequenciapp-man-observador",
			"sh", "-c", scriptConferirTerminoNoBanco, "sh", controle.pasta, controle.token, c.UsuarioBanco, c.NomeBanco,
		),
		Dir:         c.DiretorioCompose,
		Env:         ambienteCompose(),
		Stdout:      &stdout,
		Stderr:      &stderr,
		SemTerminal: true,
	})
	status, erroCodigo := strconv.Atoi(strings.TrimSpace(stdout.String()))
	if err != nil || erroCodigo != nil || status < 0 || status > 255 {
		return 0, falhaEstadoIncerto(
			"Não foi possível comprovar o término do comando e de suas sessões no banco.",
			"Verifique a tentativa no contêiner conferido antes de repetir a operação.",
		)
	}
	return status, nil
}

func (c *config) executarNoBanco(ctx context.Context, ex Executor, stdin io.Reader, stdout, stderr io.Writer, programa string, args ...string) error {
	if err := ctx.Err(); err != nil {
		return &erroExecucao{nome: programa, err: err, semInicio: true}
	}
	controle, err := c.novoControleProcesso()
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
	if comandoNaoIniciado(erro) {
		return erro
	}
	status, erroProva := c.confirmarTermino(ex, controle)
	if erroProva != nil {
		return erroProva
	}
	if erro != nil || status == 0 {
		return erro
	}
	return &erroExecucao{nome: programa, err: fmt.Errorf("estado de saída %d", status)}
}

func (c *config) iniciarNoBanco(ctx context.Context, ex Executor, programa string, args ...string) (Processo, *controleProcesso, error) {
	controle, err := c.novoControleProcesso()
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
	return c.argumentosComposeComPerfis(nil, subcomando...)
}

func (c *config) argumentosComposeComPerfis(perfis []string, subcomando ...string) []string {
	args := []string{"compose", "--project-name", c.Projeto, "--project-directory", c.DiretorioCompose}
	for _, perfil := range perfis {
		args = append(args, "--profile", perfil)
	}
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
	return c.executarComposeComAmbiente(ctx, ex, nil, nil, stdin, stdout, stderr, subcomando...)
}

func (c *config) executarComposeComAmbiente(ctx context.Context, ex Executor, perfis, extras []string, stdin io.Reader, stdout, stderr io.Writer, subcomando ...string) error {
	return c.executarComposeComAmbienteRecibo(ctx, ex, perfis, extras, nil, stdin, stdout, stderr, subcomando...)
}

func (c *config) executarComposeComAmbienteRecibo(ctx context.Context, ex Executor, perfis, extras []string, recibo *reciboSubida, stdin io.Reader, stdout, stderr io.Writer, subcomando ...string) error {
	ambiente := append(ambienteCompose(), extras...)
	return ex.Executar(ctx, Comando{
		Nome:        "docker",
		Args:        c.argumentosComposeComPerfis(perfis, subcomando...),
		Dir:         c.DiretorioCompose,
		Env:         ambiente,
		Stdin:       stdin,
		Stdout:      stdout,
		Stderr:      stderr,
		SemTerminal: true,
		Recibo:      recibo,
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

type servicoCompose struct {
	Image       string         `json:"image"`
	Environment map[string]any `json:"environment"`
	Profiles    []string       `json:"profiles"`
}

type modeloCompose struct {
	Nome     string                    `json:"name"`
	Services map[string]servicoCompose `json:"services"`
}

func (c *config) validarCompose(ctx context.Context, ex Executor) error {
	c.alvoBanco = ""
	c.modeloCompose = nil
	var modeloBuf, stderr bytes.Buffer
	if err := c.executarCompose(ctx, ex, nil, &modeloBuf, &stderr, "config", "--format", "json"); err != nil {
		return classificarErroCompose(err, stderr.String(), "A configuração do Compose não é válida.")
	}
	var modelo modeloCompose
	if err := json.Unmarshal(modeloBuf.Bytes(), &modelo); err != nil {
		return novaFalha(codigoUso, "configuracao_invalida", "A configuração renderizada do Compose não é um JSON válido.")
	}
	if modelo.Nome != "" && modelo.Nome != c.Projeto {
		return novaFalha(codigoUso, "configuracao_invalida", "O projeto Compose renderizado diverge do configurado.")
	}
	if _, existe := modelo.Services[c.ServicoBanco]; !existe {
		return novaFalha(codigoUso, "servico_ausente", fmt.Sprintf("O serviço %s não existe no Compose efetivo.", c.ServicoBanco))
	}
	c.modeloCompose = &modelo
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
	if err := c.executarCompose(ctx, ex, nil, &psBuf, &psErr, "ps", "-q", "--no-trunc", "--status", "running", c.ServicoBanco); err != nil {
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
	formato := `{{if .Config}}{{if .Config.Labels}}{{index .Config.Labels "com.docker.compose.config-hash"}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}{{end}}{{end}}|{{.Id}}|{{.State.Running}}`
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
	if len(partes) != 5 || partes[0] != hashEsperado || partes[1] != c.Projeto || partes[2] != c.ServicoBanco ||
		!regexSha256.MatchString(partes[3]) || partes[3] != ids[0] || partes[4] != "true" {
		return novaFalha(codigoUso, "instalacao_incompativel", "O contêiner em execução não corresponde ao Compose efetivo e ao serviço configurado.")
	}
	c.alvoBanco = partes[3]
	return nil
}

func (c *config) argumentosRclone(subcomando ...string) []string {
	args := []string{"--ask-password=false"}
	if c.ArquivoRclone != "" {
		args = append(args, "--config", c.ArquivoRclone)
	}
	return append(args, subcomando...)
}

func (c *config) executarRclone(ctx context.Context, ex Executor, stdin io.Reader, stdout, stderr io.Writer, subcomando ...string) error {
	return ex.Executar(ctx, c.comandoRclone(stdin, stdout, stderr, subcomando...))
}

func (c *config) comandoRclone(stdin io.Reader, stdout, stderr io.Writer, subcomando ...string) Comando {
	ambiente := make([]string, 0, 4)
	for _, nome := range []string{"PATH", "HOME", "TMPDIR", "RCLONE_CONFIG_PASS"} {
		if valor, presente := os.LookupEnv(nome); presente {
			ambiente = append(ambiente, nome+"="+valor)
		}
	}
	return Comando{
		Nome:        "rclone",
		Args:        c.argumentosRclone(subcomando...),
		Env:         ambiente,
		Stdin:       stdin,
		Stdout:      stdout,
		Stderr:      stderr,
		SemTerminal: true,
	}
}
