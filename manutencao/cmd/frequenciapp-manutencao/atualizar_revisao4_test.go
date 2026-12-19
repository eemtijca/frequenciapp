// Regressões da quarta revisão: rollback após migração, prova da instância e confirmação.
package main

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"strings"
	"testing"
	"time"
)

type executorSubidaControlada struct {
	*executorAtualizacaoFalso
	aoSubir func(servico string, c Comando) (bool, error)
	subidas []string
	imagens []string
}

func (e *executorSubidaControlada) Executar(ctx context.Context, c Comando) error {
	if len(c.Args) > 0 && c.Args[0] == "compose" && indexDe(c.Args, "up") >= 0 {
		servico := c.Args[len(c.Args)-1]
		imagem, _ := variavelAmbienteComando(c, "APP_IMAGEM")
		e.subidas = append(e.subidas, servico)
		e.imagens = append(e.imagens, imagem)
		if e.aoSubir != nil {
			if interceptar, err := e.aoSubir(servico, c); interceptar {
				return err
			}
		}
	}
	return e.executorAtualizacaoFalso.Executar(ctx, c)
}

func TestSubidaNaoDespachadaAposMigracaoNaoFazRollback(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, true)
	c.ex.ledgerAposMigracao = []ledgerEntrada{
		{Nome: "20261216000000_base", Checksum: hashBytes([]byte("SELECT 1;\n")), Concluida: true},
		{Nome: "20261217000000_nova", Checksum: hashBytes([]byte("SELECT 2;\n")), Concluida: true},
	}
	exec := &executorSubidaControlada{
		executorAtualizacaoFalso: c.ex,
		aoSubir: func(servico string, _ Comando) (bool, error) {
			if servico == "app" {
				return true, &erroExecucao{nome: "docker", err: errors.New("execução não iniciada"), semInicio: true}
			}
			return false, nil
		},
	}
	_, err := comandoAtualizarAplicar(t.Context(), exec, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash, permitirMigracoes: true,
	}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "estado_incerto" {
		t.Fatalf("motivo esperado estado_incerto: %s", f.motivo)
	}
	if len(exec.subidas) != 1 || exec.subidas[0] != "app" {
		t.Fatalf("o rollback não podia subir a versão anterior após a migração: %v", exec.subidas)
	}
	if c.ex.migracoesIniciadas != 1 {
		t.Fatalf("migração deve ter terminado uma única vez: %d", c.ex.migracoesIniciadas)
	}
	reg, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if err != nil {
		t.Fatal(err)
	}
	if reg.Estado != estadoTransacaoBloqueada || reg.Fase != faseSubidaAppNaoIniciada {
		t.Fatalf("estado bloqueado inesperado: %+v", reg)
	}
	apos, err := os.ReadFile(c.a.CFG.ArquivoEnvOperacao)
	if err != nil {
		t.Fatal(err)
	}
	esperado := referenciaExataPreparada(reg.Candidato.Imagem)
	if !strings.Contains(string(apos), "APP_IMAGEM="+esperado) {
		t.Fatalf("a referência persistida da candidata não foi preservada: %s", apos)
	}
	if len(reg.Backup.Conjunto) == 0 {
		t.Fatal("backup da transação não foi preservado")
	}
	if _, _, erroBackup := lerManifesto(caminhoManifesto(c.a.CFG.DiretorioBackup, reg.Backup.Conjunto)); erroBackup != nil {
		t.Fatalf("manifesto do backup sumiu: %v", erroBackup)
	}
}

func TestSaidaNaoZeroDoClienteNaoAutorizaRollback(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	c.ex.appStartedAt = "2026-01-01T00:00:00Z"
	exec := &executorSubidaControlada{
		executorAtualizacaoFalso: c.ex,
		aoSubir: func(servico string, _ Comando) (bool, error) {
			if servico == "app" {
				return true, &erroExecucao{nome: "docker", err: errors.New("exit status 1"), semInicio: false}
			}
			return false, nil
		},
	}
	_, err := comandoAtualizarAplicar(t.Context(), exec, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "estado_incerto" {
		t.Fatalf("motivo esperado estado_incerto: %s", f.motivo)
	}
	if len(exec.subidas) != 1 {
		t.Fatalf("saída não zero do cliente não pode disparar rollback: %v", exec.subidas)
	}
	if c.ex.revisaoAtual != c.base {
		t.Fatalf("o app anterior foi alterado sem prova: %s", c.ex.revisaoAtual)
	}
	reg, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if err != nil {
		t.Fatal(err)
	}
	if reg.Estado != estadoTransacaoBloqueada || reg.Fase != faseSubidaAppIniciada {
		t.Fatalf("a fase despachada deveria permanecer em voo: %+v", reg)
	}
}

func TestProvaDePartidaPendenteDistingueInstanciaAnteriorNoRollback(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	c.ex.appStartedAt = "2026-01-01T00:00:00Z"
	var exec *executorSubidaControlada
	exec = &executorSubidaControlada{
		executorAtualizacaoFalso: c.ex,
		aoSubir: func(servico string, _ Comando) (bool, error) {
			if servico != "app" {
				return false, nil
			}
			if len(exec.subidas) == 1 {
				return true, &erroExecucao{nome: "docker", err: errors.New("execução não iniciada"), semInicio: true}
			}
			return true, &erroExecucao{nome: "docker", err: errors.New("exit status 1"), semInicio: false}
		},
	}
	_, err := comandoAtualizarAplicar(t.Context(), exec, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard)
	exigirFalhaTeste(t, err, codigoRecusa)
	reg, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if err != nil {
		t.Fatal(err)
	}
	if reg.Fase != faseRollbackAppIniciada {
		t.Fatalf("fase de rollback pendente esperada: %s", reg.Fase)
	}

	// O extremo anterior saudável, mas com a mesma instância registrada antes
	// do up do rollback, não comprova o término dessa subida.
	_, err = comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho, confirmar: true}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "estado_incerto" {
		t.Fatalf("instância anterior liberou a conciliação: %s", f.motivo)
	}
	// Sem desfecho do up, nem o reinício posterior do mesmo ID prova o rollback.
	c.ex.appStartedAt = time.Now().UTC().Format(time.RFC3339Nano)
	_, err = comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho, confirmar: true}, strings.NewReader(""), io.Discard)
	if f := exigirFalhaTeste(t, err, codigoRecusa); f.motivo != "estado_incerto" {
		t.Fatalf("reinício do mesmo contêiner liberou a conciliação: %s", f.motivo)
	}
	pendente, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if err != nil || pendente.Estado != estadoTransacaoBloqueada || pendente.Fase != faseRollbackAppIniciada {
		t.Fatalf("a recusa deveria preservar o rollback em voo: %+v, %v", pendente, err)
	}
	c.ex.appID = strings.Repeat("1", 64)
	resp, err := comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho, confirmar: true}, strings.NewReader(""), io.Discard)
	if err != nil || !resp.Ok || resp.Dados["classificacao"] != "abortada_sem_efeito" {
		t.Fatalf("nova instância do rollback não foi reconhecida: %+v, %v", resp, err)
	}
}

func TestBackupRecusaMesmoConteinerSemDesfechoDoRollback(t *testing.T) {
	// A recuperação também recusa o contêiner parado que já existia antes do registro.
	c2 := cenarioReleaseAtualizacao(t, false)
	c2.ex.appStartedAt = "2026-01-01T00:00:00Z"
	var exec2 *executorSubidaControlada
	exec2 = &executorSubidaControlada{
		executorAtualizacaoFalso: c2.ex,
		aoSubir: func(servico string, _ Comando) (bool, error) {
			if servico != "app" {
				return false, nil
			}
			if len(exec2.subidas) == 1 {
				return true, &erroExecucao{nome: "docker", err: errors.New("execução não iniciada"), semInicio: true}
			}
			return true, &erroExecucao{nome: "docker", err: errors.New("exit status 1"), semInicio: false}
		},
	}
	_, err := comandoAtualizarAplicar(t.Context(), exec2, &opcoes{
		config: c2.a.Caminho, confirmar: true, planoHash: *c2.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard)
	exigirFalhaTeste(t, err, codigoRecusa)
	registro := caminhoEstadoAtualizacao(c2.a.CFG)
	reg2, bytesAntes, err := lerRegistroAtualizacao(registro)
	if err != nil {
		t.Fatal(err)
	}
	c2.ex.appParado = true
	antes, err := os.ReadDir(c2.a.CFG.DiretorioBackup)
	if err != nil {
		t.Fatal(err)
	}
	_, err = comandoBackup(t.Context(), c2.ex, &opcoes{
		config: c2.a.Caminho, recuperar: true, transacao: reg2.Id, confirmar: true,
	}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "estado_incerto" {
		t.Fatalf("recuperação aceitou instância anterior ao registro: %s", f.motivo)
	}
	depois, err := os.ReadDir(c2.a.CFG.DiretorioBackup)
	if err != nil || len(depois) != len(antes) {
		t.Fatalf("backup de recuperação foi iniciado sem prova da nova instância: %v, %v", depois, err)
	}
	intencao, err := time.Parse(time.RFC3339, reg2.Subida.IniciadaEm)
	if err != nil {
		t.Fatal(err)
	}
	// Mesmo ID com partida recente ou ID novo com partida antiga não encerram o up.
	novoID := strings.Repeat("1", 64)
	for _, caso := range []struct {
		id     string
		inicio time.Time
	}{
		{c2.ex.appID, intencao.Add(-time.Nanosecond)},
		{novoID, intencao.Add(-time.Nanosecond)},
		{c2.ex.appID, time.Now().UTC()},
	} {
		c2.ex.appID, c2.ex.appStartedAt = caso.id, caso.inicio.Format(time.RFC3339Nano)
		_, err = comandoBackup(t.Context(), c2.ex, &opcoes{
			config: c2.a.Caminho, recuperar: true, transacao: reg2.Id, confirmar: true,
		}, strings.NewReader(""), io.Discard)
		if f := exigirFalhaTeste(t, err, codigoRecusa); f.motivo != "estado_incerto" {
			t.Fatalf("a instância não comprova o término do up: %s", f.motivo)
		}
		_, bytesDepois, err := lerRegistroAtualizacao(registro)
		if err != nil || !bytes.Equal(bytesAntes, bytesDepois) {
			t.Fatal("a recusa não preservou o registro")
		}
		depois, err = os.ReadDir(c2.a.CFG.DiretorioBackup)
		if err != nil || len(depois) != len(antes) {
			t.Fatal("a instância sem prova do up autorizou um backup")
		}
	}
	c2.ex.appID = novoID
	c2.ex.appStartedAt = time.Now().UTC().Format(time.RFC3339Nano)
	resp, err := comandoBackup(t.Context(), c2.ex, &opcoes{
		config: c2.a.Caminho, recuperar: true, transacao: reg2.Id, confirmar: true,
	}, strings.NewReader(""), io.Discard)
	if err != nil || !resp.Ok {
		t.Fatalf("nova instância do rollback não permitiu recuperar: %+v, %v", resp, err)
	}
	comProva, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c2.a.CFG))
	if err != nil || comProva.Fase != faseSubidaEncerrada {
		t.Fatalf("prova de término não preservada: %+v, %v", comProva, err)
	}
}

type executorReinicioNaConciliacao struct {
	*executorAtualizacaoFalso
	novaSaude string
	reiniciou bool
}

func (e *executorReinicioNaConciliacao) Executar(ctx context.Context, cmd Comando) error {
	err := e.executorAtualizacaoFalso.Executar(ctx, cmd)
	if err == nil && !e.reiniciou && cmd.Nome == "docker" && len(cmd.Args) == 4 &&
		contemSequencia(cmd.Args, "inspect", "--format", formatoInspectContainerDetalhado) && cmd.Args[3] == e.appID {
		// Depois da inspeção saudável, o mesmo ID passa a outra partida.
		e.reiniciou = true
		e.appStartedAt = time.Now().UTC().Format(time.RFC3339Nano)
		e.appHealth = e.novaSaude
	}
	return err
}

func TestConciliarRecusaReinicioDepoisDaQuiescencia(t *testing.T) {
	for _, saude := range []string{"starting", "healthy"} {
		t.Run(saude, func(t *testing.T) {
			c := cenarioReleaseAtualizacao(t, false)
			c.ex.falharUpServico, c.ex.upIniciaCandidato = "app", true
			_, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
				config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
			}, strings.NewReader(""), io.Discard)
			exigirFalhaTeste(t, err, codigoRecusa)
			c.ex.appStartedAt = time.Now().UTC().Format(time.RFC3339Nano)
			c.ex.appHealth = "healthy"
			reg, antes, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
			if err != nil || reg.Fase != faseSubidaAppIniciada || c.ex.revisaoAtual != c.candidato {
				t.Fatalf("a fixture não chegou à candidata em voo: %v", err)
			}
			exec := &executorReinicioNaConciliacao{executorAtualizacaoFalso: c.ex, novaSaude: saude}
			_, err = comandoAtualizarConciliar(t.Context(), exec, &opcoes{
				config: c.a.Caminho, confirmar: true,
			}, strings.NewReader(""), io.Discard)
			if !exec.reiniciou {
				t.Fatal("a fixture não trocou a partida durante a conciliação")
			}
			if f := exigirFalhaTeste(t, err, codigoRecusa); f.motivo != "estado_incerto" {
				t.Fatalf("partida depois da quiescência não pode liberar a conciliação: %s", f.motivo)
			}
			_, depois, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
			if err != nil || !bytes.Equal(antes, depois) {
				t.Fatal("a conciliação alterou o registro sem evidência da partida atual")
			}
		})
	}
}

func TestConciliarNaoAlteraJournalSemConfirmacao(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	c.ex.falharUpServico = "app"
	c.ex.upIniciaCandidato = true
	if _, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard); err == nil {
		t.Fatal("aplicar deveria bloquear")
	}
	caminho := caminhoEstadoAtualizacao(c.a.CFG)
	antes, err := os.ReadFile(caminho)
	if err != nil {
		t.Fatal(err)
	}
	_, err = comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, json: true,
	}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoUso)
	if f.motivo != "confirmacao_ausente" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	depois, err := os.ReadFile(caminho)
	if err != nil || string(depois) != string(antes) {
		t.Fatal("a recusa por confirmação ausente alterou o registro da transação")
	}
	resp, err := comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, json: true,
	}, strings.NewReader(""), io.Discard)
	if err != nil || !resp.Ok || resp.Dados["classificacao"] != "aplicada_confirmada" {
		t.Fatalf("conciliação confirmada: %+v, %v", resp, err)
	}
	final, _, err := lerRegistroAtualizacao(caminho)
	if err != nil || final.Fase != faseSubidaEncerrada {
		t.Fatalf("resultado confirmado sem a prova de término: %+v, %v", final, err)
	}
}

func TestFalhaAntesDoMigradorPreservaProvaDeNaoDespacho(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, true)
	c.ex.falharCriarTarefa = true
	c.ex.falharUpServico = "app"
	c.ex.upIniciaCandidato = false
	_, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash, permitirMigracoes: true,
	}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "estado_incerto" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	reg, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if err != nil {
		t.Fatal(err)
	}
	tarefas := len(c.ex.tarefas)
	if tarefas != 0 || c.ex.migracoesIniciadas != 0 {
		t.Fatalf("migrador não podia existir ou iniciar: tarefas=%d iniciadas=%d", tarefas, c.ex.migracoesIniciadas)
	}
	if !reg.MigradorNaoDespachado || reg.Fase != faseRollbackAppNaoIniciada {
		t.Fatalf("prova de não despacho não preservada: %+v", reg)
	}
	resp, err := comandoBackup(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, recuperar: true, transacao: reg.Id, confirmar: true,
	}, strings.NewReader(""), io.Discard)
	if err != nil || !resp.Ok {
		t.Fatalf("recuperação admitida falhou: %+v, %v", resp, err)
	}
	atualizado, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if err != nil || len(atualizado.Eventos) != 1 || atualizado.Eventos[0].Tipo != "recuperacao_backup" {
		t.Fatalf("evento de recuperação não registrado: %+v, %v", atualizado, err)
	}

	outro := cenarioReleaseAtualizacao(t, true)
	outro.ex.falharIniciarTarefa = true
	_, err = comandoAtualizarAplicar(t.Context(), outro.ex, &opcoes{
		config: outro.a.Caminho, confirmar: true, planoHash: *outro.plano.PlanoHash, permitirMigracoes: true,
	}, strings.NewReader(""), io.Discard)
	exigirFalhaTeste(t, err, codigoRecusa)
	bloq, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(outro.a.CFG))
	if err != nil {
		t.Fatal(err)
	}
	delete(outro.ex.tarefas, bloq.MigracaoTarefa)
	_, err = comandoAtualizarConciliar(t.Context(), outro.ex, &opcoes{
		config: outro.a.Caminho, confirmar: true,
	}, strings.NewReader(""), io.Discard)
	f = exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "migracao_em_andamento" {
		t.Fatalf("tarefa ausente com possível início não permaneceu bloqueando: %s", f.motivo)
	}
}
