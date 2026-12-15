// Testa o estágio par-ativo do agendador, restrito a execução explícita e a um par com backup.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, it } from "node:test";
import { criarDaemonCron } from "./fixtures/daemon-cron.mjs";
import * as agendador from "../../scripts/instalador/passos/agendador.mjs";
import { gravarArquivoAtomico } from "../../scripts/instalador/estado.mjs";
import { caminhosExecutor } from "../../scripts/instalador/manutencao-executor.mjs";
import { caminhosOperacao } from "../../scripts/instalador/passos/contexto.mjs";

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
  { comandos = ["versao", "backup", "validar-config", "situacao"], versaoFalha = false } = {},
) {
  const caminhos = caminhosExecutor(raiz);
  const versaoId = `${REVISAO}-parativo00000000`;
  const diretorio = path.join(caminhos.versoes, versaoId);
  fs.mkdirSync(diretorio, { recursive: true, mode: 0o755 });
  fs.chmodSync(diretorio, 0o755);
  const binario = Buffer.from("#!/bin/sh\nexit 0\n");
  const config = Buffer.from('{"esquema":1}\n');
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
    binario: path.join(diretorio, "frequenciapp-manutencao"),
    comandos,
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
      if (String(comando).endsWith("frequenciapp-manutencao") && argumentos[0] === "versao") {
        if (par?.versaoFalha) return falha("falha na versão");
        return ok(
          `${JSON.stringify({
            esquema: 1,
            ok: true,
            comando: "versao",
            codigo: 0,
            motivo: "ok",
            mensagem: "ok",
            dados: {
              revisao: REVISAO,
              comandos: par?.comandos ?? ["versao", "backup"],
            },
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

after(() => {
  for (const diretorio of DIRETORIOS) fs.rmSync(diretorio, { recursive: true, force: true });
});

describe("agendador com estágio par-ativo", () => {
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
      /^30 2 \* \* \* root ".*\/opt\/frequenciapp-executor\/atual\/frequenciapp-manutencao" backup >>".*\/var\/log\/frequenciapp-backup\.log" 2>&1$/m,
    );
    assert.match(cron, /^.*frequenciapp .*agenda\.sh/m);
    assert.match(cron, /^.*frequenciapp .*backup-planilhas\.sh/m);
    assert.match(cron, /^.*frequenciapp .*renovar-certificado\.sh/m);
    assert.doesNotMatch(cron, /backup-banco\.sh/);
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

  it("recusa ausência de par ativo, binário sem backup e par adulterado sem trocar a agenda", () => {
    {
      const { raiz } = prepararRaiz();
      const anterior = "# agenda anterior preservada\n";
      escrever(path.join(raiz, "etc/cron.d/frequenciapp"), anterior, 0o644);
      const { ctx } = criarCtx(raiz, { estagioCron: "par-ativo" });
      assert.throws(() => agendador.executar(ctx), /par-ativo.*executor ativo.*backup/);
      assert.equal(lerCron(raiz), anterior);
    }
    {
      const { raiz } = prepararRaiz();
      const anterior = "# agenda anterior preservada\n";
      escrever(path.join(raiz, "etc/cron.d/frequenciapp"), anterior, 0o644);
      const par = criarParAtivo(raiz, { comandos: ["versao", "situacao"] });
      const { ctx } = criarCtx(raiz, { par, estagioCron: "par-ativo" });
      assert.throws(() => agendador.executar(ctx), /par-ativo.*executor ativo.*backup/);
      assert.equal(lerCron(raiz), anterior);
    }
    {
      const { raiz } = prepararRaiz();
      const anterior = "# agenda anterior preservada\n";
      escrever(path.join(raiz, "etc/cron.d/frequenciapp"), anterior, 0o644);
      const par = criarParAtivo(raiz, { versaoFalha: true });
      const { ctx } = criarCtx(raiz, { par, estagioCron: "par-ativo" });
      assert.throws(() => agendador.executar(ctx), /par-ativo.*executor ativo.*backup/);
      assert.equal(lerCron(raiz), anterior);
    }
    {
      const { raiz } = prepararRaiz();
      const anterior = "# agenda anterior preservada\n";
      escrever(path.join(raiz, "etc/cron.d/frequenciapp"), anterior, 0o644);
      const par = criarParAtivo(raiz);
      fs.appendFileSync(path.join(par.diretorio, "manutencao.json"), "\n");
      const { ctx } = criarCtx(raiz, { par, estagioCron: "par-ativo" });
      assert.throws(() => agendador.executar(ctx), /par-ativo.*executor ativo.*backup/);
      assert.equal(lerCron(raiz), anterior);
    }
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

  it("recusa log ausente sem publicar e aceita a criação do diretório depois", () => {
    const { raiz } = prepararRaiz();
    const par = criarParAtivo(raiz);
    const anterior = "# agenda anterior preservada\n";
    escrever(path.join(raiz, "etc/cron.d/frequenciapp"), anterior, 0o644);
    fs.rmSync(path.join(raiz, "var/log/frequenciapp"), { recursive: true, force: true });
    fs.chmodSync(path.join(raiz, "var/log"), 0o500);
    const { ctx } = criarCtx(raiz, { par, estagioCron: undefined });
    ctx.configuracao.estagioCron = "par-ativo";
    // O teste roda como conta proprietária, então simula a ausência do diretório de log.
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
});
