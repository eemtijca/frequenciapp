//go:build integration

// Projeta categorias e estado da fixture quando o Compose recusa a partida.
package compose

import (
	"context"
	"errors"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

type falhaComandoQA struct {
	fase   string
	codigo int // -1 indica ausência de código normal de saída.
}

func classificarFalhaComandoQA(err error) falhaComandoQA {
	var saida *exec.ExitError
	switch {
	case errors.As(err, &saida):
		return falhaComandoQA{"subprocesso", saida.ExitCode()}
	case errors.Is(err, errEngineQA):
		return falhaComandoQA{"limite_saida", -1}
	case errors.Is(err, exec.ErrWaitDelay):
		return falhaComandoQA{"espera_io", -1}
	case errors.Is(err, context.DeadlineExceeded), errors.Is(err, context.Canceled):
		return falhaComandoQA{"contexto", -1}
	default:
		return falhaComandoQA{"execucao", -1}
	}
}

func (d *diagnosticoEngineQA) categoriaUp() string {
	d.mu.Lock()
	defer d.mu.Unlock()
	s := strings.ToLower(string(d.b[:d.n]))
	tem := func(marcas ...string) bool {
		return slices.ContainsFunc(marcas, func(marca string) bool { return strings.Contains(s, marca) })
	}
	switch {
	case tem("no space left on device", "disk quota exceeded"):
		return "espaco_ou_cota"
	case tem("could not create lock file") && tem(".s.pgsql."):
		for linha := range strings.SplitSeq(s, "\n") {
			if strings.Contains(linha, "could not create lock file") && strings.Contains(linha, pgDadosQA+"/copia/.s.pgsql.") {
				switch {
				case strings.Contains(linha, "no such file or directory"):
					return "postgres_lock_socket_copia_ausente"
				case strings.Contains(linha, "permission denied"):
					return "postgres_lock_socket_copia_permissao"
				}
			}
		}
		return "postgres_lock_socket"
	case tem("could not bind unix address", "could not create any unix-domain sockets"):
		return "postgres_bind_socket"
	case tem("initdb: error", "pg_ctl: could not start server"):
		return "postgres_inicializacao"
	case tem("failed to mount overlay", "driver not supported"):
		return "driver_overlay_indisponivel"
	case tem("failed to create shim task", "oci runtime create failed", "failed to start container"):
		return "criacao_ou_partida"
	case tem("is unhealthy"):
		return "saude_reprovada"
	case tem("exited ("):
		return "container_saiu"
	case tem("deadline exceeded", "timed out", "wait timeout"):
		return "prazo"
	case s == "":
		return "sem_saida"
	default:
		return "erro_nao_classificado"
	}
}

func estadoServicoUpQA(b []byte) (estado, saude string, codigo int) {
	f := strings.Fields(string(b))
	if len(f) == 3 && slices.Contains([]string{"created", "running", "paused", "restarting", "removing", "exited", "dead"}, f[0]) &&
		slices.Contains([]string{"none", "starting", "healthy", "unhealthy"}, f[1]) {
		if c, err := strconv.ParseUint(f[2], 10, 8); err == nil {
			return f[0], f[1], int(c)
		}
	}
	return "indeterminado", "indeterminada", -1
}

func (e *engineQA) diagnosticarUpQA(t *testing.T, ctx context.Context, cli *diagnosticoEngineQA, falha falhaComandoQA) {
	t.Helper()
	t.Logf("[qa-up] fase=up ponto=%s codigo=%d contexto_cancelado=%t cli=%s daemon=%s", falha.fase, falha.codigo, ctx.Err() != nil, cli.categoriaUp(), e.diagnostico.categoriaUp())
	var fs syscall.Statfs_t
	if syscall.Statfs(e.dados, &fs) == nil {
		t.Logf("[qa-up] bytes_livres=%d inodes_livres=%d", fs.Bavail*uint64(fs.Bsize), fs.Ffree)
	}
	if falha.fase == "socket_antes" || falha.fase == "socket_depois" {
		return // Não sondar o Engine após falha de identidade.
	}
	sonda, cancelar := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancelar()
	var db string
	for _, nome := range []string{"db", "app"} {
		b, err := e.dockerLimitado(sonda, nil, 4096, "ps", "-aq", "--no-trunc", "--filter", "label=com.docker.compose.project="+projetoQA, "--filter", "label=com.docker.compose.service="+nome)
		estado, saude, codigo := "indeterminado", "indeterminada", -1
		id := strings.TrimSpace(string(b))
		switch {
		case err != nil:
		case id == "":
			estado = "ausente"
		case hashValido.MatchString(id):
			const formato = `{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}} {{.State.ExitCode}}`
			b, err := e.dockerLimitado(sonda, nil, 256, "inspect", "--type", "container", "--format", formato, id)
			if err == nil {
				estado, saude, codigo = estadoServicoUpQA(b)
				if nome == "db" && estado != "indeterminado" {
					db = id
				}
			}
		}
		t.Logf("[qa-up] servico=%s estado=%s saude=%s codigo=%d", nome, estado, saude, codigo)
	}
	if db != "" {
		// Não consulta logs do app nem publica conteúdo de qualquer contêiner.
		pg := &diagnosticoEngineQA{}
		categoria := "indisponivel"
		if b, err := e.dockerComStderrQA(sonda, nil, limiteDiagnosticoEngineQA, pg, "logs", "--tail", "24", db); err == nil {
			categoria = pg.categoriaUp()
			if categoria == "sem_saida" || categoria == "erro_nao_classificado" {
				pg.reiniciar()
				_, _ = pg.Write(b)
				if c := pg.categoriaUp(); c != "sem_saida" {
					categoria = c
				}
			}
		}
		t.Logf("[qa-up] postgres=%s", categoria)
	}
}

func TestDiagnosticoUpProjetaSomenteCategoriasEEstadoPermitidos(t *testing.T) {
	const sentinela = "TOKEN_SINTETICO_NAO_EXPORTAR"
	for _, c := range []struct{ entrada, categoria string }{
		{"could not create lock file \"/copia/.s.PGSQL.5432.lock\": Permission denied", "postgres_lock_socket"},
		{"could not create lock file \"" + pgDadosQA + "/copia/.s.PGSQL.5432.lock\": No such file or directory", "postgres_lock_socket_copia_ausente"},
		{"could not create lock file \"" + pgDadosQA + "/copia/.s.PGSQL.5432.lock\": Permission denied", "postgres_lock_socket_copia_permissao"},
		{"could not bind Unix address", "postgres_bind_socket"},
		{"initdb: error: falha", "postgres_inicializacao"},
		{"no space left on device", "espaco_ou_cota"},
		{"failed to mount overlay", "driver_overlay_indisponivel"},
		{"OCI runtime create failed", "criacao_ou_partida"},
		{"container app is unhealthy", "saude_reprovada"},
		{"container db exited (1)", "container_saiu"},
		{"context deadline exceeded", "prazo"},
		{"transporte desconhecido", "erro_nao_classificado"},
	} {
		d := &diagnosticoEngineQA{}
		_, _ = d.Write([]byte("no space left on device" + strings.Repeat("x", 2*limiteDiagnosticoEngineQA)))
		i := len(c.entrada) / 2
		_, _ = d.Write([]byte(c.entrada[:i]))
		_, _ = d.Write([]byte(c.entrada[i:] + " " + sentinela))
		if d.categoriaUp() != c.categoria || d.n != limiteDiagnosticoEngineQA {
			t.Fatalf("classificação ou limite da captura incorreto para a categoria %s", c.categoria)
		}
		d.reiniciar()
		if d.categoriaUp() != "sem_saida" {
			t.Fatal("a captura reteve o diagnóstico da chamada anterior")
		}
	}
	if e, s, c := estadoServicoUpQA([]byte("exited unhealthy 1\n")); e != "exited" || s != "unhealthy" || c != 1 {
		t.Fatal("estado e código permitidos não foram projetados")
	}
	for _, b := range []string{"running " + sentinela + " 0", sentinela + " healthy 0", "running healthy " + sentinela, "running healthy 0 " + sentinela, "exited none 256", ""} {
		if e, s, c := estadoServicoUpQA([]byte(b)); e != "indeterminado" || s != "indeterminada" || c != -1 {
			t.Fatal("a projeção aceitou um campo fora do contrato")
		}
	}
	for _, c := range []struct {
		err  error
		fase string
	}{
		{errors.New(sentinela), "execucao"},
		{exec.ErrWaitDelay, "espera_io"},
		{errEngineQA, "limite_saida"},
		{context.DeadlineExceeded, "contexto"},
	} {
		if falha := classificarFalhaComandoQA(c.err); falha != (falhaComandoQA{c.fase, -1}) {
			t.Fatalf("a falha não foi reduzida à fase %s", c.fase)
		}
	}
}
