// Qualifica a leitura do stdin selado com o Compose real, sem daemon.
package implantacao_test

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"os"
	"os/exec"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
)

func TestComposeRealInterpretaProjecaoSelada(t *testing.T) {
	if os.Getenv("FREQUENCIAPP_COMPOSE_CONFIG_QA") != "1" {
		t.Skip("Ensaio opt-in com Compose real sem daemon.")
	}
	for _, caminho := range []string{"/home/ubuntu", "/opt/frequenciapp", "/run/docker.sock", "/var/run/docker.sock"} {
		if _, e := os.Lstat(caminho); !os.IsNotExist(e) {
			t.Fatal("Recurso externo ao sandbox.")
		}
	}
	if ifaces, e := net.Interfaces(); e != nil || len(ifaces) != 1 || ifaces[0].Flags&net.FlagLoopback == 0 || os.Geteuid() == 0 {
		t.Fatal("Identidade ou rede sem isolamento.")
	}
	status, e := os.ReadFile("/proc/self/status")
	if e != nil || !strings.Contains(string(status), "NoNewPrivs:\t1\n") || !strings.Contains(string(status), "CapEff:\t0000000000000000\n") {
		t.Fatal("Processo com privilégios.")
	}
	ctx, cancelar := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancelar()
	p, d := pedido(t)
	d.partida = func(ctx context.Context, a implantacao.Partida) error {
		comando, e := a.ComandoCompose(ctx)
		if e != nil {
			return e
		}
		i := slices.Index(comando.Args, "up")
		if i < 0 {
			t.Fatal("Comando de partida não encontrado.")
		}
		// Executa somente config: os argumentos do prefixo e o stdin vêm da
		// entrada real. Nem este processo nem seus filhos têm socket Docker.
		args := append(slices.Clone(comando.Args[1:i]), "config", "--format", "json")
		sonda := exec.CommandContext(ctx, comando.Path, args...)
		sonda.Env, sonda.Dir, sonda.Stdin = comando.Env, comando.Dir, comando.Stdin
		sonda.Stderr = io.Discard
		b, e := sonda.Output()
		if e != nil {
			t.Fatalf("Compose config não interpretou a projeção selada: %v", e)
		}
		// O renderer do Compose v5.5.1 escapa os dólares na saída de config;
		// compara a projeção após retirar somente essa camada.
		versao := exec.CommandContext(ctx, comando.Path, "compose", "version", "--short")
		versao.Env, versao.Dir = comando.Env, comando.Dir
		identidade, e := versao.Output()
		if e != nil {
			t.Fatal("Versão do Compose não observada.")
		}
		config, e := implantacao.DecodificarConfigCompose(strings.TrimPrefix(strings.TrimSpace(string(identidade)), "v"), b)
		if e != nil {
			t.Fatal(e)
		}
		var modelo struct {
			Services map[string]struct {
				Image       string
				Environment map[string]string
				DependsOn   json.RawMessage `json:"depends_on"`
			}
			Networks map[string]struct {
				Name     string
				External bool
			}
			Volumes json.RawMessage
		}
		if err := json.Unmarshal([]byte(config), &modelo); err != nil {
			t.Fatal(err)
		}
		app, existe := modelo.Services["app"]
		if !existe || len(modelo.Services) != 1 || len(app.DependsOn) != 0 || len(modelo.Volumes) != 0 || app.Image != ref {
			t.Fatal("Compose interpretou recursos além do app candidato.")
		}
		if rede := modelo.Networks["interna"]; len(modelo.Networks) != 1 || !rede.External || rede.Name != "prova-fa_interna" {
			t.Fatal("Rede não ficou externa.")
		}
		for k, v := range map[string]string{"DATABASE_URL": "sintetica$VAR", "COMMIT_SHA": alvo, "MIGRAR_NA_PARTIDA": "false", "MIGRACAO_AUTOMATICA": "false", "MIGRACAO_MANUAL_PROTEGIDA": "false", "MIGRACAO_LOTE_APROVADO": "", "ADMIN_EMAIL": "", "ADMIN_SENHA": "", "ADMIN_NOME": ""} {
			if got, ok := app.Environment[k]; !ok || got != v {
				t.Fatalf("Valor efetivo divergente: %s", k)
			}
		}
		return nil
	}
	if r := implantacao.Implantar(ctx, p, d, prepararMotor(t).abrir(t)); r.Estado != implantacao.Confirmado {
		t.Fatalf("Projeção não chegou ao Compose: %s", r.Motivo)
	}
	t.Log("Compose real aceitou o stdin protegido e preservou o $ literal, com somente o app e a rede externa. Nenhum up executado.")
}
