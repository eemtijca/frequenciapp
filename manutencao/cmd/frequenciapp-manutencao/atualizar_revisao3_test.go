// Regressões da terceira revisão: prova de término da subida e cadeia de recuperação.
package main

import (
	"io"
	"os"
	"strings"
	"testing"
)

func registrarRestauracaoPreAtualizacaoTeste(t *testing.T, c *cenarioAtualizacao, reg *registroAtualizacao, oid uint32) {
	t.Helper()
	manifesto, bytesManifesto, err := lerManifesto(caminhoManifesto(c.a.CFG.DiretorioBackup, reg.Backup.Conjunto))
	if err != nil {
		t.Fatal(err)
	}
	membro := membroDump(manifesto)
	if membro == nil {
		t.Fatal("manifesto sem membro")
	}
	scratch, err := nomeScratch("frequencia")
	if err != nil {
		t.Fatal(err)
	}
	evento := eventoRecuperacao{
		Tipo: "recuperacao_restauracao", Conjunto: reg.Backup.Conjunto, Origem: "local",
		ManifestoSha256: hashBytes(bytesManifesto), MembroSha256: membro.Sha256,
		BancoRestaurado: scratch, OidRestaurado: oid,
	}
	if err := registrarEventoRecuperacao(c.a.CFG, reg.Id, evento); err != nil {
		t.Fatal(err)
	}
}

func registrarBackupRecuperacaoTeste(t *testing.T, c *cenarioAtualizacao, reg *registroAtualizacao) {
	t.Helper()
	manifesto, bytesManifesto, err := lerManifesto(caminhoManifesto(c.a.CFG.DiretorioBackup, reg.Backup.Conjunto))
	if err != nil {
		t.Fatal(err)
	}
	membro := membroDump(manifesto)
	if membro == nil {
		t.Fatal("manifesto sem membro")
	}
	evento := eventoRecuperacao{
		Tipo: "recuperacao_backup", Conjunto: reg.Backup.Conjunto,
		ManifestoSha256: hashBytes(bytesManifesto), MembroSha256: membro.Sha256,
	}
	if err := registrarEventoRecuperacao(c.a.CFG, reg.Id, evento); err != nil {
		t.Fatal(err)
	}
}

func TestSubidaInconclusivaMantemFaseEmVooERecusaBackup(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	c.ex.falharUpServico = "app"
	c.ex.upIniciaCandidato = true
	if _, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard); err == nil {
		t.Fatal("aplicar deveria bloquear")
	}
	reg, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if err != nil {
		t.Fatal(err)
	}
	if reg.Fase != faseSubidaAppIniciada {
		t.Fatalf("erro inconclusivo virou fase sem pendência: %s", reg.Fase)
	}
	c.ex.appParado = true
	c.ex.appStartedAt = "0001-01-01T00:00:00Z"
	antes, err := os.ReadDir(c.a.CFG.DiretorioBackup)
	if err != nil {
		t.Fatal(err)
	}
	_, err = comandoBackup(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, recuperar: true, transacao: reg.Id, confirmar: true,
	}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "estado_incerto" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	depois, err := os.ReadDir(c.a.CFG.DiretorioBackup)
	if err != nil {
		t.Fatal(err)
	}
	if len(depois) != len(antes) {
		t.Fatal("backup de recuperação foi iniciado sem prova de término da subida")
	}
}

func TestSubidaInconclusivaDoWorkerMantemFaseEmVoo(t *testing.T) {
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
		t.Fatal("worker esperado não foi detectado")
	}
	c.ex.falharUpServico = "worker"
	c.ex.upIniciaCandidato = true
	if _, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard); err == nil {
		t.Fatal("aplicar com falha no worker deveria bloquear")
	}
	reg, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if err != nil {
		t.Fatal(err)
	}
	if reg.Fase != faseSubidaWorkerIniciada {
		t.Fatalf("fase do worker após erro inconclusivo: %s", reg.Fase)
	}
}

func TestRollbackComErroInconclusivoMantemFaseEmVoo(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	c.ex.falharUpServico = "app"
	c.ex.upIniciaCandidato = false
	subidas := 0
	c.ex.antesDeSubir = func(string) {
		subidas++
		if subidas == 2 {
			c.ex.upIniciaCandidato = true
			c.ex.falhaUpConsumida = false
		}
	}
	if _, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard); err == nil {
		t.Fatal("rollback com erro inconclusivo deveria bloquear")
	}
	if subidas != 2 {
		t.Fatalf("subidas observadas: %d", subidas)
	}
	reg, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if err != nil {
		t.Fatal(err)
	}
	if reg.Fase != faseRollbackAppIniciada {
		t.Fatalf("fase do rollback após erro inconclusivo: %s", reg.Fase)
	}
}

func TestProvaDeTerminoPersistidaPermiteConciliarExtremoAnteriorRecuperado(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	c.ex.falharUpServico = "app"
	c.ex.upIniciaCandidato = true
	if _, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard); err == nil {
		t.Fatal("aplicar deveria bloquear")
	}
	reg, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if err != nil {
		t.Fatal(err)
	}
	c.ex.appParado = true
	c.ex.appStartedAt = "2026-12-18T00:00:00Z"
	resp, err := comandoBackup(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, recuperar: true, transacao: reg.Id, confirmar: true,
	}, strings.NewReader(""), io.Discard)
	if err != nil || !resp.Ok {
		t.Fatalf("backup de recuperação: %+v, %v", resp, err)
	}
	comProva, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if err != nil {
		t.Fatal(err)
	}
	if comProva.Fase != faseSubidaEncerrada {
		t.Fatalf("prova de término não preservada: %s", comProva.Fase)
	}
	registrarRestauracaoPreAtualizacaoTeste(t, c, reg, 100)
	c.ex.bancoVivoOID = "100"
	if err := c.a.CFG.restaurarReferenciaImagemPersistente(reg); err != nil {
		t.Fatal(err)
	}
	if err := c.a.CFG.restaurarEstadoLauncher(reg.EstadoLauncherAnterior, reg.EstadoLauncherExistia); err != nil {
		t.Fatal(err)
	}
	c.ex.appParado = false
	c.ex.revisaoAtual = c.base
	c.ex.imagemIDAtual = "sha256:" + strings.Repeat("a", 64)
	c.ex.imagemRefAtual = "exemplo/frequenciapp:local"
	c.ex.ledgerVivo = append([]ledgerEntrada(nil), reg.LedgerAnterior...)
	resp, err = comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho, confirmar: true}, strings.NewReader(""), io.Discard)
	if err != nil {
		t.Fatalf("conciliar extremo anterior recuperado: %v", err)
	}
	if resp.Dados["classificacao"] != "recuperada" {
		t.Fatalf("classificação: %+v", resp.Dados)
	}
}

func TestRecuperacaoExigeBackupAnteriorAoRestore(t *testing.T) {
	for _, caso := range []string{"sem_backup", "backup_depois"} {
		t.Run(caso, func(t *testing.T) {
			c := cenarioReleaseAtualizacao(t, false)
			c.ex.falharUpServico = "app"
			c.ex.upIniciaCandidato = true
			if _, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
				config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
			}, strings.NewReader(""), io.Discard); err == nil {
				t.Fatal("aplicar deveria bloquear")
			}
			reg, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
			if err != nil {
				t.Fatal(err)
			}
			registrarRestauracaoPreAtualizacaoTeste(t, c, reg, 100)
			if caso == "backup_depois" {
				registrarBackupRecuperacaoTeste(t, c, reg)
			}
			c.ex.bancoVivoOID = "100"
			_, err = comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho, confirmar: true}, strings.NewReader(""), io.Discard)
			f := exigirFalhaTeste(t, err, codigoRecusa)
			if f.motivo != "estado_incerto" {
				t.Fatalf("recuperação sem backup anterior liberou: %s", f.motivo)
			}
		})
	}
}

func TestRecuperacaoAceitaCadeiaComBackupAnteriorAoUltimoRestore(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	c.ex.falharUpServico = "app"
	c.ex.upIniciaCandidato = true
	if _, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard); err == nil {
		t.Fatal("aplicar deveria bloquear")
	}
	reg, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if err != nil {
		t.Fatal(err)
	}
	// A cadeia usa o backup imediatamente anterior ao último restore; outro restore sem backup anterior não fecha.
	registrarRestauracaoPreAtualizacaoTeste(t, c, reg, 100)
	registrarBackupRecuperacaoTeste(t, c, reg)
	registrarRestauracaoPreAtualizacaoTeste(t, c, reg, 100)
	c.ex.bancoVivoOID = "100"
	// O último restore tem backup anterior, mas o backup posterior ao primeiro restore não pode comprovar o primeiro.
	resp, err := comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho, confirmar: true}, strings.NewReader(""), io.Discard)
	if err != nil {
		t.Fatalf("cadeia com backup entre dois restores: %v", err)
	}
	if resp.Dados["classificacao"] != "recuperada" {
		t.Fatalf("classificação: %+v", resp.Dados)
	}
}

func TestRecuperacaoRecusaConjuntoSemBackupAnteriorMesmoComEventoAposRestore(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	c.ex.falharUpServico = "app"
	c.ex.upIniciaCandidato = true
	if _, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard); err == nil {
		t.Fatal("aplicar deveria bloquear")
	}
	reg, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if err != nil {
		t.Fatal(err)
	}
	registrarRestauracaoPreAtualizacaoTeste(t, c, reg, 100)
	registrarBackupRecuperacaoTeste(t, c, reg)
	c.ex.bancoVivoOID = "100"
	_, err = comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho, confirmar: true}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "estado_incerto" {
		t.Fatalf("backup posterior ao restore liberou: %s", f.motivo)
	}
}
