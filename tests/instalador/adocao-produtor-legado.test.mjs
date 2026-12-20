// Exercita as guardas Bash de produção e instalação com agendas em /etc descartável.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";

function namespaceDaProva() {
  if (process.platform !== "linux" || process.geteuid() !== 0) return false;
  const cron = "/etc/cron.d";
  return (
    fs.lstatSync(cron, { throwIfNoEntry: false })?.isDirectory() &&
    fs.realpathSync(cron) === cron &&
    fs.statfsSync(cron).type === 0x01021994 &&
    /^NoNewPrivs:\s+1$/mu.test(fs.readFileSync("/proc/self/status", "utf8")) &&
    !fs.existsSync("/var/run/docker.sock") &&
    !fs.existsSync("/run/docker.sock") &&
    Object.keys(os.networkInterfaces()).every((nome) => nome === "lo")
  );
}

it(
  "o cron final sob custódia bloqueia só o produtor Bash do projeto, não o leitor",
  {
    skip:
      !namespaceDaProva() &&
      "exige /etc/cron.d em tmpfs sem rede, socket Docker ou novos privilégios",
  },
  (t) => {
    assert.deepEqual(fs.readdirSync("/etc/cron.d"), []);
    const massa = fs.mkdtempSync(path.join(os.tmpdir(), "adocao-produtor-"));
    const script = path.join(massa, "backup-banco.sh");
    const cron = "/etc/cron.d/frequenciapp-escola-teste";
    const vizinho = `${cron}-vizinha`;
    const padrao = "/etc/cron.d/frequenciapp";
    t.after(() => {
      for (const arquivo of [cron, vizinho, padrao]) fs.rmSync(arquivo, { force: true });
      fs.rmSync(massa, { recursive: true });
    });
    fs.copyFileSync(new URL("../../scripts/servidor/backup-banco.sh", import.meta.url), script);
    fs.writeFileSync(
      path.join(massa, "comum.sh"),
      `
carregar_ambiente() { ESTADO_DIR="$MASSA"; BACKUP_DIR="$MASSA"; APP_ENV_FILE="$MASSA/app.env"; }
exigir_formato_legado() { :; }
verificar_instalacao() { COMPOSE_PROJECT_NAME="$PROJETO"; SERVIDOR_ALVO_CHAVE=sintetico; }
travar() { exec 9>"$MASSA/trava"; flock -n 9; : >"$MASSA/travado"; }
erro() { printf '%s\\n' "$*" >&2; exit 1; }
exigir_ou_inicializar_formato_legado() { : >"$MASSA/efeito"; exit 73; }
`,
    );
    const executarPara = (projeto, ...args) =>
      spawnSync("/bin/bash", [script, ...args], {
        encoding: "utf8",
        env: { PATH: process.env.PATH, MASSA: massa, PROJETO: projeto },
      });
    const executar = (...args) => executarPara("escola-teste", ...args);
    const agendar = (arquivo, projeto) =>
      fs.writeFileSync(
        arquivo,
        `30 4 * * * root umask 077 && "/opt/frequenciapp-executor-${projeto}/atual/frequenciapp-manutencao" atualizar automatico >>"/var/log/frequenciapp-${projeto}-atualizar.log" 2>&1\n`,
      );
    const custodia = (arquivo) => fs.chmodSync(arquivo, 0o644);
    const efeito = path.join(massa, "efeito");
    const controle = executar();
    assert.equal(controle.status, 73, controle.stderr);
    fs.unlinkSync(efeito);
    fs.unlinkSync(path.join(massa, "travado"));
    agendar(cron, "escola-teste");
    custodia(cron);
    const recusado = executar();
    assert.equal(recusado.status, 1, recusado.stderr);
    assert.match(recusado.stderr, /cron final.*produtor/i);
    assert.ok(fs.existsSync(path.join(massa, "travado")));
    assert.equal(fs.existsSync(efeito), false);

    assert.equal(executar("--verificar").status, 73, "a guarda nova não bloqueia o leitor legado");
    fs.unlinkSync(efeito);
    fs.chmodSync(cron, 0o666);
    assert.equal(executar().status, 73, "um marcador gravável por terceiros não tem autoridade");
    fs.unlinkSync(efeito);
    fs.unlinkSync(cron);
    agendar(vizinho, "escola-teste-vizinha");
    custodia(vizinho);
    assert.equal(
      executar().status,
      73,
      "retirada da agenda do alvo permite voltar ao produtor legado",
    );
    fs.unlinkSync(efeito);
    fs.writeFileSync(
      padrao,
      '30 4 * * * root umask 077 && "/opt/frequenciapp-executor/atual/frequenciapp-manutencao" atualizar automatico >>"/var/log/frequenciapp-atualizar.log" 2>&1\n',
    );
    custodia(padrao);
    const padraoRecusado = executarPara("frequenciapp");
    assert.equal(padraoRecusado.status, 1, padraoRecusado.stderr);
    assert.match(padraoRecusado.stderr, /cron final.*produtor/i);
    assert.equal(fs.existsSync(efeito), false);
    assert.equal(executar().status, 73, "a agenda padrão não bloqueia outro projeto");
  },
);

it(
  "M3: o Bash direto preserva a agenda final padrão, inclusive suspensa",
  { skip: !namespaceDaProva() && "exige /etc/cron.d descartável em tmpfs" },
  (t) => {
    const massa = fs.mkdtempSync(path.join(os.tmpdir(), "volta-bash-"));
    const cron = "/etc/cron.d/frequenciapp";
    const logrotate = path.join(massa, "logrotate");
    const marcador = path.join(massa, "formato-backup.json");
    const legado = '{"versao":1,"formato":"legado"}\n';
    t.after(() => {
      fs.rmSync(cron, { force: true });
      fs.rmSync(massa, { recursive: true });
    });
    const servidor = path.join(massa, "scripts/servidor");
    fs.mkdirSync(servidor, { recursive: true });
    fs.symlinkSync(
      new URL("../../scripts/instalador", import.meta.url),
      path.join(servidor, "../instalador"),
    );
    const script = path.join(servidor, "instalar-rotinas.sh");
    fs.copyFileSync(new URL("../../scripts/servidor/instalar-rotinas.sh", import.meta.url), script);
    const modelos = path.join(massa, "infra/servidor/cron");
    fs.mkdirSync(modelos, { recursive: true });
    fs.copyFileSync(
      new URL("../../infra/servidor/cron/servidor.template", import.meta.url),
      path.join(modelos, "servidor.template"),
    );

    fs.writeFileSync(path.join(massa, "cron"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    fs.writeFileSync(path.join(massa, "systemctl"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    fs.writeFileSync(marcador, legado);
    fs.writeFileSync(
      path.join(servidor, "comum.sh"),
      `
carregar_ambiente() {
  APP_DIR="$MASSA"; ESTADO_DIR="$MASSA"; LOG_DIR="$MASSA"; BACKUP_DIR="$MASSA"
  OPS_ENV_FILE=/etc/frequenciapp/ops.env; SERVIDOR_CONFIG_DIR=/etc/frequenciapp
}
verificar_instalacao() { COMPOSE_PROJECT_NAME=frequenciapp; }
travar() { exec 9>"$MASSA/trava"; flock -n 9; }
formatoConfigurado() { printf legado; }
criar_diretorios() { :; }
log() { :; }
erro() { printf '%s\\n' "$*" >&2; exit 1; }
`,
    );
    const executar = () =>
      spawnSync("/bin/bash", [script], {
        encoding: "utf8",
        env: {
          PATH: `${massa}:${process.env.PATH}`,
          MASSA: massa,
          LOGROTATE_DESTINO: logrotate,
          SERVIDOR_USUARIO: "root",
          TZ_APP: "UTC",
          CRON_FUSO_SISTEMA: "UTC",
        },
      });
    const controle = executar();
    assert.equal(controle.status, 0, controle.stderr);
    assert.match(fs.readFileSync(cron, "utf8"), /backup-banco\.sh/);

    const final =
      '30 4 * * * root umask 077 && "/opt/frequenciapp-executor/atual/frequenciapp-manutencao" atualizar automatico >>"/var/log/frequenciapp-atualizar.log" 2>&1\n';
    const rotacaoFinal = "/var/log/frequenciapp-atualizar.log {\n    weekly\n}\n";
    const rotacaoLegada = fs.readFileSync(logrotate, "utf8");
    for (const [anterior, rotacao] of [
      [final, rotacaoLegada],
      ["# agenda Go suspensa\n", rotacaoFinal],
    ]) {
      fs.writeFileSync(cron, anterior);
      fs.chmodSync(cron, 0o644);
      fs.writeFileSync(logrotate, rotacao);
      fs.chmodSync(logrotate, 0o644);
      const recusado = executar();
      assert.equal(recusado.status, 1, recusado.stderr);
      assert.match(recusado.stderr, /cron final.*aplicar.*estagio-cron transicao/i);
      assert.equal(fs.readFileSync(cron, "utf8"), anterior);
      assert.equal(fs.readFileSync(logrotate, "utf8"), rotacao);
      assert.equal(fs.readFileSync(marcador, "utf8"), legado);
    }
  },
);
