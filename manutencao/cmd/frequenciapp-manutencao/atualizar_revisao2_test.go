// Regressões da segunda revisão: estado efetivo, subida em voo e recuperação vinculada.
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

func TestAplicarRegistraFaseDeSubidaAntesDoUp(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	var fases []string
	var erroLeitura error
	c.ex.antesDeSubir = func(servico string) {
		if servico != "app" {
			return
		}
		reg, _, err := lerRegistroAtualizacao(caminhoTransacaoAtualizacao(c.a.CFG))
		if err != nil {
			erroLeitura = err
			return
		}
		fases = append(fases, reg.Fase)
	}
	if _, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard); err != nil {
		t.Fatalf("aplicar: %v", err)
	}
	if erroLeitura != nil {
		t.Fatalf("journal ilegível antes do up: %v", erroLeitura)
	}
	if len(fases) != 1 || fases[0] != faseSubidaAppIniciada {
		t.Fatalf("fase antes do up: %v", fases)
	}
}

func TestConciliarExigeMigracaoNaPartidaFalseNoComposeEfetivo(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	c.ex.falharUpServico = "app"
	c.ex.upIniciaCandidato = true
	if _, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard); err == nil {
		t.Fatal("aplicar com falha sintética deveria bloquear")
	}
	original := c.ex.composicaoJSON
	c.ex.composicaoJSON = strings.Replace(original, `"MIGRAR_NA_PARTIDA":"false"`, `"MIGRAR_NA_PARTIDA":"true"`, 1)
	if c.ex.composicaoJSON == original {
		t.Fatal("fixture sem MIGRAR_NA_PARTIDA")
	}
	_, err := comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho, confirmar: true}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "estado_incerto" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	if reg, _, erro := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG)); erro != nil || reg.Estado != estadoTransacaoBloqueada {
		t.Fatalf("bloqueio foi liberado com MIGRAR_NA_PARTIDA=true: %+v, %v", reg, erro)
	}
	c.ex.composicaoJSON = original
	resp, err := comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho, confirmar: true}, strings.NewReader(""), io.Discard)
	if err != nil || resp.Dados["classificacao"] != "aplicada_confirmada" {
		t.Fatalf("controle com MIGRAR_NA_PARTIDA=false: %+v, %v", resp.Dados, err)
	}
}

func TestSubidaEmVooNaoLiberaRecuperacaoNemConciliacaoSemProva(t *testing.T) {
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
	reg.Fase = faseSubidaAppIniciada
	if err := gravarRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG), reg, true); err != nil {
		t.Fatal(err)
	}
	// A candidata foi criada, mas sem início comprovado: não pode liberar backup de recuperação.
	c.ex.appParado = true
	c.ex.appStartedAt = "0001-01-01T00:00:00Z"
	antesBackup, _ := os.ReadDir(c.a.CFG.DiretorioBackup)
	_, err = comandoBackup(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, recuperar: true, transacao: reg.Id, confirmar: true,
	}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "estado_incerto" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	depoisBackup, _ := os.ReadDir(c.a.CFG.DiretorioBackup)
	if len(depoisBackup) != len(antesBackup) {
		t.Fatal("backup de recuperação foi criado sem prova da subida")
	}
	// Voltando ao extremo antigo íntegro, a fase em voo ainda mantém o bloqueio.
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
	c.ex.composicaoJSON = strings.Replace(c.ex.composicaoJSON, `"MIGRAR_NA_PARTIDA":"false"`, `"MIGRAR_NA_PARTIDA":"false"`, 1)
	_, err = comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho, confirmar: true}, strings.NewReader(""), io.Discard)
	f = exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "estado_incerto" {
		t.Fatalf("fase em voo não pode liberar extremo antigo: %s", f.motivo)
	}
	if estado, _, erro := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG)); erro != nil || estado.Estado != estadoTransacaoBloqueada {
		t.Fatalf("bloqueio foi liberado: %+v, %v", estado, erro)
	}
}

func TestSubidaComInicioComprovadoPermiteRecuperacao(t *testing.T) {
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
	reg.Fase = faseSubidaAppIniciada
	if err := gravarRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG), reg, true); err != nil {
		t.Fatal(err)
	}
	c.ex.appParado = true
	// A candidata tem StartedAt real, provando que a partida ocorreu e terminou.
	c.ex.appStartedAt = "2026-12-18T00:00:00Z"
	resp, err := comandoBackup(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, recuperar: true, transacao: reg.Id, confirmar: true,
	}, strings.NewReader(""), io.Discard)
	if err != nil || !resp.Ok {
		t.Fatalf("recuperação após partida comprovada: %+v, %v", resp, err)
	}
}

func TestRecuperacaoReconheceCandidatoExatoSemMigracao(t *testing.T) {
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
	manifesto, bytesManifesto, err := lerManifesto(caminhoManifesto(c.a.CFG.DiretorioBackup, reg.Backup.Conjunto))
	if err != nil {
		t.Fatal(err)
	}
	membro := membroDump(manifesto)
	if membro == nil {
		t.Fatal("manifesto sem membro")
	}
	eventoBackup := eventoRecuperacao{
		Tipo: "recuperacao_backup", Conjunto: reg.Backup.Conjunto,
		ManifestoSha256: hashBytes(bytesManifesto), MembroSha256: membro.Sha256,
	}
	if err := registrarEventoRecuperacao(c.a.CFG, reg.Id, eventoBackup); err != nil {
		t.Fatal(err)
	}
	scratch, err := nomeScratch("frequencia")
	if err != nil {
		t.Fatal(err)
	}
	eventoRestauracao := eventoRecuperacao{
		Tipo: "recuperacao_restauracao", Conjunto: reg.Backup.Conjunto, Origem: "local",
		ManifestoSha256: hashBytes(bytesManifesto), MembroSha256: membro.Sha256,
		BancoRestaurado: scratch, OidRestaurado: 100,
	}
	if err := registrarEventoRecuperacao(c.a.CFG, reg.Id, eventoRestauracao); err != nil {
		t.Fatal(err)
	}
	// A candidata já está saudável e persistida, sem migração nova; o destino é verificável.
	c.ex.bancoVivoOID = "100"
	resp, err := comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho, confirmar: true}, strings.NewReader(""), io.Discard)
	if err != nil {
		t.Fatalf("conciliar candidata recuperada: %v", err)
	}
	if resp.Dados["classificacao"] != "recuperada" {
		t.Fatalf("classificação: %+v", resp.Dados)
	}
}

func TestSubidaEmVooConciliaCandidatoSaudavelAposRecuperacaoAutorizada(t *testing.T) {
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
	// Simula a morte do executor com a subida despachada e a candidata já saudável.
	reg.Fase = faseSubidaAppIniciada
	if err := gravarRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG), reg, true); err != nil {
		t.Fatal(err)
	}
	manifesto, bytesManifesto, err := lerManifesto(caminhoManifesto(c.a.CFG.DiretorioBackup, reg.Backup.Conjunto))
	if err != nil {
		t.Fatal(err)
	}
	membro := membroDump(manifesto)
	if membro == nil {
		t.Fatal("manifesto sem membro")
	}
	eventoBackup := eventoRecuperacao{
		Tipo: "recuperacao_backup", Conjunto: reg.Backup.Conjunto,
		ManifestoSha256: hashBytes(bytesManifesto), MembroSha256: membro.Sha256,
	}
	if err := registrarEventoRecuperacao(c.a.CFG, reg.Id, eventoBackup); err != nil {
		t.Fatal(err)
	}
	scratch, err := nomeScratch("frequencia")
	if err != nil {
		t.Fatal(err)
	}
	eventoRestauracao := eventoRecuperacao{
		Tipo: "recuperacao_restauracao", Conjunto: reg.Backup.Conjunto, Origem: "local",
		ManifestoSha256: hashBytes(bytesManifesto), MembroSha256: membro.Sha256,
		BancoRestaurado: scratch, OidRestaurado: 100,
	}
	if err := registrarEventoRecuperacao(c.a.CFG, reg.Id, eventoRestauracao); err != nil {
		t.Fatal(err)
	}
	c.ex.bancoVivoOID = "100"
	resp, err := comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho, confirmar: true}, strings.NewReader(""), io.Discard)
	if err != nil {
		t.Fatalf("conciliar candidata saudável após subida em voo: %v", err)
	}
	if resp.Dados["classificacao"] != "recuperada" {
		t.Fatalf("classificação: %+v", resp.Dados)
	}
}

func TestRecuperacaoRecusaConjuntoNaoAutorizado(t *testing.T) {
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
	// Outro conjunto íntegro, de outro momento, não pode ser aceito como recuperação autorizada.
	outro := criarManifestoNomeTeste(t, c.a.CFG.DiretorioBackup, "frequenciapp-20261216T120000Z-deadbeef", time.Now().UTC())
	outroBytes, err := os.ReadFile(caminhoManifesto(c.a.CFG.DiretorioBackup, outro.Conjunto))
	if err != nil {
		t.Fatal(err)
	}
	if err := escreverOrigemLocal(c.a.CFG, outro, hashBytes(outroBytes)); err != nil {
		t.Fatal(err)
	}
	membro := membroDump(outro)
	if membro == nil {
		t.Fatal("manifesto outro sem membro")
	}
	scratch, err := nomeScratch("frequencia")
	if err != nil {
		t.Fatal(err)
	}
	evento := eventoRecuperacao{
		Tipo: "recuperacao_restauracao", Conjunto: outro.Conjunto, Origem: "local",
		ManifestoSha256: hashBytes(outroBytes), MembroSha256: membro.Sha256,
		BancoRestaurado: scratch, OidRestaurado: 100,
	}
	if err := registrarEventoRecuperacao(c.a.CFG, reg.Id, evento); err != nil {
		t.Fatal(err)
	}
	c.ex.bancoVivoOID = "100"
	_, err = comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho, confirmar: true}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "estado_incerto" {
		t.Fatalf("conjunto não autorizado liberou: %s", f.motivo)
	}
}

func TestVerificarBackupRemotoSemMembroLocal(t *testing.T) {
	a := criarAmbienteTeste(t)
	m := criarManifestoTeste(t, a.CFG.DiretorioBackup)
	criarConfirmacaoTeste(t, a.CFG, m)
	manifestoPath := caminhoManifesto(a.CFG.DiretorioBackup, m.Conjunto)
	bytesManifesto, err := os.ReadFile(manifestoPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := escreverOrigemLocal(a.CFG, m, hashBytes(bytesManifesto)); err != nil {
		t.Fatal(err)
	}
	membro := membroDump(m)
	if membro == nil {
		t.Fatal("manifesto sem membro")
	}
	dump, err := os.ReadFile(filepath.Join(a.CFG.DiretorioBackup, membro.Nome))
	if err != nil {
		t.Fatal(err)
	}
	sha := membro.Sha256 + "  " + membro.Nome + "\n"
	objetos := executorObjetosContrato{
		caminhoNoRemoto(a.CFG, m.Conjunto+".json"):    bytesManifesto,
		caminhoNoRemoto(a.CFG, membro.Nome):           dump,
		caminhoNoRemoto(a.CFG, membro.Nome+".sha256"): []byte(sha),
	}
	// Sem o dump local, o remoto confirmado ainda comprova o conjunto pré-atualização.
	if err := os.Remove(filepath.Join(a.CFG.DiretorioBackup, membro.Nome)); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(caminhoShaMembro(a.CFG.DiretorioBackup, membro.Nome)); err != nil {
		t.Fatal(err)
	}
	backup := backupTransacao{Conjunto: m.Conjunto, ManifestoSha256: hashBytes(bytesManifesto), RemotoConfirmado: true}
	if err := verificarBackupTransacaoComProvaRemota(context.Background(), executorObjetosContrato(objetos), a.CFG, backup, true); err != nil {
		t.Fatalf("origem remota comprovada recusada sem dump local na recuperação: %v", err)
	}
	if err := verificarBackupTransacao(context.Background(), executorObjetosContrato(objetos), a.CFG, backup); err == nil {
		t.Fatal("ausência de membro local foi aceita no desfecho ordinário")
	}
	backup.RemotoConfirmado = false
	if err := verificarBackupTransacaoComProvaRemota(context.Background(), executorObjetosContrato(objetos), a.CFG, backup, true); err == nil {
		t.Fatal("ausência de membro local foi aceita sem confirmação remota")
	}
}
