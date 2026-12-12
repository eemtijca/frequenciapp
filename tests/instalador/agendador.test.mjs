// Testa a etapa agendador: cron de transição sem systemd, notificador ou binário novo.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, it } from "node:test";
import * as agendador from "../../scripts/instalador/passos/agendador.mjs";
import { prepararArquivoAtomico } from "../../scripts/instalador/estado.mjs";
import { caminhosOperacao } from "../../scripts/instalador/passos/contexto.mjs";

const RAIZ = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const FIXTURE = path.join(RAIZ, "tests", "instalador", "fixtures", "agendador");
const SEGREDO = "T0KEN-SINTETICO-NAO-REAL";
const DIRETORIOS = [];

function temporario() {
  const diretorio = fs.mkdtempSync(path.join(os.tmpdir(), "frequenciapp-agendador-"));
  DIRETORIOS.push(diretorio);
  return diretorio;
}

function escrever(caminho, conteudo, modo = 0o600) {
  fs.mkdirSync(path.dirname(caminho), { recursive: true });
  fs.writeFileSync(caminho, conteudo);
  try {
    fs.chmodSync(caminho, modo);
  } catch {
    // O modo não é aplicado em todos os sistemas de arquivos de teste.
  }
}

function prepararRaiz(opsExtra = "") {
  const raiz = temporario();
  const caminhos = caminhosOperacao(raiz, { diretorioFonte: "/opt/frequenciapp" }, true);
  for (const caminho of [
    caminhos.configDir,
    caminhos.estadoDir,
    caminhos.logDir,
    caminhos.backupDir,
    caminhos.backupBancoDir,
    caminhos.backupPlanilhasDir,
    caminhos.lockDir,
    caminhos.appDir,
    path.join(raiz, "etc/systemd/system"),
    path.join(raiz, "etc/cron.d"),
  ]) {
    fs.mkdirSync(caminho, { recursive: true });
  }
  escrever(caminhos.appEnv, "# Ambiente sintético do teste.\nTZ_APP=America/Fortaleza\n");
  escrever(caminhos.opsEnv, `${fs.readFileSync(path.join(FIXTURE, "ops.env"), "utf8")}${opsExtra}`);
  for (const script of [
    "agenda.sh",
    "backup-banco.sh",
    "backup-planilhas.sh",
    "renovar-certificado.sh",
  ]) {
    escrever(
      path.join(caminhos.appDir, "scripts", "servidor", script),
      "#!/usr/bin/env bash\nexit 0\n",
      0o755,
    );
  }
  escrever(path.join(raiz, "bin", "cron"), "#!/bin/sh\nexit 0\n", 0o755);
  escrever(path.join(raiz, "bin", "crond"), "#!/bin/sh\nexit 0\n", 0o755);
  fs.mkdirSync(path.join(raiz, "proc", "707"), { recursive: true });
  fs.symlinkSync(path.join(raiz, "bin", "crond"), path.join(raiz, "proc", "707", "exe"));
  escrever(path.join(raiz, "proc", "1", "comm"), "init\n");
  fs.copyFileSync(
    path.join(RAIZ, "scripts/servidor/ambiente-seguro.mjs"),
    path.join(caminhos.appDir, "scripts/servidor/ambiente-seguro.mjs"),
  );
  const cabecalhoZona = Buffer.alloc(44);
  cabecalhoZona.write("TZif");
  for (const zona of ["America/Sao_Paulo", "Asia/Tokyo"]) {
    escrever(path.join(raiz, "usr/share/zoneinfo", zona), cabecalhoZona);
  }
  return { raiz, caminhos };
}

function ok(stdout = "") {
  return { status: 0, stdout, stderr: "", erro: null };
}

function criarCenario(extras = {}) {
  return {
    fusoHost: "America/Fortaleza",
    temTimedatectl: true,
    temCron: true,
    temCrontab: true,
    temStrings: true,
    temSystemctl: false,
    suportaCronTz: true,
    permitirFusoDivergente: false,
    timersAtivos: new Set(),
    timersParaveis: true,
    consultaFalha: new Set(),
    ...extras,
  };
}

function criarCtx(raiz, cenario) {
  const caminhos = caminhosOperacao(raiz, { diretorioFonte: "/opt/frequenciapp" }, true);
  const configuracao = {
    perfil: "simples",
    fuso: "America/Fortaleza",
    proxy: "caddy",
    tls: "acme",
    canalAtualizacao: "release",
    refAtualizacao: "",
    habilitarAtualizacoes: false,
    ...cenario.configuracao,
  };
  const chamadas = [];
  const ctx = {
    raiz,
    modoTeste: true,
    sim: true,
    usuarioServico: "frequenciapp",
    configuracao,
    caminhos,
    permitirInstavel: Boolean(cenario.permitirInstavel),
    permitirFusoDivergente: Boolean(cenario.permitirFusoDivergente),
    raizRepositorio: RAIZ,
    gravarArquivoAtomico: (caminho, conteudo, opcoes = {}) => {
      escrever(caminho, conteudo, opcoes.modo ?? 0o644);
      return caminho;
    },
    comandoExiste: (nome) => {
      if (nome === "timedatectl") return cenario.temTimedatectl;
      if (nome === "crontab") return cenario.temCrontab;
      if (nome === "cron" || nome === "crond") return cenario.temCron;
      if (nome === "strings") return cenario.temStrings;
      if (nome === "systemctl") return cenario.temSystemctl;
      if (nome === "rc-service") return cenario.temOpenRc ?? !cenario.temSystemctl;
      if (nome === "id") return true;
      if (nome === "date") return true;
      return false;
    },
    executar: (comando, argumentos = [], opcoes = {}) =>
      simular({ cenario, chamadas }, comando, argumentos, opcoes),
    ambienteBase: {
      PATH: `${path.join(raiz, "bin")}:${process.env.PATH ?? ""}`,
      HOME: os.tmpdir(),
      TMPDIR: os.tmpdir(),
    },
  };
  return { ctx, chamadas };
}

function simular({ cenario, chamadas }, comando, argumentos, opcoes) {
  chamadas.push({ comando, argumentos, opcoes });
  const nome = path.basename(String(comando));
  if (nome === "timedatectl") {
    return cenario.temTimedatectl ? ok(`Timezone=${cenario.fusoHost}\n`) : ok("");
  }
  if (nome === "date") {
    return ok(`${cenario.fusoHost}\n`);
  }
  if (nome === "rc-service") {
    if (argumentos[0] === "--exists")
      return argumentos[1] === "cron" ? ok() : { status: 1, stdout: "" };
    return argumentos[0] === "cron" ? ok(" * status: started\n") : { status: 1, stdout: "" };
  }
  if (nome === "setpriv" && argumentos.includes("node")) {
    if (cenario.nodeReal) {
      return spawnSync(process.execPath, argumentos.slice(argumentos.indexOf("node") + 1), {
        encoding: "utf8",
        env: opcoes.env,
      });
    }
    if (cenario.envIlegivel && argumentos.some((arg) => arg.endsWith("/ops.env")))
      return { status: 43, stdout: "" };
    return cenario.semNodeNoCron ? { status: 127, stdout: "", stderr: "Node ausente" } : ok();
  }
  if (nome === "id") {
    if (["-u", "-g"].includes(argumentos[0])) return ok("1000\n");
    if (argumentos[0] === "-G") return ok("1000\n");
    return ok("");
  }
  if (nome === "strings") {
    const alvo = String(argumentos[0] ?? "");
    const processo = path.isAbsolute(alvo) && path.basename(alvo) === "exe";
    return ok(processo && cenario.suportaCronTz ? "CRON_TZ\n" : "sem suporte");
  }
  if (nome === "systemctl") {
    if (cenario.semBarramento) return { status: 1, stdout: "", stderr: "Sem barramento" };
    const acao = argumentos[0];
    const unidade = String(
      argumentos.find((item) => /\.(timer|service)$/.test(String(item))) ?? "",
    );
    if (acao === "list-jobs") {
      if (cenario.listaJobsFalha) {
        return { status: 1, stdout: "", stderr: "falha simulada", erro: null };
      }
      const linhas = [...(cenario.jobsPendentes ?? new Map()).entries()].map(
        ([id, unidadeJob]) => `${id} ${unidadeJob} start waiting`,
      );
      return ok(linhas.length ? `${linhas.join("\n")}\n` : "");
    }
    if (acao === "cancel") {
      cenario.jobsPendentes?.delete(String(argumentos[1]));
      if (cenario.servicoIniciaAoCancelar)
        cenario.timersAtivos.add(cenario.servicoIniciaAoCancelar);
      return ok("");
    }
    if (acao === "show") {
      if (argumentos.includes("--property=MainPID")) {
        return ok(cenario.daemonsAtivos?.get(argumentos[1]) ?? "707\n");
      }
      if (argumentos.some((item) => String(item).includes("--property=ExecStart"))) {
        return ok("path=/usr/sbin/crond ; argv[]=/usr/sbin/crond -f\n");
      }
      if (cenario.consultaFalha?.has(unidade))
        return { status: 1, stdout: "", stderr: "falha simulada", erro: null };
      return cenario.timersAtivos.has(unidade)
        ? ok("loaded\nactive\n")
        : ok("not-found\ninactive\n");
    }
    if (acao === "is-active") {
      if (cenario.daemonsAtivos) {
        return cenario.daemonsAtivos.has(argumentos[1])
          ? ok("active\n")
          : { status: 3, stdout: "inactive\n" };
      }
      if (cenario.cronieAtivo) {
        return String(argumentos[1]) === "cronie"
          ? ok("active\n")
          : { status: 3, stdout: "inactive\n", stderr: "", erro: null };
      }
      return String(argumentos[1]) === "cron"
        ? ok("active\n")
        : { status: 3, stdout: "inactive\n" };
    }
    if (acao === "daemon-reload") {
      return cenario.recargaFalha
        ? { status: 1, stdout: "", stderr: "recarga simulada falhou", erro: null }
        : ok("");
    }
    if (acao === "is-enabled") {
      return cenario.timersAtivos.has(unidade)
        ? ok("enabled\n")
        : { status: 1, stdout: "disabled\n", stderr: "", erro: null };
    }
    if (acao === "disable" || acao === "stop") {
      if (cenario.timersParaveis) cenario.timersAtivos.delete(unidade);
      if (acao === "disable" && cenario.disparoAposDesarmar) {
        cenario.timersAtivos.add(cenario.disparoAposDesarmar);
      }
      return ok("");
    }
    return ok("");
  }
  return ok("");
}

function executarAgendador(ctx) {
  return agendador.executar({ ...ctx, agendamentoPreparado: agendador.preparar(ctx) });
}

function lerCron(raiz) {
  return fs.readFileSync(path.join(raiz, "etc/cron.d/frequenciapp"), "utf8");
}

function unidade(raiz, nome) {
  return path.join(raiz, "etc/systemd/system", nome);
}

after(() => {
  for (const diretorio of DIRETORIOS) fs.rmSync(diretorio, { recursive: true, force: true });
});

describe("agendador cron de transição", () => {
  it("instalação limpa gera somente executáveis existentes, sem atualização automática", () => {
    const { raiz } = prepararRaiz("BACKUP_PLANILHAS_HABILITADO=true\n");
    const { ctx, chamadas } = criarCtx(raiz, criarCenario());
    const resultado = executarAgendador(ctx);
    assert.equal(resultado.estado, "concluida");
    assert.equal(resultado.detalhes.agendador, "cron");
    assert.equal(resultado.detalhes.estagio, "transicao");
    assert.equal(resultado.detalhes.atualizacoes, false);
    assert.equal(resultado.detalhes.semMudancas, false);
    assert.deepEqual(resultado.detalhes.unidadesRemovidas, []);

    const cron = lerCron(raiz);
    assert.match(cron, /^\*\/5 \* \* \* \* frequenciapp .*scripts\/servidor\/agenda\.sh/m);
    assert.match(cron, /^30 2 \* \* \* frequenciapp .*scripts\/servidor\/backup-banco\.sh/m);
    assert.match(cron, /^0 3 \* \* \* frequenciapp .*scripts\/servidor\/backup-planilhas\.sh/m);
    assert.doesNotMatch(cron, /atualizar\.sh|systemctl|frequenciapp-manutencao|notificar-falha/);
    assert.equal(cron.includes(SEGREDO), false);
    assert.equal(JSON.stringify(resultado).includes(SEGREDO), false);
    const prova = chamadas.find(({ comando }) => path.basename(comando) === "setpriv");
    assert.ok(prova);
    assert.deepEqual(prova.opcoes.env, { PATH: cron.match(/^PATH=(.+)$/m)[1] });
    assert.ok(prova.argumentos.includes("--init-groups"));
    assert.ok(!chamadas.some(({ comando }) => path.basename(comando) === "systemctl"));

    const repetido = executarAgendador(ctx);
    assert.equal(repetido.detalhes.semMudancas, true);
  });

  it("remove as unidades legadas conhecidas e preserva arquivos alheios", () => {
    const { raiz } = prepararRaiz();
    const legadas = [
      "frequenciapp-agenda.service",
      "frequenciapp-agenda.timer",
      "frequenciapp-backup-banco.timer",
      "frequenciapp-atualizar.service",
      "frequenciapp-certificado.timer",
      "frequenciapp-manutencao-backup.service",
      "frequenciapp-manutencao-backup-entrada.service",
      "frequenciapp-falha@.service",
    ];
    for (const nome of legadas) escrever(unidade(raiz, nome), "# Legado sintético.\n", 0o644);
    escrever(unidade(raiz, "outro-servico.service"), "# Alheio.\n", 0o644);
    const { ctx, chamadas } = criarCtx(raiz, criarCenario());
    const resultado = executarAgendador(ctx);
    assert.deepEqual([...resultado.detalhes.unidadesRemovidas].sort(), [...legadas].sort());
    for (const nome of legadas) assert.equal(fs.existsSync(unidade(raiz, nome)), false);
    assert.equal(fs.existsSync(unidade(raiz, "outro-servico.service")), true);
    assert.equal(
      chamadas.some(({ comando }) => String(comando).includes("systemctl")),
      false,
    );
  });

  it("preserva horários do ops.env e omite rotinas desligadas", () => {
    const { raiz } = prepararRaiz(
      "AGENDA_HORARIO=15 1 * * *\nBACKUP_HABILITADO=false\nBACKUP_PLANILHAS_HABILITADO=true\nBACKUP_PLANILHAS_HORARIO=45 4 * * *\n",
    );
    const { ctx } = criarCtx(raiz, criarCenario());
    executarAgendador(ctx);
    const cron = lerCron(raiz);
    assert.match(cron, /^15 1 \* \* \* frequenciapp .*agenda\.sh/m);
    assert.doesNotMatch(cron, /backup-banco\.sh/);
    assert.match(cron, /^45 4 \* \* \* frequenciapp .*backup-planilhas\.sh/m);
  });

  it("agenda o certificado somente com nginx e ACME", () => {
    const { raiz } = prepararRaiz();
    const { ctx } = criarCtx(raiz, criarCenario({ configuracao: { proxy: "nginx", tls: "acme" } }));
    const resultado = executarAgendador(ctx);
    assert.equal(resultado.detalhes.certificado, true);
    assert.match(lerCron(raiz), /^15 2 \* \* \* frequenciapp .*renovar-certificado\.sh/m);
  });

  it("recusa fuso divergente sem CRON_TZ e não grava o cron", () => {
    const { raiz } = prepararRaiz();
    const { ctx } = criarCtx(raiz, criarCenario({ fusoHost: "America/Sao_Paulo" }));
    assert.throws(() => executarAgendador(ctx), /fuso do host é America\/Sao_Paulo/);
    assert.equal(fs.existsSync(path.join(raiz, "etc/cron.d/frequenciapp")), false);
  });

  it("aceita CRON_TZ somente quando o daemon declara suporte", () => {
    const anterior = process.env.CRON_TZ;
    process.env.CRON_TZ = "America/Sao_Paulo";
    try {
      const { raiz } = prepararRaiz();
      const { ctx } = criarCtx(raiz, criarCenario({ temSystemctl: true }));
      executarAgendador(ctx);
      assert.match(lerCron(raiz), /^CRON_TZ=America\/Sao_Paulo$/m);

      const semSuporte = prepararRaiz();
      const ctxSemSuporte = criarCtx(
        semSuporte.raiz,
        criarCenario({ temSystemctl: true, suportaCronTz: false }),
      ).ctx;
      assert.throws(() => executarAgendador(ctxSemSuporte), /não suporta CRON_TZ/);
    } finally {
      if (anterior === undefined) delete process.env.CRON_TZ;
      else process.env.CRON_TZ = anterior;
    }
  });

  it("recusa host sem cron antes de gravar qualquer arquivo", () => {
    const { raiz } = prepararRaiz();
    const { ctx } = criarCtx(raiz, criarCenario({ temCron: false }));
    assert.throws(() => executarAgendador(ctx), /cron não está instalado/);
    assert.equal(fs.existsSync(path.join(raiz, "etc/cron.d/frequenciapp")), false);
  });

  it("recusa a configuração legada de agendador com erro de uso", () => {
    const { raiz } = prepararRaiz();
    const { ctx } = criarCtx(raiz, criarCenario({ configuracao: { agendador: "systemd" } }));
    assert.throws(() => agendador.preparar(ctx), { codigo: "E_USO" });
    assert.throws(() => agendador.preparar(ctx), /--agendador foi removida/);
  });

  it("habilitar atualizações não gera linha no cron de transição", () => {
    const { raiz } = prepararRaiz();
    const { ctx } = criarCtx(raiz, criarCenario({ configuracao: { habilitarAtualizacoes: true } }));
    const resultado = executarAgendador(ctx);
    assert.equal(resultado.detalhes.atualizacoes, false);
    assert.equal(
      resultado.avisos.some(({ codigo }) => codigo === "A_ATUALIZACAO_ADIADA"),
      true,
    );
    assert.doesNotMatch(lerCron(raiz), /atualizar\.sh/);
  });

  it("template inválido recusa antes de remover unidades ou tocar o cron anterior", () => {
    const { raiz, caminhos } = prepararRaiz();
    escrever(path.join(raiz, "etc/cron.d/frequenciapp"), "# Cron anterior.\n", 0o644);
    escrever(unidade(raiz, "frequenciapp-agenda.timer"), "# Legado.\n", 0o644);
    const repoFalso = path.join(raiz, "repo-falso");
    escrever(
      path.join(repoFalso, "infra/servidor/cron/servidor.template"),
      "SHELL=/bin/bash\n@DESCONHECIDO@\n",
    );
    const { ctx } = criarCtx(raiz, criarCenario());
    ctx.raizRepositorio = repoFalso;
    assert.throws(() => executarAgendador(ctx), /sem valor/);
    assert.equal(fs.existsSync(unidade(raiz, "frequenciapp-agenda.timer")), true);
    assert.equal(lerCron(raiz), "# Cron anterior.\n");
    void caminhos;
  });

  it("timer ativo sem fragmento local recusa sem alterar cron nem unidades", () => {
    const { raiz } = prepararRaiz();
    escrever(path.join(raiz, "etc/cron.d/frequenciapp"), "# Cron anterior.\n", 0o644);
    escrever(unidade(raiz, "frequenciapp-backup-banco.timer"), "# Legado.\n", 0o644);
    const cenario = criarCenario({
      temSystemctl: true,
      timersAtivos: new Set(["frequenciapp-agenda.timer"]),
      timersParaveis: false,
    });
    const { ctx } = criarCtx(raiz, cenario);
    assert.throws(() => executarAgendador(ctx), /continua ativo ou habilitado/);
    assert.equal(lerCron(raiz), "# Cron anterior.\n");
    assert.equal(fs.existsSync(unidade(raiz, "frequenciapp-backup-banco.timer")), true);
  });

  it("timer ativo é parado e reconferido antes de publicar o cron", () => {
    const { raiz } = prepararRaiz();
    escrever(unidade(raiz, "frequenciapp-agenda.timer"), "# Legado.\n", 0o644);
    const cenario = criarCenario({
      temSystemctl: true,
      timersAtivos: new Set(["frequenciapp-agenda.timer"]),
    });
    const { ctx, chamadas } = criarCtx(raiz, cenario);
    const resultado = executarAgendador(ctx);
    assert.deepEqual(resultado.detalhes.timersDrenados, ["frequenciapp-agenda.timer"]);
    assert.equal(fs.existsSync(unidade(raiz, "frequenciapp-agenda.timer")), false);
    assert.match(lerCron(raiz), /agenda\.sh/);
    assert.ok(
      chamadas.some(
        ({ comando, argumentos }) =>
          path.basename(String(comando)) === "systemctl" && argumentos[0] === "disable",
      ),
    );
  });

  it("serviço ativo com timer já inativo é parado antes de publicar", () => {
    const { raiz } = prepararRaiz();
    const cenario = criarCenario({
      temSystemctl: true,
      timersAtivos: new Set(["frequenciapp-backup-banco.service"]),
    });
    const { ctx, chamadas } = criarCtx(raiz, cenario);
    const resultado = executarAgendador(ctx);
    assert.deepEqual(resultado.detalhes.timersDrenados, ["frequenciapp-backup-banco.service"]);
    assert.ok(
      chamadas.some(
        ({ comando, argumentos }) =>
          path.basename(String(comando)) === "systemctl" && argumentos[0] === "stop",
      ),
    );
    assert.match(lerCron(raiz), /backup-banco\.sh/);
  });

  it("consulta inconclusiva posterior recusa antes de qualquer parada ou remoção", () => {
    const { raiz } = prepararRaiz();
    escrever(path.join(raiz, "etc/cron.d/frequenciapp"), "# Cron anterior.\n", 0o644);
    escrever(unidade(raiz, "frequenciapp-agenda.timer"), "# Legado.\n", 0o644);
    const cenario = criarCenario({
      temSystemctl: true,
      timersAtivos: new Set(["frequenciapp-agenda.timer"]),
      consultaFalha: new Set(["frequenciapp-backup-banco.timer"]),
    });
    const { ctx, chamadas } = criarCtx(raiz, cenario);
    assert.throws(() => executarAgendador(ctx), /Não foi possível comprovar o estado do timer/);
    assert.ok(
      !chamadas.some(
        ({ comando, argumentos }) =>
          path.basename(String(comando)) === "systemctl" &&
          ["disable", "stop", "daemon-reload"].includes(argumentos[0]),
      ),
    );
    assert.equal(lerCron(raiz), "# Cron anterior.\n");
    assert.equal(fs.existsSync(unidade(raiz, "frequenciapp-agenda.timer")), true);
  });

  it("horário fora da faixa do daemon é recusado antes de escrever", () => {
    const { raiz } = prepararRaiz("AGENDA_HORARIO=61 2 * * *\n");
    const { ctx } = criarCtx(raiz, criarCenario());
    assert.throws(() => executarAgendador(ctx), /horário de agenda no cron é inválido/);
    assert.equal(fs.existsSync(path.join(raiz, "etc/cron.d/frequenciapp")), false);
  });

  it("disparo entre inspeção e desarme é reconferido e parado antes de publicar", () => {
    const { raiz } = prepararRaiz();
    const cenario = criarCenario({
      temSystemctl: true,
      timersAtivos: new Set(["frequenciapp-agenda.timer"]),
      disparoAposDesarmar: "frequenciapp-backup-banco.service",
    });
    const { ctx, chamadas } = criarCtx(raiz, cenario);
    const resultado = executarAgendador(ctx);
    assert.ok(resultado.detalhes.timersDrenados.includes("frequenciapp-backup-banco.service"));
    const indiceDisable = chamadas.findIndex(
      ({ comando, argumentos }) =>
        path.basename(String(comando)) === "systemctl" && argumentos[0] === "disable",
    );
    const indiceStop = chamadas.findIndex(
      ({ comando, argumentos }) =>
        path.basename(String(comando)) === "systemctl" && argumentos[0] === "stop",
    );
    assert.ok(indiceDisable >= 0 && indiceStop > indiceDisable);
    assert.match(lerCron(raiz), /backup-banco\.sh/);
  });

  it("recarga falha preserva o cron e a retomada recarrega antes de publicar", () => {
    const { raiz } = prepararRaiz();
    escrever(path.join(raiz, "etc/cron.d/frequenciapp"), "# Cron anterior.\n", 0o644);
    escrever(unidade(raiz, "frequenciapp-agenda.timer"), "# Legado.\n", 0o644);
    const cenario = criarCenario({ temSystemctl: true, recargaFalha: true });
    const { ctx, chamadas } = criarCtx(raiz, cenario);
    assert.throws(() => executarAgendador(ctx), /recarregar o gerenciador/);
    assert.equal(lerCron(raiz), "# Cron anterior.\n");
    assert.equal(fs.existsSync(unidade(raiz, "frequenciapp-agenda.timer")), false);
    cenario.recargaFalha = false;
    const resultado = executarAgendador(ctx);
    assert.equal(resultado.estado, "concluida");
    assert.match(lerCron(raiz), /agenda\.sh/);
    assert.equal(
      chamadas.filter(
        ({ comando, argumentos }) =>
          path.basename(String(comando)) === "systemctl" && argumentos[0] === "daemon-reload",
      ).length,
      2,
    );
  });

  it("sintaxe fora do subconjunto do parser real é recusada e o controle positivo publica", () => {
    for (const horario of ["0 2 * * SEG", "1/2 2 * * *", "*/5/2 2 * * *"]) {
      const { raiz } = prepararRaiz(`AGENDA_HORARIO=${horario}\n`);
      escrever(path.join(raiz, "etc/cron.d/frequenciapp"), "# Cron anterior.\n", 0o644);
      const { ctx } = criarCtx(raiz, criarCenario());
      assert.throws(() => executarAgendador(ctx), /horário de agenda no cron é inválido/);
      assert.equal(lerCron(raiz), "# Cron anterior.\n");
    }
    const valido = prepararRaiz("AGENDA_HORARIO=0 2 * JAN MON\n");
    const { ctx } = criarCtx(valido.raiz, criarCenario());
    executarAgendador(ctx);
    assert.match(lerCron(valido.raiz), /^0 2 \* JAN MON frequenciapp .*agenda\.sh/m);
  });

  it("CRON_TZ sonda o binário do daemon ativo (cronie) pelo caminho absoluto", () => {
    const anterior = process.env.CRON_TZ;
    process.env.CRON_TZ = "Asia/Tokyo";
    try {
      const { raiz } = prepararRaiz();
      const { ctx, chamadas } = criarCtx(
        raiz,
        criarCenario({ temSystemctl: true, cronieAtivo: true }),
      );
      executarAgendador(ctx);
      const sondagem = chamadas.find(({ comando }) => path.basename(String(comando)) === "strings");
      assert.ok(sondagem);
      assert.ok(path.isAbsolute(sondagem.argumentos[0]));
      assert.equal(sondagem.argumentos[0], path.join(raiz, "proc", "707", "exe"));
      assert.match(lerCron(raiz), /^CRON_TZ=Asia\/Tokyo$/m);
    } finally {
      if (anterior === undefined) delete process.env.CRON_TZ;
      else process.env.CRON_TZ = anterior;
    }
  });

  it("recusa unidade ativa sem processo principal e concorrente inconclusivo", () => {
    for (const cenario of ["sem-pid", "timeout"]) {
      const { raiz } = prepararRaiz();
      const anterior = "# Cron anterior.\n";
      escrever(path.join(raiz, "etc/cron.d/frequenciapp"), anterior, 0o644);
      const daemonsAtivos = new Map([["cron", cenario === "sem-pid" ? "0\n" : "707\n"]]);
      const { ctx } = criarCtx(raiz, criarCenario({ temSystemctl: true, daemonsAtivos }));
      if (cenario === "timeout") {
        const executar = ctx.executar;
        ctx.executar = (comando, args, opcoes) =>
          args[0] === "is-active" && args[1] === "cronie"
            ? { status: null, stdout: "", error: { code: "ETIMEDOUT" } }
            : executar(comando, args, opcoes);
      }
      assert.throws(() => executarAgendador(ctx), /daemon de cron.*inconclusiv/);
      assert.equal(lerCron(raiz), anterior);
    }
  });

  it("recusa dois daemons ativos distintos antes de trocar a agenda", () => {
    const { raiz } = prepararRaiz();
    const anterior = "# Cron anterior.\n";
    escrever(path.join(raiz, "etc/cron.d/frequenciapp"), anterior, 0o644);
    const daemonsAtivos = new Map([
      ["cron", "707\n"],
      ["cronie", "708\n"],
    ]);
    const { ctx } = criarCtx(raiz, criarCenario({ temSystemctl: true, daemonsAtivos }));
    assert.throws(() => executarAgendador(ctx), /mais de uma instância de cron ativa/);
    assert.equal(lerCron(raiz), anterior);
  });

  it("job pendente da fila é cancelado e reconferido antes de publicar", () => {
    const { raiz } = prepararRaiz();
    const cenario = criarCenario({
      temSystemctl: true,
      jobsPendentes: new Map([["77", "frequenciapp-backup-banco.service"]]),
    });
    const { ctx, chamadas } = criarCtx(raiz, cenario);
    const resultado = executarAgendador(ctx);
    assert.equal(resultado.estado, "concluida");
    assert.equal(cenario.jobsPendentes.size, 0);
    assert.ok(
      chamadas.some(
        ({ comando, argumentos }) =>
          path.basename(String(comando)) === "systemctl" &&
          argumentos[0] === "cancel" &&
          argumentos[1] === "77",
      ),
    );
    assert.match(lerCron(raiz), /backup-banco\.sh/);
  });

  it("preserva o cron se parar um job não parou o serviço iniciado", () => {
    const { raiz } = prepararRaiz();
    const anterior = "# Cron anterior.\n";
    escrever(path.join(raiz, "etc/cron.d/frequenciapp"), anterior, 0o644);
    const servico = "frequenciapp-backup-banco.service";
    const cenario = criarCenario({
      temSystemctl: true,
      jobsPendentes: new Map([["77", servico]]),
      servicoIniciaAoCancelar: servico,
    });
    const { ctx } = criarCtx(raiz, cenario);
    assert.throws(() => executarAgendador(ctx), /continua em execução/);
    assert.equal(lerCron(raiz), anterior);
  });

  it("não cancela jobs fora do inventário mesmo com o mesmo prefixo", () => {
    const { raiz } = prepararRaiz();
    const jobs = new Map([["78", "frequenciapp-outro.service"]]);
    const { ctx } = criarCtx(raiz, criarCenario({ temSystemctl: true, jobsPendentes: jobs }));
    assert.equal(executarAgendador(ctx).estado, "concluida");
    assert.equal(jobs.get("78"), "frequenciapp-outro.service");
  });

  it("rejeita ESTADO_DIR vazio antes de publicar o produtor legado", () => {
    const { raiz } = prepararRaiz('ESTADO_DIR=""\n');
    const anterior = "# Cron anterior.\n";
    escrever(path.join(raiz, "etc/cron.d/frequenciapp"), anterior, 0o644);
    const { ctx } = criarCtx(raiz, criarCenario());
    assert.throws(() => executarAgendador(ctx), /ESTADO_DIR configurado está vazio/);
    assert.equal(lerCron(raiz), anterior);
  });

  it("corrige o modo do cron mesmo com conteúdo idêntico", () => {
    const { raiz } = prepararRaiz();
    const { ctx } = criarCtx(raiz, criarCenario());
    executarAgendador(ctx);
    const arquivo = path.join(raiz, "etc/cron.d/frequenciapp");
    const conteudo = lerCron(raiz);
    fs.chmodSync(arquivo, 0o664);
    assert.equal(executarAgendador(ctx).detalhes.semMudancas, false);
    assert.equal(fs.statSync(arquivo).mode & 0o777, 0o644);
    assert.equal(lerCron(raiz), conteudo);
  });

  it("preserva a agenda se o Node não é acessível no PATH do cron", () => {
    const { raiz } = prepararRaiz();
    const anterior = "# Cron anterior.\n";
    escrever(path.join(raiz, "etc/cron.d/frequenciapp"), anterior, 0o644);
    const { ctx } = criarCtx(raiz, criarCenario({ semNodeNoCron: true }));
    assert.throws(() => executarAgendador(ctx), /Node.js.*PATH do cron/);
    assert.equal(lerCron(raiz), anterior);
  });

  it("não agenda planilhas na retomada direta sem opt-in", () => {
    const { raiz } = prepararRaiz();
    const { ctx } = criarCtx(raiz, criarCenario());
    executarAgendador(ctx);
    assert.doesNotMatch(lerCron(raiz), /backup-planilhas\.sh/);
  });

  it("não sobrescreve um opt-out de planilhas quando a retomada pula ambiente", () => {
    const { raiz, caminhos } = prepararRaiz("BACKUP_PLANILHAS_HABILITADO=true\n");
    fs.appendFileSync(caminhos.appEnv, "BACKUP_PLANILHAS_HABILITADO=false\n");
    const { ctx } = criarCtx(raiz, criarCenario());
    executarAgendador(ctx);
    assert.doesNotMatch(lerCron(raiz), /backup-planilhas\.sh/);
  });

  it("não declara a agenda preservada se a escrita falha após o rename", () => {
    const { raiz } = prepararRaiz();
    const anterior = "# Cron anterior.\n";
    escrever(path.join(raiz, "etc/cron.d/frequenciapp"), anterior, 0o644);
    const { ctx } = criarCtx(raiz, criarCenario());
    ctx.prepararArquivoAtomico = (caminho, conteudo, opcoes) => {
      const preparado = prepararArquivoAtomico(caminho, conteudo, opcoes);
      return {
        ...preparado,
        publicar() {
          preparado.publicar();
          throw new Error("sincronização simulada");
        },
      };
    };
    assert.throws(() => executarAgendador(ctx), /arquivo pode já ter sido trocado/);
    assert.match(lerCron(raiz), /backup-banco\.sh/);
    assert.equal(
      fs.readFileSync(path.join(ctx.caminhos.estadoDir, "cron-anterior.txt"), "utf8"),
      anterior,
    );
  });

  it("preserva cron e unidades quando o destino de logrotate não é regular", () => {
    const { raiz } = prepararRaiz();
    const anterior = "# Cron anterior.\n";
    escrever(path.join(raiz, "etc/cron.d/frequenciapp"), anterior, 0o644);
    const timer = "frequenciapp-agenda.timer";
    escrever(unidade(raiz, timer), "# Legado.\n");
    const arquivo = path.join(raiz, "etc/logrotate.d/frequenciapp");
    const alvo = `${arquivo}.local`;
    escrever(alvo, "# Ajuste local.\n");
    fs.symlinkSync(alvo, arquivo);
    const { ctx, chamadas } = criarCtx(
      raiz,
      criarCenario({ temSystemctl: true, timersAtivos: new Set([timer]) }),
    );
    assert.throws(() => executarAgendador(ctx), /logrotate.*não é regular/);
    assert.equal(lerCron(raiz), anterior);
    assert.equal(fs.readFileSync(unidade(raiz, timer), "utf8"), "# Legado.\n");
    assert.ok(!chamadas.some(({ argumentos }) => argumentos[0] === "disable"));
  });

  it("recusa env-files inacessíveis à conta agendada e preserva a agenda", () => {
    const { raiz } = prepararRaiz();
    const anterior = "# Cron anterior.\n";
    escrever(path.join(raiz, "etc/cron.d/frequenciapp"), anterior, 0o644);
    const { ctx } = criarCtx(raiz, criarCenario({ envIlegivel: true }));
    assert.throws(() => executarAgendador(ctx), /ler os arquivos de ambiente/);
    assert.equal(lerCron(raiz), anterior);
  });

  it("não interrompe o atualizador legado nem publica cron com atualização pendente", () => {
    const atualizador = "frequenciapp-atualizar.service";
    const timer = "frequenciapp-agenda.timer";
    for (const fase of ["ativo", "job", "marcador", "disparo"]) {
      const { raiz, caminhos } = prepararRaiz();
      const anterior = "# Cron anterior.\n";
      escrever(caminhos.cronFrequenciapp, anterior, 0o644);
      escrever(unidade(raiz, atualizador), "# Atualizador.\n");
      escrever(unidade(raiz, timer), "# Agenda.\n");
      if (fase === "marcador")
        escrever(path.join(caminhos.estadoDir, "atualizacao-manual-pendente.json"), "{}\n");
      const cenario = criarCenario({
        temSystemctl: true,
        timersAtivos: new Set(fase === "ativo" ? [timer, atualizador] : [timer]),
        jobsPendentes: new Map(fase === "job" ? [["901", atualizador]] : []),
        disparoAposDesarmar: fase === "disparo" ? atualizador : null,
      });
      const { ctx, chamadas } = criarCtx(raiz, cenario);
      assert.throws(() => executarAgendador(ctx), /atualiza(?:ção|dor)/i, fase);
      assert.equal(lerCron(raiz), anterior, fase);
      assert.ok(fs.existsSync(unidade(raiz, timer)), fase);
      assert.ok(
        !chamadas.some(
          ({ argumentos }) => argumentos[0] === "stop" && argumentos[1] === atualizador,
        ),
        fase,
      );
      assert.ok(!chamadas.some(({ argumentos }) => argumentos[0] === "cancel"), fase);
      if (fase !== "disparo") assert.ok(cenario.timersAtivos.has(timer), fase);
    }
  });

  it("recusa substituir cron montado como arquivo antes do desarme", () => {
    const { raiz, caminhos } = prepararRaiz();
    const timer = "frequenciapp-agenda.timer";
    const anterior = "# Cron anterior.\n";
    escrever(unidade(raiz, timer), "# Agenda legada.\n");
    const destino = path.join(path.dirname(caminhos.cronFrequenciapp), "cron local");
    escrever(destino, anterior, 0o644);
    const cenario = criarCenario({ temSystemctl: true, timersAtivos: new Set([timer]) });
    const { ctx, chamadas } = criarCtx(raiz, cenario);
    ctx.caminhos.cronFrequenciapp = destino;
    ctx.lerMontagens = () =>
      `88 30 0:42 /cron ${destino.replaceAll(" ", "\\040")} ro,relatime - tmpfs tmpfs rw\n`;
    assert.throws(() => executarAgendador(ctx), /arquivo do cron é um ponto de montagem/);
    assert.ok(cenario.timersAtivos.has(timer));
    assert.equal(fs.readFileSync(destino, "utf8"), anterior);
    assert.ok(!chamadas.some(({ argumentos }) => argumentos[0] === "disable"));
  });

  it("não desarma a agenda se o diretório do cron não permite preparar o temporário", () => {
    const { raiz, caminhos } = prepararRaiz();
    const timer = "frequenciapp-agenda.timer";
    escrever(unidade(raiz, timer), "# Agenda legada.\n");
    const cenario = criarCenario({ temSystemctl: true, timersAtivos: new Set([timer]) });
    const { ctx, chamadas } = criarCtx(raiz, cenario);
    ctx.prepararArquivoAtomico = (destino) => {
      assert.equal(destino, caminhos.cronFrequenciapp);
      throw Object.assign(new Error("Somente leitura"), { code: "EROFS" });
    };
    assert.throws(() => executarAgendador(ctx), /preparar a escrita do cron/);
    assert.ok(cenario.timersAtivos.has(timer));
    assert.ok(fs.existsSync(unidade(raiz, timer)));
    assert.equal(fs.existsSync(caminhos.cronFrequenciapp), false);
    assert.ok(!chamadas.some(({ argumentos }) => argumentos[0] === "disable"));
  });

  it("preserva a agenda legada quando qualquer fragmento ou destino da troca é inválido", () => {
    for (const tipo of ["fragmento", "diretorio-cron", "recibo"]) {
      const { raiz, caminhos } = prepararRaiz();
      const timer = "frequenciapp-agenda.timer";
      const servico = "frequenciapp-agenda.service";
      const anterior = "# Cron anterior.\n";
      escrever(caminhos.cronFrequenciapp, anterior, 0o644);
      escrever(unidade(raiz, timer), "# Timer.\n");
      escrever(unidade(raiz, servico), "# Serviço.\n");
      if (tipo === "fragmento") fs.mkdirSync(unidade(raiz, "frequenciapp-falha@.service"));
      if (tipo === "diretorio-cron") {
        const dir = path.dirname(caminhos.cronFrequenciapp);
        fs.renameSync(dir, `${dir}.local`);
        fs.symlinkSync(`${dir}.local`, dir);
      }
      if (tipo === "recibo") fs.mkdirSync(path.join(caminhos.estadoDir, "cron-anterior.txt"));
      const cenario = criarCenario({ temSystemctl: true, timersAtivos: new Set([timer]) });
      const { ctx, chamadas } = criarCtx(raiz, cenario);
      assert.throws(() => executarAgendador(ctx), /regular/);
      assert.ok(cenario.timersAtivos.has(timer), tipo);
      assert.ok(fs.existsSync(unidade(raiz, timer)), tipo);
      assert.ok(fs.existsSync(unidade(raiz, servico)), tipo);
      assert.equal(lerCron(raiz), anterior, tipo);
      assert.ok(
        !chamadas.some(({ argumentos }) =>
          ["disable", "stop", "daemon-reload"].includes(argumentos[0]),
        ),
        tipo,
      );
    }
  });

  it("valida o ambiente com o validador operacional antes de publicar, sem revelar valores", () => {
    for (const ruim of [true, false]) {
      const extra = ruim
        ? `\nlinha sem atribuição ${SEGREDO}\n`
        : "\nexport BACKUP_PLANILHAS_HABILITADO=false\n";
      const { raiz, caminhos } = prepararRaiz(extra);
      const anterior = "# Cron anterior.\n";
      escrever(caminhos.cronFrequenciapp, anterior, 0o644);
      const { ctx } = criarCtx(raiz, criarCenario({ nodeReal: true }));
      if (ruim) {
        assert.throws(
          () => executarAgendador(ctx),
          (erro) => {
            assert.match(erro.message, /validador.*ambiente/);
            assert.doesNotMatch(JSON.stringify(erro), new RegExp(SEGREDO));
            return true;
          },
        );
        assert.equal(lerCron(raiz), anterior);
      } else {
        assert.equal(executarAgendador(ctx).estado, "concluida");
        assert.match(lerCron(raiz), /backup-banco\.sh/);
        assert.doesNotMatch(lerCron(raiz), /backup-planilhas\.sh/);
      }
    }
  });

  it("recusa zona inexistente mesmo com suporte a CRON_TZ", () => {
    const anterior = process.env.CRON_TZ;
    process.env.CRON_TZ = "Invalido/Comprovacao";
    try {
      const { raiz } = prepararRaiz();
      escrever(path.join(raiz, "etc/cron.d/frequenciapp"), "# Cron anterior.\n", 0o644);
      const { ctx } = criarCtx(raiz, criarCenario({ temSystemctl: true }));
      assert.throws(() => executarAgendador(ctx), /zona de CRON_TZ/);
      assert.equal(lerCron(raiz), "# Cron anterior.\n");
    } finally {
      if (anterior === undefined) delete process.env.CRON_TZ;
      else process.env.CRON_TZ = anterior;
    }
  });

  it("publica com OpenRC ativo mesmo com um cliente systemctl sem barramento", () => {
    const { raiz } = prepararRaiz();
    const { ctx, chamadas } = criarCtx(
      raiz,
      criarCenario({ temSystemctl: true, temOpenRc: true, semBarramento: true }),
    );
    ctx.deteccao = { iniciador: "openrc" };
    assert.equal(executarAgendador(ctx).estado, "concluida");
    assert.match(lerCron(raiz), /backup-banco\.sh/);
    assert.ok(chamadas.some(({ comando }) => comando === "rc-service"));
    assert.ok(
      chamadas.some(
        ({ comando, argumentos }) =>
          path.basename(comando) === "systemctl" && argumentos[0] === "show-environment",
      ),
    );
    assert.ok(
      !chamadas.some(
        ({ comando, argumentos }) =>
          path.basename(comando) === "systemctl" && argumentos[0] !== "show-environment",
      ),
    );
  });

  it("consulta inconclusiva à fila de jobs recusa sem publicar", () => {
    const { raiz } = prepararRaiz();
    escrever(path.join(raiz, "etc/cron.d/frequenciapp"), "# Cron anterior.\n", 0o644);
    const cenario = criarCenario({ temSystemctl: true, listaJobsFalha: true });
    const { ctx } = criarCtx(raiz, cenario);
    assert.throws(() => executarAgendador(ctx), /comprovar a fila de jobs/);
    assert.equal(lerCron(raiz), "# Cron anterior.\n");
  });

  it("retomada direta na etapa recusa script ausente com a agenda anterior intacta", () => {
    const { raiz, caminhos } = prepararRaiz();
    escrever(path.join(raiz, "etc/cron.d/frequenciapp"), "# Cron anterior.\n", 0o644);
    escrever(unidade(raiz, "frequenciapp-agenda.timer"), "# Legado.\n", 0o644);
    fs.unlinkSync(path.join(caminhos.appDir, "scripts/servidor/agenda.sh"));
    const { ctx } = criarCtx(raiz, criarCenario());
    assert.throws(() => executarAgendador(ctx), /agenda\.sh não existe/);
    assert.equal(lerCron(raiz), "# Cron anterior.\n");
    assert.equal(fs.existsSync(unidade(raiz, "frequenciapp-agenda.timer")), true);
  });

  it("formato de backup go recusa a linha legada sem publicar o cron", () => {
    const { raiz, caminhos } = prepararRaiz();
    escrever(path.join(raiz, "etc/cron.d/frequenciapp"), "# Cron anterior.\n", 0o644);
    escrever(path.join(caminhos.estadoDir, "formato-backup.json"), '{"versao":1,"formato":"go"}\n');
    const { ctx } = criarCtx(raiz, criarCenario());
    assert.throws(() => executarAgendador(ctx), /produtor legado, que recusa esse formato/);
    assert.equal(lerCron(raiz), "# Cron anterior.\n");
  });

  it("horário inválido com campo a mais recusa antes de escrever", () => {
    const { raiz } = prepararRaiz("AGENDA_HORARIO=30 2 * * * root /bin/evil\n");
    const { ctx } = criarCtx(raiz, criarCenario());
    assert.throws(() => executarAgendador(ctx), /horário de agenda no cron é inválido/);
    assert.equal(fs.existsSync(path.join(raiz, "etc/cron.d/frequenciapp")), false);
  });

  it("sem timedatectl usa /etc/timezone e recusa fuso divergente", () => {
    const { raiz } = prepararRaiz();
    escrever(path.join(raiz, "etc/timezone"), "America/Fortaleza\n");
    const { ctx } = criarCtx(raiz, criarCenario({ temTimedatectl: false }));
    assert.equal(executarAgendador(ctx).estado, "concluida");

    const divergente = prepararRaiz();
    escrever(path.join(divergente.raiz, "etc/timezone"), "America/Sao_Paulo\n");
    const ctxDivergente = criarCtx(divergente.raiz, criarCenario({ temTimedatectl: false })).ctx;
    assert.throws(() => executarAgendador(ctxDivergente), /fuso do host é America\/Sao_Paulo/);
  });

  it("perfil com controlador continua pulando esta etapa", () => {
    const { raiz } = prepararRaiz();
    const { ctx } = criarCtx(raiz, criarCenario({ configuracao: { perfil: "controlador" } }));
    const resultado = agendador.executar(ctx);
    assert.equal(resultado.estado, "pulada");
    assert.equal(fs.existsSync(path.join(raiz, "etc/cron.d/frequenciapp")), false);
  });
});
