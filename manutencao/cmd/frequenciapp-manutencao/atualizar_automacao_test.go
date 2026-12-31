// Contratos dos modos de automação, busca única, espera e invalidação de evidência.
package main

import (
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func prepararCenarioAutomacao(t *testing.T, modo string, migrar bool) (*ambienteTeste, *executorAtualizacaoFalso, string, string, string) {
	t.Helper()
	a := criarAmbienteTeste(t)
	limparRemotoTeste(t, a)
	base, remoto := prepararRepoAtualizacao(t, a, "20261216000000_base")
	fixarRevisaoTeste(t, base)
	trabalho := filepath.Join(t.TempDir(), "trabalho")
	if err := os.MkdirAll(filepath.Dir(trabalho), 0o755); err != nil {
		t.Fatal(err)
	}
	gitTeste(t, filepath.Dir(trabalho), "clone", "-b", "main", remoto, trabalho)
	gitTeste(t, trabalho, "config", "user.email", "qa@escola.exemplo")
	gitTeste(t, trabalho, "config", "user.name", "QA")
	escreverArquivoRepo(t, trabalho, "app.txt", "nova\n")
	baseLedger := []ledgerEntrada{{Nome: "20261216000000_base", Checksum: hashBytes([]byte("SELECT 1;\n")), Concluida: true}}
	var intervalo []ledgerEntrada
	if migrar {
		escreverArquivoRepo(t, trabalho, "prisma/migrations/20261217000000_nova/migration.sql", "SELECT 2;\n")
		intervalo = []ledgerEntrada{{Nome: "20261217000000_nova", Checksum: hashBytes([]byte("SELECT 2;\n")), Concluida: true}}
	}
	gitTeste(t, trabalho, "add", ".")
	gitTeste(t, trabalho, "commit", "-m", "candidata")
	candidato := gitTeste(t, trabalho, "rev-parse", "HEAD")
	gitTeste(t, trabalho, "push", "origin", "main")
	a.Mapa["atualizacao"].(map[string]any)["canal"] = "main"
	a.Mapa["atualizacao"].(map[string]any)["habilitada"] = true
	a.Mapa["atualizacao"].(map[string]any)["automacao"] = modo
	recarregarConfigTeste(t, a)
	ex := novoExecutorAtualizacaoFalso()
	ex.revisaoAtual = base
	ex.revisaoBuild = candidato
	ex.ledgerVivo = append([]ledgerEntrada(nil), baseLedger...)
	if migrar {
		ex.baseLedger = append([]ledgerEntrada(nil), baseLedger...)
		ex.baseImagemID = ex.imagemIDAtual
		ex.intervalo = append([]ledgerEntrada(nil), intervalo...)
		ex.ledgerAposMigracao = append(append([]ledgerEntrada(nil), baseLedger...), intervalo...)
	}
	return a, ex, base, remoto, candidato
}

func TestAutomaticoManualNaoBuscaPontaRemota(t *testing.T) {
	a, ex, base, _, _ := prepararCenarioAutomacao(t, "manual", false)
	antesMain := gitTeste(t, a.Dir, "rev-parse", "origin/main")
	antesRefs := gitSemErroTeste(t, a.Dir, "show-ref")
	antesFetch := fotografiaFetchHead(t, a.Dir)
	resp, err := comandoAtualizarAutomatico(t.Context(), ex, &opcoes{config: a.Caminho}, io.Discard)
	if err != nil {
		t.Fatalf("automatico manual: %v", err)
	}
	if !resp.Ok || resp.Motivo != "migracoes_retidas" {
		t.Fatalf("retenção inesperada: %+v", resp)
	}
	if ex.revisaoAtual != base || ex.contarVerbo("build") != 0 || ex.contarVerbo("pull") != 0 {
		t.Fatalf("manual não deveria preparar/applicar: rev=%s build=%d pull=%d", ex.revisaoAtual, ex.contarVerbo("build"), ex.contarVerbo("pull"))
	}
	if gitTeste(t, a.Dir, "rev-parse", "origin/main") != antesMain ||
		gitSemErroTeste(t, a.Dir, "show-ref") != antesRefs ||
		fotografiaFetchHead(t, a.Dir) != antesFetch {
		t.Fatal("manual alterou referências Git")
	}
}

func TestAutomaticoPreparoBuscaPreparaEAplicaSemMigracao(t *testing.T) {
	a, ex, _, _, candidato := prepararCenarioAutomacao(t, "preparo", false)
	resp, err := comandoAtualizarAutomatico(t.Context(), ex, &opcoes{config: a.Caminho}, io.Discard)
	if err != nil {
		t.Fatalf("automatico preparo: %v", err)
	}
	if !resp.Ok || resp.Comando != "atualizar automatico" {
		t.Fatalf("resposta inesperada: %+v", resp)
	}
	if ex.revisaoAtual != candidato {
		t.Fatalf("revisão aplicada %s, esperava %s", ex.revisaoAtual, candidato)
	}
	if gitTeste(t, a.Dir, "rev-parse", "origin/main") != candidato {
		t.Fatal("fetch único não atualizou a referência remota")
	}
	if retencao := lerRetencaoAtualizacao(a.CFG); retencao != nil {
		t.Fatalf("retenção deveria ser limpa no sucesso: %+v", retencao)
	}
}

func TestAutomaticoPreparoComMigracaoPreparaERetemSemQualificar(t *testing.T) {
	a, ex, base, _, _ := prepararCenarioAutomacao(t, "preparo", true)
	resp, err := comandoAtualizarAutomatico(t.Context(), ex, &opcoes{config: a.Caminho}, io.Discard)
	if err != nil {
		t.Fatalf("automatico preparo com migração: %v", err)
	}
	if !resp.Ok || resp.Motivo != "migracoes_retidas" {
		t.Fatalf("retenção esperada migracoes_retidas: %+v", resp)
	}
	if lerCandidatoPreparado(a.CFG) == nil {
		t.Fatal("modo preparo deveria preparar a candidata mesmo com migração nova")
	}
	if ex.revisaoAtual != base || ex.execucoesCandidata != 0 {
		t.Fatalf("não deveria aplicar nem qualificar: rev=%s execuções=%d", ex.revisaoAtual, ex.execucoesCandidata)
	}
	a.Mapa["atualizacao"].(map[string]any)["permitirMigracoes"] = true
	recarregarConfigTeste(t, a)
	resp, err = comandoAtualizarAutomatico(t.Context(), ex, &opcoes{config: a.Caminho}, io.Discard)
	if err != nil {
		t.Fatalf("automatico preparo sem evidência: %v", err)
	}
	if !resp.Ok || resp.Motivo != "migracoes_sem_qualificacao" {
		t.Fatalf("retenção esperada migracoes_sem_qualificacao: %+v", resp)
	}
	if ex.revisaoAtual != base || ex.execucoesCandidata != 0 {
		t.Fatalf("modo preparo não pode qualificar nem aplicar: rev=%s execuções=%d", ex.revisaoAtual, ex.execucoesCandidata)
	}
}

func TestAutomaticoCompletaQualificaEsperaEAplicaNaInvocacaoSeguinte(t *testing.T) {
	a, ex, base, _, candidato := prepararCenarioAutomacao(t, "completa", true)
	a.Mapa["atualizacao"].(map[string]any)["permitirMigracoes"] = true
	recarregarConfigTeste(t, a)
	resp, err := comandoAtualizarAutomatico(t.Context(), ex, &opcoes{config: a.Caminho}, io.Discard)
	if err != nil {
		t.Fatalf("primeira invocação completa: %v", err)
	}
	if !resp.Ok || resp.Motivo != "aguardando_aplicacao" {
		t.Fatalf("espera esperada aguardando_aplicacao: %+v", resp)
	}
	if ex.revisaoAtual != base || ex.migracoesIniciadas != 0 {
		t.Fatalf("primeira invocação não pode aplicar: rev=%s migrações=%d", ex.revisaoAtual, ex.migracoesIniciadas)
	}
	preparado := lerCandidatoPreparado(a.CFG)
	if preparado == nil || preparado.Revisao != candidato {
		t.Fatalf("candidata preparada ausente: %+v", preparado)
	}
	retencao := lerRetencaoAtualizacao(a.CFG)
	if retencao == nil || retencao.Motivo != "aguardando_aplicacao" || retencao.Automacao != "completa" ||
		retencao.PlanoHash == "" || retencao.ConfiguracaoSha256 == "" || retencao.EvidenciaSha256 == "" ||
		retencao.ImagemIdentidade != preparado.Imagem.Identidade || retencao.Revisao != candidato {
		t.Fatalf("vínculo de espera incompleto: %+v", retencao)
	}
	evidenciaCaminho := caminhoEvidenciaQualificacao(a.CFG, base, preparado.Imagem.Identidade)
	info, err := os.Stat(evidenciaCaminho)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("evidência ausente ou insegura: %v, modo %v", err, info)
	}
	evidenciaDados, err := os.ReadFile(evidenciaCaminho)
	if err != nil {
		t.Fatal(err)
	}
	var evidencia evidenciaQualificacao
	if err := json.Unmarshal(evidenciaDados, &evidencia); err != nil || evidencia.Estado != "aprovada" || evidencia.ConfiguracaoSha256 == "" {
		t.Fatalf("evidência inesperada: %+v, %v", evidencia, err)
	}
	execucoesAntes := ex.execucoesCandidata
	resp, err = comandoAtualizarAutomatico(t.Context(), ex, &opcoes{config: a.Caminho}, io.Discard)
	if err != nil {
		t.Fatalf("segunda invocação completa: %v", err)
	}
	if !resp.Ok || ex.revisaoAtual != candidato {
		t.Fatalf("segunda invocação deveria aplicar: resp=%+v rev=%s", resp, ex.revisaoAtual)
	}
	if ex.execucoesCandidata != execucoesAntes {
		t.Fatal("segunda invocação não deveria qualificar novamente")
	}
	if retencao := lerRetencaoAtualizacao(a.CFG); retencao != nil {
		t.Fatalf("retenção deveria ser limpa após aplicar: %+v", retencao)
	}
}

func TestAutomaticoCompletaInvalidaEvidenciaQuandoConfiguracaoMuda(t *testing.T) {
	a, ex, base, _, candidato := prepararCenarioAutomacao(t, "completa", true)
	a.Mapa["atualizacao"].(map[string]any)["permitirMigracoes"] = true
	recarregarConfigTeste(t, a)
	if _, err := comandoAtualizarAutomatico(t.Context(), ex, &opcoes{config: a.Caminho}, io.Discard); err != nil {
		t.Fatalf("primeira invocação: %v", err)
	}
	preparado := lerCandidatoPreparado(a.CFG)
	if preparado == nil {
		t.Fatal("candidata não preparada")
	}
	evidenciaCaminho := caminhoEvidenciaQualificacao(a.CFG, base, preparado.Imagem.Identidade)
	antesDados, err := os.ReadFile(evidenciaCaminho)
	if err != nil {
		t.Fatal(err)
	}
	novoBackup := filepath.Join(t.TempDir(), "backup-novo")
	if err := os.MkdirAll(novoBackup, 0o700); err != nil {
		t.Fatal(err)
	}
	a.Mapa["diretorioBackup"] = novoBackup
	recarregarConfigTeste(t, a)
	ex.execucoesCandidata = 0
	ex.ledgerQualificacao = nil
	resp, err := comandoAtualizarAutomatico(t.Context(), ex, &opcoes{config: a.Caminho}, io.Discard)
	if err != nil {
		t.Fatalf("invocação após mudança de configuração: %v", err)
	}
	if !resp.Ok || resp.Motivo != "aguardando_aplicacao" {
		t.Fatalf("mudança de configuração deveria refazer o ciclo: %+v", resp)
	}
	if ex.revisaoAtual != base {
		t.Fatalf("não deveria aplicar evidência antiga: rev=%s", ex.revisaoAtual)
	}
	depoisDados, err := os.ReadFile(evidenciaCaminho)
	if err != nil {
		t.Fatal(err)
	}
	if string(antesDados) == string(depoisDados) {
		t.Fatal("evidência antiga foi reutilizada apesar da mudança de configuração")
	}
	var evidencia evidenciaQualificacao
	if err := json.Unmarshal(depoisDados, &evidencia); err != nil || evidencia.RevisaoCandidata != candidato {
		t.Fatalf("evidência reemitida inesperada: %+v, %v", evidencia, err)
	}
	ret := lerRetencaoAtualizacao(a.CFG)
	if ret == nil || ret.Motivo != "aguardando_aplicacao" || ret.ConfiguracaoSha256 != hashConfiguracaoAtualizacao(a.CFG) {
		t.Fatalf("retenção não atualizada: %+v", ret)
	}
}

func TestAutomaticoCompletaSemPermissaoNaoQualificaNemAplica(t *testing.T) {
	a, ex, base, _, _ := prepararCenarioAutomacao(t, "completa", true)
	resp, err := comandoAtualizarAutomatico(t.Context(), ex, &opcoes{config: a.Caminho}, io.Discard)
	if err != nil {
		t.Fatalf("completa sem permissão: %v", err)
	}
	if !resp.Ok || resp.Motivo != "migracoes_retidas" {
		t.Fatalf("retenção esperada migracoes_retidas: %+v", resp)
	}
	if ex.revisaoAtual != base || ex.execucoesCandidata != 0 || ex.migracoesIniciadas != 0 {
		t.Fatalf("não poderia qualificar nem aplicar: rev=%s execuções=%d migrações=%d", ex.revisaoAtual, ex.execucoesCandidata, ex.migracoesIniciadas)
	}
}

func TestAutomaticoCompletaRetemQualificacaoReprovadaSemAplicar(t *testing.T) {
	a, ex, base, _, candidato := prepararCenarioAutomacao(t, "completa", true)
	a.Mapa["atualizacao"].(map[string]any)["permitirMigracoes"] = true
	recarregarConfigTeste(t, a)
	appID := "sha256:" + strings.Repeat("9", 64)
	ex.buildIDs["exemplo/frequenciapp:main-"+candidato[:12]] = appID
	ex.buildIDs["exemplo/frequenciapp-backup:main-"+candidato[:12]] = "sha256:" + strings.Repeat("8", 64)
	ex.falharMigrador = appID
	resp, err := comandoAtualizarAutomatico(t.Context(), ex, &opcoes{config: a.Caminho}, io.Discard)
	if err != nil {
		t.Fatalf("qualificação reprovada: %v", err)
	}
	if !resp.Ok || resp.Motivo != "qualificacao_reprovada" {
		t.Fatalf("retenção esperada qualificacao_reprovada: %+v", resp)
	}
	if ex.revisaoAtual != base || ex.migracoesIniciadas != 0 {
		t.Fatalf("qualificação reprovada não pode aplicar: rev=%s migrações=%d", ex.revisaoAtual, ex.migracoesIniciadas)
	}
	retencao := lerRetencaoAtualizacao(a.CFG)
	if retencao == nil || retencao.Motivo != "qualificacao_reprovada" || retencao.Etapa != "qualificacao" {
		t.Fatalf("retenção de qualificação reprovada ausente: %+v", retencao)
	}
	preparado := lerCandidatoPreparado(a.CFG)
	if preparado == nil {
		t.Fatal("candidata preparada deveria permanecer")
	}
	evidenciaCaminho := caminhoEvidenciaQualificacao(a.CFG, base, preparado.Imagem.Identidade)
	dados, err := os.ReadFile(evidenciaCaminho)
	if err != nil {
		t.Fatalf("evidência reprovada deveria ser preservada: %v", err)
	}
	var evidencia evidenciaQualificacao
	if err := json.Unmarshal(dados, &evidencia); err != nil || evidencia.Estado != "reprovada" {
		t.Fatalf("evidência reprovada inesperada: %+v, %v", evidencia, err)
	}
}

func TestAutomaticoCompletaNaoAplicaEvidenciaDeCandidataAnterior(t *testing.T) {
	a, ex, base, remoto, primeiro := prepararCenarioAutomacao(t, "completa", true)
	a.Mapa["atualizacao"].(map[string]any)["permitirMigracoes"] = true
	recarregarConfigTeste(t, a)
	if resp, err := comandoAtualizarAutomatico(t.Context(), ex, &opcoes{config: a.Caminho}, io.Discard); err != nil || resp.Motivo != "aguardando_aplicacao" {
		t.Fatalf("primeira espera: %+v, %v", resp, err)
	}
	trabalho := filepath.Join(t.TempDir(), "trabalho2")
	if err := os.MkdirAll(filepath.Dir(trabalho), 0o755); err != nil {
		t.Fatal(err)
	}
	gitTeste(t, filepath.Dir(trabalho), "clone", "-b", "main", remoto, trabalho)
	gitTeste(t, trabalho, "config", "user.email", "qa@escola.exemplo")
	gitTeste(t, trabalho, "config", "user.name", "QA")
	escreverArquivoRepo(t, trabalho, "outra.txt", "segunda\n")
	escreverArquivoRepo(t, trabalho, "prisma/migrations/20261218000000_outra/migration.sql", "SELECT 3;\n")
	gitTeste(t, trabalho, "add", ".")
	gitTeste(t, trabalho, "commit", "-m", "segunda candidata")
	segundo := gitTeste(t, trabalho, "rev-parse", "HEAD")
	gitTeste(t, trabalho, "push", "origin", "main")
	ex.revisaoBuild = segundo
	ex.execucoesCandidata = 0
	ex.ledgerQualificacao = nil
	ex.intervalo = append(append([]ledgerEntrada(nil), ex.intervalo...), ledgerEntrada{Nome: "20261218000000_outra", Checksum: hashBytes([]byte("SELECT 3;\n")), Concluida: true})
	resp, err := comandoAtualizarAutomatico(t.Context(), ex, &opcoes{config: a.Caminho}, io.Discard)
	if err != nil {
		t.Fatalf("segunda candidata: %v", err)
	}
	if !resp.Ok || resp.Motivo != "aguardando_aplicacao" {
		t.Fatalf("espera da nova candidata esperada: %+v", resp)
	}
	if ex.revisaoAtual != base || ex.migracoesIniciadas != 0 {
		t.Fatalf("não deveria aplicar a candidata anterior: rev=%s migrações=%d", ex.revisaoAtual, ex.migracoesIniciadas)
	}
	retencao := lerRetencaoAtualizacao(a.CFG)
	if retencao == nil || retencao.Revisao != segundo || retencao.Revisao == primeiro {
		t.Fatalf("espera deveria apontar para a nova candidata: %+v", retencao)
	}
}

func TestAutomaticoManualMantemSemMudancaComLedgerAdiante(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	if _, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard); err != nil {
		t.Fatalf("aplicação inicial: %v", err)
	}
	c.a.Mapa["atualizacao"].(map[string]any)["habilitada"] = true
	recarregarConfigTeste(t, c.a)
	c.ex.ledgerVivo = append(append([]ledgerEntrada(nil), c.ex.ledgerVivo...), ledgerEntrada{
		Nome: "20261218000000_adiantada", Checksum: hashBytes([]byte("SELECT 3;\n")), Concluida: true,
	})
	resp, err := comandoAtualizarAutomatico(t.Context(), c.ex, &opcoes{config: c.a.Caminho}, io.Discard)
	if err != nil {
		t.Fatalf("manual com ledger adiante e sem mudança: %v", err)
	}
	if !resp.Ok || resp.Motivo != "sem_mudanca" || resp.Codigo != 0 {
		t.Fatalf("manual deveria responder sem_mudanca, não ledger incompatível: %+v", resp)
	}
}

func TestAutomaticoBuscaQuandoCommitInstaladoFaltaNoCheckout(t *testing.T) {
	a := criarAmbienteTeste(t)
	limparRemotoTeste(t, a)
	base, remoto := prepararRepoAtualizacao(t, a, "20261216000000_base")
	fixarRevisaoTeste(t, base)
	trabalho := filepath.Join(t.TempDir(), "trabalho")
	if err := os.MkdirAll(filepath.Dir(trabalho), 0o755); err != nil {
		t.Fatal(err)
	}
	gitTeste(t, filepath.Dir(trabalho), "clone", "-b", "main", remoto, trabalho)
	gitTeste(t, trabalho, "config", "user.email", "qa@escola.exemplo")
	gitTeste(t, trabalho, "config", "user.name", "QA")
	escreverArquivoRepo(t, trabalho, "app.txt", "nova\n")
	gitTeste(t, trabalho, "add", ".")
	gitTeste(t, trabalho, "commit", "-m", "candidata")
	candidato := gitTeste(t, trabalho, "rev-parse", "HEAD")
	gitTeste(t, trabalho, "push", "origin", "main")

	raso := filepath.Join(t.TempDir(), "raso")
	gitTeste(t, filepath.Dir(raso), "clone", "--depth", "1", "--branch", "main", "file://"+remoto, raso)
	for _, arquivo := range []string{"app.env", "ops.env"} {
		if err := os.Chmod(filepath.Join(raso, arquivo), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	b := criarAmbienteTeste(t)
	limparRemotoTeste(t, b)
	b.Mapa["diretorioCompose"] = raso
	b.Mapa["arquivoEnvCompose"] = filepath.Join(raso, "app.env")
	b.Mapa["arquivoEnvOperacao"] = filepath.Join(raso, "ops.env")
	b.Mapa["diretorioBackup"] = filepath.Join(b.Dir, "backup")
	b.Mapa["diretorioEstado"] = filepath.Join(b.Dir, "estado")
	b.Mapa["caminhoTrava"] = filepath.Join(b.Dir, "lock", "manutencao.lock")
	b.Mapa["atualizacao"].(map[string]any)["canal"] = "main"
	b.Mapa["atualizacao"].(map[string]any)["habilitada"] = true
	b.Mapa["atualizacao"].(map[string]any)["automacao"] = "preparo"
	recarregarConfigTeste(t, b)
	ex := novoExecutorAtualizacaoFalso()
	ex.revisaoAtual = base
	ex.revisaoBuild = candidato
	ex.ledgerVivo = []ledgerEntrada{{Nome: "20261216000000_base", Checksum: hashBytes([]byte("SELECT 1;\n")), Concluida: true}}
	resp, err := comandoAtualizarAutomatico(t.Context(), ex, &opcoes{config: b.Caminho}, io.Discard)
	if err != nil {
		t.Fatalf("commit instalado ausente deveria permitir fetch única: %v", err)
	}
	if !resp.Ok || ex.revisaoAtual != candidato {
		t.Fatalf("fetch não materializou o histórico e a candidata: resp=%+v rev=%s", resp, ex.revisaoAtual)
	}
	if rasoStatus := gitTeste(t, raso, "rev-parse", "--is-shallow-repository"); rasoStatus != "false" {
		t.Fatalf("repositório deveria ter sido completado com --unshallow: %s", rasoStatus)
	}
}

func TestFetchComReferenciaInvalidaRetornaOperacionalSemAlterarRetencao(t *testing.T) {
	a, _, _, _, _ := prepararCenarioAutomacao(t, "manual", false)
	if err := registrarRetencaoAtualizacao(a.CFG, nil, "migracoes_retidas", "retenção anterior"); err != nil {
		t.Fatal(err)
	}
	antes := lerRetencaoAtualizacao(a.CFG)
	cfg := *a.CFG
	cfg.Atualizacao.ReferenciaMain = "remoto-inexistente/main"
	_, err := executarFetchReferencias(t.Context(), &cfg)
	f := exigirFalhaTeste(t, err, codigoOperacional)
	if f.motivo != "falha_git" {
		t.Fatalf("motivo inesperado: %s", f.motivo)
	}
	depois := lerRetencaoAtualizacao(a.CFG)
	if antes == nil || depois == nil || antes.Motivo != depois.Motivo || antes.AtualizadoEm != depois.AtualizadoEm {
		t.Fatalf("falha de fetch alterou estado: antes=%+v depois=%+v", antes, depois)
	}
}

func TestFetchUsaRefspecRestritoERepositorioRaso(t *testing.T) {
	a, _, _, _, _ := prepararCenarioAutomacao(t, "preparo", false)
	// Apenas valida que o fetch compartilhado não cria checkout nem altera arquivos rastreados.
	antes := gitSemErroTeste(t, a.Dir, "status", "--porcelain=v1", "--untracked-files=no")
	antesHead := gitTeste(t, a.Dir, "rev-parse", "HEAD")
	if _, err := executarFetchReferencias(t.Context(), a.CFG); err != nil {
		t.Fatalf("fetch: %v", err)
	}
	if gitSemErroTeste(t, a.Dir, "status", "--porcelain=v1", "--untracked-files=no") != antes ||
		gitTeste(t, a.Dir, "rev-parse", "HEAD") != antesHead {
		t.Fatal("fetch alterou a árvore de trabalho ou o HEAD")
	}
	if !strings.Contains(gitSemErroTeste(t, a.Dir, "show-ref"), "refs/remotes/origin/main") {
		t.Fatal("refspec remoto esperado ausente")
	}
}
