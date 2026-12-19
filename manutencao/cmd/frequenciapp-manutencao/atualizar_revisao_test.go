// Regressões da revisão da aplicação automática: migrador, rollback, trava e preparo.
package main

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestAplicarMigracaoTarefaSemInicioComprovadoNaoParte(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, true)
	c.ex.tarefaStartedAtVazia = true
	_, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash, permitirMigracoes: true,
	}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "estado_incerto" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	if c.ex.migracoesIniciadas != 0 {
		t.Fatalf("tarefa sem início comprovado foi iniciada: %d", c.ex.migracoesIniciadas)
	}
}

func TestAplicarMigracaoTarefaComImagemDivergenteReverteSemIniciar(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, true)
	c.ex.tarefaImageIDCriada = "sha256:" + strings.Repeat("9", 64)
	_, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash, permitirMigracoes: true,
	}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoOperacional)
	if f.dados["rollbackExecutado"] != true {
		t.Fatalf("rollback não registrado: %+v", f.dados)
	}
	if c.ex.migracoesIniciadas != 0 {
		t.Fatalf("tarefa com imagem divergente foi iniciada: %d", c.ex.migracoesIniciadas)
	}
	reg, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if err != nil || reg.Estado != estadoTransacaoRevertida {
		t.Fatalf("desfecho inesperado: %+v, %v", reg, err)
	}
}

func TestAplicarStartErroSemProcessoReverteEDepoisBloqueia(t *testing.T) {
	for _, semInicio := range []bool{true, false} {
		c := cenarioReleaseAtualizacao(t, true)
		c.ex.falharIniciarTarefa = true
		c.ex.falhaIniciarSemInicio = semInicio
		_, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
			config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash, permitirMigracoes: true,
		}, strings.NewReader(""), io.Discard)
		if semInicio {
			f := exigirFalhaTeste(t, err, codigoOperacional)
			if f.dados["rollbackExecutado"] != true {
				t.Fatalf("erro sem início não reverteu: %+v", f.dados)
			}
			reg, _, erroReg := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
			if erroReg != nil || reg.Estado != estadoTransacaoRevertida {
				t.Fatalf("desfecho sem início: %+v, %v", reg, erroReg)
			}
		} else {
			f := exigirFalhaTeste(t, err, codigoRecusa)
			if f.motivo != "estado_incerto" {
				t.Fatalf("erro incerto não bloqueou: %+v", f)
			}
			reg, _, erroReg := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
			if erroReg != nil || reg.Estado != estadoTransacaoBloqueada || reg.Fase != "migracao_iniciada" {
				t.Fatalf("desfecho incerto inesperado: %+v, %v", reg, erroReg)
			}
		}
		if c.ex.migracoesIniciadas != 0 {
			t.Fatalf("migração executou apesar da falha de start: %d", c.ex.migracoesIniciadas)
		}
	}
}

func TestConciliarRecusaTarefaAusenteDepoisDaFaseDeInicio(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, true)
	c.ex.tarefaFicaRodando = true
	ctx, cancelar := context.WithTimeout(t.Context(), 900*time.Millisecond)
	defer cancelar()
	_, err := comandoAtualizarAplicar(ctx, c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash, permitirMigracoes: true,
	}, strings.NewReader(""), io.Discard)
	exigirFalhaTeste(t, err, codigoRecusa)
	reg, _, err := lerRegistroAtualizacao(caminhoTransacaoAtualizacao(c.a.CFG))
	if err != nil {
		t.Fatal(err)
	}
	delete(c.ex.tarefas, reg.MigracaoTarefa)
	_, err = comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho, confirmar: true}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "migracao_em_andamento" {
		t.Fatalf("tarefa ausente não manteve o bloqueio: %s", f.motivo)
	}
}

func TestAplicarRecusaServicoSemHealthcheck(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	c.ex.appHealth = "sem-healthcheck"
	_, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard)
	exigirFalhaTeste(t, err, codigoOperacional)
	if _, erro := os.Stat(caminhoEstadoAtualizacao(c.a.CFG)); !os.IsNotExist(erro) {
		t.Fatalf("serviço sem healthcheck iniciou a transação: %v", erro)
	}
}

func TestRollbackRecusaImagemAnteriorDivergente(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	c.ex.falharUpServico = "app"
	c.ex.upIniciaCandidato = false
	c.ex.imagens["exemplo/frequenciapp:local"] = imagemFalsa{
		id: "sha256:" + strings.Repeat("b", 64), revisao: c.base,
	}
	_, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "estado_incerto" {
		t.Fatalf("rollback com imagem anterior divergente não bloqueou: %s", f.motivo)
	}
	reg, _, erro := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if erro != nil || reg.Estado != estadoTransacaoBloqueada {
		t.Fatalf("estado bloqueado esperado: %+v, %v", reg, erro)
	}
}

func TestAplicarRecusaWorkerDivergenteAntesDaTroca(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	c.ex.composicaoJSON = `{"name":"frequenciapp-teste","services":{"db":{"image":"postgres:17-alpine"},"app":{"image":"exemplo/frequenciapp:local","environment":{"MIGRAR_NA_PARTIDA":"false","DIRECT_URL":"postgresql://frequencia:senha@db:5432/frequencia?schema=public"}},"worker":{"image":"exemplo/frequenciapp:local","environment":{"MIGRAR_NA_PARTIDA":"false","DIRECT_URL":"postgresql://frequencia:senha@db:5432/frequencia?schema=public"}},"backup-planilhas":{"image":"exemplo/frequenciapp-backup:local"}}}`
	c.ex.workerAtivo = true
	c.ex.workerID = strings.Repeat("f", 64)
	c.ex.workerHealth = "unhealthy"
	resp, err := comandoAtualizarPlano(t.Context(), c.ex, &opcoes{config: c.a.Caminho})
	if err != nil {
		t.Fatal(err)
	}
	plano := planoDeRespostaTeste(t, resp)
	if !plano.WorkerEsperado || plano.PlanoHash == nil {
		t.Fatalf("worker saudável não era esperado no plano: %+v", plano)
	}
	_, err = comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *plano.PlanoHash,
	}, strings.NewReader(""), io.Discard)
	exigirFalhaTeste(t, err, codigoOperacional)
	if _, erro := os.Stat(caminhoEstadoAtualizacao(c.a.CFG)); !os.IsNotExist(erro) {
		t.Fatalf("worker divergente iniciou a transação: %v", erro)
	}
}

func TestAutomaticoMainSemObjetosRetemSemFetchNemBuild(t *testing.T) {
	a := criarAmbienteTeste(t)
	limparRemotoTeste(t, a)
	base, remoto := prepararRepoAtualizacao(t, a, "20261216000000_base")
	fixarRevisaoTeste(t, base)
	a.Mapa["atualizacao"].(map[string]any)["canal"] = "main"
	a.Mapa["atualizacao"].(map[string]any)["habilitada"] = true
	recarregarConfigTeste(t, a)
	outro := t.TempDir()
	trabalho := filepath.Join(outro, "fonte")
	if err := os.MkdirAll(outro, 0o755); err != nil {
		t.Fatal(err)
	}
	gitTeste(t, outro, "clone", "-b", "main", remoto, trabalho)
	gitTeste(t, trabalho, "config", "user.email", "qa@escola.exemplo")
	gitTeste(t, trabalho, "config", "user.name", "QA")
	criarCommitCandidato(t, trabalho, "app.txt", "remota\n", "20261217000000_nova")
	gitTeste(t, trabalho, "push", "origin", "main")
	ex := novoExecutorAtualizacaoFalso()
	ex.revisaoAtual = base
	ex.ledgerVivo = []ledgerEntrada{{Nome: "20261216000000_base", Checksum: hashBytes([]byte("SELECT 1;\n")), Concluida: true}}
	antesMain := gitTeste(t, a.Dir, "rev-parse", "origin/main")
	antesFetch := fotografiaFetchHead(t, a.Dir)
	antesRefs := gitSemErroTeste(t, a.Dir, "show-ref")
	resp, err := comandoAtualizarAutomatico(t.Context(), ex, &opcoes{config: a.Caminho}, io.Discard)
	if err != nil {
		t.Fatalf("automatico: %v", err)
	}
	if !resp.Ok || resp.Motivo != "migracoes_retidas" {
		t.Fatalf("retenção inesperada: %+v", resp)
	}
	if gitTeste(t, a.Dir, "rev-parse", "origin/main") != antesMain ||
		fotografiaFetchHead(t, a.Dir) != antesFetch ||
		gitSemErroTeste(t, a.Dir, "show-ref") != antesRefs {
		t.Fatal("automático fez fetch antes de reter o intervalo não comprovado")
	}
	for _, verbo := range []string{"pull", "build"} {
		if ex.contarVerbo(verbo) != 0 {
			t.Fatalf("automático executou %s antes de reter: %d", verbo, ex.contarVerbo(verbo))
		}
	}
}
