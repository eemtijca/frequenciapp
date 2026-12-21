// Testa o estágio par-ativo do agendador, restrito a execução explícita e a um par com backup.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, it } from "node:test";
import { criarDaemonCron } from "./fixtures/daemon-cron.mjs";
import { principal } from "../../scripts/instalador/cli.mjs";
import * as agendador from "../../scripts/instalador/passos/agendador.mjs";
import * as ambiente from "../../scripts/instalador/passos/ambiente.mjs";
import * as backupInicial from "../../scripts/instalador/passos/backup-inicial.mjs";
import * as compose from "../../scripts/instalador/passos/compose.mjs";
import { executarAplicacao, ordemEtapasPara } from "../../scripts/instalador/executor.mjs";
import { executar as preflight } from "../../scripts/instalador/passos/preflight.mjs";
import {
  estadoInicial,
  gravarArquivoAtomico,
  gravarEstado,
  lerEstado,
} from "../../scripts/instalador/estado.mjs";
import { resolverProxy } from "../../scripts/instalador/configuracao-proxy.mjs";
import { caminhosExecutor } from "../../scripts/instalador/manutencao-executor.mjs";
import { caminhosOperacao } from "../../scripts/instalador/passos/contexto.mjs";
import { formatoConfigurado } from "../../scripts/servidor/backup-compat.mjs";
import { identidadeCompose } from "../../scripts/servidor/identidade.mjs";

const RAIZ = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const REVISAO = "0123456789abcdef0123456789abcdef01234567";
const DIRETORIOS = [];

function temporario() {
  const diretorio = fs.mkdtempSync(path.join(os.tmpdir(), "frequenciapp-par-ativo-"));
  DIRETORIOS.push(diretorio);
  return diretorio;
}

function escrever(caminho, conteudo, modo = 0o600) {
  fs.mkdirSync(path.dirname(caminho), { recursive: true });
  fs.writeFileSync(caminho, conteudo);
  try {
    fs.chmodSync(caminho, modo);
  } catch {
    // O sistema de arquivos de teste pode não aplicar o modo.
  }
}

function hash(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function ok(stdout = "") {
  return { status: 0, stdout, stderr: "", erro: null };
}

function falha(stderr = "") {
  return { status: 1, stdout: "", stderr, erro: null };
}

function prepararRaiz() {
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
  escrever(caminhos.appEnv, "TZ_APP=America/Fortaleza\n");
  escrever(
    caminhos.opsEnv,
    [
      "BACKUP_PLANILHAS_HABILITADO=true",
      "BACKUP_HABILITADO=true",
      "TZ_APP=America/Fortaleza",
      "",
    ].join("\n"),
  );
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
  criarDaemonCron(raiz, "cron");
  escrever(path.join(raiz, "proc", "1", "comm"), "init\n");
  fs.copyFileSync(
    path.join(RAIZ, "scripts/servidor/ambiente-seguro.mjs"),
    path.join(caminhos.appDir, "scripts/servidor/ambiente-seguro.mjs"),
  );
  return { raiz, caminhos };
}

function criarParAtivo(
  raiz,
  {
    comandos = ["versao", "backup", "validar-config", "situacao"],
    subcomandos = null,
    versaoFalha = false,
    habilitada = false,
    destino = path.join(raiz, "remoto/banco"),
    adocao,
    projeto = adocao?.projeto ?? "frequenciapp-teste",
    prepararAmbiente = true,
  } = {},
) {
  const caminhos = caminhosExecutor(raiz, adocao);
  const app = caminhosOperacao(raiz, { diretorioFonte: "/opt/frequenciapp" }, true);
  const estadoExecutor = path.join(
    raiz,
    `var/lib/frequenciapp-manutencao${adocao ? `-${projeto}` : ""}`,
  );
  fs.mkdirSync(estadoExecutor, { recursive: true, mode: 0o700 });
  const caminhoTrava = path.join(estadoExecutor, "manutencao.lock");
  escrever(caminhoTrava, "");
  escrever(path.join(app.appDir, "compose.yml"), "services: {}\n");
  const remoto = `destino:${destino}`;
  const arquivoRclone = path.join(app.configDir, "rclone.conf");
  const destinatario = "age1exemplo000000000000000000000000000000000000000000000";
  const arquivoAge = path.join(app.configDir, "age.pub");
  escrever(arquivoAge, `${destinatario}\n`);
  escrever(arquivoRclone, "[destino]\ntype=local\n");
  if (prepararAmbiente)
    fs.appendFileSync(
      app.opsEnv,
      [
        "COMPOSE_ARQUIVOS=compose.yml",
        "BACKUP_CRIPTOGRAFIA=age",
        `BACKUP_AGE_DESTINATARIOS=${arquivoAge}`,
        `BACKUP_AGE_DESTINATARIOS_SHA256=${hash(fs.readFileSync(arquivoAge))}`,
        `BACKUP_REMOTO=${remoto}`,
        `BACKUP_RCLONE_CONFIG=${arquivoRclone}`,
        "BACKUP_EXIGIR_REMOTO=true",
        "",
      ].join("\n"),
    );
  fs.mkdirSync(path.join(raiz, "remoto/banco"), { recursive: true, mode: 0o700 });
  const binario = Buffer.from("#!/bin/sh\nexit 0\n");
  const config = Buffer.from(
    `${JSON.stringify({
      esquema: 1,
      diretorioCompose: app.appDir,
      arquivosCompose: ["compose.yml"],
      arquivoEnvCompose: app.appEnv,
      arquivoEnvOperacao: app.opsEnv,
      projeto,
      servicoBanco: "db",
      nomeBanco: "frequencia",
      usuarioBanco: "frequencia",
      usuarioRestauracao: "qa_restaurador",
      diretorioBackup: app.backupBancoDir,
      diretorioEstado: estadoExecutor,
      remoto,
      arquivoRclone,
      caminhoTrava,
      cifra: {
        tipo: "age",
        destinatario,
      },
      atualizacao: {
        habilitada,
        canal: "release",
        release: "ultima",
        referenciaMain: "origin/main",
        permitirMigracoes: false,
        imagem: "exemplo/frequenciapp",
      },
    })}\n`,
  );
  const versaoId = `${REVISAO}-${hash(`${hash(binario)}:${hash(config)}`).slice(0, 16)}`;
  const diretorio = path.join(caminhos.versoes, versaoId);
  fs.mkdirSync(diretorio, { recursive: true, mode: 0o755 });
  fs.chmodSync(diretorio, 0o755);
  escrever(path.join(diretorio, "frequenciapp-manutencao"), binario, 0o555);
  escrever(path.join(diretorio, "manutencao.json"), config, 0o600);
  const manifesto = {
    esquema: 1,
    revisao: REVISAO,
    binario: { arquivo: "frequenciapp-manutencao", sha256: hash(binario) },
    config: { arquivo: "manutencao.json", sha256: hash(config) },
  };
  escrever(
    path.join(diretorio, "manifesto.json"),
    `${JSON.stringify(manifesto, null, 2)}\n`,
    0o600,
  );
  fs.mkdirSync(caminhos.base, { recursive: true, mode: 0o755 });
  fs.symlinkSync(path.join("versoes", versaoId), caminhos.atual);
  return {
    caminhos,
    diretorio,
    caminhoTrava,
    binario: path.join(diretorio, "frequenciapp-manutencao"),
    remoto,
    comandos,
    subcomandos,
    versaoFalha,
  };
}

function criarCtx(raiz, { configuracao = {}, par = null, estagioCron } = {}) {
  const caminhos = caminhosOperacao(raiz, { diretorioFonte: "/opt/frequenciapp" }, true);
  const chamadas = [];
  const config = {
    perfil: "simples",
    fuso: "America/Fortaleza",
    proxy: "nginx",
    tls: "acme",
    canalAtualizacao: "release",
    refAtualizacao: "",
    habilitarAtualizacoes: false,
    ...(estagioCron !== undefined ? { estagioCron } : {}),
    ...configuracao,
  };
  const ctx = {
    raiz,
    modoTeste: true,
    sim: true,
    uid: process.geteuid(),
    usuarioServico: "frequenciapp",
    configuracao: config,
    caminhos,
    permitirInstavel: false,
    permitirFusoDivergente: false,
    raizRepositorio: RAIZ,
    gravarArquivoAtomico,
    comandoExiste: (nome) => {
      if (nome === "timedatectl") return true;
      if (nome === "crontab") return true;
      if (nome === "cron") return true;
      if (nome === "crond") return false;
      if (nome === "rc-service") return true;
      if (nome === "id") return true;
      if (nome === "date") return true;
      if (nome === "systemctl") return false;
      return false;
    },
    executar: (comando, argumentos = [], opcoes = {}) => {
      chamadas.push({ comando, argumentos, opcoes });
      const nome = path.basename(String(comando));
      if (nome === "timedatectl") return ok("Timezone=America/Fortaleza\n");
      if (nome === "date") return ok("America/Fortaleza\n");
      if (nome === "rc-service") {
        if (argumentos[0] === "--exists") {
          return argumentos[1] === "cron" ? ok() : falha();
        }
        return argumentos[0] === "cron" ? ok(" * status: started\n") : falha();
      }
      if (nome === "id") {
        if (argumentos[0] === "-nG") return ok("frequenciapp docker");
        return ok("1000\n");
      }
      if (nome === "setpriv") return ok();
      if (nome === "rclone" && argumentos.includes("listremotes")) {
        return ok(argumentos.includes("--long") ? "destino: local\n" : "destino:\n");
      }
      if (
        nome === "docker" &&
        argumentos[0] === "info" &&
        argumentos.includes("{{.ServerVersion}}")
      ) {
        return ok("29.0.0\n");
      }
      if (nome === "docker" && argumentos[0] === "compose" && argumentos.includes("--format")) {
        return ok(
          JSON.stringify({
            name: "frequenciapp-teste",
            services: {
              db: { environment: { POSTGRES_DB: "frequencia", POSTGRES_USER: "frequencia" } },
            },
          }),
        );
      }
      if (nome === "frequenciapp-manutencao") {
        const [comandoPar] = argumentos;
        if (comandoPar === "versao" && par?.versaoFalha) return falha("falha na versão");
        if (!["versao", "validar-config", "situacao", "backup"].includes(comandoPar))
          return falha();
        if (comandoPar === "backup") assert.ok(argumentos.includes("--simular"));
        return ok(
          `${JSON.stringify({
            esquema: 1,
            ok: true,
            comando: comandoPar,
            codigo: 0,
            motivo: "ok",
            mensagem: "ok",
            dados:
              comandoPar === "versao"
                ? {
                    revisao: REVISAO,
                    comandos: par?.comandos ?? [],
                    ...(par?.subcomandos ? { subcomandos: par.subcomandos } : {}),
                  }
                : comandoPar === "situacao"
                  ? { config: argumentos[2] }
                  : { simulado: comandoPar === "backup" },
          })}\n`,
        );
      }
      return ok("");
    },
    ambienteBase: {
      PATH: `${path.join(raiz, "bin")}:${process.env.PATH ?? ""}`,
      HOME: os.tmpdir(),
      TMPDIR: os.tmpdir(),
    },
  };
  return { ctx, chamadas };
}

function lerCron(raiz) {
  return fs.readFileSync(path.join(raiz, "etc/cron.d/frequenciapp"), "utf8");
}

function configuracaoRetomada(extras = {}) {
  return {
    perfil: "simples",
    canal: "release",
    tag: "v1.0.0",
    dominio: "frequencia.teste",
    emailAcme: "admin@escola.teste",
    emailAdmin: "direcao@escola.teste",
    fuso: "America/Fortaleza",
    proxy: "nginx",
    tls: "acme",
    portaHttp: 80,
    portaHttps: 443,
    modoBackup: "compose",
    criptografia: "gpg",
    destinatarioGpg: "A".repeat(40),
    canalAtualizacao: "release",
    refAtualizacao: "",
    habilitarAtualizacoes: false,
    diretorioFonte: "/opt/frequenciapp",
    ...extras,
  };
}

it("permite preparar o primeiro par com checkout pré-clonado e cron final", () => {
  const { raiz } = prepararRaiz();
  const { ctx } = criarCtx(raiz, { configuracao: configuracaoRetomada(), estagioCron: "final" });
  const { caminhos } = ctx;
  for (const arquivo of [caminhos.appEnv, caminhos.opsEnv]) fs.unlinkSync(arquivo);
  fs.mkdirSync(path.join(caminhos.appDir, ".git"), { mode: 0o700 });
  fs.chmodSync(caminhos.lockDir, 0o700);
  Object.assign(ctx, {
    estadoResultado: { presente: false, estado: null, avisos: [] },
    ordemEtapas: ordemEtapasPara("simples"),
    deteccao: { tier: 1, gerenciador: "apt", iniciador: "openrc" },
    lerDisco: () => ({ livreBytes: 10 * 1024 ** 3 }),
    memoriaTotal: () => 4 * 1024 ** 3,
  });
  const resultado = preflight(ctx, { inicio: 0 });
  assert.equal(resultado.detalhes.backupInicialExecutor, true);
  assert.equal(fs.existsSync(caminhosExecutor(raiz).atual), false);
  assert.equal(fs.existsSync(caminhos.cronFrequenciapp), false);
  // A falta de estado do instalador não prova que um host com env existente é limpo.
  escrever(caminhos.appEnv, "TZ_APP=America/Fortaleza\n");
  assert.throws(() => preflight(ctx, { inicio: 0 }), /par ativo/);
});

it("não confunde inventário indisponível do Docker com instalação nova", () => {
  const { raiz } = prepararRaiz();
  const { ctx } = criarCtx(raiz, { configuracao: configuracaoRetomada(), estagioCron: "final" });
  const { caminhos } = ctx;
  for (const arquivo of [caminhos.appEnv, caminhos.opsEnv]) fs.unlinkSync(arquivo);
  fs.chmodSync(caminhos.lockDir, 0o700);
  Object.assign(ctx, {
    estadoResultado: { presente: false, estado: null, avisos: [] },
    ordemEtapas: ordemEtapasPara("simples"),
    deteccao: { tier: 1, gerenciador: "apt", iniciador: "openrc" },
    lerDisco: () => ({ livreBytes: 10 * 1024 ** 3 }),
    memoriaTotal: () => 4 * 1024 ** 3,
  });
  const existe = ctx.comandoExiste;
  ctx.comandoExiste = (nome) => nome === "docker" || existe(nome);
  const executar = ctx.executar;
  ctx.executar = (cmd, args, opcoes) =>
    cmd === "docker" && args[0] === "ps"
      ? falha("daemon de laboratório parado")
      : executar(cmd, args, opcoes);
  assert.throws(() => preflight(ctx, { inicio: 0 }), /inventário do Docker local/);
  assert.equal(fs.existsSync(caminhos.identidade), false);
  assert.equal(fs.existsSync(caminhosExecutor(raiz).atual), false);
  assert.equal(fs.existsSync(caminhos.cronFrequenciapp), false);
});

it("reconfere o inventário após o bootstrap e não inicia pilha sobre volume preexistente", () => {
  const { raiz } = prepararRaiz();
  const { ctx } = criarCtx(raiz, { configuracao: configuracaoRetomada(), estagioCron: "final" });
  const { caminhos } = ctx;
  ctx.backupInicialExecutor = true;
  ctx.estadoResultado = { presente: false };
  const nome = `${caminhos.projetoCompose}_pgdata`;
  let volume = nome;
  const chamadas = [];
  ctx.executar = (comando, args) => {
    chamadas.push([comando, ...args]);
    if (comando === "docker" && args[0] === "volume" && !args.includes("--filter")) {
      return ok(volume ? `${volume}\n` : "");
    }
    if (args.includes("--format") && args.includes("config")) {
      return ok(
        JSON.stringify({
          name: caminhos.projetoCompose,
          services: { app: { environment: { MIGRAR_NA_PARTIDA: "false" } } },
          volumes: { pgdata: { name: nome } },
        }),
      );
    }
    return ok();
  };
  assert.throws(() => compose.executar(ctx), /projeto já contém recursos/);
  assert.equal(
    chamadas.some((args) => args.includes("up") || args.includes("--adotar")),
    false,
  );
  assert.equal(fs.existsSync(caminhos.cronFrequenciapp), false);

  volume = "vizinho_pgdata";
  assert.equal(compose.executar(ctx).estado, "concluida");
  assert.equal(chamadas.filter((args) => args.includes("up")).length, 1);
  assert.equal(
    chamadas.some((args) => args.includes("up") && args.includes("--remove-orphans")),
    false,
  );
});

it("preserva o primeiro backup Go ao retomar depois do agendador", () => {
  const { raiz } = prepararRaiz();
  const configuracao = configuracaoRetomada({ estagioCron: "final" });
  const { ctx } = criarCtx(raiz, { configuracao });
  const estado = estadoConcluido(configuracao, { preflightCron: "final", agendadorCron: "final" });
  estado.etapas.find(({ id }) => id === "preflight").detalhes.backupInicialExecutor = true;
  estado.etapas.find(({ id }) => id === "backup-inicial").detalhes.backup = true;
  escrever(
    path.join(ctx.caminhos.estadoDir, "formato-backup.json"),
    '{"versao":1,"formato":"go"}\n',
  );
  Object.assign(ctx, {
    estado,
    estadoResultado: { presente: true, estado, avisos: [] },
    ordemEtapas: ordemEtapasPara("simples"),
    deteccao: { tier: 1, gerenciador: "apt", iniciador: "openrc" },
    lerDisco: () => ({ livreBytes: 10 * 1024 ** 3 }),
    memoriaTotal: () => 4 * 1024 ** 3,
  });
  fs.chmodSync(ctx.caminhos.lockDir, 0o700);
  gravarAmbienteProxy(ctx.caminhos, configuracao);
  const resultado = preflight(ctx, {
    incluiAgendador: false,
    inicio: ctx.ordemEtapas.indexOf("firewall"),
  });
  assert.equal(resultado.detalhes.backupInicialExecutor, true);
});

it("retoma a conferência do primeiro conjunto Go sem produzir outro", () => {
  const { raiz, caminhos } = prepararRaiz();
  const par = criarParAtivo(raiz, { subcomandos: ["atualizar automatico"] });
  const { ctx } = criarCtx(raiz, { par, estagioCron: "final" });
  ctx.backupInicialExecutor = true;
  ctx.agora = () => "2026-11-11T12:00:00Z";
  const conjunto = "frequenciapp-20261111T120000Z-1234abcd";
  const manifestoSha256 = "b".repeat(64);
  const membro = { sha256: "c".repeat(64) };
  const executar = ctx.executar;
  let producoes = 0;
  let verificacoes = 0;
  ctx.executar = (comando, args, opcoes) => {
    if (path.basename(comando) !== "frequenciapp-manutencao")
      return executar(comando, args, opcoes);
    if (args[0] === "backup" && !args.includes("--simular")) {
      producoes += 1;
      return ok(
        JSON.stringify({
          esquema: 1,
          ok: true,
          comando: "backup",
          codigo: 0,
          dados: { conjunto, manifestoSha256, membros: [membro], remotoConfirmado: true },
        }),
      );
    }
    if (args[0] === "situacao") {
      return ok(
        JSON.stringify({
          esquema: 1,
          ok: true,
          comando: "situacao",
          codigo: 0,
          dados: {
            confirmacoes: [
              {
                nome: conjunto,
                destino: par.remoto,
                evidenciaOrigem: "manifesto-local",
                espelhoLocal: "corresponde",
                manifestoSha256,
                membroSha256: membro.sha256,
              },
            ],
          },
        }),
      );
    }
    if (args[0] !== "verificar") return executar(comando, args, opcoes);
    assert.equal(args[args.indexOf("--conjunto") + 1], conjunto);
    if (++verificacoes === 1) return falha();
    return ok(
      JSON.stringify({
        esquema: 1,
        ok: true,
        comando: "verificar",
        codigo: 0,
        dados: {
          conjunto,
          manifestoSha256,
          membros: [membro],
          origem: args.includes("--remoto") ? "remoto" : "local",
          ...(args.includes("--remoto") ? { destino: par.remoto } : {}),
        },
      }),
    );
  };
  assert.throws(() => backupInicial.executar(ctx), /validação de verificar/);
  assert.equal(formatoConfigurado(caminhos.estadoDir), "go");
  assert.equal(backupInicial.executar(ctx).detalhes.conjunto, conjunto);
  assert.equal(producoes, 1);
  assert.equal(verificacoes, 3);
  assert.equal(fs.existsSync(caminhos.cronFrequenciapp), false);
});

describe("recibo do primeiro backup Go", () => {
  const conjunto = "frequenciapp-20261111T120000Z-1234abcd";
  const outro = "frequenciapp-20261112T120000Z-deadbeef";
  const manifestoSha256 = "b".repeat(64);
  const membroSha256 = "c".repeat(64);
  const membros = [{ nome: `${conjunto}.dump.age`, sha256: membroSha256, bytes: 13 }];
  const prova = { conjunto, manifestoSha256, membroSha256 };
  const envelope = (comando, dados, codigo = 0, motivo = "ok") =>
    JSON.stringify({ esquema: 1, ok: codigo === 0, comando, codigo, motivo, dados });
  const erroRemoto = (dados) => ({
    ...falha(),
    stdout: envelope(
      "backup",
      {
        conjunto,
        manifestoSha256,
        copiaLocal: true,
        etapaRemota: "falhou",
        faseRemota: "publicacao_incerta",
        ...dados,
      },
      1,
      "falha_envio",
    ),
  });

  function prepararCenario(produzir) {
    const { raiz, caminhos } = prepararRaiz();
    const par = criarParAtivo(raiz, { subcomandos: ["atualizar automatico"] });
    const configuracao = configuracaoRetomada({ estagioCron: "final" });
    const { ctx } = criarCtx(raiz, { par, configuracao });
    ctx.backupInicialExecutor = true;
    ctx.agora = () => "2026-11-11T12:00:00Z";
    const recibo = path.join(path.dirname(par.caminhoTrava), "backup-inicial.json");
    const chamadas = { producoes: 0, verificacoes: [], remotoLegivel: false, confirmacoes: [] };
    const executar = ctx.executar;
    ctx.executar = (comando, args, opcoes) => {
      if (path.basename(comando) !== "frequenciapp-manutencao")
        return executar(comando, args, opcoes);
      if (args[0] === "backup" && !args.includes("--simular")) {
        chamadas.producoes += 1;
        assert.equal(formatoConfigurado(caminhos.estadoDir), "go");
        return produzir();
      }
      if (args[0] === "verificar") {
        assert.equal(args[args.indexOf("--conjunto") + 1], conjunto);
        const remoto = args.includes("--remoto");
        chamadas.verificacoes.push(remoto ? "remoto" : "local");
        if (remoto && !chamadas.remotoLegivel) return falha();
        return ok(
          envelope("verificar", {
            conjunto,
            manifestoSha256,
            membros,
            origem: remoto ? "remoto" : "local",
            ...(remoto ? { destino: par.remoto } : {}),
          }),
        );
      }
      if (args[0] === "situacao") {
        return ok(
          envelope("situacao", {
            ultimo: { nome: outro },
            confirmacoes: chamadas.confirmacoes,
          }),
        );
      }
      assert.notEqual(
        args[0],
        "confirmar-remoto",
        "a confirmação não pode ocorrer por efeito da retomada",
      );
      return executar(comando, args, opcoes);
    };
    return { raiz, caminhos, ctx, configuracao, recibo, chamadas, destino: par.remoto };
  }

  it("guarda a referência da falha remota real e retoma apenas o conjunto produzido", () => {
    // O envelope anterior do Go não informa membros em falhas de publicação.
    const { raiz, caminhos, ctx, configuracao, recibo, chamadas, destino } =
      prepararCenario(erroRemoto);
    assert.throws(() => backupInicial.executar(ctx));
    assert.deepEqual(JSON.parse(fs.readFileSync(recibo, "utf8")), prova);
    assert.equal(fs.statSync(recibo).mode & 0o777, 0o600);
    assert.deepEqual(chamadas.verificacoes, ["local"]);
    assert.throws(() => backupInicial.revalidar(ctx), /validação de verificar/);

    chamadas.remotoLegivel = true;
    const confirmacao = {
      nome: conjunto,
      destino,
      evidenciaOrigem: "manifesto-local",
      espelhoLocal: "corresponde",
      manifestoSha256,
      membroSha256,
    };
    chamadas.confirmacoes.push({ ...confirmacao, nome: outro });
    assert.throws(() => backupInicial.revalidar(ctx), /confirmação remota/);

    // A retomada pelo aplicador também não pode chegar à publicação do cron.
    gravarAmbienteProxy(caminhos, configuracao);
    const estado = estadoConcluido(configuracao, {
      preflightCron: "final",
      agendadorPendente: true,
    });
    estado.etapas.find(({ id }) => id === "preflight").detalhes.backupInicialExecutor = true;
    estado.etapas.find(({ id }) => id === "backup-inicial").detalhes.backup = true;
    const { documento } = executarRetomada(raiz, configuracao, estado, ctx, {
      estagioCron: "final",
      origemEstagio: "flag",
    });
    assert.equal(documento.ok, false);
    assert.match(documento.erros[0].mensagem, /confirmação remota/);
    assert.equal(fs.existsSync(caminhos.cronFrequenciapp), false);

    chamadas.confirmacoes.push(confirmacao);
    const detalhes = backupInicial.executar(ctx).detalhes;
    assert.equal(detalhes.conjunto, conjunto);
    assert.equal(detalhes.semMudancas, true);
    assert.equal(chamadas.producoes, 1);
    assert.deepEqual(chamadas.verificacoes.slice(-2), ["local", "remoto"]);
    assert.deepEqual(JSON.parse(fs.readFileSync(recibo, "utf8")), prova);
  });

  it("guarda a referência do produtor com membro mesmo antes da próxima leitura local", () => {
    const { ctx, recibo, chamadas } = prepararCenario(() => erroRemoto({ membros }));
    assert.throws(() => backupInicial.executar(ctx));
    assert.deepEqual(JSON.parse(fs.readFileSync(recibo, "utf8")), prova);
    assert.deepEqual(chamadas.verificacoes, []);
    assert.equal(chamadas.producoes, 1);
  });

  it("interrupção sem prova ou erro sem preservação não autoriza selecionar nem produzir outro", () => {
    for (const produzir of [
      () => {
        const resultado = spawnSync("/bin/sh", ["-c", "kill -s KILL $$"], {
          env: {},
          encoding: "utf8",
        });
        assert.equal(resultado.signal, "SIGKILL");
        return resultado;
      },
      () => erroRemoto({ copiaLocal: false, membros }),
      () => erroRemoto({ manifestoSha256: "a".repeat(64) }),
    ]) {
      const { ctx, caminhos, recibo, chamadas } = prepararCenario(produzir);
      assert.throws(() => backupInicial.executar(ctx));
      assert.equal(formatoConfigurado(caminhos.estadoDir), "go");
      assert.equal(fs.existsSync(recibo), false);
      assert.throws(() => backupInicial.executar(ctx), /sem recibo/);
      assert.equal(chamadas.producoes, 1);
      assert.equal(fs.existsSync(caminhos.cronFrequenciapp), false);
    }
  });
});

function gravarAmbienteProxy(caminhos, configuracao) {
  const linhas = Object.entries(resolverProxy(configuracao).ambiente)
    .map(([chave, valor]) => `${chave}=${valor}`)
    .join("\n");
  fs.appendFileSync(caminhos.opsEnv, `${linhas}\n`);
}

function prepararTravaLegada(caminhos) {
  const trava = "a".repeat(64);
  escrever(
    caminhos.identidade,
    JSON.stringify({
      versao: 1,
      fase: "adotada",
      projeto: caminhos.projetoCompose,
      daemon: "qa",
      trava,
    }),
  );
  fs.chmodSync(caminhos.lockDir, 0o700);
  const arquivo = path.join(caminhos.lockDir, `operacoes-${trava}.lock`);
  escrever(arquivo, "");
  return arquivo;
}

function comTravaOcupada(arquivo, operar) {
  const fd = fs.openSync(arquivo, "r+");
  try {
    const resultado = spawnSync("flock", ["-nx", "3"], {
      stdio: ["ignore", "ignore", "ignore", fd],
    });
    assert.equal(resultado.status, 0, String(resultado.error));
    return operar();
  } finally {
    fs.closeSync(fd);
  }
}

function estadoConcluido(
  configuracao,
  { agendadorPendente = false, preflightCron = "transicao", agendadorCron = "transicao" } = {},
) {
  const estado = estadoInicial({
    configuracao,
    agora: () => "2026-11-11T12:00:00Z",
  });
  estado.etapas = ordemEtapasPara(configuracao.perfil)
    .filter((id) => !(agendadorPendente && ["agendador", "firewall"].includes(id)))
    .map((id) => ({
      id,
      estado: "concluida",
      inicio: "2026-11-11T12:00:00Z",
      fim: "2026-11-11T12:00:00Z",
      codigo: null,
      acoes: [],
      avisos: [],
      detalhes:
        id === "preflight"
          ? { estagioCron: preflightCron }
          : id === "agendador"
            ? { estagioCron: agendadorCron }
            : {},
    }));
  return estado;
}

function executarRetomada(
  raiz,
  configuracao,
  estado,
  ctx,
  {
    retomar = true,
    desdeEtapa = null,
    observarEstado = null,
    depoisDeGravar = null,
    estagioCron = null,
    origemEstagio = null,
  } = {},
) {
  for (const arquivo of ["compose.yml", "compose.servidor.yml", "compose.servidor-nginx.yml"]) {
    const caminho = path.join(ctx.caminhos.appDir, arquivo);
    if (!fs.existsSync(caminho)) escrever(caminho, "services: {}\n", 0o644);
  }
  gravarEstado(estado, { caminho: ctx.caminhos.estado });
  const estadoResultado = lerEstado({ raiz });
  const chamadas = [];
  const booleanas = new Set(["--modo-teste"]);
  if (retomar) booleanas.add("--retomar");
  const valores = new Map();
  if (desdeEtapa) valores.set("--desde-etapa", desdeEtapa);
  if (estagioCron) valores.set("--estagio-cron", estagioCron);
  const origem = origemEstagio ? new Map([["--estagio-cron", origemEstagio]]) : undefined;
  const documento = executarAplicacao(
    {
      booleanas,
      booleanos: new Map([["--sim", true]]),
      valores,
      ...(origem ? { origem } : {}),
    },
    {
      raiz,
      usuarioServico: "frequenciapp",
      uid: () => process.geteuid(),
      agora: () => "2026-11-11T12:00:00Z",
      esperar: () => {},
      lerDisco: () => ({ livreBytes: 50 * 1024 ** 3, livreGiB: 50, totalGiB: 100 }),
      memoriaTotal: () => 8 * 1024 ** 3,
      gravarArquivoAtomico: ctx.gravarArquivoAtomico,
      gravarEstado: (valor, opcoes) => {
        if (observarEstado) observarEstado(valor);
        gravarEstado(valor, opcoes);
        if (depoisDeGravar) depoisDeGravar(valor);
      },
      raizRepositorio: RAIZ,
      adquirirTrava: () => ({ liberar() {} }),
      comandoExiste: ctx.comandoExiste,
      executar: (comando, argumentos = [], opcoes = {}) => {
        chamadas.push({ comando, argumentos });
        return ctx.executar(comando, argumentos, opcoes);
      },
    },
    {
      raiz,
      configuracao,
      deteccao: {
        tier: 1,
        gerenciador: "apt",
        iniciador: "openrc",
        iniciadorOrigem: "distro",
        distro: "ubuntu",
        versaoDistro: "26.04",
        arquitetura: "amd64",
      },
      estadoResultado,
    },
  );
  return { documento, chamadas };
}

after(() => {
  for (const diretorio of DIRETORIOS) fs.rmSync(diretorio, { recursive: true, force: true });
});

it("M3: a adoção recusa o produtor padrão do mesmo Compose e mantém o cron Go vizinho", () => {
  const { raiz, caminhos } = prepararRaiz();
  const projeto = "escola-adotada";
  const adocao = {
    projeto,
    diretorioCompose: caminhos.appDir,
    diretorioConfig: caminhos.configDir,
    diretorioEstado: caminhos.estadoDir,
  };
  const par = criarParAtivo(raiz, { adocao, subcomandos: ["atualizar automatico"] });
  const padrao = criarParAtivo(raiz, { projeto, prepararAmbiente: false });
  fs.appendFileSync(
    caminhos.opsEnv,
    [
      `COMPOSE_PROJECT_NAME=${projeto}`,
      `SERVIDOR_LOCK_DIR=${caminhos.lockDir}`,
      `BACKUP_DIR=${caminhos.backupDir}`,
      "SERVIDOR_USUARIO=frequenciapp",
      "AGENDA_HABILITADA=false",
      "",
    ].join("\n"),
  );
  fs.copyFileSync(
    path.join(RAIZ, "scripts/servidor/backup-banco.sh"),
    path.join(caminhos.appDir, "scripts/servidor/backup-banco.sh"),
  );
  fs.chmodSync(caminhos.lockDir, 0o700);
  const daemon = "daemon-qa";
  const pgdata = "/var/lib/postgresql/data";
  const arquivoCompose = path.join(caminhos.appDir, "compose.yml");
  const url = "postgresql://frequencia@db:5432/frequencia";
  const hashBanco = "d".repeat(64);
  const modelo = {
    name: projeto,
    services: {
      app: { environment: { DATABASE_URL: url } },
      db: {
        environment: { POSTGRES_DB: "frequencia", POSTGRES_USER: "frequencia" },
        volumes: [{ type: "volume", source: "dados", target: pgdata }],
      },
    },
    volumes: { dados: { name: `${projeto}_dados` } },
  };
  const containers = ["app", "db"].map((servico) => ({
    Id: (servico === "app" ? "a" : "b").repeat(64),
    Config: {
      Env: servico === "app" ? [`DATABASE_URL=${url}`] : [`PGDATA=${pgdata}`],
      Labels: {
        "com.docker.compose.service": servico,
        "com.docker.compose.project": projeto,
        "com.docker.compose.project.working_dir": caminhos.appDir,
        "com.docker.compose.project.environment_file": `${caminhos.appEnv},${caminhos.opsEnv}`,
        "com.docker.compose.project.config_files": arquivoCompose,
        "com.docker.compose.config-hash": hashBanco,
      },
    },
    Mounts:
      servico === "app"
        ? []
        : [
            {
              Type: "volume",
              Name: `${projeto}_dados`,
              Source: path.join(raiz, "banco"),
              Destination: pgdata,
            },
          ],
  }));
  const identidade = identidadeCompose(modelo, { ID: daemon }, containers, {
    projeto,
    app: "app",
    db: "db",
  });
  escrever(caminhos.identidade, JSON.stringify(identidade));
  escrever(path.join(caminhos.lockDir, `operacoes-${identidade.trava}.lock`), "");
  const descritor = path.join(raiz, "adocao.json");
  escrever(descritor, JSON.stringify({ adocaoManutencao: adocao }));
  const cron = path.join(raiz, `etc/cron.d/frequenciapp-${projeto}`);
  const vizinho = path.join(raiz, "etc/cron.d/outra-agenda");
  const rotacao = path.join(raiz, "etc/logrotate.conf");
  const diretorioRotacao = path.join(raiz, "etc/logrotate.d");
  fs.mkdirSync(diretorioRotacao, { recursive: true });
  escrever(rotacao, `include ${diretorioRotacao}\n`, 0o644);
  // A conta legada atravessa esses diretórios, inclusive com umask 077 no CI.
  fs.chmodSync(path.join(raiz, "etc"), 0o755);
  fs.chmodSync(path.dirname(cron), 0o755);
  const entrada = `30 2 * * * root umask 077 && "${padrao.caminhos.atualBinario}" backup\n`;
  escrever(vizinho, entrada, 0o644);
  const { ctx, chamadas } = criarCtx(raiz, { par });
  const publicar = () => {
    let stdout = "";
    const codigo = principal(
      [
        "agendador",
        "--modo-teste",
        "--json",
        "--sim",
        "--config",
        descritor,
        "--estagio-cron",
        "final",
      ],
      {
        stdout: { write: (texto) => (stdout += texto) },
        stderr: { write() {} },
      },
      {
        raiz,
        uid: () => process.geteuid(),
        detectarBasico: () => ({
          distro: "ubuntu",
          gerenciador: "apt",
          iniciador: "openrc",
          tier: 1,
          arquitetura: "amd64",
        }),
        comandoExiste: ctx.comandoExiste,
        executar: (comando, args, opcoes) => {
          if (comando === "logrotate") {
            assert.deepEqual(args, ["-d", "-s", "/dev/null", rotacao]);
            return spawnSync(comando, args, { ...opcoes, encoding: "utf8" });
          }
          if (comando === "docker") {
            if (args[0] === "info") return ok(daemon);
            if (args[0] === "inspect") return ok(JSON.stringify(containers));
            if (args.includes("--hash")) return ok(`db ${hashBanco}`);
            if (args.includes("config")) return ok(JSON.stringify(modelo));
            if (args.includes("ps")) return ok(containers.map(({ Id }) => Id).join("\n"));
            if (args[0] === "exec" && args.includes("sh")) return ok(`${pgdata}\n.`);
            if (args[0] === "exec" && args.includes("psql"))
              return ok(
                JSON.stringify({
                  cluster: "42",
                  oid: "1024",
                  diretorioDados: pgdata,
                  incompletas: 0,
                  ledger: "f".repeat(64),
                }),
              );
            assert.fail("A adoção não deve mutar o Docker da fixture");
          }
          return ctx.executar(comando, args, opcoes);
        },
      },
    );
    return { codigo, json: JSON.parse(stdout) };
  };

  const recusado = publicar();
  assert.equal(recusado.codigo, 7, JSON.stringify(recusado.json.erros));
  assert.match(recusado.json.erros[0].mensagem, /Outro cron ainda contém um produtor/);
  assert.equal(fs.existsSync(cron), false);

  fs.unlinkSync(padrao.caminhos.atual);
  const inconclusivo = publicar();
  assert.equal(inconclusivo.codigo, 7);
  assert.match(
    inconclusivo.json.erros[0].mensagem,
    /configuração ou projeto não pôde ser conferido/,
  );
  assert.equal(fs.existsSync(cron), false);

  const outroPar = criarParAtivo(raiz, { projeto: "escola-vizinha", prepararAmbiente: false });
  const sobrescrito = entrada.replace(" backup", ` backup --config="${par.caminhos.atualConfig}"`);
  escrever(vizinho, sobrescrito, 0o644);
  const explicito = publicar();
  assert.equal(explicito.codigo, 7);
  assert.match(explicito.json.erros[0].mensagem, /Outro cron ainda contém um produtor/);
  assert.equal(fs.existsSync(cron), false);

  escrever(vizinho, entrada, 0o644);
  const publicado = publicar();
  assert.equal(publicado.codigo, 0, JSON.stringify(publicado.json.erros));
  const backups = fs
    .readFileSync(cron, "utf8")
    .split("\n")
    .filter((linha) => linha.includes(" backup "));
  assert.equal(backups.length, 1);
  assert.ok(backups[0].includes(par.caminhos.atualBinario));
  assert.equal(fs.readFileSync(vizinho, "utf8"), entrada);
  assert.ok(chamadas.every(({ comando }) => !comando.startsWith(`${padrao.caminhos.base}/`)));

  const consulta = entrada.replace(" backup", " situacao") + entrada.replace("&& ", "&& printf ");
  escrever(vizinho, consulta, 0o644);
  const configPadrao = path.join(outroPar.diretorio, "manutencao.json");
  fs.appendFileSync(configPadrao, "\n");
  const repetido = publicar();
  assert.equal(repetido.codigo, 0, JSON.stringify(repetido.json.erros));
  assert.equal(repetido.json.etapas[0].detalhes.semMudancas, true);
  assert.equal(fs.readFileSync(vizinho, "utf8"), consulta);
});

describe("agendador com estágio par-ativo", () => {
  it("recusa par-ativo no aplicar e na retomada antes da trava, mesmo com raiz sintética", () => {
    const { raiz } = prepararRaiz();
    const par = criarParAtivo(raiz);
    const { ctx, chamadas } = criarCtx(raiz, { par, estagioCron: "par-ativo" });
    const anterior = "# agenda anterior preservada\n";
    escrever(ctx.caminhos.cronFrequenciapp, anterior, 0o644);
    for (const flags of [[], ["--retomar"]]) {
      let tocouTrava = false;
      const documento = executarAplicacao(
        {
          booleanas: new Set(["--modo-teste", ...flags]),
          booleanos: new Map([["--sim", true]]),
          valores: new Map(flags.length ? [["--desde-etapa", "firewall"]] : []),
        },
        {
          executar: ctx.executar,
          comandoExiste: ctx.comandoExiste,
          adquirirTrava() {
            tocouTrava = true;
            throw new Error("A fixture não permite abrir a trava do aplicar.");
          },
        },
        { raiz, configuracao: ctx.configuracao, deteccao: {} },
      );
      assert.equal(tocouTrava, false);
      assert.equal(documento.ok, false);
      assert.equal(documento.etapas[0].id, "preflight");
      assert.match(documento.erros[0].mensagem, /par-ativo.*laboratório/);
    }
    assert.throws(() => preflight(ctx, { incluiAgendador: false }), /par-ativo.*laboratório/);
    assert.deepEqual(chamadas, []);
    assert.equal(lerCron(raiz), anterior);
    assert.equal(fs.existsSync(ctx.caminhos.estado), false);
  });

  it("recusa par-ativo em uma raiz de laboratório não privada antes de consultar o par", () => {
    const { raiz } = prepararRaiz();
    const par = criarParAtivo(raiz);
    const { ctx, chamadas } = criarCtx(raiz, { par, estagioCron: "par-ativo" });
    const anterior = "# agenda anterior preservada\n";
    escrever(ctx.caminhos.cronFrequenciapp, anterior, 0o644);
    fs.chmodSync(raiz, 0o755);

    assert.throws(() => agendador.executar(ctx), /raiz.*laboratório.*privada/);
    assert.deepEqual(chamadas, []);
    assert.equal(lerCron(raiz), anterior);
  });

  it("recusa o modo normal, um alias de raiz e os perfis com controlador", () => {
    const { raiz, caminhos } = prepararRaiz();
    const par = criarParAtivo(raiz);
    const { ctx, chamadas } = criarCtx(raiz, { par, estagioCron: "par-ativo" });
    const alias = path.join(temporario(), "alias");
    fs.symlinkSync(raiz, alias);
    const anterior = "# agenda anterior preservada\n";
    escrever(caminhos.cronFrequenciapp, anterior, 0o644);
    for (const alteracao of [{ modoTeste: false }, { raiz: alias }, { raiz: `${raiz}/.` }]) {
      assert.throws(
        () => agendador.executar({ ...ctx, ...alteracao }),
        /raiz.*laboratório.*privada/,
      );
    }
    for (const perfil of ["controlador", "completo"]) {
      const configuracao = { ...ctx.configuracao, perfil };
      assert.throws(() => agendador.executar({ ...ctx, configuracao }), /par-ativo.*perfil/);
    }
    escrever(caminhos.controladorPerfil, "{}\n");
    assert.throws(() => agendador.executar(ctx), /controlador adotado/);
    assert.deepEqual(chamadas, []);
    assert.equal(lerCron(raiz), anterior);
  });

  it("publica a linha do executor na agenda sem atualização automática", () => {
    const { raiz } = prepararRaiz();
    const par = criarParAtivo(raiz);
    const { ctx, chamadas } = criarCtx(raiz, { par, estagioCron: "par-ativo" });
    const resultado = agendador.executar(ctx);
    assert.equal(resultado.estado, "concluida");
    assert.equal(resultado.detalhes.agendador, "cron");
    assert.equal(resultado.detalhes.estagio, "par-ativo");
    assert.equal(resultado.detalhes.backup, "executor");
    assert.equal(resultado.detalhes.atualizacoes, false);
    assert.equal(resultado.detalhes.executor.revisao, REVISAO);
    assert.equal(resultado.detalhes.executor.versaoId, par.diretorio.split(path.sep).at(-1));

    const cron = lerCron(raiz);
    assert.match(
      cron,
      /^30 2 \* \* \* root umask 077 && ".*\/opt\/frequenciapp-executor\/atual\/frequenciapp-manutencao" backup >>".*\/var\/log\/frequenciapp-backup\.log" 2>&1$/m,
    );
    assert.match(cron, /^.*frequenciapp .*agenda\.sh/m);
    assert.match(cron, /^.*frequenciapp .*backup-planilhas\.sh/m);
    assert.match(cron, /^.*frequenciapp .*renovar-certificado\.sh/m);
    assert.doesNotMatch(cron, /backup-banco\.sh|--config/);
    assert.equal(cron.match(/frequenciapp-manutencao" backup /g)?.length, 1);
    assert.doesNotMatch(
      cron,
      /atualizar\.sh|atualizar automatico|frequenciapp-manutencao atualizar/,
    );
    assert.equal(cron.includes("notificar-falha"), false);
    assert.ok(
      chamadas.some(
        ({ comando, argumentos }) =>
          String(comando).endsWith("frequenciapp-manutencao") &&
          argumentos[0] === "versao" &&
          argumentos.includes("--json"),
      ),
    );
    const repetido = agendador.executar(ctx);
    assert.equal(repetido.detalhes.semMudancas, true);
  });

  it("recusa par ativo com diretorioBackup divergente antes de gravar o cron", () => {
    const { raiz, caminhos } = prepararRaiz();
    const par = criarParAtivo(raiz);
    const { ctx, chamadas } = criarCtx(raiz, { par, estagioCron: "par-ativo" });
    const anterior = "# agenda anterior preservada\n";
    escrever(caminhos.cronFrequenciapp, anterior, 0o644);
    fs.mkdirSync(`${caminhos.backupBancoDir} `, { mode: 0o700 });
    fs.appendFileSync(caminhos.opsEnv, `BACKUP_BANCO_DIR='${caminhos.backupBancoDir} '\n`);
    assert.throws(() => agendador.executar(ctx), /par ativo diverge do destino/);
    assert.equal(lerCron(raiz), anterior);
    assert.equal(
      chamadas.some(({ comando }) => String(comando).endsWith("frequenciapp-manutencao")),
      false,
    );
  });

  for (const chave of ["BACKUP_BANCO_DIR", "BACKUP_DIR"]) {
    it(`recusa destino de backup ausente de ${chave} antes de gravar o cron`, () => {
      const { raiz, caminhos } = prepararRaiz();
      const par = criarParAtivo(raiz);
      const { ctx, chamadas } = criarCtx(raiz, { par, estagioCron: "par-ativo" });
      const seletor = fs.readlinkSync(par.caminhos.atual);
      const anterior = "# cron anterior sintético\n";
      escrever(caminhos.cronFrequenciapp, anterior, 0o644);
      const base = caminhos.backupDir;
      const direto = chave === "BACKUP_BANCO_DIR";
      const ausente = path.join(base, "ausente");
      fs.appendFileSync(caminhos.opsEnv, `BACKUP_BANCO_DIR=\n${chave}='${ausente}'\n`);
      assert.throws(() => agendador.executar(ctx), /par ativo diverge do destino/);
      assert.equal(lerCron(raiz), anterior);
      assert.equal(fs.readlinkSync(par.caminhos.atual), seletor);
      assert.equal(
        chamadas.some(({ comando }) => comando === par.binario),
        false,
      );

      const equivalente = direto ? `${base}//./banco` : `${base}//.`;
      fs.appendFileSync(caminhos.opsEnv, `${chave}='${equivalente}'\n`);
      assert.equal(agendador.executar(ctx).detalhes.backup, "executor");
      assert.match(lerCron(raiz), /\/atual\/frequenciapp-manutencao" backup /);
    });
  }

  for (const chave of ["COMPOSE_PROJECT_NAME", "SERVIDOR_SERVICO_DB"]) {
    it(`recusa ${chave} vazio antes de gravar o cron`, () => {
      const { raiz, caminhos } = prepararRaiz();
      const par = criarParAtivo(raiz);
      const { ctx, chamadas } = criarCtx(raiz, { par, estagioCron: "par-ativo" });
      const anterior = "# agenda anterior preservada\n";
      escrever(caminhos.cronFrequenciapp, anterior, 0o644);
      fs.appendFileSync(caminhos.opsEnv, `${chave}=''\n`);
      assert.throws(() => agendador.executar(ctx), /diverge da identidade do backup legado/);
      assert.equal(lerCron(raiz), anterior);
      assert.equal(
        chamadas.some(({ comando }) => String(comando).endsWith("frequenciapp-manutencao")),
        false,
      );
    });
  }

  for (const chave of ["COMPOSE_ARQUIVOS", "BACKUP_RCLONE_CONFIG", "BACKUP_REMOTO"]) {
    it(`recusa ${chave} divergente antes de gravar o cron`, () => {
      const { raiz, caminhos } = prepararRaiz();
      const par = criarParAtivo(raiz);
      const { ctx, chamadas } = criarCtx(raiz, { par, estagioCron: "par-ativo" });
      const anterior = "# agenda anterior preservada\n";
      escrever(caminhos.cronFrequenciapp, anterior, 0o644);
      escrever(path.join(caminhos.appDir, "compose.yml "), "services: {}\n");
      escrever(path.join(caminhos.configDir, "rclone.conf "), "[destino]\ntype=local\n");
      const valores = {
        COMPOSE_ARQUIVOS: "compose.yml ",
        BACKUP_RCLONE_CONFIG: path.join(caminhos.configDir, "rclone.conf "),
        BACKUP_REMOTO: `destino:${path.join(raiz, "remoto/banco ")}`,
      };
      fs.appendFileSync(caminhos.opsEnv, `${chave}='${valores[chave]}'\n`);
      assert.throws(() => agendador.executar(ctx), /par ativo diverge do destino/);
      assert.equal(lerCron(raiz), anterior);
      assert.equal(
        chamadas.some(({ comando }) => String(comando).endsWith("frequenciapp-manutencao")),
        false,
      );
    });
  }

  it("preserva o cron quando o legado usa uma grafia equivalente do arquivo rclone", () => {
    const { raiz, caminhos } = prepararRaiz();
    const par = criarParAtivo(raiz);
    const { ctx, chamadas } = criarCtx(raiz, { par, estagioCron: "par-ativo" });
    assert.equal(agendador.executar(ctx).estado, "concluida");
    const cron = lerCron(raiz);
    const seletor = fs.readlinkSync(par.caminhos.atual);
    const arquivo = path.join(caminhos.configDir, "rclone.conf");
    const inacessivel = `${arquivo}/.`;
    assert.throws(() => fs.statSync(inacessivel), { code: "ENOTDIR" });
    fs.appendFileSync(caminhos.opsEnv, `BACKUP_RCLONE_CONFIG=${inacessivel}\n`);
    assert.throws(() => agendador.executar(ctx), /consultar O arquivo do rclone/);
    assert.equal(lerCron(raiz), cron);
    assert.equal(fs.readlinkSync(par.caminhos.atual), seletor);

    const equivalente = `${caminhos.configDir}//./rclone.conf`;
    assert.equal(fs.statSync(equivalente).ino, fs.statSync(arquivo).ino);
    fs.appendFileSync(caminhos.opsEnv, `BACKUP_RCLONE_CONFIG=${equivalente}\n`);
    chamadas.length = 0;

    const resultado = agendador.executar(ctx);
    assert.equal(resultado.estado, "concluida");
    assert.equal(resultado.detalhes.semMudancas, true);
    assert.ok(
      chamadas.some(
        ({ comando, argumentos }) =>
          comando === "rclone" && argumentos[argumentos.indexOf("--config") + 1] === arquivo,
      ),
    );
    assert.equal(lerCron(raiz), cron);
    assert.equal(fs.readlinkSync(par.caminhos.atual), seletor);
  });

  it("recusa destino rclone local relativo antes de gravar o cron", () => {
    const { raiz, caminhos } = prepararRaiz();
    const par = criarParAtivo(raiz, { destino: "remoto/banco" });
    const { ctx, chamadas } = criarCtx(raiz, { par, estagioCron: "par-ativo" });
    const anterior = "# cron anterior preservado\n";
    escrever(caminhos.cronFrequenciapp, anterior, 0o644);
    assert.throws(() => agendador.executar(ctx), /destino local do rclone precisa ser absoluto/);
    assert.equal(lerCron(raiz), anterior);
    assert.equal(
      chamadas.some(({ comando }) => comando === par.binario),
      false,
    );
  });

  it("recusa a cifra age do cron quando o legado não declara a lista de destinatários", () => {
    const { raiz, caminhos } = prepararRaiz();
    const par = criarParAtivo(raiz);
    const { ctx } = criarCtx(raiz, { par, estagioCron: "par-ativo" });
    const config = JSON.parse(fs.readFileSync(path.join(par.diretorio, "manutencao.json"), "utf8"));
    const anterior = "# cron anterior preservado\n";
    escrever(caminhos.cronFrequenciapp, anterior, 0o644);
    fs.appendFileSync(
      caminhos.opsEnv,
      `BACKUP_AGE_DESTINATARIOS=\nBACKUP_AGE_DESTINATARIO=${config.cifra.destinatario}\n`,
    );
    assert.throws(() => agendador.executar(ctx), /lista de destinatários age do legado/);
    assert.equal(lerCron(raiz), anterior);
  });

  it("mantém o marcador go e o cron anterior ao selecionar só o produtor de laboratório", () => {
    const { raiz, caminhos } = prepararRaiz();
    const formato = path.join(caminhos.estadoDir, "formato-backup.json");
    const copia = path.join(caminhos.estadoDir, "cron-anterior.txt");
    const marcador = '{"versao":1,"formato":"go"}\n';
    const anterior = Buffer.concat([Buffer.from("# cron anterior "), Buffer.from([0xe9, 0x0a])]);
    escrever(formato, marcador);
    escrever(caminhos.cronFrequenciapp, anterior, 0o644);
    const par = criarParAtivo(raiz);

    const transicao = criarCtx(raiz);
    assert.throws(() => agendador.executar(transicao.ctx), /formato de backup configurado é go/);
    assert.deepEqual(fs.readFileSync(caminhos.cronFrequenciapp), anterior);
    assert.equal(fs.existsSync(copia), false);

    const laboratorio = criarCtx(raiz, { par, estagioCron: "par-ativo" });
    assert.equal(agendador.executar(laboratorio.ctx).detalhes.backup, "executor");
    assert.deepEqual(fs.readFileSync(copia), anterior);
    assert.equal(fs.readFileSync(formato, "utf8"), marcador);
    assert.equal(fs.existsSync(path.join(caminhos.configDir, "instalador.json")), false);
  });

  it("respeita o perfil Dropbox e não liga rotinas desativadas pela fixture", () => {
    const { raiz, caminhos } = prepararRaiz();
    const par = criarParAtivo(raiz);
    const { ctx } = criarCtx(raiz, {
      par,
      estagioCron: "par-ativo",
      configuracao: { perfil: "dropbox", proxy: "caddy", habilitarAtualizacoes: true },
    });
    const ops = fs
      .readFileSync(caminhos.opsEnv, "utf8")
      .replace("BACKUP_PLANILHAS_HABILITADO=true", "BACKUP_PLANILHAS_HABILITADO=false");
    escrever(caminhos.opsEnv, `${ops}AGENDA_HABILITADA=false\n`);
    assert.equal(agendador.executar(ctx).detalhes.estagio, "par-ativo");
    assert.match(lerCron(raiz), /\/atual\/frequenciapp-manutencao" backup /);
    assert.doesNotMatch(
      lerCron(raiz),
      /agenda\.sh|backup-planilhas\.sh|renovar-certificado\.sh|atualizar/,
    );
  });

  it("recusa ausência de par ativo, binário sem backup e par adulterado sem trocar a agenda", () => {
    {
      const { raiz } = prepararRaiz();
      const anterior = "# agenda anterior preservada\n";
      escrever(path.join(raiz, "etc/cron.d/frequenciapp"), anterior, 0o644);
      const { ctx } = criarCtx(raiz, { estagioCron: "par-ativo" });
      assert.throws(() => agendador.executar(ctx), { codigo: "E_VALIDACAO" });
      assert.equal(lerCron(raiz), anterior);
    }
    {
      const { raiz } = prepararRaiz();
      const anterior = "# agenda anterior preservada\n";
      escrever(path.join(raiz, "etc/cron.d/frequenciapp"), anterior, 0o644);
      const par = criarParAtivo(raiz, { comandos: ["versao", "situacao"] });
      const { ctx } = criarCtx(raiz, { par, estagioCron: "par-ativo" });
      assert.throws(() => agendador.executar(ctx), { codigo: "E_VALIDACAO" });
      assert.equal(lerCron(raiz), anterior);
    }
    {
      const { raiz } = prepararRaiz();
      const anterior = "# agenda anterior preservada\n";
      escrever(path.join(raiz, "etc/cron.d/frequenciapp"), anterior, 0o644);
      const par = criarParAtivo(raiz, { versaoFalha: true });
      const { ctx } = criarCtx(raiz, { par, estagioCron: "par-ativo" });
      assert.throws(() => agendador.executar(ctx), { codigo: "E_VALIDACAO" });
      assert.equal(lerCron(raiz), anterior);
    }
    {
      const { raiz } = prepararRaiz();
      const anterior = "# agenda anterior preservada\n";
      escrever(path.join(raiz, "etc/cron.d/frequenciapp"), anterior, 0o644);
      const par = criarParAtivo(raiz);
      fs.appendFileSync(path.join(par.diretorio, "manutencao.json"), "\n");
      const { ctx } = criarCtx(raiz, { par, estagioCron: "par-ativo" });
      assert.throws(() => agendador.executar(ctx), { codigo: "E_VALIDACAO" });
      assert.equal(lerCron(raiz), anterior);
    }
  });

  it("recusa um par com pendência sem executar o binário nem alterar a agenda", () => {
    const { raiz, caminhos } = prepararRaiz();
    const par = criarParAtivo(raiz);
    const { ctx, chamadas } = criarCtx(raiz, { par, estagioCron: "par-ativo" });
    const anterior = "# agenda anterior preservada\n";
    escrever(caminhos.cronFrequenciapp, anterior, 0o644);
    const pendencia = path.join(raiz, "var/lib/frequenciapp-manutencao/tentativa-pendente.json");
    escrever(pendencia, "{}\n");
    assert.throws(() => agendador.executar(ctx), /pendência de manutenção/);
    assert.equal(
      chamadas.some(({ comando }) => comando === par.binario),
      false,
    );
    assert.equal(lerCron(raiz), anterior);
    assert.equal(fs.readFileSync(pendencia, "utf8"), "{}\n");
  });

  it("recusa estágio desconhecido e mantém o padrão de transição", () => {
    {
      const { raiz } = prepararRaiz();
      const anterior = "# agenda anterior preservada\n";
      escrever(path.join(raiz, "etc/cron.d/frequenciapp"), anterior, 0o644);
      const { ctx } = criarCtx(raiz, { estagioCron: "futuro" });
      assert.throws(() => agendador.executar(ctx), /estágio de cron declarado é inválido/);
      assert.equal(lerCron(raiz), anterior);
    }
    {
      const { raiz } = prepararRaiz();
      const { ctx } = criarCtx(raiz);
      const resultado = agendador.executar(ctx);
      assert.equal(resultado.detalhes.estagio, "transicao");
      assert.equal(resultado.detalhes.backup, "legado");
      assert.match(lerCron(raiz), /backup-banco\.sh/);
      assert.doesNotMatch(lerCron(raiz), /frequenciapp-manutencao/);
    }
  });

  it("recusa diretório de log ausente sem publicar e aceita sua criação depois", () => {
    const { raiz } = prepararRaiz();
    const par = criarParAtivo(raiz);
    const anterior = "# agenda anterior preservada\n";
    escrever(path.join(raiz, "etc/cron.d/frequenciapp"), anterior, 0o644);
    const { ctx } = criarCtx(raiz, { par, estagioCron: "par-ativo" });
    fs.rmSync(path.join(raiz, "var/log"), { recursive: true, force: true });
    assert.throws(
      () => agendador.executar(ctx),
      /diretório de log do backup novo não existe|não é gravável/,
    );
    assert.equal(lerCron(raiz), anterior);
    fs.mkdirSync(path.join(raiz, "var/log"), { recursive: true, mode: 0o755 });
    fs.chmodSync(path.join(raiz, "var/log"), 0o755);
    assert.equal(agendador.executar(ctx).detalhes.estagio, "par-ativo");
  });

  it("recusa log do executor com escrita por terceiros antes de invocar o binário", () => {
    const { raiz, caminhos } = prepararRaiz();
    const par = criarParAtivo(raiz);
    const anterior = "# agenda anterior preservada\n";
    const log = path.join(raiz, "var/log/frequenciapp-backup.log");
    escrever(caminhos.cronFrequenciapp, anterior, 0o644);
    escrever(log, "# log anterior\n", 0o666);
    const { ctx, chamadas } = criarCtx(raiz, { par, estagioCron: "par-ativo" });

    assert.throws(() => agendador.executar(ctx), /log do backup novo.*0600/);
    assert.equal(
      chamadas.some(({ comando }) => comando === par.binario),
      false,
    );
    assert.equal(lerCron(raiz), anterior);
    assert.equal(fs.readFileSync(log, "utf8"), "# log anterior\n");
    assert.equal(fs.statSync(log).mode & 0o777, 0o666);
  });

  it("recusa log do executor de outro UID ainda que o arquivo seja privado", (t) => {
    const { raiz } = prepararRaiz();
    const par = criarParAtivo(raiz);
    const { ctx, chamadas } = criarCtx(raiz, { par, estagioCron: "par-ativo" });
    const log = path.join(raiz, "var/log/frequenciapp-backup.log");
    escrever(log, "# log anterior\n");
    const lstat = fs.lstatSync;
    t.mock.method(fs, "lstatSync", (caminho, opcoes) => {
      const info = lstat(caminho, opcoes);
      if (caminho === log) info.uid = process.geteuid() + 1;
      return info;
    });
    assert.throws(() => agendador.executar(ctx), /log do backup novo.*dono do diretório/);
    assert.equal(
      chamadas.some(({ comando }) => comando === par.binario),
      false,
    );
    assert.equal(fs.existsSync(ctx.caminhos.cronFrequenciapp), false);
  });

  it("recusa o diretório gravável por terceiros mesmo com um log privado", () => {
    const { raiz } = prepararRaiz();
    const par = criarParAtivo(raiz);
    const { ctx, chamadas } = criarCtx(raiz, { par, estagioCron: "par-ativo" });
    const log = path.join(raiz, "var/log/frequenciapp-backup.log");
    escrever(log, "# log anterior\n");
    fs.chmodSync(path.dirname(log), 0o775);
    assert.throws(() => agendador.executar(ctx), /diretório do agendador.*autoridade/);
    assert.deepEqual(chamadas, []);
    assert.equal(fs.existsSync(ctx.caminhos.cronFrequenciapp), false);
  });
});

describe("agendador com estágio final", () => {
  it("publica backup do executor e atualizar automatico no cron final", () => {
    const { raiz } = prepararRaiz();
    const par = criarParAtivo(raiz, { subcomandos: ["atualizar automatico"] });
    const { ctx } = criarCtx(raiz, { par, estagioCron: "final" });
    const resultado = agendador.executar(ctx);
    assert.equal(resultado.estado, "concluida");
    assert.equal(resultado.detalhes.estagio, "final");
    assert.equal(resultado.detalhes.backup, "executor");
    assert.equal(resultado.detalhes.atualizacoes, true);
    const cron = lerCron(raiz);
    assert.match(
      cron,
      /^30 4 \* \* \* root umask 077 && ".*\/opt\/frequenciapp-executor\/atual\/frequenciapp-manutencao" atualizar automatico >>".*\/var\/log\/frequenciapp-atualizar\.log" 2>&1$/m,
    );
    assert.equal(cron.match(/frequenciapp-manutencao" backup /g)?.length, 1);
    assert.equal(cron.match(/frequenciapp-manutencao" atualizar automatico /g)?.length, 1);
    assert.doesNotMatch(cron, /atualizar\.sh|backup-banco\.sh/);
  });

  it("M3: cron final padrão só substitui a agenda legada sem outro produtor no mesmo projeto", () => {
    const { raiz, caminhos } = prepararRaiz();
    for (const pasta of ["etc", "etc/cron.d"]) fs.chmodSync(path.join(raiz, pasta), 0o755);
    fs.copyFileSync(
      path.join(RAIZ, "scripts/servidor/backup-banco.sh"),
      path.join(caminhos.appDir, "scripts/servidor/backup-banco.sh"),
    );
    const par = criarParAtivo(raiz, { subcomandos: ["atualizar automatico"] });
    const { ctx } = criarCtx(raiz, { par, estagioCron: "final" });
    const projeto = caminhos.projetoCompose;
    const pgdata = "/var/lib/postgresql/data";
    const volume = { Type: "bind", Source: path.join(raiz, "banco"), Destination: pgdata };
    const modelo = {
      name: projeto,
      services: {
        app: {},
        db: {
          environment: { POSTGRES_DB: "frequencia", POSTGRES_USER: "frequencia" },
          volumes: [{ type: "bind", source: volume.Source, target: pgdata }],
        },
      },
    };
    const containers = ["app", "db"].map((servico) => ({
      Id: servico,
      Config: {
        Labels: { "com.docker.compose.project": projeto, "com.docker.compose.service": servico },
      },
      Mounts: servico === "db" ? [volume] : [],
    }));
    const identidade = identidadeCompose(modelo, { ID: "qa" }, containers, {
      projeto,
      app: "app",
      db: "db",
    });
    escrever(caminhos.identidade, JSON.stringify(identidade));
    const trava = path.join(caminhos.lockDir, `operacoes-${identidade.trava}.lock`);
    escrever(trava, "");
    const executar = ctx.executar;
    ctx.executar = (comando, args, opcoes) => {
      if (comando === "id") return ok(`${process.geteuid()}\n`);
      if (comando === "docker") {
        if (args[0] === "info") return ok("qa");
        if (args[0] === "inspect") return ok(JSON.stringify(containers));
        if (args.includes("config")) return ok(JSON.stringify(modelo));
        if (args.includes("ps")) return ok(containers.map(({ Id }) => Id).join("\n"));
      }
      return executar(comando, args, opcoes);
    };
    const marcador = path.join(caminhos.estadoDir, "formato-backup.json");
    const legado = '{"versao":1,"formato":"legado"}\n';
    escrever(marcador, legado);
    const anterior = `30 2 * * * frequenciapp "${caminhos.appDir}/scripts/servidor/backup-banco.sh"\n`;
    escrever(caminhos.cronFrequenciapp, anterior, 0o644);
    const outraAgenda = path.join(raiz, "etc/cron.d/outro-backup");
    const outroBackup = (projeto) =>
      `COMPOSE_PROJECT_NAME=${projeto}\n30 2 * * * root /opt/outro-checkout/scripts/servidor/backup-banco.sh\n`;
    escrever(outraAgenda, outroBackup(caminhos.projetoCompose), 0o644);
    assert.throws(() => agendador.executar(ctx), /outro cron.*produtor/i);
    assert.equal(lerCron(raiz), anterior);
    assert.equal(fs.readFileSync(outraAgenda, "utf8"), outroBackup(caminhos.projetoCompose));

    const vizinho = outroBackup(`${caminhos.projetoCompose}-vizinho`);
    escrever(outraAgenda, vizinho, 0o644);
    comTravaOcupada(trava, () =>
      assert.throws(() => agendador.executar(ctx), /trava legada.*ocupada/i),
    );
    assert.equal(lerCron(raiz), anterior);
    assert.equal(agendador.executar(ctx).detalhes.estagio, "final");
    assert.match(lerCron(raiz), /atualizar automatico/);
    assert.equal(fs.readFileSync(outraAgenda, "utf8"), vizinho);
    assert.equal(fs.readFileSync(marcador, "utf8"), legado);
  });

  it("recusa cron final com par sem o subcomando atualizar automatico antes de gravar", () => {
    const { raiz, caminhos } = prepararRaiz();
    const par = criarParAtivo(raiz);
    const { ctx } = criarCtx(raiz, { par, estagioCron: "final" });
    const anterior = "# agenda anterior preservada\n";
    escrever(caminhos.cronFrequenciapp, anterior, 0o644);
    assert.throws(() => agendador.executar(ctx), /atualizar automatico/);
    assert.equal(lerCron(raiz), anterior);
  });

  it("não persiste o estágio final no instalador.json", () => {
    const { raiz } = prepararRaiz();
    const par = criarParAtivo(raiz, { subcomandos: ["atualizar automatico"] });
    const { ctx } = criarCtx(raiz, { par, estagioCron: "final" });
    assert.equal(agendador.executar(ctx).detalhes.estagio, "final");
    assert.equal(
      agendador.estagioCronDeclarado({ configuracao: { estagioCron: "final" } }),
      "final",
    );
  });

  it("recusa primeira publicação final com atualizador já habilitado sem mutar nada", () => {
    const { raiz, caminhos } = prepararRaiz();
    const par = criarParAtivo(raiz, {
      subcomandos: ["atualizar automatico"],
      habilitada: true,
    });
    const { ctx } = criarCtx(raiz, { par, estagioCron: "final" });
    const anterior = "# cron anterior\n";
    const logrotate = path.join(raiz, "etc/logrotate.d/frequenciapp");
    escrever(caminhos.cronFrequenciapp, anterior, 0o644);
    escrever(logrotate, "# rotação anterior\n", 0o644);
    escrever(path.join(caminhos.estadoDir, "cron-anterior.txt"), "anterior preservado\n");
    assert.throws(() => agendador.executar(ctx), /primeira publicação do cron final.*desligado/);
    assert.equal(lerCron(raiz), anterior);
    assert.equal(fs.readFileSync(logrotate, "utf8"), "# rotação anterior\n");
    assert.equal(
      fs.readFileSync(path.join(caminhos.estadoDir, "cron-anterior.txt"), "utf8"),
      "anterior preservado\n",
    );
  });

  it("recusa diretório no log da atualização reconferindo todos os logs antes de publicar", () => {
    const { raiz, caminhos } = prepararRaiz();
    const par = criarParAtivo(raiz, { subcomandos: ["atualizar automatico"] });
    const { ctx } = criarCtx(raiz, { par, estagioCron: "final" });
    const anterior = "# cron anterior\n";
    const logrotate = path.join(raiz, "etc/logrotate.d/frequenciapp");
    escrever(caminhos.cronFrequenciapp, anterior, 0o644);
    escrever(logrotate, "# rotação anterior\n", 0o644);
    fs.mkdirSync(path.join(raiz, "var/log/frequenciapp-atualizar.log"), { recursive: true });
    assert.throws(() => agendador.executar(ctx), /log do backup novo.*0600/);
    assert.equal(lerCron(raiz), anterior);
    assert.equal(fs.readFileSync(logrotate, "utf8"), "# rotação anterior\n");
    assert.equal(fs.existsSync(path.join(caminhos.estadoDir, "cron-anterior.txt")), false);
  });

  it("valida no preflight o horário do ops.env e a política final", () => {
    {
      const { raiz, caminhos } = prepararRaiz();
      const par = criarParAtivo(raiz, { subcomandos: ["atualizar automatico"] });
      fs.appendFileSync(caminhos.opsEnv, "ATUALIZAR_HORARIO='61 5 * * *'\n");
      const { ctx } = criarCtx(raiz, { par, estagioCron: "final" });
      assert.throws(
        () => agendador.validarPreflightAgendador(ctx),
        /horário de atualizar no cron é inválido/,
      );
    }
    {
      const { raiz, caminhos } = prepararRaiz();
      const par = criarParAtivo(raiz, {
        subcomandos: ["atualizar automatico"],
        habilitada: true,
      });
      const { ctx } = criarCtx(raiz, { par, estagioCron: "final" });
      assert.throws(
        () => agendador.validarPreflightAgendador(ctx),
        /primeira publicação do cron final.*desligado/,
      );
      assert.equal(fs.existsSync(caminhos.cronFrequenciapp), false);
    }
  });

  it("resolve ATUALIZAR_HORARIO do ops.env sem usar o app.env", () => {
    {
      const { raiz, caminhos } = prepararRaiz();
      const par = criarParAtivo(raiz, { subcomandos: ["atualizar automatico"] });
      fs.appendFileSync(caminhos.appEnv, "ATUALIZAR_HORARIO='1 1 * * *'\n");
      fs.appendFileSync(caminhos.opsEnv, "ATUALIZAR_HORARIO='45 5 * * *'\n");
      const { ctx } = criarCtx(raiz, { par, estagioCron: "final" });
      assert.equal(agendador.executar(ctx).estado, "concluida");
      assert.match(lerCron(raiz), /^45 5 \* \* \* root umask 077 && ".*atualizar automatico /m);
    }
    {
      const { raiz, caminhos } = prepararRaiz();
      const par = criarParAtivo(raiz, { subcomandos: ["atualizar automatico"] });
      fs.appendFileSync(caminhos.appEnv, "ATUALIZAR_HORARIO='1 1 * * *'\n");
      const { ctx } = criarCtx(raiz, { par, estagioCron: "final" });
      assert.equal(agendador.executar(ctx).estado, "concluida");
      assert.match(lerCron(raiz), /^30 4 \* \* \* root umask 077 && ".*atualizar automatico /m);
    }
  });

  it("grava MIGRAR_NA_PARTIDA=false no ambiente final e true na transição", () => {
    for (const [estagio, esperado] of [
      ["final", "false"],
      ["transicao", "true"],
    ]) {
      const { raiz, caminhos } = prepararRaiz();
      const configuracao = configuracaoRetomada({
        estagioCron: estagio,
        pularContas: true,
        retencaoDias: 30,
        retencaoMinimo: 7,
      });
      const { ctx } = criarCtx(raiz, { configuracao });
      ctx.segredos = [];
      ambiente.executar(ctx);
      const app = fs.readFileSync(caminhos.appEnv, "utf8");
      assert.match(app, new RegExp(`^MIGRAR_NA_PARTIDA=${esperado}$`, "m"));
    }
  });

  it("recusa recriar a aplicação final quando o Compose renderizado diverge de false", () => {
    for (const [rotulo, valor] of [
      ["ops sobrescreve app", "true"],
      ["ausente no renderizado", null],
    ]) {
      const { raiz } = prepararRaiz();
      const { ctx } = criarCtx(raiz, { configuracao: { estagioCron: "final" } });
      const chamadas = [];
      const modelo = {
        name: "frequenciapp-teste",
        services: {
          app: {
            environment: valor === null ? {} : { MIGRAR_NA_PARTIDA: valor },
          },
        },
      };
      ctx.executar = (comando, argumentos = []) => {
        chamadas.push({ comando, argumentos });
        if (String(argumentos[0] ?? "").endsWith("compose.sh")) {
          if (argumentos.includes("--format")) return ok(JSON.stringify(modelo));
          if (argumentos.includes("--quiet")) return ok("");
        }
        return falha();
      };
      assert.throws(
        () => compose.executar(ctx),
        {
          codigo: "E_VALIDACAO",
          message: /MIGRAR_NA_PARTIDA=false/,
        },
        rotulo,
      );
      assert.equal(
        chamadas.some(({ argumentos }) => argumentos.includes("up")),
        false,
        "não pode chamar up com a configuração recusada",
      );
    }
  });

  it("aceita o Compose final renderizado com false antes de seguir", () => {
    const { raiz } = prepararRaiz();
    const { ctx } = criarCtx(raiz, { configuracao: { estagioCron: "final" } });
    ctx.naoIniciar = true;
    const chamadas = [];
    ctx.executar = (comando, argumentos = []) => {
      chamadas.push({ comando, argumentos });
      if (String(argumentos[0] ?? "").endsWith("compose.sh")) {
        if (argumentos.includes("--format"))
          return ok(
            JSON.stringify({
              name: "frequenciapp-teste",
              services: { app: { environment: { MIGRAR_NA_PARTIDA: "false" } } },
            }),
          );
        if (argumentos.includes("--quiet")) return ok("");
      }
      return falha();
    };
    assert.equal(compose.executar(ctx).estado, "concluida");
    assert.equal(
      chamadas.some(({ argumentos }) => argumentos.includes("up")),
      false,
    );
  });

  it("republica a agenda final já publicada mesmo com a política ligada", () => {
    const primeira = prepararRaiz();
    const par = criarParAtivo(primeira.raiz, {
      subcomandos: ["atualizar automatico"],
      habilitada: false,
    });
    const { ctx } = criarCtx(primeira.raiz, { par, estagioCron: "final" });
    assert.equal(agendador.executar(ctx).detalhes.estagio, "final");
    const agendaFinal = lerCron(primeira.raiz);

    const { raiz, caminhos } = prepararRaiz();
    const ligado = criarParAtivo(raiz, {
      subcomandos: ["atualizar automatico"],
      habilitada: true,
    });
    escrever(caminhos.cronFrequenciapp, agendaFinal, 0o644);
    const { ctx: ctxLigado } = criarCtx(raiz, { par: ligado, estagioCron: "final" });
    assert.equal(agendador.executar(ctxLigado).detalhes.estagio, "final");
  });

  it("recusa --desde-etapa agendador sem estágio explícito quando a agenda anterior é final", () => {
    const { raiz, caminhos } = prepararRaiz();
    const par = criarParAtivo(raiz, { subcomandos: ["atualizar automatico"] });
    const configuracao = configuracaoRetomada();
    gravarAmbienteProxy(caminhos, configuracao);
    const { ctx } = criarCtx(raiz, { par });
    const anterior = "# agenda anterior preservada\n";
    escrever(caminhos.cronFrequenciapp, anterior, 0o644);
    const estado = estadoConcluido(configuracao, {
      preflightCron: "final",
      agendadorCron: "final",
    });
    const { documento } = executarRetomada(raiz, configuracao, estado, ctx, {
      retomar: false,
      desdeEtapa: "agendador",
    });
    assert.equal(documento.ok, false);
    assert.match(documento.erros[0].mensagem, /exige repetir --estagio-cron final/);
    assert.equal(lerCron(raiz), anterior);
  });

  it("recusa retomada ambígua do agendador depois de tentativa final sem mutar a agenda", () => {
    const { raiz, caminhos } = prepararRaiz();
    const par = criarParAtivo(raiz, { subcomandos: ["atualizar automatico"] });
    const configuracao = configuracaoRetomada();
    gravarAmbienteProxy(caminhos, configuracao);
    const { ctx } = criarCtx(raiz, { par });
    const anterior = "# agenda anterior preservada\n";
    escrever(caminhos.cronFrequenciapp, anterior, 0o644);
    const estado = estadoConcluido(configuracao, {
      agendadorPendente: true,
      preflightCron: "final",
    });
    const { documento } = executarRetomada(raiz, configuracao, estado, ctx);
    assert.equal(documento.ok, false);
    assert.match(documento.erros[0].mensagem, /exige repetir --estagio-cron final/);
    assert.equal(lerCron(raiz), anterior);
  });

  it("reaplica somente o agendador no final explícito quando as etapas já estão concluídas", () => {
    const { raiz, caminhos } = prepararRaiz();
    const par = criarParAtivo(raiz, { subcomandos: ["atualizar automatico"] });
    const configuracao = configuracaoRetomada({ estagioCron: "final" });
    gravarAmbienteProxy(caminhos, configuracao);
    const { ctx } = criarCtx(raiz, { par, estagioCron: "transicao" });
    assert.equal(agendador.executar(ctx).detalhes.estagio, "transicao");
    const estado = estadoConcluido(configuracao, {
      preflightCron: "transicao",
      agendadorCron: "transicao",
    });
    const gravacoes = [];
    const { documento, chamadas } = executarRetomada(raiz, configuracao, estado, ctx, {
      observarEstado: (valor) => gravacoes.push(structuredClone(valor)),
    });
    assert.equal(documento.ok, true, JSON.stringify(documento.erros));
    assert.equal(documento.etapas.find(({ id }) => id === "agendador").detalhes.estagio, "final");
    const execucaoAgendador = gravacoes.find((valor) =>
      valor.etapas.some((etapa) => etapa.id === "agendador" && etapa.estado === "executando"),
    );
    assert.ok(execucaoAgendador, "primeiro estado executando do agendador não foi gravado");
    assert.equal(
      execucaoAgendador.etapas.find(({ id }) => id === "agendador").detalhes.estagioCron,
      "final",
    );
    assert.match(lerCron(raiz), /atualizar automatico/);
    assert.equal(
      chamadas.some(({ argumentos }) =>
        argumentos.some((argumento) => String(argumento).endsWith("compose.sh")),
      ),
      false,
    );
  });

  it("valida no preflight os logs do executor antes de mutar arquivos", () => {
    const { raiz, caminhos } = prepararRaiz();
    const par = criarParAtivo(raiz, { subcomandos: ["atualizar automatico"] });
    const anterior = "# cron anterior\n";
    const logrotateAnterior = "# rotação anterior\n";
    const anteriorGuarda = "anterior preservado\n";
    escrever(caminhos.cronFrequenciapp, anterior, 0o644);
    const logrotate = path.join(raiz, "etc/logrotate.d/frequenciapp");
    escrever(logrotate, logrotateAnterior, 0o644);
    escrever(path.join(caminhos.estadoDir, "cron-anterior.txt"), anteriorGuarda, 0o600);
    fs.mkdirSync(path.join(raiz, "var/log/frequenciapp-atualizar.log"), { recursive: true });
    const { ctx } = criarCtx(raiz, { par, estagioCron: "final" });
    assert.throws(() => agendador.validarPreflightAgendador(ctx), /log do backup novo.*0600/);
    assert.equal(lerCron(raiz), anterior);
    assert.equal(fs.readFileSync(logrotate, "utf8"), logrotateAnterior);
    assert.equal(
      fs.readFileSync(path.join(caminhos.estadoDir, "cron-anterior.txt"), "utf8"),
      anteriorGuarda,
    );
  });

  it("valida no preflight apenas os horários das rotinas emitidas no estágio", () => {
    const { raiz, caminhos } = prepararRaiz();
    fs.appendFileSync(caminhos.opsEnv, "ATUALIZAR_HORARIO='61 5 * * *'\n");
    const { ctx } = criarCtx(raiz, { estagioCron: "transicao" });
    assert.doesNotThrow(() => agendador.validarPreflightAgendador(ctx));
    const resultado = agendador.executar(ctx);
    assert.equal(resultado.detalhes.estagio, "transicao");
    assert.doesNotMatch(lerCron(raiz), /atualizar automatico/);
    const final = criarCtx(raiz, {
      configuracao: { estagioCron: "final" },
    }).ctx;
    assert.throws(
      () => agendador.validarPreflightAgendador(final),
      /horário de atualizar no cron é inválido/,
    );
  });

  it("antecipa incompatibilidade do marcador go com o backup inicial sem impor formato legado quando não usado", () => {
    const { raiz, caminhos } = prepararRaiz();
    escrever(path.join(caminhos.estadoDir, "formato-backup.json"), '{"versao":1,"formato":"go"}\n');
    const configuracao = configuracaoRetomada();
    const { ctx } = criarCtx(raiz, { par: criarParAtivo(raiz), estagioCron: "final" });
    const estado = estadoConcluido(configuracao, { agendadorCron: "final" });
    estado.backup = {
      ultimoRecibo: "frequenciapp-20261215T120000Z-abcdef12.confirmado.json",
      verificadoEm: "2026-11-11T12:00:00Z",
    };
    const ordem = ordemEtapasPara("simples");
    const indiceBackup = ordem.indexOf("backup-inicial");
    const indiceAgendador = ordem.indexOf("agendador");
    const base = { ...ctx, ordemEtapas: ordem, estado };
    assert.throws(() => agendador.validarCompatibilidadeEtapas(base, 0), { codigo: "E_BACKUP" });
    assert.throws(() => agendador.validarCompatibilidadeEtapas(base, indiceAgendador), {
      codigo: "E_BACKUP",
    });
    assert.doesNotThrow(() =>
      agendador.validarCompatibilidadeEtapas({ ...base, naoIniciar: true }, 0),
    );
    const backupPulado = {
      ...base,
      estado: {
        ...estado,
        backup: { ultimoRecibo: null, verificadoEm: null },
        etapas: estado.etapas.map((etapa) =>
          etapa.id === "backup-inicial" ? { ...etapa, estado: "pulada", detalhes: {} } : etapa,
        ),
      },
    };
    assert.doesNotThrow(() =>
      agendador.validarCompatibilidadeEtapas(backupPulado, indiceAgendador + 1),
    );
    const pulado = backupInicial.executar({
      naoIniciar: true,
      caminhos,
      agora: () => "2026-11-11T12:00:00Z",
    });
    assert.equal(pulado.estado, "pulada");
    assert.ok(indiceBackup < indiceAgendador);
  });

  it("recusa retomada com intenção final posterior ao agendador antigo antes de gravar estado", () => {
    const { raiz, caminhos } = prepararRaiz();
    const configuracao = configuracaoRetomada();
    gravarAmbienteProxy(caminhos, configuracao);
    const { ctx } = criarCtx(raiz, {});
    const estado = estadoConcluido(configuracao, {
      preflightCron: "final",
      agendadorCron: "transicao",
    });
    const preflightAnterior = estado.etapas.find(({ id }) => id === "preflight");
    preflightAnterior.inicio = "2026-11-11T12:05:00Z";
    preflightAnterior.fim = preflightAnterior.inicio;
    const agendadorAnterior = estado.etapas.find(({ id }) => id === "agendador");
    agendadorAnterior.inicio = "2026-11-11T12:00:00Z";
    agendadorAnterior.fim = agendadorAnterior.inicio;
    const backupPendente = estado.etapas.find(({ id }) => id === "backup-inicial");
    backupPendente.estado = "falhou";
    backupPendente.codigo = "E_BACKUP";
    backupPendente.fim = "2026-11-11T12:04:00Z";
    const gravacoes = [];
    const { documento } = executarRetomada(raiz, configuracao, estado, ctx, {
      observarEstado: (valor) => gravacoes.push(structuredClone(valor)),
    });
    assert.equal(documento.ok, false);
    assert.match(documento.erros[0].mensagem, /exige repetir --estagio-cron final/);
    assert.equal(gravacoes.length, 0);
  });

  it("recusa retomada sem escolha quando a intenção final pendente não tem etapas a executar", () => {
    const { raiz, caminhos } = prepararRaiz();
    const configuracao = configuracaoRetomada();
    gravarAmbienteProxy(caminhos, configuracao);
    const { ctx } = criarCtx(raiz, {});
    const estado = estadoConcluido(configuracao, {
      preflightCron: "final",
      agendadorCron: "transicao",
    });
    const preflightAnterior = estado.etapas.find(({ id }) => id === "preflight");
    preflightAnterior.inicio = "2026-11-11T12:05:00Z";
    preflightAnterior.fim = preflightAnterior.inicio;
    const agendadorAnterior = estado.etapas.find(({ id }) => id === "agendador");
    agendadorAnterior.inicio = "2026-11-11T12:00:00Z";
    agendadorAnterior.fim = agendadorAnterior.inicio;
    const gravacoes = [];
    const { documento } = executarRetomada(raiz, configuracao, estado, ctx, {
      observarEstado: (valor) => gravacoes.push(structuredClone(valor)),
    });
    assert.equal(documento.ok, false);
    assert.match(documento.erros[0].mensagem, /exige repetir --estagio-cron final/);
    assert.equal(gravacoes.length, 0);
  });

  it("valida horários e logs das rotinas efetivas quando ambiente será executado", () => {
    {
      const { raiz, caminhos } = prepararRaiz();
      const ops = fs
        .readFileSync(caminhos.opsEnv, "utf8")
        .replace("BACKUP_PLANILHAS_HABILITADO=true", "BACKUP_PLANILHAS_HABILITADO=false");
      escrever(caminhos.opsEnv, `${ops}BACKUP_PLANILHAS_HORARIO='61 5 * * *'\n`, 0o600);
      const { ctx } = criarCtx(raiz, {
        configuracao: { backupPlanilhasHabilitado: "true" },
      });
      assert.throws(
        () => agendador.validarPreflightAgendador(ctx, { inicio: 0 }),
        /horário de backup-planilhas no cron é inválido/,
      );
      const { ctx: ctxDesligado } = criarCtx(raiz, {
        configuracao: { backupPlanilhasHabilitado: "false" },
      });
      assert.doesNotThrow(() => agendador.validarPreflightAgendador(ctxDesligado, { inicio: 0 }));
      const ordem = ordemEtapasPara("simples");
      const depoisDoAmbiente = ordem.indexOf("ambiente") + 1;
      assert.doesNotThrow(() =>
        agendador.validarPreflightAgendador(
          { ...ctx, ordemEtapas: ordem },
          { inicio: depoisDoAmbiente },
        ),
      );
    }
    {
      const { raiz, caminhos } = prepararRaiz();
      fs.mkdirSync(path.join(caminhos.logDir, "backup-planilhas.log"), { recursive: true });
      const { ctx } = criarCtx(raiz, {});
      assert.throws(
        () => agendador.validarPreflightAgendador(ctx, { inicio: 0 }),
        /log da rotina backup-planilhas precisa ser um arquivo regular/,
      );
      const { ctx: ctxDesligado } = criarCtx(raiz, {
        configuracao: { backupPlanilhasHabilitado: "false" },
      });
      assert.doesNotThrow(() => agendador.validarPreflightAgendador(ctxDesligado, { inicio: 0 }));
    }
  });

  it("lê o marcador de formato na fonte do backup inicial e só quando a etapa é usada", () => {
    const { raiz, caminhos } = prepararRaiz();
    const alternativo = path.join(raiz, "estado-alternativo");
    fs.mkdirSync(alternativo, { recursive: true });
    escrever(
      path.join(alternativo, "formato-backup.json"),
      `${JSON.stringify({ versao: 1, formato: "legado" })}\n`,
      0o600,
    );
    fs.appendFileSync(caminhos.opsEnv, `ESTADO_DIR=${alternativo}\n`);
    const configuracao = configuracaoRetomada();
    const { ctx } = criarCtx(raiz, {});
    const base = { ...ctx, ordemEtapas: ordemEtapasPara("simples") };
    const marcador = path.join(caminhos.estadoDir, "formato-backup.json");
    escrever(marcador, '{"versao":1,"formato":"go"}\n', 0o600);
    assert.throws(() => agendador.validarCompatibilidadeEtapas(base, 0), {
      codigo: "E_BACKUP",
    });
    assert.doesNotThrow(() =>
      agendador.validarCompatibilidadeEtapas({ ...base, naoIniciar: true }, 0),
    );
    const estado = estadoConcluido(configuracao, { agendadorCron: "final" });
    estado.backup = {
      ultimoRecibo: "frequenciapp-20261215T120000Z-abcdef12.confirmado.json",
      verificadoEm: "2026-11-11T12:00:00Z",
    };
    const indiceBackup = base.ordemEtapas.indexOf("backup-inicial");
    assert.throws(
      () => agendador.validarCompatibilidadeEtapas({ ...base, estado }, indiceBackup + 1),
      { codigo: "E_BACKUP" },
    );
    const backupPulado = {
      ...base,
      estado: {
        ...estado,
        backup: { ultimoRecibo: null, verificadoEm: null },
        etapas: estado.etapas.map((etapa) =>
          etapa.id === "backup-inicial" ? { ...etapa, estado: "pulada", detalhes: {} } : etapa,
        ),
      },
    };
    assert.doesNotThrow(() =>
      agendador.validarCompatibilidadeEtapas(backupPulado, indiceBackup + 1),
    );
  });

  it("recusa retomada sem escolha quando só firewall está pendente e há intenção final", () => {
    const { raiz, caminhos } = prepararRaiz();
    const par = criarParAtivo(raiz, { subcomandos: ["atualizar automatico"] });
    const configuracao = configuracaoRetomada();
    gravarAmbienteProxy(caminhos, configuracao);
    const { ctx } = criarCtx(raiz, { par });
    const anterior = "# agenda anterior preservada\n";
    escrever(caminhos.cronFrequenciapp, anterior, 0o644);
    const estado = estadoConcluido(configuracao, {
      preflightCron: "final",
      agendadorCron: "transicao",
    });
    const firewall = estado.etapas.find(({ id }) => id === "firewall");
    firewall.estado = "pendente";
    const gravacoes = [];
    const { documento } = executarRetomada(raiz, configuracao, estado, ctx, {
      observarEstado: (valor) => gravacoes.push(structuredClone(valor)),
    });
    assert.equal(documento.ok, false);
    assert.match(documento.erros[0].mensagem, /exige repetir --estagio-cron final/);
    assert.equal(gravacoes.length, 0);
    assert.equal(lerCron(raiz), anterior);
  });

  it("preserva a troca para transição interrompida antes do agendador", () => {
    for (const firewallPendente of [false, true]) {
      const { raiz, caminhos } = prepararRaiz();
      const par = criarParAtivo(raiz, { subcomandos: ["atualizar automatico"] });
      const configuracao = configuracaoRetomada();
      gravarAmbienteProxy(caminhos, configuracao);
      agendador.executar(criarCtx(raiz, { par, estagioCron: "final" }).ctx);
      prepararTravaLegada(caminhos);
      fs.unlinkSync(caminhos.cronFrequenciapp);
      const { ctx } = criarCtx(raiz, { par });
      const estado = estadoConcluido(configuracao, {
        preflightCron: "final",
        agendadorCron: "final",
      });
      const agenda = estado.etapas.find(({ id }) => id === "agendador");
      if (firewallPendente) {
        estado.etapas.find(({ id }) => id === "firewall").estado = "pendente";
      } else {
        agenda.fim = "2026-11-11T11:59:59Z";
      }
      const interrupcao = new Error("interrupção depois de gravar a intenção");
      assert.throws(
        () =>
          executarRetomada(raiz, configuracao, estado, ctx, {
            retomar: false,
            desdeEtapa: "agendador",
            estagioCron: "transicao",
            origemEstagio: "flag",
            depoisDeGravar: () => {
              throw interrupcao;
            },
          }),
        (erro) => erro === interrupcao,
      );
      const interrompido = lerEstado({ raiz }).estado;
      assert.equal(
        interrompido.etapas.find(({ id }) => id === "preflight").detalhes.estagioCron,
        "transicao",
      );
      assert.equal(
        interrompido.etapas.find(({ id }) => id === "agendador").detalhes.estagioCron,
        "final",
      );

      let gravacoes = 0;
      const { documento, chamadas } = executarRetomada(raiz, configuracao, interrompido, ctx, {
        observarEstado: () => {
          gravacoes++;
        },
      });
      assert.equal(documento.ok, false);
      assert.match(documento.erros[0].mensagem, /exige repetir --estagio-cron transicao/);
      assert.equal(gravacoes, 0);
      assert.deepEqual(chamadas, []);
      assert.equal(fs.existsSync(caminhos.cronFrequenciapp), false);

      const confirmada = executarRetomada(raiz, configuracao, interrompido, ctx, {
        estagioCron: "transicao",
        origemEstagio: "flag",
      }).documento;
      assert.equal(confirmada.ok, true, JSON.stringify(confirmada.erros));
      assert.equal(agendador.estagioCronPublicado(ctx), "transicao");
    }
  });

  it("M3: recusa voltar enquanto o backup Go ainda está agendado, mesmo sem o atualizador", () => {
    const { raiz, caminhos } = prepararRaiz();
    const par = criarParAtivo(raiz, { subcomandos: ["atualizar automatico"] });
    const configuracao = configuracaoRetomada();
    gravarAmbienteProxy(caminhos, configuracao);
    agendador.executar(criarCtx(raiz, { par, estagioCron: "final" }).ctx);
    prepararTravaLegada(caminhos);
    const cron = lerCron(raiz).replace(
      /^(?!#).* atualizar automatico .*$/m,
      "# atualização suspensa",
    );
    escrever(caminhos.cronFrequenciapp, cron, 0o644);
    const estado = estadoConcluido(configuracao, {
      preflightCron: "final",
      agendadorCron: "final",
    });
    const { ctx } = criarCtx(raiz, { par });
    const { documento } = executarRetomada(raiz, configuracao, estado, ctx, {
      estagioCron: "transicao",
      origemEstagio: "flag",
    });
    assert.equal(documento.ok, false);
    assert.equal(documento.erros[0].codigo, "E_VALIDACAO");
    assert.match(documento.erros[0].mensagem, /suspenda.*executor/i);
    assert.equal(lerCron(raiz), cron);
    assert.equal(fs.existsSync(path.join(caminhos.estadoDir, "cron-anterior.txt")), false);
  });

  for (const lado of ["legado", "executor"]) {
    it(`M3: recusa a volta com a trava real do ${lado} ocupada mesmo sem arquivo de cron`, () => {
      const { raiz, caminhos } = prepararRaiz();
      const par = criarParAtivo(raiz, { subcomandos: ["atualizar automatico"] });
      const configuracao = configuracaoRetomada();
      gravarAmbienteProxy(caminhos, configuracao);
      agendador.executar(criarCtx(raiz, { par, estagioCron: "final" }).ctx);
      const legado = prepararTravaLegada(caminhos);
      fs.unlinkSync(caminhos.cronFrequenciapp);
      // Exercita cada autoridade persistida sem depender da outra.
      if (lado === "legado") fs.unlinkSync(path.join(raiz, "etc/logrotate.d/frequenciapp"));
      const estagioAnterior = lado === "legado" ? "final" : "transicao";
      const estado = estadoConcluido(configuracao, {
        preflightCron: estagioAnterior,
        agendadorCron: estagioAnterior,
      });
      const { ctx } = criarCtx(raiz, { par });
      const { documento } = comTravaOcupada(lado === "legado" ? legado : par.caminhoTrava, () =>
        executarRetomada(raiz, configuracao, estado, ctx, {
          estagioCron: "transicao",
          origemEstagio: "flag",
        }),
      );
      assert.equal(documento.ok, false);
      assert.equal(documento.erros[0].codigo, "E_VALIDACAO");
      assert.match(documento.erros[0].mensagem, /trava.*ocupada/i);
      assert.equal(fs.existsSync(caminhos.cronFrequenciapp), false);
    });
  }

  for (const [caso, recusa, consultasEsperadas] of [
    ["pendência no preflight", /atualização em curso ou pendente/, [1]],
    ["pendência após o preflight", /atualização em curso ou pendente/, [1, 1]],
    ["pendência Go em disco sob as duas travas", /pendência de manutenção/, [1, 1]],
    ["gatilho Go rearmado sob as duas travas", /suspenda.*executor/i, [1, 1]],
    ["situação inconclusiva", /não confirmou a situação do par ativo/, [1]],
    ["par ausente", /Não há par ativo/, []],
    ["trava ausente", /trava do par ativo está ausente/, []],
    ["par livre", null, [1, 1]],
  ]) {
    it(`confere o executor ao retirar o cron final: ${caso}`, () => {
      const { raiz, caminhos } = prepararRaiz();
      const par = criarParAtivo(raiz, { subcomandos: ["atualizar automatico"] });
      const configuracao = configuracaoRetomada();
      gravarAmbienteProxy(caminhos, configuracao);
      agendador.executar(criarCtx(raiz, { par, estagioCron: "final" }).ctx);
      const travaLegada = prepararTravaLegada(caminhos);
      const cronPausado = lerCron(raiz).replace(
        /^(?!#).*frequenciapp-manutencao.*$/gm,
        "# Go suspenso",
      );
      escrever(caminhos.cronFrequenciapp, cronPausado, 0o644);
      const marcador = path.join(caminhos.estadoDir, "formato-backup.json");
      const legado = '{"versao":1,"formato":"legado"}\n';
      escrever(marcador, legado);
      if (caso === "par ausente") fs.unlinkSync(par.caminhos.atual);
      if (caso === "trava ausente") fs.unlinkSync(par.caminhoTrava);

      const recibo = path.join(caminhos.estadoDir, "cron-anterior.txt");
      escrever(recibo, "# cópia anterior\n");
      const arquivos = [
        caminhos.cronFrequenciapp,
        path.join(raiz, "etc/logrotate.d/frequenciapp"),
        recibo,
      ];
      const anteriores = arquivos.map((arquivo) => fs.readFileSync(arquivo));
      const { ctx } = criarCtx(raiz, { par });
      const consultas = [];
      const escritas = [];
      const estadoDaTrava = () => spawnSync("flock", ["-n", par.caminhoTrava, "true"]).status;
      const pendenciaGo = path.join(path.dirname(par.caminhoTrava), "tentativa-pendente.json");
      const outroCron = path.join(raiz, "etc/cron.d/backup-rearmado");
      const linhaGo = `30 2 * * * root "${par.caminhos.atualBinario}" backup\n`;
      let mudouSobTravas = false;
      let pendente = caso === "pendência no preflight";
      const executar = ctx.executar;
      ctx.executar = (comando, argumentos, opcoes) => {
        const resultado = executar(comando, argumentos, opcoes);
        if (comando !== par.binario || argumentos[0] !== "situacao") return resultado;
        consultas.push(estadoDaTrava());
        if (
          consultas.length === 2 &&
          [
            "pendência Go em disco sob as duas travas",
            "gatilho Go rearmado sob as duas travas",
          ].includes(caso)
        ) {
          assert.equal(consultas.at(-1), 1);
          assert.equal(spawnSync("flock", ["-n", travaLegada, "true"]).status, 1);
          mudouSobTravas = true;
          if (caso.startsWith("pendência")) escrever(pendenciaGo, "{}\n");
          else escrever(outroCron, linhaGo, 0o644);
        }
        const situacao = JSON.parse(resultado.stdout);
        if (caso === "situação inconclusiva") delete situacao.dados.config;
        if (pendente) situacao.dados.atualizacaoBloqueada = { estado: "bloqueada" };
        return ok(JSON.stringify(situacao));
      };
      ctx.gravarArquivoAtomico = (arquivo, dados, opcoes) => {
        if (arquivos.includes(arquivo)) {
          escritas.push([estadoDaTrava(), spawnSync("flock", ["-n", travaLegada, "true"]).status]);
        }
        return gravarArquivoAtomico(arquivo, dados, opcoes);
      };

      let gravacoes = 0;
      const estado = estadoConcluido(configuracao, {
        preflightCron: "final",
        agendadorCron: "final",
      });
      const { documento } = executarRetomada(raiz, configuracao, estado, ctx, {
        retomar: false,
        desdeEtapa: "agendador",
        estagioCron: "transicao",
        origemEstagio: "flag",
        observarEstado: () => gravacoes++,
        depoisDeGravar: () => {
          if (caso === "pendência após o preflight") pendente = true;
        },
      });

      if (!recusa) {
        assert.equal(documento.ok, true, JSON.stringify(documento.erros));
        assert.equal(agendador.estagioCronPublicado(ctx), "transicao");
        assert.deepEqual(
          escritas,
          [
            [1, 1],
            [1, 1],
            [1, 1],
          ],
          "os três arquivos são publicados sob as duas travas",
        );
        assert.deepEqual(fs.readFileSync(recibo), anteriores[0]);
        assert.equal(
          lerCron(raiz)
            .split("\n")
            .filter((linha) => linha.includes("backup-banco.sh")).length,
          1,
        );
        const publicada = fs.readFileSync(caminhos.cronFrequenciapp);
        const repetida = executarRetomada(raiz, configuracao, lerEstado({ raiz }).estado, ctx);
        assert.equal(repetida.documento.ok, true, JSON.stringify(repetida.documento.erros));
        assert.deepEqual(fs.readFileSync(caminhos.cronFrequenciapp), publicada);
        assert.deepEqual(
          escritas,
          [
            [1, 1],
            [1, 1],
            [1, 1],
          ],
          "a retomada não escreve de novo",
        );
      } else {
        assert.equal(documento.ok, false, "sem prova de manutenção livre, a agenda não muda");
        assert.match(documento.erros[0].mensagem, recusa);
        assert.equal(gravacoes === 0, caso !== "pendência após o preflight" && !mudouSobTravas);
        assert.deepEqual(escritas, []);
        assert.deepEqual(
          arquivos.map((arquivo) => fs.readFileSync(arquivo)),
          anteriores,
        );
      }
      assert.deepEqual(consultas, consultasEsperadas);
      if (caso === "pendência Go em disco sob as duas travas") {
        assert.equal(mudouSobTravas, true);
        assert.equal(fs.readFileSync(pendenciaGo, "utf8"), "{}\n");
      }
      if (caso === "gatilho Go rearmado sob as duas travas") {
        assert.equal(mudouSobTravas, true);
        assert.equal(fs.readFileSync(outroCron, "utf8"), linhaGo);
      }
      assert.equal(fs.readFileSync(marcador, "utf8"), legado);
      if (caso === "trava ausente") {
        assert.equal(fs.existsSync(par.caminhoTrava), false, "não se cria uma trava substituta");
      } else {
        assert.equal(estadoDaTrava(), 0, "a trava volta a ficar disponível");
      }
    });
  }

  it("grava a escolha final aceita antes das primeiras revalidações e escritas", () => {
    const { raiz, caminhos } = prepararRaiz();
    const par = criarParAtivo(raiz, { subcomandos: ["atualizar automatico"] });
    const configuracao = configuracaoRetomada({ estagioCron: "final" });
    gravarAmbienteProxy(caminhos, configuracao);
    const { ctx } = criarCtx(raiz, { par });
    const anterior = "# agenda anterior preservada\n";
    escrever(caminhos.cronFrequenciapp, anterior, 0o644);
    const estado = estadoConcluido(configuracao, {
      preflightCron: "transicao",
      agendadorCron: "transicao",
    });
    const gravacoes = [];
    executarRetomada(raiz, configuracao, estado, ctx, {
      retomar: false,
      desdeEtapa: "ambiente",
      estagioCron: "final",
      origemEstagio: "flag",
      observarEstado: (valor) => gravacoes.push(structuredClone(valor)),
    });
    assert.ok(gravacoes.length > 0, "a retomada não gravou estado");
    const primeira = gravacoes[0];
    assert.equal(
      primeira.etapas.find(({ id }) => id === "preflight")?.detalhes?.estagioCron,
      "final",
    );
    assert.equal(
      primeira.etapas.find(({ id }) => id === "fonte")?.estado,
      "concluida",
      "a escolha precisa ser gravada antes da revalidação anterior",
    );
    const indiceFonteExecutando = gravacoes.findIndex(
      (valor) => valor.etapas.find(({ id }) => id === "fonte")?.estado === "executando",
    );
    if (indiceFonteExecutando >= 0) {
      assert.ok(indiceFonteExecutando > 0);
      assert.equal(
        gravacoes[indiceFonteExecutando].etapas.find(({ id }) => id === "preflight")?.detalhes
          ?.estagioCron,
        "final",
      );
    }
  });

  it("não confirma troca de estágio com instalador.json lido automaticamente", () => {
    const { raiz, caminhos } = prepararRaiz();
    const par = criarParAtivo(raiz, { subcomandos: ["atualizar automatico"] });
    const configuracao = configuracaoRetomada({ estagioCron: "transicao" });
    gravarAmbienteProxy(caminhos, configuracao);
    const publicacao = criarCtx(raiz, { par, estagioCron: "final" }).ctx;
    agendador.executar(publicacao);
    const cronFinal = lerCron(raiz);
    const { ctx } = criarCtx(raiz, { par });
    const estado = estadoConcluido(configuracao, {
      preflightCron: "final",
      agendadorCron: "final",
    });
    const gravacoes = [];
    const { documento } = executarRetomada(raiz, configuracao, estado, ctx, {
      estagioCron: "transicao",
      origemEstagio: "config-padrao",
      observarEstado: (valor) => gravacoes.push(structuredClone(valor)),
    });
    assert.equal(documento.ok, true, JSON.stringify(documento.erros));
    assert.equal(lerCron(raiz), cronFinal);
    assert.equal(
      gravacoes.some(
        (valor) => valor.etapas.find(({ id }) => id === "agendador")?.estado === "executando",
      ),
      false,
    );
  });

  it("recusa troca automática de estágio quando a agenda final está publicada", () => {
    const { raiz, caminhos } = prepararRaiz();
    const par = criarParAtivo(raiz, { subcomandos: ["atualizar automatico"] });
    const configuracao = configuracaoRetomada({ estagioCron: "transicao" });
    gravarAmbienteProxy(caminhos, configuracao);
    const publicacao = criarCtx(raiz, { par, estagioCron: "final" }).ctx;
    agendador.executar(publicacao);
    const cronFinal = lerCron(raiz);
    const { ctx } = criarCtx(raiz, { par });
    const estado = estadoConcluido(configuracao, {
      preflightCron: "final",
      agendadorCron: "final",
    });
    const backup = estado.etapas.find(({ id }) => id === "backup-inicial");
    backup.estado = "falhou";
    backup.codigo = "E_BACKUP";
    const gravacoes = [];
    const { documento } = executarRetomada(raiz, configuracao, estado, ctx, {
      estagioCron: "transicao",
      origemEstagio: "config-padrao",
      observarEstado: (valor) => gravacoes.push(structuredClone(valor)),
    });
    assert.equal(documento.ok, false);
    assert.match(documento.erros[0].mensagem, /exige repetir --estagio-cron final/);
    assert.equal(gravacoes.length, 0);
    assert.equal(lerCron(raiz), cronFinal);
  });

  it("exige a escolha explícita antes de publicar cron final a partir da transição", () => {
    const { raiz, caminhos } = prepararRaiz();
    const par = criarParAtivo(raiz, { subcomandos: ["atualizar automatico"] });
    const configuracao = configuracaoRetomada({ estagioCron: "final" });
    gravarAmbienteProxy(caminhos, configuracao);
    const { ctx } = criarCtx(raiz, { par });
    agendador.executar(ctx);
    const cronAnterior = lerCron(raiz);
    assert.equal(agendador.estagioCronPublicado(ctx), "transicao");
    const estado = estadoConcluido(configuracao);

    for (const desdeEtapa of ["agendador", null]) {
      const { documento } = executarRetomada(raiz, configuracao, estado, ctx, {
        retomar: false,
        desdeEtapa,
        estagioCron: "final",
        origemEstagio: "config-padrao",
        observarEstado: () => assert.fail("o arquivo padrão não autoriza gravar a troca"),
      });
      assert.equal(documento.ok, false);
      assert.match(documento.erros[0].mensagem, /--estagio-cron final/);
      assert.equal(lerCron(raiz), cronAnterior);
    }

    const { documento } = executarRetomada(raiz, configuracao, estado, ctx, {
      retomar: false,
      desdeEtapa: "agendador",
      estagioCron: "final",
      origemEstagio: "flag",
    });
    assert.equal(documento.ok, true, JSON.stringify(documento.erros));
    assert.equal(agendador.estagioCronPublicado(ctx), "final");
  });

  it("recusa ESTADO_DIR cuja normalização mudaria o marcador do Bash antes de escrever", () => {
    const { raiz, caminhos } = prepararRaiz();
    const configuracao = configuracaoRetomada();
    gravarAmbienteProxy(caminhos, configuracao);
    const { ctx } = criarCtx(raiz, {});
    const local = path.join(raiz, "local");
    const alvo = path.join(raiz, "alvo");
    fs.mkdirSync(path.join(alvo, "filho"), { recursive: true });
    escrever(path.join(local, "estado/formato-backup.json"), '{"versao":1,"formato":"legado"}\n');
    escrever(path.join(alvo, "estado/formato-backup.json"), '{"versao":1,"formato":"go"}\n');
    fs.symlinkSync(path.join(alvo, "filho"), path.join(local, "atalho"));
    const literal = `${local}/atalho/../estado`;
    assert.match(fs.readFileSync(`${literal}/formato-backup.json`, "utf8"), /"go"/);
    assert.match(fs.readFileSync(path.join(literal, "formato-backup.json"), "utf8"), /"legado"/);
    fs.appendFileSync(caminhos.opsEnv, `ESTADO_DIR=${literal}\n`);
    const agenda = "# agenda anterior\n";
    escrever(caminhos.cronFrequenciapp, agenda, 0o644);
    const estado = estadoConcluido(configuracao);
    for (const desdeEtapa of ["backup-inicial", "agendador"]) {
      const { documento } = executarRetomada(raiz, configuracao, estado, ctx, {
        retomar: false,
        desdeEtapa,
        observarEstado: () => assert.fail(`preflight escreveu o estado a partir de ${desdeEtapa}`),
      });
      assert.equal(documento.ok, false);
      assert.match(documento.erros[0].mensagem, /ESTADO_DIR/);
      assert.equal(lerCron(raiz), agenda);
    }
  });

  it("confere o marcador no consumidor efetivo após os env-files e no cron de transição", () => {
    {
      const { raiz, caminhos } = prepararRaiz();
      const alternativo = path.join(raiz, "estado-alternativo");
      fs.mkdirSync(alternativo, { recursive: true });
      fs.appendFileSync(caminhos.opsEnv, `ESTADO_DIR=${alternativo}\n`);
      const { ctx } = criarCtx(raiz, {});
      const ordem = ordemEtapasPara("simples");
      const base = { ...ctx, ordemEtapas: ordem };
      const indiceBackup = ordem.indexOf("backup-inicial");
      escrever(
        path.join(caminhos.estadoDir, "formato-backup.json"),
        '{"versao":1,"formato":"legado"}\n',
        0o600,
      );
      escrever(
        path.join(alternativo, "formato-backup.json"),
        '{"versao":1,"formato":"go"}\n',
        0o600,
      );
      assert.doesNotThrow(() => agendador.validarCompatibilidadeEtapas(base, 0));
      assert.throws(() => agendador.validarCompatibilidadeEtapas(base, indiceBackup), {
        codigo: "E_BACKUP",
      });
      escrever(
        path.join(caminhos.estadoDir, "formato-backup.json"),
        '{"versao":1,"formato":"go"}\n',
        0o600,
      );
      escrever(
        path.join(alternativo, "formato-backup.json"),
        '{"versao":1,"formato":"legado"}\n',
        0o600,
      );
      assert.throws(() => agendador.validarCompatibilidadeEtapas(base, indiceBackup), {
        codigo: "E_BACKUP",
      });
      const estado = estadoConcluido(configuracaoRetomada(), { agendadorCron: "final" });
      estado.backup = {
        ultimoRecibo: "frequenciapp-20261215T120000Z-abcdef12.confirmado.json",
        verificadoEm: "2026-11-11T12:00:00Z",
      };
      assert.throws(
        () =>
          agendador.validarCompatibilidadeEtapas(
            { ...base, estado, naoIniciar: true },
            indiceBackup + 1,
          ),
        { codigo: "E_BACKUP" },
      );
      assert.doesNotThrow(() =>
        agendador.validarCompatibilidadeEtapas({ ...base, estado, naoIniciar: true }, 0),
      );
    }
    {
      const { raiz, caminhos } = prepararRaiz();
      const alternativo = path.join(raiz, "estado-alternativo");
      fs.mkdirSync(alternativo, { recursive: true });
      fs.appendFileSync(caminhos.opsEnv, `ESTADO_DIR=${alternativo}\n`);
      const configuracao = configuracaoRetomada();
      const { ctx } = criarCtx(raiz, { configuracao });
      escrever(
        path.join(caminhos.estadoDir, "formato-backup.json"),
        '{"versao":1,"formato":"go"}\n',
        0o600,
      );
      escrever(
        path.join(alternativo, "formato-backup.json"),
        '{"versao":1,"formato":"legado"}\n',
        0o600,
      );
      assert.throws(
        () =>
          agendador.verificarPrecondicoesDaTroca(ctx, "transicao", {
            ambienteVaiExecutar: true,
          }),
        (erro) => {
          assert.match(erro.message, /formato de backup configurado é go/);
          assert.match(erro.dica, /preserve o marcador/i);
          assert.match(erro.dica, /use o executor/i);
          assert.match(erro.dica, /não substitua.*inconclusiv/i);
          return true;
        },
      );
      assert.doesNotThrow(() =>
        agendador.verificarPrecondicoesDaTroca(ctx, "transicao", {
          ambienteVaiExecutar: false,
        }),
      );
      escrever(
        path.join(caminhos.estadoDir, "formato-backup.json"),
        '{"versao":1,"formato":"legado"}\n',
        0o600,
      );
      escrever(
        path.join(alternativo, "formato-backup.json"),
        '{"versao":1,"formato":"go"}\n',
        0o600,
      );
      assert.doesNotThrow(() =>
        agendador.verificarPrecondicoesDaTroca(ctx, "transicao", {
          ambienteVaiExecutar: true,
        }),
      );
      assert.throws(
        () =>
          agendador.verificarPrecondicoesDaTroca(ctx, "transicao", {
            ambienteVaiExecutar: false,
          }),
        /formato de backup configurado é go/,
      );
    }
  });

  it("comprova grupo administrativo para escrita em /var/log e recusa GID arbitrário", (t) => {
    const { raiz } = prepararRaiz();
    escrever(path.join(raiz, "etc/group"), "root:x:0:\nsyslog:x:101:\nadm:x:4:ubuntu\n", 0o644);
    assert.equal(agendador.grupoAdministrativoComprovado({ raiz }, 0), true);
    assert.equal(agendador.grupoAdministrativoComprovado({ raiz }, 101), true);
    assert.equal(agendador.grupoAdministrativoComprovado({ raiz }, 4), true);
    assert.equal(agendador.grupoAdministrativoComprovado({ raiz }, 4242), false);
    const ctx = { raiz: "/", modoTeste: false, uid: 0 };
    for (const [rotulo, gid, modo, aceito] of [
      ["grupo administrativo", 101, 0o775, true],
      ["gid arbitrário", 4242, 0o775, false],
      ["escrita coletiva", 101, 0o777, false],
    ]) {
      const originalLstat = fs.lstatSync;
      const originalRealpath = fs.realpathSync;
      const originalRead = fs.readFileSync;
      t.mock.method(fs, "lstatSync", (caminho, opcoes) => {
        if (caminho === "/")
          return {
            isSymbolicLink: () => false,
            isDirectory: () => true,
            uid: 0,
            gid: 0,
            mode: 0o755,
          };
        if (caminho === "/var")
          return {
            isSymbolicLink: () => false,
            isDirectory: () => true,
            uid: 0,
            gid: 0,
            mode: 0o755,
          };
        if (caminho === "/var/log")
          return {
            isSymbolicLink: () => false,
            isDirectory: () => true,
            uid: 0,
            gid,
            mode: 0o4000 | modo,
          };
        return originalLstat(caminho, opcoes);
      });
      t.mock.method(fs, "realpathSync", (caminho) => {
        if (["/", "/var", "/var/log"].includes(caminho)) return caminho;
        return originalRealpath(caminho);
      });
      t.mock.method(fs, "readFileSync", (caminho, ...resto) => {
        if (caminho === "/etc/group") return "root:x:0:\nsyslog:x:101:\nadm:x:4:ubuntu\n";
        return originalRead(caminho, ...resto);
      });
      const chamada = () => agendador.validarDiretorioDeLog(ctx, "/var/log");
      if (aceito) assert.doesNotThrow(chamada, rotulo);
      else assert.throws(chamada, /não pertence à autoridade/, rotulo);
      t.mock.restoreAll();
    }
  });
});
