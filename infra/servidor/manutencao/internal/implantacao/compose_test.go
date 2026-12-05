// Exercita a interface fechada de Compose sem iniciar processos.
package implantacao_test

import (
	"context"
	"encoding/json"
	"io"
	"os/exec"
	"reflect"
	"strings"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
)

var (
	base = strings.Repeat("a", 40)
	alvo = strings.Repeat("b", 40)
	ref  = "qa.invalid/frequenciapp@sha256:" + strings.Repeat("c", 64)
)

func compose(revisao, imagem string) string {
	return `{"name":"prova-fa","services":{
		"db":{"image":"postgres:17"},"caddy":{"image":"caddy:2"},
		"app":{"image":"` + imagem + `","build":{"context":"/qa","args":{"COMMIT_SHA":"` + revisao + `"}},
		"command":["./docker/app/entrypoint.sh"],"environment":{"COMMIT_SHA":"` + revisao + `",
		"DATABASE_URL":"sintetica$VAR","MIGRAR_NA_PARTIDA":"false","MIGRACAO_AUTOMATICA":"false"},
		"depends_on":{"db":{"condition":"service_healthy"}},"networks":{"interna":null},
		"healthcheck":{"test":["CMD","node","sonda-sintetica"]},"restart":"unless-stopped",
		"cap_drop":["ALL"],"security_opt":["no-new-privileges:true"]}},
		"networks":{"interna":{"name":"prova-fa_interna","internal":true}},
		"volumes":{"pgdata":{"name":"prova-fa_pgdata"}}}`
}

func configuracao() implantacao.Configuracao {
	return implantacao.Configuracao{Projeto: "prova-fa", Base: base, Alvo: alvo,
		BaseJSON: compose(base, "qa.invalid/frequenciapp:base"), AlvoJSON: compose(alvo, ref)}
}

func TestComposeRecebeSomenteAppEResolveComRedesExistentes(t *testing.T) {
	t.Setenv("DOCKER_HOST", "tcp://nao-utilizar.invalid:2375")
	t.Setenv("COMPOSE_FILE", "/nao-utilizar.yml")
	p, d := pedido(t)
	var cmd *exec.Cmd
	d.partida = func(ctx context.Context, a implantacao.Partida) error {
		var err error
		cmd, err = a.ComandoCompose(ctx)
		return err
	}
	if r := implantacao.Implantar(context.Background(), p, d, prepararMotor(t).abrir(t)); r.Estado != implantacao.Confirmado || cmd == nil {
		t.Fatalf("composição da partida não confirmada: %+v", r)
	}
	quero := []string{"/usr/bin/docker", "--host", "unix:///var/run/docker.sock", "compose", "--project-directory", "/", "--env-file", "/dev/null", "--project-name", "prova-fa", "--file", "-", "up", "-d", "--no-deps", "--no-build", "--pull", "never", "--force-recreate", "--wait", "--wait-timeout", "90", "app"}
	if cmd.Path != quero[0] || cmd.Dir != "/" || !reflect.DeepEqual(cmd.Args, quero) {
		t.Fatalf("comando fora do contrato: %q", cmd.Args)
	}
	if !reflect.DeepEqual(cmd.Env, []string{"PATH=/usr/bin:/bin", "HOME=/nonexistent", "COMPOSE_IGNORE_ORPHANS=true"}) {
		t.Fatal("ambiente não fechado")
	}
	dados, err := io.ReadAll(cmd.Stdin)
	if err != nil {
		t.Fatal(err)
	}
	var modelo struct {
		Services map[string]map[string]json.RawMessage
		Networks map[string]map[string]any
		Volumes  json.RawMessage
	}
	if err = json.Unmarshal(dados, &modelo); err != nil {
		t.Fatal(err)
	}
	app := modelo.Services["app"]
	if len(modelo.Services) != 1 || app == nil || app["build"] != nil || app["depends_on"] != nil || modelo.Volumes != nil {
		t.Fatal("efeito além do app")
	}
	if !reflect.DeepEqual(modelo.Networks, map[string]map[string]any{"interna": {"name": "prova-fa_interna", "external": true}}) {
		t.Fatal("rede não é referência externa")
	}
	var env map[string]string
	if err = json.Unmarshal(app["environment"], &env); err != nil {
		t.Fatal(err)
	}
	for k, v := range map[string]string{"COMMIT_SHA": alvo, "DATABASE_URL": "sintetica$$VAR", "MIGRAR_NA_PARTIDA": "false", "MIGRACAO_AUTOMATICA": "false", "MIGRACAO_MANUAL_PROTEGIDA": "false", "MIGRACAO_LOTE_APROVADO": "", "ADMIN_EMAIL": "", "ADMIN_SENHA": "", "ADMIN_NOME": ""} {
		if resultado, ok := env[k]; !ok || resultado != v {
			t.Fatalf("ambiente protegido: %s", k)
		}
	}
	if len(p.Plano.Dados().SHA256ModeloAlvo) != 64 {
		t.Fatal("modelo não vinculado por hash")
	}
}
