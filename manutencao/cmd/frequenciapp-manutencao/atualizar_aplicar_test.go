// Contratos da aplicação manual, automática, conciliação e recuperação da atualização.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
	"unsafe"
)

func limparRemotoTeste(t *testing.T, a *ambienteTeste) {
	t.Helper()
	a.Mapa["remoto"] = ""
	a.Mapa["arquivoRclone"] = ""
	recarregarConfigTeste(t, a)
	t.Setenv("ESTADO_DIR", "")
	t.Setenv("APP_IMAGEM_BACKUP", "")
	t.Setenv("SERVIDOR_SERVICO_APP", "")
	t.Setenv("SERVIDOR_SERVICO_BACKUP_PLANILHAS", "")
}

type cenarioAtualizacao struct {
	a          *ambienteTeste
	ex         *executorAtualizacaoFalso
	base       string
	candidato  string
	plano      planoAtualizacao
	evidencia  string
	digestApp  string
	digestBack string
}

func cenarioReleaseAtualizacao(t *testing.T, migrar bool) *cenarioAtualizacao {
	t.Helper()
	a := criarAmbienteTeste(t)
	limparRemotoTeste(t, a)
	base, _ := prepararRepoAtualizacao(t, a, "20261216000000_base")
	fixarRevisaoTeste(t, base)
	migracao := ""
	if migrar {
		migracao = "20261217000000_nova"
	}
	candidato := criarCommitCandidato(t, a.Dir, "app.txt", "nova\n", migracao)
	gitTeste(t, a.Dir, "tag", "v1.0.0", candidato)
	gitTeste(t, a.Dir, "push", "origin", "main", "--tags")
	gitTeste(t, a.Dir, "fetch", "origin")
	configurarReleaseTeste(t, a, "ultima")
	ex := novoExecutorAtualizacaoFalso()
	ex.revisaoAtual = base
	ex.ledgerVivo = []ledgerEntrada{{Nome: "20261216000000_base", Checksum: hashBytes([]byte("SELECT 1;\n")), Concluida: true}}
	digestApp := "sha256:" + strings.Repeat("1", 64)
	digestBack := "sha256:" + strings.Repeat("2", 64)
	ex.digests["exemplo/frequenciapp:1.0.0"] = digestApp
	ex.digests["exemplo/frequenciapp-backup:1.0.0"] = digestBack
	ex.pullImagens["exemplo/frequenciapp@"+digestApp] = imagemFalsa{id: "sha256:" + strings.Repeat("3", 64), revisao: candidato, repoDigests: []string{"exemplo/frequenciapp@" + digestApp}}
	ex.pullImagens["exemplo/frequenciapp-backup@"+digestBack] = imagemFalsa{id: "sha256:" + strings.Repeat("4", 64), revisao: candidato, repoDigests: []string{"exemplo/frequenciapp-backup@" + digestBack}}
	cenario := &cenarioAtualizacao{a: a, ex: ex, base: base, candidato: candidato, digestApp: digestApp, digestBack: digestBack}
	if _, err := comandoAtualizarPreparar(t.Context(), ex, &opcoes{config: a.Caminho}); err != nil {
		t.Fatalf("preparar: %v", err)
	}
	if migrar {
		ex.baseImagemID = ex.imagemIDAtual
		ex.baseLedger = ex.ledgerVivo
		ex.intervalo = []ledgerEntrada{{Nome: "20261217000000_nova", Checksum: hashBytes([]byte("SELECT 2;\n")), Concluida: true}}
		if _, err := comandoAtualizarQualificar(t.Context(), ex, &opcoes{config: a.Caminho}); err != nil {
			t.Fatalf("qualificar: %v", err)
		}
		cenario.evidencia = caminhoEvidenciaQualificacao(a.CFG, base, digestApp)
	}
	resp, err := comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	if err != nil {
		t.Fatalf("plano: %v", err)
	}
	cenario.plano = planoDeRespostaTeste(t, resp)
	if cenario.plano.PlanoHash == nil {
		t.Fatalf("plano sem hash: %+v", cenario.plano)
	}
	return cenario
}

func TestAplicarReleaseSemMigracoesExecutaBackupESobeSemPull(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	ex := c.ex
	pullsAntes := ex.contarVerbo("pull")
	resp, err := comandoAtualizarAplicar(t.Context(), ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard)
	if err != nil {
		t.Fatalf("aplicar: %v", err)
	}
	if !resp.Ok {
		t.Fatalf("resposta: %+v", resp)
	}
	if ex.contarVerbo("pull") != pullsAntes {
		t.Fatal("aplicar executou pull da imagem candidata")
	}
	if ex.revisaoAtual != c.candidato {
		t.Fatalf("revisão atual %s, esperava %s", ex.revisaoAtual, c.candidato)
	}
	if _, err := os.Stat(caminhoTransacaoAtualizacao(c.a.CFG)); !os.IsNotExist(err) {
		t.Fatalf("journal permaneceu após sucesso: %v", err)
	}
	reg, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if err != nil || reg.Estado != estadoTransacaoAplicada {
		t.Fatalf("desfecho inesperado: %+v, %v", reg, err)
	}
	entradas, err := os.ReadDir(c.a.CFG.DiretorioBackup)
	if err != nil {
		t.Fatal(err)
	}
	if len(entradas) == 0 {
		t.Fatal("backup prévio não foi criado")
	}
	if !ex.contemChamada("--pull never") || !ex.contemChamada("--no-build") {
		t.Fatal("subida não usou a imagem local sem pull nem build")
	}
	conteudoEstado, err := os.ReadFile(filepath.Join(c.a.CFG.DiretorioEstado, "estado.json"))
	if err != nil {
		t.Fatalf("estado do lançador não persistido: %v", err)
	}
	var estado map[string]any
	if json.Unmarshal(conteudoEstado, &estado) != nil || estado["imagem"] != "exemplo/frequenciapp@"+c.digestApp {
		t.Fatalf("estado do lançador divergente: %s", conteudoEstado)
	}
	ops, err := os.ReadFile(c.a.CFG.ArquivoEnvOperacao)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(ops), "APP_IMAGEM=exemplo/frequenciapp@"+c.digestApp) ||
		!strings.Contains(string(ops), "APP_IMAGEM_BACKUP=exemplo/frequenciapp-backup@"+c.digestBack) ||
		!strings.Contains(string(ops), "COMMIT_SHA="+c.candidato) {
		t.Fatalf("env-files não receberam a referência persistente: %s", ops)
	}
}

func TestAplicarRecusaPlanoDesatualizado(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	hashErrado := strings.Repeat("0", 64)
	_, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: hashErrado,
	}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "plano_desatualizado" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	if _, err := os.Stat(caminhoEstadoAtualizacao(c.a.CFG)); !os.IsNotExist(err) {
		t.Fatal("recusa de plano desatualizado não deveria criar backup ou estado")
	}
}

func TestAplicarRecusaPlanoDesatualizadoEmModoMaquinaSemConfirmar(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	_, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoUso)
	if f.motivo != "confirmacao_ausente" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	_, err = comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true,
	}, strings.NewReader(""), io.Discard)
	f = exigirFalhaTeste(t, err, codigoUso)
	if f.motivo != "uso_invalido" {
		t.Fatalf("motivo: %s", f.motivo)
	}
}

func TestAplicarMigracaoSemAutorizacaoERetida(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, true)
	c.ex.ledgerAtualizado = false
	_, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "migracoes_nao_permitidas" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	if _, err := os.Stat(caminhoEstadoAtualizacao(c.a.CFG)); !os.IsNotExist(err) {
		t.Fatal("retenção não deveria criar estado nem backup")
	}
}

func TestAplicarMigracaoQualificadaUsaTarefaAvulsaEConfereWorker(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, true)
	c.ex.composicaoJSON = `{"name":"frequenciapp-teste","services":{"db":{"image":"postgres:17-alpine"},"app":{"image":"exemplo/frequenciapp:local","environment":{"MIGRAR_NA_PARTIDA":"false","DIRECT_URL":"postgresql://frequencia:senha@db:5432/frequencia?schema=public"}},"worker":{"image":"exemplo/frequenciapp:local","environment":{"MIGRAR_NA_PARTIDA":"false","DIRECT_URL":"postgresql://frequencia:senha@db:5432/frequencia?schema=public"}},"backup-planilhas":{"image":"exemplo/frequenciapp-backup:local"}}}`
	c.ex.workerAtivo = true
	c.ex.workerID = strings.Repeat("f", 64)
	// O plano precisa observar o worker ativo.
	resp, err := comandoAtualizarPlano(t.Context(), c.ex, &opcoes{config: c.a.Caminho})
	if err != nil {
		t.Fatalf("plano com worker: %v", err)
	}
	c.plano = planoDeRespostaTeste(t, resp)
	c.ex.ledgerAposMigracao = []ledgerEntrada{
		{Nome: "20261216000000_base", Checksum: hashBytes([]byte("SELECT 1;\n")), Concluida: true},
		{Nome: "20261217000000_nova", Checksum: hashBytes([]byte("SELECT 2;\n")), Concluida: true},
	}
	resp, err = comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash, permitirMigracoes: true,
	}, strings.NewReader(""), io.Discard)
	if err != nil {
		t.Fatalf("aplicar com migração: %v", err)
	}
	if !resp.Ok {
		t.Fatalf("resposta: %+v", resp)
	}
	if c.ex.migracoesIniciadas != 1 || len(c.ex.tarefas) != 0 {
		t.Fatalf("tarefa de migração inesperada: iniciadas=%d tarefas=%d", c.ex.migracoesIniciadas, len(c.ex.tarefas))
	}
	var chamadaCreate *Comando
	for _, chamada := range c.ex.comandosCom("create") {
		if len(chamada.Args) > 0 && chamada.Args[0] == "create" && strings.Contains(strings.Join(chamada.Args, " "), "/app/docker/app/migrar.mjs") {
			copia := chamada
			chamadaCreate = &copia
			break
		}
	}
	if chamadaCreate == nil {
		t.Fatal("tarefa avulsa não foi criada")
	}
	juntos := strings.Join(chamadaCreate.Args, " ")
	if !strings.Contains(juntos, "--restart no") || !strings.Contains(juntos, "--pull never") || !strings.Contains(juntos, "--network frequenciapp-teste_interna") || !strings.Contains(juntos, "--env-file") || !strings.Contains(juntos, "/app/docker/app/migrar.mjs") {
		t.Fatalf("criação da tarefa avulsa divergente: %s", juntos)
	}
	if strings.Contains(juntos, "postgresql://") || strings.Contains(juntos, "AUTH_SECRET") {
		t.Fatalf("segredo vazou pela linha de comando: %s", juntos)
	}
	if !c.ex.contemChamada("worker") {
		t.Fatal("worker esperado não foi recriado")
	}
	if c.ex.workerRevisao != c.candidato {
		t.Fatalf("worker não ficou na candidata: %s", c.ex.workerRevisao)
	}
}

func TestAplicarFalhaAntesDaSubidaFazRollback(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	c.ex.falharUpServico = "app"
	c.ex.upIniciaCandidato = false
	_, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoOperacional)
	if f.dados["rollbackExecutado"] != true {
		t.Fatalf("rollback não registrado: %+v", f.dados)
	}
	if c.ex.revisaoAtual != c.base {
		t.Fatalf("imagem anterior não foi restaurada: %s", c.ex.revisaoAtual)
	}
	reg, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if err != nil || reg.Estado != estadoTransacaoRevertida {
		t.Fatalf("desfecho esperado revertida: %+v, %v", reg, err)
	}
	ops, err := os.ReadFile(c.a.CFG.ArquivoEnvOperacao)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(ops), "APP_IMAGEM=") {
		t.Fatalf("rollback deixou imagem nova no env-file: %s", ops)
	}
	if _, err := os.Stat(filepath.Join(c.a.CFG.DiretorioEstado, "estado.json")); !os.IsNotExist(err) {
		t.Fatalf("rollback não removeu o estado do lançador: %v", err)
	}
}

func TestAplicarFalhaComCandidatoIniciadoBloqueiaSemRollback(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	c.ex.falharUpServico = "app"
	c.ex.upIniciaCandidato = true
	_, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "estado_incerto" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	if _, err := os.Stat(caminhoTransacaoAtualizacao(c.a.CFG)); !os.IsNotExist(err) {
		t.Fatalf("journal deveria ser substituído pelo estado bloqueado: %v", err)
	}
	reg, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if err != nil || reg.Estado != estadoTransacaoBloqueada {
		t.Fatalf("estado bloqueado esperado: %+v, %v", reg, err)
	}
	// Nova tentativa fica recusada até conciliar.
	_, err = comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard)
	f = exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "estado_incerto" {
		t.Fatalf("nova tentativa não foi bloqueada: %s", f.motivo)
	}
}

func TestAutomaticoDesligadoSemEfeito(t *testing.T) {
	a := criarAmbienteTeste(t)
	limparRemotoTeste(t, a)
	ex := novoExecutorAtualizacaoFalso()
	resp, err := comandoAtualizarAutomatico(t.Context(), ex, &opcoes{config: a.Caminho}, io.Discard)
	if err != nil || !resp.Ok || resp.Motivo != "desativado" {
		t.Fatalf("resposta: %+v, %v", resp, err)
	}
	if len(ex.chamadas) != 0 {
		t.Fatalf("automatico desligado chamou comandos: %v", ex.chamadas)
	}
}

func TestAutomaticoRetemMigracaoSemAutorizacaoEsemQualificacao(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, true)
	c.a.Mapa["atualizacao"].(map[string]any)["habilitada"] = true
	recarregarConfigTeste(t, c.a)
	resp, err := comandoAtualizarAutomatico(t.Context(), c.ex, &opcoes{config: c.a.Caminho}, io.Discard)
	if err != nil || resp.Motivo != "migracoes_retidas" || resp.Codigo != 0 {
		t.Fatalf("retenção sem autorização: %+v, %v", resp, err)
	}
	c.a.Mapa["atualizacao"].(map[string]any)["permitirMigracoes"] = true
	recarregarConfigTeste(t, c.a)
	// Remove a evidência para provar retenção mesmo com a autorização ligada.
	if err := os.Remove(c.evidencia); err != nil {
		t.Fatal(err)
	}
	resp, err = comandoAtualizarAutomatico(t.Context(), c.ex, &opcoes{config: c.a.Caminho}, io.Discard)
	if err != nil || resp.Motivo != "migracoes_sem_qualificacao" || resp.Codigo != 0 {
		t.Fatalf("retenção sem qualificação: %+v, %v", resp, err)
	}
}

func TestAutomaticoAplicaSemMigracoesComPreparoInterno(t *testing.T) {
	a := criarAmbienteTeste(t)
	limparRemotoTeste(t, a)
	base, _ := prepararRepoAtualizacao(t, a, "20261216000000_base")
	fixarRevisaoTeste(t, base)
	candidato := criarCommitCandidato(t, a.Dir, "app.txt", "nova\n", "")
	gitTeste(t, a.Dir, "tag", "v1.0.0", candidato)
	gitTeste(t, a.Dir, "push", "origin", "main", "--tags")
	gitTeste(t, a.Dir, "fetch", "origin")
	configurarReleaseTeste(t, a, "ultima")
	a.Mapa["atualizacao"].(map[string]any)["habilitada"] = true
	recarregarConfigTeste(t, a)
	ex := novoExecutorAtualizacaoFalso()
	ex.revisaoAtual = base
	ex.ledgerVivo = []ledgerEntrada{{Nome: "20261216000000_base", Checksum: hashBytes([]byte("SELECT 1;\n")), Concluida: true}}
	digestApp := "sha256:" + strings.Repeat("5", 64)
	digestBack := "sha256:" + strings.Repeat("6", 64)
	ex.digests["exemplo/frequenciapp:1.0.0"] = digestApp
	ex.digests["exemplo/frequenciapp-backup:1.0.0"] = digestBack
	ex.pullImagens["exemplo/frequenciapp@"+digestApp] = imagemFalsa{id: "sha256:" + strings.Repeat("7", 64), revisao: candidato, repoDigests: []string{"exemplo/frequenciapp@" + digestApp}}
	ex.pullImagens["exemplo/frequenciapp-backup@"+digestBack] = imagemFalsa{id: "sha256:" + strings.Repeat("8", 64), revisao: candidato, repoDigests: []string{"exemplo/frequenciapp-backup@" + digestBack}}
	resp, err := comandoAtualizarAutomatico(t.Context(), ex, &opcoes{config: a.Caminho}, io.Discard)
	if err != nil {
		t.Fatalf("automatico: %v", err)
	}
	if !resp.Ok || resp.Comando != "atualizar automatico" {
		t.Fatalf("resposta: %+v", resp)
	}
	if ex.revisaoAtual != candidato {
		t.Fatalf("candidata não aplicada: %s", ex.revisaoAtual)
	}
}

func TestAutomaticoBloqueadoRetornaEstadoIncertoSemTentar(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	c.a.Mapa["atualizacao"].(map[string]any)["habilitada"] = true
	recarregarConfigTeste(t, c.a)
	reg := &registroAtualizacao{
		Esquema: 1, Estado: estadoTransacaoBloqueada, Motivo: "estado_incerto",
		Id: strings.Repeat("a", 32), PlanoHash: strings.Repeat("b", 64),
		CriadoEm: agoraUTC(), AtualizadoEm: agoraUTC(), Executor: assinaturaExecutor(),
		Canal: "release", Tag: "v1.0.0", Referencia: "v1.0.0",
		Atual:     estadoAtual{Revisao: c.base, Imagem: "exemplo/frequenciapp:local", ImagemID: "sha256:" + strings.Repeat("a", 64)},
		Candidato: *lerCandidatoPreparado(c.a.CFG),
		Backup:    backupTransacao{Conjunto: "frequenciapp-20261218T000000Z-abcdef12", ManifestoSha256: strings.Repeat("c", 64)},
	}
	if err := gravarRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG), reg, true); err != nil {
		t.Fatal(err)
	}
	antes := len(c.ex.chamadas)
	resp, err := comandoAtualizarAutomatico(t.Context(), c.ex, &opcoes{config: c.a.Caminho}, io.Discard)
	if err != nil || resp.Ok != true || resp.Motivo != "estado_incerto" {
		t.Fatalf("resposta: %+v, %v", resp, err)
	}
	if len(c.ex.chamadas) != antes {
		t.Fatal("automatico bloqueado executou comandos")
	}
}

func TestConciliarExigeQuiescenciaEReconheceExtremoAntigo(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	// Cria um journal bloqueado a partir de uma aplicação que falha após iniciar.
	c.ex.falharUpServico = "app"
	c.ex.upIniciaCandidato = true
	_, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard)
	exigirFalhaTeste(t, err, codigoRecusa)
	// Candidato iniciado, mas sem saúde comprovada: conciliar recusa.
	c.ex.appHealth = "unhealthy"
	_, err = comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho, confirmar: true}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "estado_incerto" {
		t.Fatalf("motivo esperado estado_incerto: %s", f.motivo)
	}
	// Volta o extremo antigo íntegro, mas a configuração persistente ainda é a da candidata.
	c.ex.appHealth = "healthy"
	c.ex.revisaoAtual = c.base
	c.ex.imagemIDAtual = "sha256:" + strings.Repeat("a", 64)
	c.ex.imagemRefAtual = "exemplo/frequenciapp:local"
	c.ex.appParado = false
	reg, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if err != nil {
		t.Fatal(err)
	}
	c.ex.ledgerVivo = append([]ledgerEntrada(nil), reg.LedgerAnterior...)
	_, err = comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho, confirmar: true}, strings.NewReader(""), io.Discard)
	f = exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "estado_incerto" {
		t.Fatalf("env-files da candidata não podem liberar o extremo antigo: %s", f.motivo)
	}
	if err := c.a.CFG.restaurarReferenciaImagemPersistente(reg); err != nil {
		t.Fatal(err)
	}
	if err := c.a.CFG.restaurarEstadoLauncher(reg.EstadoLauncherAnterior, reg.EstadoLauncherExistia); err != nil {
		t.Fatal(err)
	}
	// Sem prova de término da subida despachada, o extremo antigo ainda permanece bloqueado.
	_, err = comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho, confirmar: true}, strings.NewReader(""), io.Discard)
	f = exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "estado_incerto" {
		t.Fatalf("fase em voo liberou extremo antigo: %s", f.motivo)
	}
	reg, _, err = lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if err != nil {
		t.Fatal(err)
	}
	reg.Fase = faseSubidaEncerrada
	if err := gravarRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG), reg, true); err != nil {
		t.Fatal(err)
	}
	resp, err := comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho, confirmar: true}, strings.NewReader(""), io.Discard)
	if err != nil {
		t.Fatalf("conciliar: %v", err)
	}
	if !resp.Ok || resp.Dados["classificacao"] != "abortada_sem_efeito" {
		t.Fatalf("resposta: %+v", resp)
	}
	final, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if err != nil || final.Estado != estadoTransacaoConciliada {
		t.Fatalf("estado final: %+v, %v", final, err)
	}
}

func TestRecuperacaoExigeTransacaoEEscritoresDrenados(t *testing.T) {
	a := criarAmbienteTeste(t)
	limparRemotoTeste(t, a)
	ex := novoExecutorAtualizacaoFalso()
	_, err := comandoBackup(t.Context(), ex, &opcoes{
		config: a.Caminho, recuperar: true, transacao: strings.Repeat("a", 32), confirmar: true,
	}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "transacao_divergente" {
		t.Fatalf("motivo: %s", f.motivo)
	}
}

func TestAplicarMainLocalSemPullEEPlanoInvalidadoPorRebuild(t *testing.T) {
	a := criarAmbienteTeste(t)
	limparRemotoTeste(t, a)
	base, _ := prepararRepoAtualizacao(t, a, "20261216000000_base")
	fixarRevisaoTeste(t, base)
	candidato := criarCommitCandidato(t, a.Dir, "app.txt", "nova\n", "")
	gitTeste(t, a.Dir, "push", "origin", "main")
	a.Mapa["atualizacao"].(map[string]any)["canal"] = "main"
	recarregarConfigTeste(t, a)
	ex := novoExecutorAtualizacaoFalso()
	ex.revisaoAtual = base
	ex.ledgerVivo = []ledgerEntrada{{Nome: "20261216000000_base", Checksum: hashBytes([]byte("SELECT 1;\n")), Concluida: true}}
	appID := "sha256:" + strings.Repeat("9", 64)
	backupID := "sha256:" + strings.Repeat("0", 64)
	ex.revisaoBuild = candidato
	ex.buildIDs["exemplo/frequenciapp:main-"+candidato[:12]] = appID
	ex.buildIDs["exemplo/frequenciapp-backup:main-"+candidato[:12]] = backupID
	if _, err := comandoAtualizarPreparar(t.Context(), ex, &opcoes{config: a.Caminho}); err != nil {
		t.Fatalf("preparar main: %v", err)
	}
	resp, err := comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	if err != nil {
		t.Fatalf("plano main: %v", err)
	}
	plano := planoDeRespostaTeste(t, resp)
	if plano.PlanoHash == nil {
		t.Fatal("plano main sem hash")
	}
	hashAntigo := *plano.PlanoHash
	resp, err = comandoAtualizarAplicar(t.Context(), ex, &opcoes{
		config: a.Caminho, confirmar: true, planoHash: hashAntigo,
	}, strings.NewReader(""), io.Discard)
	if err != nil {
		t.Fatalf("aplicar main: %v", err)
	}
	if !resp.Ok || ex.contarVerbo("pull") != 0 {
		t.Fatalf("main local não pode executar pull: %+v, pulls=%d", resp, ex.contarVerbo("pull"))
	}
	if ex.imagemIDAtual != appID || ex.revisaoAtual != candidato {
		t.Fatalf("imagem local aplicada divergente: id=%s rev=%s", ex.imagemIDAtual, ex.revisaoAtual)
	}
	// Rebuild com image ID novo muda a identidade preparada e invalida o plano antigo.
	novoAppID := "sha256:" + strings.Repeat("e", 64)
	ex.buildIDs["exemplo/frequenciapp:main-"+candidato[:12]] = novoAppID
	// O preparo anterior deixou a instalação na revisão candidata; volta ao estado base
	// para conseguir observar novo preparo da mesma revisão.
	ex.revisaoAtual = base
	ex.imagemIDAtual = "sha256:" + strings.Repeat("a", 64)
	ex.imagemRefAtual = "exemplo/frequenciapp:local"
	if err := os.Remove(caminhoEstadoAtualizacao(a.CFG)); err != nil {
		t.Fatal(err)
	}
	if _, err := comandoAtualizarPreparar(t.Context(), ex, &opcoes{config: a.Caminho}); err != nil {
		t.Fatalf("repreparar main: %v", err)
	}
	novoPreparado := lerCandidatoPreparado(a.CFG)
	if novoPreparado == nil || novoPreparado.Imagem.Identidade != novoAppID {
		t.Fatalf("rebuild não mudou a identidade preparada: %+v", novoPreparado)
	}
	_, err = comandoAtualizarAplicar(t.Context(), ex, &opcoes{
		config: a.Caminho, confirmar: true, planoHash: hashAntigo,
	}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "plano_desatualizado" {
		t.Fatalf("plano antigo após rebuild deveria recusar: %s", f.motivo)
	}
}

func TestAplicarRecusaDestinoMigracaoDivergenteAntesDoJournal(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	c.ex.composicaoJSON = `{"name":"frequenciapp-teste","services":{"db":{"image":"postgres:17-alpine"},"app":{"image":"exemplo/frequenciapp:local","environment":{"MIGRAR_NA_PARTIDA":"false","DIRECT_URL":"postgresql://frequencia:senha@outro-banco:5432/frequencia?schema=public"}},"backup-planilhas":{"image":"exemplo/frequenciapp-backup:local"}}}`
	// Replaneja com o Compose divergente para o plano ainda enxergar o destino errado.
	_, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "destino_migracao_divergente" && f.motivo != "plano_desatualizado" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	if _, err := os.Stat(caminhoEstadoAtualizacao(c.a.CFG)); !os.IsNotExist(err) {
		t.Fatal("destino divergente não deveria criar backup ou journal")
	}
}

func TestMigracaoInterrompidaMantemBloqueioAteTerminoComprovado(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, true)
	c.ex.tarefaFicaRodando = true
	ctx, cancelar := context.WithTimeout(t.Context(), 900*time.Millisecond)
	defer cancelar()
	_, err := comandoAtualizarAplicar(ctx, c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash, permitirMigracoes: true,
	}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "estado_incerto" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	if _, err := os.Stat(caminhoTransacaoAtualizacao(c.a.CFG)); err != nil {
		t.Fatalf("journal órfão deveria permanecer: %v", err)
	}
	if c.ex.migracoesIniciadas != 1 {
		t.Fatalf("tarefa não iniciou: %d", c.ex.migracoesIniciadas)
	}
	// Cron seguinte encontra o journal e não cria segunda tarefa.
	c.a.Mapa["atualizacao"].(map[string]any)["habilitada"] = true
	c.a.Mapa["atualizacao"].(map[string]any)["permitirMigracoes"] = true
	recarregarConfigTeste(t, c.a)
	resp, err := comandoAtualizarAutomatico(t.Context(), c.ex, &opcoes{config: c.a.Caminho}, io.Discard)
	if err != nil || resp.Motivo != "estado_incerto" {
		t.Fatalf("cron seguinte deveria apenas observar o bloqueio: %+v, %v", resp, err)
	}
	if c.ex.migracoesIniciadas != 1 {
		t.Fatal("cron repetiu a tarefa de migração")
	}
	// Conciliação e recuperação ficam bloqueadas enquanto a tarefa roda.
	_, err = comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho, confirmar: true}, strings.NewReader(""), io.Discard)
	f = exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "migracao_em_andamento" {
		t.Fatalf("conciliação deveria recusar tarefa em andamento: %s", f.motivo)
	}
	reg, _, _ := lerRegistroAtualizacao(caminhoTransacaoAtualizacao(c.a.CFG))
	_, err = comandoBackup(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, recuperar: true, transacao: reg.Id, confirmar: true,
	}, strings.NewReader(""), io.Discard)
	f = exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "migracao_em_andamento" {
		t.Fatalf("recuperação deveria recusar tarefa em andamento: %s", f.motivo)
	}
	// Após o término comprovado da tarefa, o extremo antigo íntegro pode ser conciliado.
	tarefa := c.ex.tarefas[reg.MigracaoTarefa]
	if tarefa == nil {
		t.Fatal("tarefa da transação não encontrada no dublê")
	}
	tarefa.status = "exited"
	tarefa.exitCode = "0"
	c.ex.appParado = false
	c.ex.revisaoAtual = c.base
	c.ex.imagemIDAtual = "sha256:" + strings.Repeat("a", 64)
	c.ex.ledgerVivo = append([]ledgerEntrada(nil), reg.LedgerAnterior...)
	resp, err = comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho, confirmar: true}, strings.NewReader(""), io.Discard)
	if err != nil {
		t.Fatalf("conciliação após término: %v", err)
	}
	if resp.Dados["classificacao"] != "abortada_sem_efeito" {
		t.Fatalf("classificação inesperada: %+v", resp.Dados)
	}
}

func TestRecuperacaoSobBloqueioRegistraEventosEReconheceDesfecho(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	c.ex.falharUpServico = "app"
	c.ex.upIniciaCandidato = true
	_, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard)
	exigirFalhaTeste(t, err, codigoRecusa)
	reg, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if err != nil {
		t.Fatal(err)
	}
	// Normal recusado sob bloqueio.
	_, err = comandoBackup(t.Context(), c.ex, &opcoes{config: c.a.Caminho}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "estado_incerto" {
		t.Fatalf("backup normal deveria recusar sob bloqueio: %s", f.motivo)
	}
	// Com app ainda em execução, recuperação recusa escritores ativos.
	_, err = comandoBackup(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, recuperar: true, transacao: reg.Id, confirmar: true,
	}, strings.NewReader(""), io.Discard)
	f = exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "escritores_ativos" {
		t.Fatalf("recuperação deveria recusar escritores ativos: %s", f.motivo)
	}
	// Escritores parados: backup de recuperação cria conjunto e anexa evento ao bloqueio.
	c.ex.appParado = true
	resp, err := comandoBackup(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, recuperar: true, transacao: reg.Id, confirmar: true,
	}, strings.NewReader(""), io.Discard)
	if err != nil || !resp.Ok {
		t.Fatalf("backup de recuperação: %+v, %v", resp, err)
	}
	atualizado, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if err != nil || len(atualizado.Eventos) != 1 || atualizado.Eventos[0].Tipo != "recuperacao_backup" {
		t.Fatalf("evento de backup não registrado: %+v, %v", atualizado, err)
	}
	if atualizado.Eventos[0].ManifestoSha256 == "" || atualizado.Eventos[0].MembroSha256 == "" {
		t.Fatalf("evento de backup sem hashes verificáveis: %+v", atualizado.Eventos[0])
	}
	scratch, errScratch := nomeScratch("frequencia")
	if errScratch != nil || !bancoScratchValido(scratch) {
		t.Fatalf("nome scratch inválido: %q, %v", scratch, errScratch)
	}
	eventoRestauracao := eventoRecuperacao{
		Tipo: "recuperacao_restauracao", Conjunto: atualizado.Eventos[0].Conjunto, Origem: "local",
		ManifestoSha256: atualizado.Eventos[0].ManifestoSha256, MembroSha256: atualizado.Eventos[0].MembroSha256,
		BancoRestaurado: scratch, OidRestaurado: 100,
	}
	if err := registrarEventoRecuperacao(c.a.CFG, reg.Id, eventoRestauracao); err != nil {
		t.Fatal(err)
	}
	if reaberto, _, _ := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG)); reaberto == nil || len(reaberto.Eventos) != 2 {
		t.Fatalf("evento de restauração não foi reaberto: %+v", reaberto)
	}
	c.ex.appParado = false
	c.ex.revisaoAtual = c.base
	c.ex.imagemIDAtual = "sha256:" + strings.Repeat("a", 64)
	c.ex.imagemRefAtual = "exemplo/frequenciapp:local"
	c.ex.ledgerVivo = append([]ledgerEntrada(nil), reg.LedgerAnterior...)
	// Sem a promoção observada no banco vivo, o bloqueio permanece e não vira abortada.
	c.ex.bancoVivoOID = "101"
	_, err = comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho, confirmar: true}, strings.NewReader(""), io.Discard)
	f = exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "estado_incerto" {
		t.Fatalf("restauração apenas em scratch não pode liberar: %s", f.motivo)
	}
	if err := c.a.CFG.restaurarReferenciaImagemPersistente(reg); err != nil {
		t.Fatal(err)
	}
	if err := c.a.CFG.restaurarEstadoLauncher(reg.EstadoLauncherAnterior, reg.EstadoLauncherExistia); err != nil {
		t.Fatal(err)
	}
	c.ex.bancoVivoOID = "100"
	resp, err = comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho, confirmar: true}, strings.NewReader(""), io.Discard)
	if err != nil {
		t.Fatalf("conciliar recuperado: %v", err)
	}
	if resp.Dados["classificacao"] != "recuperada" {
		t.Fatalf("classificação esperada recuperada: %+v", resp.Dados)
	}
	final, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if err != nil || final.Estado != estadoTransacaoConciliada || final.Decisao != "recuperada" {
		t.Fatalf("desfecho recuperado inesperado: %+v, %v", final, err)
	}
}

func abrirTerminalTeste(t *testing.T) (*os.File, *os.File) {
	t.Helper()
	master, err := os.OpenFile("/dev/ptmx", os.O_RDWR, 0)
	if err != nil {
		t.Skipf("pseudo-terminal indisponível: %v", err)
	}
	var desbloquear int32
	if _, _, errno := syscall.Syscall(syscall.SYS_IOCTL, master.Fd(), 0x40045431, uintptr(unsafe.Pointer(&desbloquear))); errno != 0 {
		_ = master.Close()
		t.Skipf("não foi possível desbloquear o pseudo-terminal: %v", errno)
	}
	var numero uint32
	if _, _, errno := syscall.Syscall(syscall.SYS_IOCTL, master.Fd(), 0x80045430, uintptr(unsafe.Pointer(&numero))); errno != 0 {
		_ = master.Close()
		t.Skipf("não foi possível identificar o pseudo-terminal: %v", errno)
	}
	slave, err := os.OpenFile(fmt.Sprintf("/dev/pts/%d", numero), os.O_RDWR|syscall.O_NOCTTY, 0)
	if err != nil {
		_ = master.Close()
		t.Skipf("não foi possível abrir o pseudo-terminal: %v", err)
	}
	t.Cleanup(func() {
		_ = slave.Close()
		_ = master.Close()
	})
	return master, slave
}

func TestAplicarEmTerminalPedeConfirmacao(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	master, slave := abrirTerminalTeste(t)
	if _, err := master.Write([]byte("NAO\n")); err != nil {
		t.Fatal(err)
	}
	var erros bytes.Buffer
	_, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{config: c.a.Caminho}, slave, &erros)
	f := exigirFalhaTeste(t, err, codigoUso)
	if f.motivo != "confirmacao_ausente" || !strings.Contains(erros.String(), "Digite SIM") {
		t.Fatalf("recusa em terminal inesperada: %v, %s", f.motivo, erros.String())
	}
	_ = slave.Close()
	_ = master.Close()
	master2, slave2 := abrirTerminalTeste(t)
	if _, err := master2.Write([]byte("SIM\n")); err != nil {
		t.Fatal(err)
	}
	erros.Reset()
	resp, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{config: c.a.Caminho}, slave2, &erros)
	if err != nil {
		t.Fatalf("aplicar em terminal com SIM: %v\n%s", err, erros.String())
	}
	if !resp.Ok || !strings.Contains(erros.String(), "Digite SIM") {
		t.Fatalf("prompt ou resposta inesperados: %+v, %s", resp, erros.String())
	}
}

func TestAplicarSemMigracoesRecriaWorkerEsperado(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	c.ex.composicaoJSON = `{"name":"frequenciapp-teste","services":{"db":{"image":"postgres:17-alpine"},"app":{"image":"exemplo/frequenciapp:local","environment":{"MIGRAR_NA_PARTIDA":"false","DIRECT_URL":"postgresql://frequencia:senha@db:5432/frequencia?schema=public"}},"worker":{"image":"exemplo/frequenciapp:local","environment":{"MIGRAR_NA_PARTIDA":"false","DIRECT_URL":"postgresql://frequencia:senha@db:5432/frequencia?schema=public"}},"backup-planilhas":{"image":"exemplo/frequenciapp-backup:local"}}}`
	c.ex.workerAtivo = true
	c.ex.workerID = strings.Repeat("f", 64)
	resp, err := comandoAtualizarPlano(t.Context(), c.ex, &opcoes{config: c.a.Caminho})
	if err != nil {
		t.Fatal(err)
	}
	c.plano = planoDeRespostaTeste(t, resp)
	if !c.plano.WorkerEsperado {
		t.Fatal("worker ativo não foi observado")
	}
	if _, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard); err != nil {
		t.Fatalf("aplicar com worker: %v", err)
	}
	if c.ex.workerRevisao != c.candidato || c.ex.workerParado {
		t.Fatalf("worker não foi recriado na candidata: rev=%s parado=%v", c.ex.workerRevisao, c.ex.workerParado)
	}
}

func TestAutomaticoSemMudancaERetencaoPorManutencaoDesatualizada(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	c.a.Mapa["atualizacao"].(map[string]any)["habilitada"] = true
	recarregarConfigTeste(t, c.a)
	if _, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard); err != nil {
		t.Fatalf("aplicar inicial: %v", err)
	}
	resp, err := comandoAtualizarAutomatico(t.Context(), c.ex, &opcoes{config: c.a.Caminho}, io.Discard)
	if err != nil || resp.Motivo != "sem_mudanca" {
		t.Fatalf("sem mudança: %+v, %v", resp, err)
	}
	// Outra instalação, com revisão do binário que não confere com a candidata,
	// retém por manutenção desatualizada e registra a pendência para situação.
	outra := cenarioReleaseAtualizacao(t, false)
	fixarRevisaoTeste(t, strings.Repeat("d", 40))
	outra.a.Mapa["atualizacao"].(map[string]any)["habilitada"] = true
	recarregarConfigTeste(t, outra.a)
	resp, err = comandoAtualizarAutomatico(t.Context(), outra.ex, &opcoes{config: outra.a.Caminho}, io.Discard)
	if err != nil || resp.Motivo != "manutencao_desatualizada" {
		t.Fatalf("retenção por manutenção: %+v, %v", resp, err)
	}
	if retencao := lerRetencaoAtualizacao(outra.a.CFG); retencao == nil || retencao.Motivo != "manutencao_desatualizada" {
		t.Fatalf("pendência não registrada: %+v", retencao)
	}
	sit, err := comandoSituacao(&opcoes{config: outra.a.Caminho, json: true})
	if err != nil || sit.Dados["atualizacaoRetida"] == nil {
		t.Fatalf("situação não mostrou a retenção: %+v, %v", sit.Dados, err)
	}
}

func TestConciliarReconheceCandidatoSaudavelComoAplicado(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	c.ex.falharUpServico = "app"
	c.ex.upIniciaCandidato = true
	_, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard)
	exigirFalhaTeste(t, err, codigoRecusa)
	resp, err := comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho, confirmar: true}, strings.NewReader(""), io.Discard)
	if err != nil {
		t.Fatalf("conciliar candidato saudável: %v", err)
	}
	if resp.Dados["classificacao"] != "aplicada_confirmada" {
		t.Fatalf("classificação: %+v", resp.Dados)
	}
}

func TestRestaurarRecuperacaoExigeEscritoresDrenados(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	c.ex.falharUpServico = "app"
	c.ex.upIniciaCandidato = true
	_, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard)
	exigirFalhaTeste(t, err, codigoRecusa)
	reg, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if err != nil {
		t.Fatal(err)
	}
	identidade := filepath.Join(t.TempDir(), "identidade.txt")
	escreverTeste(t, identidade, "AGE-SECRET-KEY-TESTE\n", 0o600)
	_, err = comandoRestaurar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, json: true, confirmar: true, recuperar: true, transacao: reg.Id,
		conjunto: reg.Backup.Conjunto, origem: "local", identidade: identidade,
	}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "escritores_ativos" {
		t.Fatalf("motivo: %s", f.motivo)
	}
}

func TestVersaoListaSubcomandosDeAtualizacao(t *testing.T) {
	resp := comandoVersao()
	subcomandos, ok := resp.Dados["subcomandos"].([]string)
	if !ok {
		t.Fatalf("versao não lista subcomandos: %+v", resp.Dados)
	}
	esperado := map[string]bool{
		"atualizar plano": false, "atualizar preparar": false, "atualizar qualificar": false,
		"atualizar aplicar": false, "atualizar automatico": false, "atualizar conciliar": false,
	}
	for _, subcomando := range subcomandos {
		if _, existe := esperado[subcomando]; existe {
			esperado[subcomando] = true
		}
	}
	for nome, encontrado := range esperado {
		if !encontrado {
			t.Fatalf("versao omitiu %s: %v", nome, subcomandos)
		}
	}
}
