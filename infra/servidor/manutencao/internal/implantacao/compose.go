// Sela o modelo de subida exclusiva do app e compõe o comando fechado.
package implantacao

import (
	"context"
	"errors"
	"os/exec"
	"strings"
	"time"
)

// Configuracao contém modelos Compose resolvidos da autoridade administrativa.
// O candidato não pode fornecer caminhos, arquivos adicionais nem opções de CLI.
type Configuracao struct {
	Projeto, Base, Alvo string
	BaseJSON, AlvoJSON  string
}

// Vinculo identifica a configuração de base e os bytes entregues ao Compose.
// O hash do alvo inclui a referência por digest e a política efetiva de partida.
type Vinculo struct {
	Projeto, Base, Alvo string
	Referencia          string
	SHA256ModeloBase    string
	SHA256ModeloAlvo    string
}

// Plano é uma projeção imutável. O valor zero não autoriza comando algum.
type Plano struct {
	vinculo    Vinculo
	base       string
	modelo     string
	redes      []string
	protegidos []string
}

// Dados retorna apenas os identificadores necessários à prova independente.
func (p Plano) Dados() Vinculo { return p.vinculo }

// Modelos entrega ao observacao os modelos de comparação. Podem conter
// segredos: mantenha os bytes na autoridade administrativa e fora dos logs.
// Alvo é o stdin exato do Compose, com a interpolação de dólares escapada.
func (p Plano) Modelos() (base, alvo string) { return p.base, p.modelo }

// Partida é entregue ao Runtime somente depois de gravar a intenção. Não pode
// ser construída a partir de um plano pelo chamador. Não deve ser retida.
type Partida struct{ plano Plano }

// ComandoCompose entrega ao adaptador os bytes selados por stdin, sem executar.
func (a Partida) ComandoCompose(ctx context.Context) (*exec.Cmd, error) {
	return a.plano.comandoCompose(ctx)
}

// ComandoReferencia materializa a mesma receita somente para o qualificador.
// Não fornece Partida nem executor. Nunca execute no daemon da instalação.
func (p Plano) ComandoReferencia(ctx context.Context) (*exec.Cmd, error) {
	return p.comandoCompose(ctx)
}

func (p Plano) comandoCompose(ctx context.Context) (*exec.Cmd, error) {
	if p.modelo == "" || ctx == nil {
		return nil, errors.New("plano Compose ausente")
	}
	cmd := exec.CommandContext(ctx, "/usr/bin/docker", "--host", "unix:///var/run/docker.sock",
		"compose", "--project-directory", "/", "--env-file", "/dev/null", "--project-name", p.vinculo.Projeto,
		"--file", "-", "up", "-d", "--no-deps", "--no-build", "--pull", "never", "--force-recreate",
		"--wait", "--wait-timeout", "90", "app")
	cmd.Dir = "/"
	cmd.Env = []string{"PATH=/usr/bin:/bin", "HOME=/nonexistent", "COMPOSE_IGNORE_ORPHANS=true"}
	cmd.Stdin = strings.NewReader(p.modelo)
	cmd.WaitDelay = 5 * time.Second
	return cmd, nil
}
