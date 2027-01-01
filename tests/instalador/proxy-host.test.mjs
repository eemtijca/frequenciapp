// Exercita a escolha pública do proxy e a composição do servidor com dados sintéticos.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { principal } from "../../scripts/instalador/cli.mjs";
import { executarPadrao } from "../../scripts/instalador/detectar.mjs";
import { executar as validarBanco } from "../../scripts/instalador/passos/banco.mjs";
import { executar as executarCompose } from "../../scripts/instalador/passos/compose.mjs";
import {
  ambienteComposeDaInstalacao,
  executar as executarDocker,
} from "../../scripts/instalador/passos/docker.mjs";
import { executar as migrarBanco } from "../../scripts/instalador/passos/migracoes.mjs";
import { executar as verificarSaude } from "../../scripts/instalador/passos/saude.mjs";
import { caminhoEstado, estadoInicial } from "../../scripts/instalador/estado.mjs";
import { criarDaemonCron } from "./fixtures/daemon-cron.mjs";

const PORTA = "31847";
const REPO = fileURLToPath(new URL("../..", import.meta.url));
const FLAGS_SISTEMA = ["--proxy-modo", "sistema", "--proxy-host-porta", PORTA];
const CAMADAS_HOST = ["compose.yml", "compose.servidor.yml", "compose.servidor-proxy-host.yml"];
const FLAGS_PLANO = [
  "--modo-teste",
  "--json",
  "--dominio",
  "frequencia.exemplo.test",
  "--pular-contas",
  "--destinatario-gpg",
  "A".repeat(40),
];

function raizSintetica(t) {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "frequenciapp-proxy-"));
  t.after(() => fs.rmSync(raiz, { recursive: true, force: true }));
  fs.mkdirSync(path.join(raiz, "var/log/frequenciapp"), { recursive: true, mode: 0o755 });
  fs.chmodSync(path.join(raiz, "var/log"), 0o755);
  return raiz;
}

function cli(
  raiz,
  args,
  { executar = () => ({ status: 1 }), comandos = [], docker, iniciador = "systemd" } = {},
) {
  let stdout = "";
  let stderr = "";
  const detectar = () => ({
    distro: "debian",
    familia: "debian",
    gerenciador: "apt",
    iniciador,
    tier: 1,
    docker,
  });
  const codigo = principal(
    [...args, ...FLAGS_PLANO],
    {
      stdout: { write: (texto) => (stdout += texto) },
      stderr: { write: (texto) => (stderr += texto) },
    },
    {
      raiz,
      detectar,
      detectarBasico: detectar,
      auditarPacotes: () => ({ pacotes: [], resumo: {} }),
      adquirirTrava: () => ({ liberar() {} }),
      comandoExiste: (nome) => comandos.includes(nome),
      executar,
    },
  );
  assert.ok(stdout, stderr);
  return { codigo, dados: JSON.parse(stdout) };
}

function preflight(resultado) {
  return resultado.dados.etapas.find((etapa) => etapa.id === "preflight");
}

test("planejar seleciona a camada única do host e salva a escolha para outra execução", (t) => {
  const raiz = raizSintetica(t);
  const arquivo = path.join(raiz, "escolha.json");
  const resultado = cli(raiz, [
    "planejar",
    "--proxy",
    "nginx",
    ...FLAGS_SISTEMA,
    "--salvar-config",
    arquivo,
  ]);
  assert.equal(resultado.codigo, 0, JSON.stringify(resultado.dados.erros));
  const proxy = preflight(resultado).detalhes.proxy;
  assert.equal(proxy.ambiente.PROXY_TIPO, "nginx");
  assert.equal(proxy.ambiente.PROXY_MODO, "sistema");
  assert.equal(proxy.ambiente.PROXY_HOST_PORTA, PORTA);
  assert.deepEqual(proxy.arquivosCompose, [...CAMADAS_HOST, "compose.observabilidade.yml"]);
  const salvo = JSON.parse(fs.readFileSync(arquivo, "utf8"));
  assert.equal(salvo.proxyModo, "sistema");
  assert.equal(salvo.proxyHostPorta, Number(PORTA));
  const relido = cli(raiz, ["planejar", "--config", arquivo]);
  assert.equal(relido.codigo, 0, JSON.stringify(relido.dados.erros));
  assert.deepEqual(preflight(relido).detalhes.proxy, proxy);
});

function prepararLista(t) {
  const raiz = raizSintetica(t);
  const app = path.join(raiz, "opt/frequenciapp");
  const appEnv = path.join(raiz, "etc/frequenciapp/app.env");
  const opsEnv = path.join(raiz, "etc/frequenciapp/ops.env");
  fs.mkdirSync(app, { recursive: true });
  fs.mkdirSync(path.dirname(opsEnv), { recursive: true });
  for (const nome of [
    ...CAMADAS_HOST,
    "compose.servidor-caddy.yml",
    "compose.observabilidade.yml",
    "compose.fila.yml",
    "camada com espaço.yml ",
  ]) {
    fs.writeFileSync(path.join(app, nome), `# ${nome}\nservices: {}\n`);
  }
  fs.writeFileSync(appEnv, "COMPOSE_ARQUIVOS=compose.yml\nFILA_HABILITADA=true\n", { mode: 0o600 });
  return {
    raiz,
    app,
    appEnv,
    opsEnv,
    estado: path.join(raiz, "var/lib/frequenciapp/instalacao.json"),
  };
}

function listarPeloProdutor({ raiz, app, appEnv, opsEnv }) {
  const resultado = spawnSync(
    "bash",
    [
      "-c",
      '. "$1/scripts/servidor/comum.sh"; carregar_ambiente; listar_compose_em "$2"',
      "compose-qa",
      REPO,
      app,
    ],
    {
      env: { PATH: process.env.PATH, HOME: raiz, APP_ENV_FILE: appEnv, OPS_ENV_FILE: opsEnv },
      encoding: "utf8",
      timeout: 5000,
    },
  );
  return saidaCompose(resultado)
    .replace(/\n$/, "")
    .split("\n")
    .map((arquivo) => path.relative(app, arquivo));
}

const SEM_ESCUTAS = {
  comandos: ["ss"],
  executar: (programa) => ({ status: programa === "ss" ? 0 : 1, stdout: "" }),
};

const REVISAO_PAR = "b".repeat(40);

function insumosParAtivo(raiz) {
  const configDir = path.join(raiz, "etc/frequenciapp");
  const estado = path.join(raiz, "var/lib/frequenciapp-manutencao");
  const backup = path.join(raiz, "var/backups/frequenciapp/banco");
  for (const diretorio of [configDir, estado, backup]) {
    fs.mkdirSync(diretorio, { recursive: true, mode: 0o700 });
    fs.chmodSync(diretorio, 0o700);
  }
  const destinatario = `age1${"a".repeat(52)}`;
  const arquivo = path.join(configDir, "age-destinatarios.txt");
  fs.writeFileSync(arquivo, `${destinatario}\n`, { mode: 0o600 });
  fs.chmodSync(arquivo, 0o600);
  const pin = crypto.createHash("sha256").update(fs.readFileSync(arquivo)).digest("hex");
  const trava = path.join(estado, "manutencao.lock");
  if (!fs.existsSync(trava)) fs.writeFileSync(trava, "", { mode: 0o600 });
  fs.chmodSync(trava, 0o600);
  return {
    destinatario,
    arquivo,
    trava,
    estado,
    backup,
    extras: [
      "BACKUP_CRIPTOGRAFIA=age",
      `BACKUP_AGE_DESTINATARIOS=${arquivo}`,
      `BACKUP_AGE_DESTINATARIOS_SHA256=${pin}`,
      "",
    ].join("\n"),
  };
}

function publicarParAtivo(raiz, arquivosCompose) {
  const insumos = insumosParAtivo(raiz);
  const app = path.join(raiz, "opt/frequenciapp");
  const configDir = path.join(raiz, "etc/frequenciapp");
  const configPath = path.join(raiz, "opt/frequenciapp-executor/atual/manutencao.json");
  const hash = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
  const binario = Buffer.from("#!/bin/sh\nexit 0\n");
  const config = {
    esquema: 1,
    diretorioCompose: app,
    arquivosCompose,
    arquivoEnvCompose: path.join(configDir, "app.env"),
    arquivoEnvOperacao: path.join(configDir, "ops.env"),
    projeto: "frequenciapp-teste",
    servicoBanco: "db",
    nomeBanco: "frequencia",
    usuarioBanco: "frequencia",
    usuarioRestauracao: "frequencia_restauracao",
    diretorioBackup: insumos.backup,
    diretorioEstado: insumos.estado,
    remoto: "",
    arquivoRclone: "",
    caminhoTrava: insumos.trava,
    cifra: { tipo: "age", destinatario: insumos.destinatario },
    atualizacao: {
      habilitada: false,
      canal: "release",
      release: "ultima",
      referenciaMain: "origin/main",
      permitirMigracoes: false,
      imagem: "exemplo/frequenciapp",
    },
  };
  const configBytes = Buffer.from(`${JSON.stringify(config)}\n`);
  const versao = `versoes/${REVISAO_PAR}-${hash(`${hash(binario)}:${hash(configBytes)}`).slice(0, 16)}`;
  const base = path.join(raiz, "opt/frequenciapp-executor");
  const diretorio = path.join(base, versao);
  fs.mkdirSync(diretorio, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(diretorio, "frequenciapp-manutencao"), binario, { mode: 0o755 });
  fs.chmodSync(path.join(diretorio, "frequenciapp-manutencao"), 0o555);
  fs.writeFileSync(path.join(diretorio, "manutencao.json"), configBytes, { mode: 0o600 });
  fs.chmodSync(path.join(diretorio, "manutencao.json"), 0o600);
  fs.writeFileSync(
    path.join(diretorio, "manifesto.json"),
    `${JSON.stringify({
      esquema: 1,
      revisao: REVISAO_PAR,
      binario: { arquivo: "frequenciapp-manutencao", sha256: hash(binario) },
      config: { arquivo: "manutencao.json", sha256: hash(configBytes) },
    })}\n`,
    { mode: 0o600 },
  );
  fs.chmodSync(path.join(diretorio, "manifesto.json"), 0o600);
  const atual = path.join(base, "atual");
  try {
    fs.unlinkSync(atual);
  } catch {}
  fs.symlinkSync(versao, atual);
  return { configPath, arquivosCompose };
}

function executarComPar(base, configPath, arquivosCompose) {
  return (programa, args = [], opcoes = {}) => {
    const nome = path.basename(String(programa));
    if (nome === "frequenciapp-manutencao") {
      const subcomando = args[0];
      const dados =
        subcomando === "versao"
          ? {
              revisao: REVISAO_PAR,
              comandos: ["versao", "backup", "validar-config", "situacao"],
              subcomandos: ["atualizar automatico"],
            }
          : subcomando === "situacao"
            ? { config: configPath }
            : subcomando === "backup"
              ? { simulado: args.includes("--simular") }
              : {};
      return {
        status: 0,
        stdout: `${JSON.stringify({
          esquema: 1,
          ok: true,
          comando: subcomando,
          codigo: 0,
          motivo: "ok",
          mensagem: "ok",
          dados,
        })}\n`,
        stderr: "",
      };
    }
    if (programa === "docker" && args.includes("config") && args.includes("json")) {
      return {
        status: 0,
        stdout: JSON.stringify({
          name: "frequenciapp-teste",
          services: {
            app: {
              environment: { MIGRAR_NA_PARTIDA: "false" },
              ports: [
                { host_ip: "127.0.0.1", target: 3000, protocol: "tcp", published: Number(PORTA) },
              ],
            },
            db: {
              environment: { POSTGRES_DB: "frequencia", POSTGRES_USER: "frequencia" },
              volumes: [],
            },
          },
        }),
        stderr: "",
      };
    }
    if (programa === "docker" && args.includes("exec") && args.includes("sh")) {
      return { status: 0, stdout: "", stderr: "" };
    }
    if (programa === "/usr/bin/setpriv" || programa === "setpriv") {
      return { status: 0, stdout: "", stderr: "" };
    }
    if (programa === "rc-service") {
      if (args[0] === "--exists") {
        return args[1] === "cron"
          ? { status: 0, stdout: "", stderr: "" }
          : { status: 1, stdout: "", stderr: "" };
      }
      return { status: 0, stdout: " * status: started\n", stderr: "" };
    }
    void arquivosCompose;
    return base(programa, args, opcoes);
  };
}

test("proxy: planejar e aplicar usam a lista literal do produtor em vez das camadas padrão", (t) => {
  const fixture = prepararLista(t);
  const { raiz, app, opsEnv, estado } = fixture;
  const camada = "camada com espaço.yml ";
  fs.symlinkSync(camada, path.join(app, "alias.yml"));
  // ops.env prevalece, mesmo quando a flag da camada explícita fica desligada.
  const lista = [...CAMADAS_HOST, "compose.fila.yml", "alias.yml", path.join(app, camada)].join(
    ":",
  );
  fs.writeFileSync(
    opsEnv,
    `PROXY_MODO=sistema\nPROXY_HOST_PORTA=${PORTA}\nFILA_HABILITADA=false\nCOMPOSE_ARQUIVOS='${lista}'\n`,
    { mode: 0o600 },
  );
  const esperado = [...CAMADAS_HOST, "compose.fila.yml", camada];
  assert.deepEqual(listarPeloProdutor(fixture), esperado);
  const plano = cli(raiz, ["planejar", ...FLAGS_SISTEMA], SEM_ESCUTAS);
  assert.equal(plano.codigo, 0, JSON.stringify(plano.dados.erros));
  assert.deepEqual(preflight(plano).detalhes.proxy.arquivosCompose, esperado);
  assert.equal(fs.existsSync(estado), false);
  const insumos = insumosParAtivo(raiz);
  fs.appendFileSync(opsEnv, insumos.extras, { mode: 0o600 });
  const par = publicarParAtivo(raiz, esperado);
  const aplicar = cli(raiz, ["aplicar", "--sim", ...FLAGS_SISTEMA], {
    comandos: [...SEM_ESCUTAS.comandos, "crontab", "cron", "rc-service"],
    iniciador: "openrc",
    executar: executarComPar(SEM_ESCUTAS.executar, par.configPath, esperado),
  });
  assert.equal(preflight(aplicar).estado, "concluida", JSON.stringify(aplicar.dados.erros));
  assert.deepEqual(preflight(aplicar).detalhes.proxy.arquivosCompose, esperado);
});

test("proxy: planejar com raiz de teste preserva a lista mesmo sem sondar o host", (t) => {
  const { raiz, opsEnv } = prepararLista(t);
  const antes = process.env.INSTALADOR_RAIZ;
  process.env.INSTALADOR_RAIZ = raiz;
  t.after(() => {
    if (antes === undefined) delete process.env.INSTALADOR_RAIZ;
    else process.env.INSTALADOR_RAIZ = antes;
  });
  const lista = [...CAMADAS_HOST, "compose.fila.yml"];
  fs.writeFileSync(opsEnv, `COMPOSE_ARQUIVOS='${lista.join(":")}'\n`, { mode: 0o600 });
  const resultado = cli(raiz, ["planejar", ...FLAGS_SISTEMA], { executar: executarPadrao });
  assert.equal(resultado.codigo, 0, JSON.stringify(resultado.dados.erros));
  assert.deepEqual(preflight(resultado).detalhes.proxy.arquivosCompose, lista);
});

test("proxy: a lista recusada no plano também bloqueia o aplicar antes de gravar estado", (t) => {
  const { raiz, app, opsEnv, estado } = prepararLista(t);
  const externa = path.join(raiz, "externa.yml");
  fs.writeFileSync(externa, "services: {}\n");
  fs.symlinkSync(externa, path.join(app, "externa.yml"));
  const base = CAMADAS_HOST.join(":");
  const insumos = insumosParAtivo(raiz);
  const par = publicarParAtivo(raiz, CAMADAS_HOST);
  const executar = executarComPar(SEM_ESCUTAS.executar, par.configPath, CAMADAS_HOST);
  function confereRecusa(linha, mensagem) {
    const texto = `PROXY_MODO=sistema\nPROXY_HOST_PORTA=${PORTA}\n${linha}\n${insumos.extras}`;
    fs.writeFileSync(opsEnv, texto, { mode: 0o600 });
    for (const comando of [["planejar"], ["aplicar", "--sim"]]) {
      const resultado = cli(raiz, [...comando, ...FLAGS_SISTEMA], {
        comandos: [...SEM_ESCUTAS.comandos, "crontab", "cron", "rc-service"],
        iniciador: "openrc",
        executar,
      });
      assert.equal(
        resultado.dados.codigo,
        "E_VALIDACAO",
        JSON.stringify({ comando, linha, erros: resultado.dados.erros }),
      );
      assert.match(resultado.dados.erros[0].mensagem, mensagem);
      assert.equal(preflight(resultado).detalhes.proxy?.arquivosCompose, undefined);
      assert.equal(fs.existsSync(estado), false);
      assert.equal(fs.readFileSync(opsEnv, "utf8"), texto);
    }
  }
  for (const [linha, mensagem] of [
    [`COMPOSE_ARQUIVOS='${base}:compose.servidor-caddy.yml:compose.fila.yml'`, /não admite/],
    [
      `COMPOSE_ARQUIVOS='${base}:externa.yml:compose.fila.yml'`,
      /dentro (?:do checkout|de diretorioCompose)/,
    ],
    [`COMPOSE_ARQUIVOS='${base}'`, /FILA_HABILITADA=true exige/],
    [`COMPOSE_ARQUIVOS=${base}:compose.fila.yml # comentário`, /sem aspas|sintaxe inválida/],
  ]) {
    confereRecusa(linha, mensagem);
  }
  const outro = path.join(raiz, "fora-do-checkout");
  fs.renameSync(app, outro);
  fs.symlinkSync(outro, app);
  confereRecusa(`COMPOSE_ARQUIVOS='${base}:compose.fila.yml'`, /canônico|diretório regular/);
});

test("o preflight recomenda um proxy nativo confirmado, sem alterar a escolha", (t) => {
  const raiz = raizSintetica(t);
  const chamadas = [];
  const dados = {
    comandos: ["ss", "systemctl"],
    executar(comando, args) {
      chamadas.push([comando, ...args]);
      if (comando === "ss") {
        return { status: 0, stdout: args.includes("-ltnp") ? escuta(443, "caddy", 4321) : "" };
      }
      assert.equal(args[0], "show");
      return { status: 0, stdout: "ActiveState=active\nMainPID=4321\n" };
    },
  };
  const padrao = cli(raiz, ["planejar", "--email-acme", "admin@exemplo.test"], dados);
  assert.equal(padrao.dados.codigo, "E_REDE");
  assert.equal(preflight(padrao).detalhes.proxy.modo, "container");
  assert.match(padrao.dados.erros[0].dica, /--proxy-modo sistema/);
  const sistema = cli(raiz, ["planejar", ...FLAGS_SISTEMA], dados);
  assert.equal(sistema.codigo, 0, JSON.stringify(sistema.dados.erros));
  assert.equal(preflight(sistema).detalhes.proxy.modo, "sistema");
  assert.ok(chamadas.some(([comando, acao]) => comando === "systemctl" && acao === "show"));
});

function escuta(porta, nome, pid, ip = "0.0.0.0") {
  return `LISTEN 0 4096 ${ip}:${porta} 0.0.0.0:* users:(("${nome}",pid=${pid},fd=11))\n`;
}

test("proxy: o OpenRC confirma a escuta do proxy sem trocar o modo escolhido", (t) => {
  const raiz = raizSintetica(t);
  fs.mkdirSync(path.join(raiz, "run/openrc/options/caddy"), { recursive: true });
  fs.writeFileSync(path.join(raiz, "run/openrc/options/caddy/child_pid"), "4321\n", {
    mode: 0o644,
  });
  const chamadas = [];
  const dados = {
    iniciador: "openrc",
    comandos: ["ss", "systemctl", "rc-service"],
    executar(comando, args) {
      chamadas.push([comando, ...args]);
      if (comando === "ss") {
        return { status: 0, stdout: args.includes("-ltnp") ? escuta(443, "caddy", 4321) : "" };
      }
      if (comando === "systemctl") return { status: 1, stderr: "Gerenciador indisponível." };
      assert.equal(comando, "rc-service");
      assert.deepEqual(args, ["caddy", "status"]);
      return { status: 0, stdout: " * status: started\n" };
    },
  };
  const padrao = cli(raiz, ["planejar", "--email-acme", "admin@exemplo.test"], dados);
  assert.equal(padrao.dados.codigo, "E_REDE");
  assert.equal(preflight(padrao).detalhes.proxy.modo, "container");
  assert.match(padrao.dados.erros[0].dica, /--proxy-modo sistema/);
  const sistema = cli(raiz, ["planejar", ...FLAGS_SISTEMA], dados);
  assert.equal(sistema.codigo, 0, JSON.stringify(sistema.dados.erros));
  assert.equal(preflight(sistema).detalhes.proxy.modo, "sistema");
  assert.equal(chamadas.filter(([cmd]) => cmd === "rc-service").length, 2);
  assert.equal(
    chamadas.some(([cmd]) => cmd === "systemctl"),
    false,
  );
});

test("proxy: o OpenRC distingue serviço parado de prova inconclusiva da escuta", (t) => {
  const raiz = raizSintetica(t);
  fs.mkdirSync(path.join(raiz, "run"));
  fs.writeFileSync(path.join(raiz, "run/nginx.pid"), "7654\n", { mode: 0o644 });
  for (const [resposta, mensagem] of [
    [{ status: 3, stdout: " * status: stopped\n" }, /serviço.*inativo/],
    [{ status: 1, stderr: "falha ao consultar" }, /inconclusiva/],
    [{ status: 0, stdout: " * status: started\n" }, /inconclusiva/],
  ]) {
    const resultado = cli(raiz, ["planejar", "--proxy", "nginx", ...FLAGS_SISTEMA], {
      iniciador: "openrc",
      comandos: ["ss", "rc-service"],
      executar: (cmd, args) =>
        cmd === "ss"
          ? { status: 0, stdout: args.includes("-ltnp") ? escuta(443, "nginx", 4321) : "" }
          : resposta,
    });
    assert.equal(resultado.dados.codigo, "E_REDE");
    assert.match(resultado.dados.erros[0].dica, mensagem);
  }
});

test("o preflight recusa a porta local ocupada e escutas públicas ambíguas", (t) => {
  const raiz = raizSintetica(t);
  for (const [tcp, mensagem] of [
    [escuta(PORTA, "outro", 7890, "127.0.0.1"), /porta local.*31847.*ocupa/i],
    [escuta(443, "docker-proxy", 7311), /escutas públicas.*não confirmam/i],
    [escuta(80, "nginx", 1234) + escuta(443, "caddy", 4321), /escutas públicas.*não confirmam/i],
  ]) {
    const dados = {
      comandos: ["ss", "systemctl"],
      executar: (comando, args) => ({
        status: 0,
        stdout:
          comando === "ss"
            ? args.includes("-ltnp")
              ? tcp
              : ""
            : "ActiveState=active\nMainPID=4321\n",
      }),
    };
    const resultado = cli(raiz, ["planejar", ...FLAGS_SISTEMA], dados);
    assert.equal(resultado.dados.codigo, "E_REDE");
    assert.match(resultado.dados.erros[0].mensagem, mensagem);
  }
});

test("o preflight recusa a publicação de terceiro mesmo sem escuta no ss", (t) => {
  const raiz = raizSintetica(t);
  const id = "a".repeat(64);
  const resultado = cli(raiz, ["planejar", ...FLAGS_SISTEMA], {
    comandos: ["ss", "docker"],
    docker: { daemon: "ativo", versaoServidor: "29.0.0" },
    executar(programa, args) {
      if (programa === "ss") return { status: 0, stdout: "" };
      assert.equal(programa, "docker");
      if (args[0] === "info") return { status: 0, stdout: "29.0.0\n" };
      if (args[0] === "ps") return { status: 0, stdout: `${id}\n` };
      assert.equal(args[0], "inspect");
      assert.equal(args.at(-1), id);
      const portas = { "3000/tcp": [{ HostIp: "127.0.0.1", HostPort: PORTA }] };
      return {
        status: 0,
        stdout: JSON.stringify([true, "outro", "/exemplo/outro", "app", portas]),
      };
    },
  });
  assert.equal(resultado.dados.codigo, "E_REDE");
  assert.match(resultado.dados.erros[0].mensagem, /porta local.*31847.*ocupa/i);
});

test("proxy: aplicar recusa Engine antigo antes de gravar estado, mesmo com CLI nova", (t) => {
  const raiz = raizSintetica(t);
  const estado = path.join(raiz, "var/lib/frequenciapp/instalacao.json");
  const consultas = [];
  const resultado = cli(raiz, ["aplicar", "--sim", ...FLAGS_SISTEMA], {
    comandos: ["docker", "ss", "crontab", "cron", "rc-service"],
    iniciador: "openrc",
    docker: { presente: true, daemon: "ativo", versao: "99.0.0", versaoServidor: "99.0.0" },
    executar(comando, args, opcoes) {
      consultas.push([comando, args, opcoes]);
      if (comando === "/usr/bin/setpriv" || comando === "setpriv") {
        return { status: 0, stdout: "" };
      }
      if (comando === "rc-service") {
        if (args[0] === "--exists") {
          return args[1] === "cron"
            ? { status: 0, stdout: "" }
            : { status: 1, stdout: "", stderr: "" };
        }
        return { status: 0, stdout: " * status: started\n" };
      }
      if (comando === "ss") return { status: 0, stdout: "" };
      if (comando === "docker" && args[0] === "info") return { status: 0, stdout: "27.5.1\n" };
      if (comando === "docker" && (args[0] === "ps" || args[0] === "volume")) {
        return { status: 0, stdout: "" };
      }
      return { status: 1 };
    },
  });
  assert.equal(resultado.dados.codigo, "E_DOCKER", JSON.stringify(resultado.dados.erros));
  assert.match(resultado.dados.erros[0].mensagem, /Engine 27\.5\.1.*28/);
  assert.equal(preflight(resultado).estado, "falhou");
  assert.equal(fs.existsSync(estado), false);
  const informacao = consultas.find(([cmd, args]) => cmd === "docker" && args[0] === "info");
  assert.deepEqual(informacao?.[1], ["info", "--format", "{{.ServerVersion}}"]);
  assert.equal(informacao[2].env.DOCKER_HOST, "unix:///var/run/docker.sock");
  assert.ok(
    consultas.every(
      ([cmd, args]) =>
        cmd === "ss" ||
        cmd === "rc-service" ||
        cmd === "/usr/bin/setpriv" ||
        cmd === "setpriv" ||
        (cmd === "docker" && ["info", "ps", "volume"].includes(args[0])),
    ),
  );
});

test("proxy: só a ausência do Docker admite provisionar sem inventário no preflight", (t) => {
  for (const [daemon, inventario, codigo, mensagem] of [
    ["parado", null, "E_DOCKER", /inventário do Docker local/],
    ["ativo", { status: 1, stdout: "" }, "E_REDE", /portas publicadas/],
    ["ativo", { status: 0 }, "E_REDE", /portas publicadas/],
    ["ausente", null, null, null],
  ]) {
    const raiz = raizSintetica(t);
    const presente = daemon !== "ausente";
    const resultado = cli(raiz, ["aplicar", "--sim", ...FLAGS_SISTEMA], {
      comandos: [...(presente ? ["docker"] : []), "ss", "crontab", "cron", "rc-service"],
      iniciador: "openrc",
      docker: { presente, daemon },
      executar(cmd, args) {
        if (cmd === "/usr/bin/setpriv" || cmd === "setpriv") {
          return { status: 0, stdout: "" };
        }
        if (cmd === "rc-service") {
          if (args[0] === "--exists") {
            return args[1] === "cron"
              ? { status: 0, stdout: "" }
              : { status: 1, stdout: "", stderr: "" };
          }
          return { status: 0, stdout: " * status: started\n" };
        }
        if (cmd === "ss") return { status: 0, stdout: "" };
        if (cmd === "docker" && args[0] === "info") {
          return daemon === "ativo" ? { status: 0, stdout: "28.0.0" } : { status: 1 };
        }
        if (cmd === "docker" && args[0] === "ps") {
          if (args.includes("--no-trunc")) return inventario ?? { status: 0, stdout: "" };
          return daemon === "ativo" ? { status: 0, stdout: "" } : { status: 1 };
        }
        if (cmd === "docker" && args[0] === "volume") {
          return daemon === "ativo" ? { status: 0, stdout: "" } : { status: 1 };
        }
        return { status: 1 };
      },
    });
    if (codigo) {
      assert.equal(resultado.dados.codigo, codigo, JSON.stringify(resultado.dados.erros));
      assert.match(resultado.dados.erros[0].mensagem, mensagem);
      assert.equal(preflight(resultado).estado, "falhou");
      assert.equal(fs.existsSync(path.join(raiz, "var/lib/frequenciapp/instalacao.json")), false);
    } else {
      const etapa = preflight(resultado);
      assert.equal(etapa.estado, "concluida", JSON.stringify(resultado.dados.erros));
      assert.ok(etapa.avisos.some(({ codigo }) => codigo === "A_DOCKER_PROXY_PENDENTE"));
    }
  }
});

test("proxy: a etapa Docker valida o servidor antes de ajustar o grupo, sem restringir container", () => {
  const chamadas = [];
  const ctx = {
    configuracao: { proxyModo: "sistema" },
    executar(cmd, args) {
      chamadas.push([cmd, ...args]);
      if (cmd === "id") return { status: 0, stdout: "frequenciapp docker" };
      const stdout = { "--version": "Docker version 99.0.0", info: "27.5.1", compose: "2.39.1" };
      return { status: 0, stdout: stdout[args[0]] };
    },
  };
  assert.throws(() => executarDocker(ctx), { codigo: "E_DOCKER", message: /Engine 27\.5\.1.*28/ });
  assert.ok(chamadas.every(([cmd]) => cmd === "docker"));
  ctx.configuracao.proxyModo = "container";
  assert.equal(executarDocker(ctx).estado, "concluida");
});

test("proxy: a retomada com intenção salva recusa outro Docker antes das etapas", (t) => {
  const raiz = raizSintetica(t);
  criarDaemonCron(raiz);
  const caminho = caminhoEstado(raiz);
  const estado = estadoInicial();
  estado.etapas.push({
    id: "preflight",
    estado: "concluida",
    detalhes: { estagioCron: "final", backupInicialExecutor: true },
  });
  fs.mkdirSync(path.dirname(caminho), { recursive: true, mode: 0o700 });
  fs.chmodSync(path.join(raiz, "var/log"), 0o750);
  fs.writeFileSync(caminho, JSON.stringify(estado), { mode: 0o600 });
  const antes = fs.readFileSync(caminho);
  const chamadas = [];
  let daemonDisponivel = false;
  const retomar = () =>
    cli(
      raiz,
      [
        "aplicar",
        "--sim",
        "--retomar",
        "--estagio-cron",
        "final",
        "--email-acme",
        "ops@example.invalid",
      ],
      {
        comandos: ["docker", "ss", "systemctl", "cron", "crontab"],
        docker: { presente: true, daemon: "parado" },
        executar(cmd, args, opcoes) {
          chamadas.push({ cmd, args, opcoes });
          if (cmd === "docker" && args[0] === "info" && daemonDisponivel) {
            return { status: 0, stdout: "29.0.0" };
          }
          if (cmd === "ss" || cmd === "/usr/bin/setpriv") return { status: 0, stdout: "" };
          if (cmd === "/usr/bin/systemctl") {
            if (args[0] === "show-environment") return { status: 0, stdout: "" };
            if (args[0] === "show" && args[1] === "cron") return { status: 0, stdout: "707" };
            if (args[0] === "is-active") {
              return args[1] === "cron"
                ? { status: 0, stdout: "active" }
                : { status: 3, stdout: "inactive" };
            }
          }
          return { status: 1, stderr: "daemon de laboratório indisponível" };
        },
      },
    );
  const resultado = retomar();
  assert.equal(resultado.dados.codigo, "E_DOCKER", JSON.stringify(resultado.dados.erros));
  assert.deepEqual(
    resultado.dados.etapas.map(({ id }) => id),
    ["preflight"],
  );
  const consultas = chamadas.filter(({ cmd }) => cmd === "docker");
  assert.equal(consultas.length, 1);
  assert.deepEqual(consultas[0].args, ["info", "--format", "{{.ServerVersion}}"]);
  assert.equal(consultas[0].opcoes.env.DOCKER_HOST, "unix:///var/run/docker.sock");
  assert.deepEqual(fs.readFileSync(caminho), antes);
  assert.equal(fs.existsSync(path.join(raiz, "etc/cron.d/frequenciapp")), false);
  daemonDisponivel = true;
  chamadas.length = 0;
  const configuracao = path.join(raiz, "etc/frequenciapp");
  fs.mkdirSync(configuracao, { recursive: true });
  fs.writeFileSync(path.join(configuracao, "ops.env"), "DOCKER_CONTEXT=outro-contexto-qa\n", {
    mode: 0o600,
  });
  const desvio = retomar();
  assert.equal(desvio.dados.codigo, "E_DOCKER", JSON.stringify(desvio.dados.erros));
  assert.match(desvio.dados.erros[0].mensagem, /daemon local.*contexto Docker/);
  assert.deepEqual(
    desvio.dados.etapas.map(({ id }) => id),
    ["preflight"],
  );
  assert.deepEqual(fs.readFileSync(caminho), antes);
});

test("proxy: a retomada da primeira instalação não inicia um Docker indisponível", () => {
  const chamadas = [];
  const ctx = {
    configuracao: { proxyModo: "container" },
    backupInicialExecutor: true,
    deteccao: { iniciador: "systemd" },
    estadoResultado: { presente: true },
    executar(cmd, args, opcoes) {
      chamadas.push({ cmd, args, opcoes });
      if (cmd === "docker" && args[0] === "--version")
        return { status: 0, stdout: "Docker version 29.0.0" };
      if (cmd === "docker" && args[0] === "compose") return { status: 0, stdout: "2.39.1" };
      return { status: 1, stderr: "daemon de laboratório indisponível" };
    },
  };
  assert.throws(() => executarDocker(ctx), {
    codigo: "E_DOCKER",
    message: /retomada.*Docker local/i,
  });
  assert.ok(chamadas.length > 0);
  assert.ok(
    chamadas.every(
      ({ cmd, opcoes }) => cmd === "docker" && opcoes.env.DOCKER_CONTEXT === "default",
    ),
  );
});

test("proxy: banco, migrações e saúde consultam o daemon local da pilha conferida", (t) => {
  const { raiz, app, appEnv, opsEnv } = prepararLista(t);
  for (const [proxyModo, backupInicialExecutor] of [
    ["sistema", false],
    ["container", true],
  ]) {
    const chamadas = [];
    const ctx = {
      raiz,
      caminhos: { appDir: app, appEnv, opsEnv },
      configuracao: { proxyModo },
      backupInicialExecutor,
      ambienteBase: { DOCKER_CONTEXT: "contexto-sintetico-distinto" },
      executar(cmd, args, opcoes) {
        chamadas.push({ cmd, args, opcoes });
        if (cmd === "bash" && args[1] === "ps") return { status: 0, stdout: "identidade-db-qa\n" };
        if (args.includes("postgres")) return { status: 0, stdout: "postgres (PostgreSQL) 17.11" };
        if (args.includes("./docker/app/migrar.mjs"))
          return { status: 0, stdout: "Já está na última revisão" };
        return { status: 0, stdout: '{"ok":true}' };
      },
    };
    assert.equal(validarBanco(ctx).detalhes.pronto, true);
    assert.equal(migrarBanco(ctx).estado, "concluida");
    assert.equal(verificarSaude(ctx).detalhes.verificado, true);
    assert.equal(chamadas.length, 6);
    for (const { cmd, args, opcoes } of chamadas) {
      assert.equal(opcoes.env?.DOCKER_HOST, "unix:///var/run/docker.sock");
      assert.equal(opcoes.env.DOCKER_CONTEXT, "default");
      if (cmd === "bash") {
        assert.equal(opcoes.env.APP_ENV_FILE, appEnv);
        assert.equal(opcoes.env.OPS_ENV_FILE, opsEnv);
      } else {
        assert.equal(args[1], "identidade-db-qa");
      }
    }
  }
});

test("proxy: a subida manual confere o Engine local sem tornar config dependente do daemon", (t) => {
  const { raiz, app, appEnv, opsEnv } = prepararLista(t);
  fs.writeFileSync(appEnv, "", { mode: 0o600 });
  fs.writeFileSync(
    opsEnv,
    `COMPOSE_PROJECT_NAME=proxy-qa\nPROXY_MODO=sistema\nPROXY_HOST_PORTA=${PORTA}\n`,
    { mode: 0o600 },
  );
  const pasta = path.join(raiz, "bin");
  const log = path.join(raiz, "docker.log");
  const modelo = path.join(raiz, "modelo.json");
  fs.mkdirSync(pasta);
  fs.writeFileSync(
    modelo,
    JSON.stringify({
      services: {
        app: { ports: [{ host_ip: "127.0.0.1", published: PORTA, target: 3000, protocol: "tcp" }] },
        db: {},
      },
    }),
  );
  fs.writeFileSync(
    path.join(pasta, "docker"),
    `#!/bin/sh
printf '%s|%s|%s\\n' "$*" "\${DOCKER_HOST:-}" "\${DOCKER_CONTEXT:-}" >> "$QA_LOG"
case "$1" in
  compose) case " $* " in *' config '*) exec /bin/cat "$QA_MODELO" ;; *' ps '*) exit 0 ;; *) exit 44 ;; esac ;;
  info) case "$*" in *ServerVersion*) printf '%s\\n' "$QA_ENGINE" ;; *) printf '{}\\n' ;; esac ;;
  *) exit 45 ;;
esac
`,
    { mode: 0o700 },
  );
  const executar = (args, extras = {}) =>
    spawnSync("bash", [path.join(REPO, "scripts/servidor/compose.sh"), ...args], {
      encoding: "utf8",
      timeout: 5000,
      env: {
        PATH: `${pasta}:${path.dirname(process.execPath)}:${process.env.PATH}`,
        HOME: raiz,
        APP_DIR: app,
        APP_ENV_FILE: appEnv,
        OPS_ENV_FILE: opsEnv,
        SERVIDOR_CONFIG_DIR: raiz,
        ESTADO_DIR: raiz,
        SERVIDOR_LOCK_DIR: path.join(raiz, "travas"),
        TMPDIR: raiz,
        QA_LOG: log,
        QA_MODELO: modelo,
        QA_ENGINE: "27.5.1",
        ...extras,
      },
    });
  const chamadas = () => fs.readFileSync(log, "utf8");
  assert.equal(executar(["config", "--quiet"], { DOCKER_CONTEXT: "outro-contexto-qa" }).status, 0);
  assert.doesNotMatch(chamadas(), /^info /m);
  fs.truncateSync(log, 0);
  const antigo = executar(["--profile", "backup", "up", "-d"]);
  assert.notEqual(antigo.status, 0);
  assert.match(antigo.stderr, /Docker Engine 27\.5\.1.*28/);
  assert.match(chamadas(), /ServerVersion.*\|unix:\/\/\/var\/run\/docker\.sock\|default/);
  assert.doesNotMatch(chamadas(), /\bup\b|\{\{json/);
  assert.equal(fs.existsSync(path.join(raiz, "travas")), false);
  fs.truncateSync(log, 0);
  const remoto = executar(["up", "-d"], { DOCKER_CONTEXT: "outro-contexto-qa" });
  assert.notEqual(remoto.status, 0);
  assert.match(remoto.stderr, /daemon local.*contexto Docker/);
  assert.doesNotMatch(chamadas(), /^info |\bup\b/m);
  fs.truncateSync(log, 0);
  const ambienteLocal = ambienteComposeDaInstalacao({
    configuracao: { proxyModo: "container" },
    backupInicialExecutor: true,
    caminhos: { appDir: app, appEnv, opsEnv },
  });
  const ambienteContainer = "COMPOSE_PROJECT_NAME=proxy-qa\nPROXY_MODO=container\n";
  fs.writeFileSync(opsEnv, `${ambienteContainer}DOCKER_CONTEXT=outro-contexto-qa\n`);
  const desvio = executar(["ps"], ambienteLocal);
  assert.notEqual(desvio.status, 0);
  assert.match(desvio.stderr, /Docker local/);
  assert.equal(chamadas(), "");
  assert.equal(executar(["ps"]).status, 0);
  assert.match(chamadas(), /\|\|outro-contexto-qa\n/);
  fs.truncateSync(log, 0);
  fs.writeFileSync(opsEnv, ambienteContainer);
  assert.equal(executar(["ps"], ambienteLocal).status, 0);
  assert.match(chamadas(), /\|unix:\/\/\/var\/run\/docker\.sock\|default\n/);
});

test("proxy: a etapa Compose só sobe no Engine local conferido e renderiza sem daemon", (t) => {
  const { raiz, app, appEnv, opsEnv } = prepararLista(t);
  const caminhos = { raiz, appDir: app, appEnv, opsEnv, identidade: path.join(raiz, "identidade") };
  fs.writeFileSync(appEnv, "", { mode: 0o600 });
  const base = `PROXY_MODO=sistema\nPROXY_HOST_PORTA=${PORTA}\n`;
  const chamadas = [];
  const idBanco = "a".repeat(64);
  const hashBanco = "b".repeat(64);
  let bancoExistente = false;
  let inspecaoBanco = "true running healthy";
  let versao = "versão desconhecida";
  const ctx = {
    raiz,
    caminhos,
    configuracao: { proxyModo: "sistema", proxyHostPorta: Number(PORTA) },
    modoTeste: true,
    comandoExiste: (cmd) => ["ss", "docker"].includes(cmd),
    executar(cmd, args, opcoes) {
      chamadas.push([cmd, args, opcoes]);
      if (
        cmd === "bash" &&
        args[0]?.endsWith("compose.sh") &&
        args[1] === "config" &&
        args.includes("--format")
      ) {
        return {
          status: 0,
          stdout: JSON.stringify({
            name: "frequenciapp-teste",
            services: {
              app: { environment: { MIGRAR_NA_PARTIDA: "false" } },
              db: {},
            },
          }),
        };
      }
      if (cmd === "docker" && args[0] === "info") return { status: 0, stdout: versao };
      if (bancoExistente && cmd === "docker" && args[0] === "inspect") {
        assert.equal(args.at(-1), idBanco);
        assert.match(args[2], /\{\{\.State\.Running\}\}/);
        assert.match(args[2], /\{\{\.State\.Status\}\}/);
        return { status: 0, stdout: `${inspecaoBanco} ${hashBanco}` };
      }
      if (bancoExistente && cmd === "bash") {
        if (args[1] === "ps" && args.at(-1) === "db") return { status: 0, stdout: idBanco };
        if (args[2] === "--hash") return { status: 0, stdout: `db ${hashBanco}` };
        if (args[2] === "--services") return { status: 0, stdout: "db\napp\nprometheus\n" };
      }
      return { status: 0, stdout: "" };
    },
  };
  const subidas = () => chamadas.filter(([cmd, args]) => cmd === "bash" && args[1] === "up");
  fs.writeFileSync(opsEnv, base, { mode: 0o600 });
  assert.throws(() => executarCompose(ctx), {
    codigo: "E_DOCKER",
    message: /versão.*Engine local/,
  });
  assert.equal(subidas().length, 0);
  versao = "28.0.0";
  fs.writeFileSync(opsEnv, `${base}DOCKER_CONTEXT=remoto\n`);
  assert.throws(() => executarCompose(ctx), { codigo: "E_DOCKER", message: /daemon local/ });
  assert.equal(subidas().length, 0);
  fs.writeFileSync(opsEnv, base);
  chamadas.length = 0;
  const render = executarCompose({ ...ctx, naoIniciar: true });
  assert.equal(render.detalhes.pilhaIniciada, false);
  assert.deepEqual(
    chamadas.map(([cmd, args]) => [cmd, args[1]]),
    [
      ["bash", "config"],
      ["bash", "config"],
    ],
  );
  chamadas.length = 0;
  assert.equal(executarCompose(ctx).detalhes.pilhaIniciada, true);
  const subida = subidas()[0];
  assert.deepEqual(subida[1].slice(1), ["up", "-d", "--no-recreate"]);
  assert.equal(subidas().length, 1);
  assert.ok(
    chamadas
      .filter(([cmd, args]) => cmd === "docker" || args[1] === "up")
      .every(
        ([, , opcoes]) =>
          opcoes.env.DOCKER_HOST === "unix:///var/run/docker.sock" &&
          opcoes.env.DOCKER_CONTEXT === "default",
      ),
  );
  bancoExistente = true;
  chamadas.length = 0;
  assert.equal(executarCompose(ctx).detalhes.pilhaIniciada, true);
  const inspecao = chamadas.find(([cmd, args]) => cmd === "docker" && args[0] === "inspect");
  assert.equal(inspecao?.[2].env.DOCKER_HOST, "unix:///var/run/docker.sock");
  assert.equal(inspecao?.[2].env.DOCKER_CONTEXT, "default");
  assert.deepEqual(
    subidas().map(([, args]) => args.slice(1)),
    [["up", "-d", "--no-deps", "app", "prometheus"]],
  );
  inspecaoBanco = "false exited healthy";
  chamadas.length = 0;
  assert.throws(() => executarCompose(ctx), {
    codigo: "E_COMPOSE",
    message: /banco existente não confere/,
  });
  assert.equal(subidas().length, 0);
  inspecaoBanco = "true paused healthy";
  chamadas.length = 0;
  assert.throws(() => executarCompose(ctx), {
    codigo: "E_COMPOSE",
    message: /banco existente não confere/,
  });
  assert.equal(subidas().length, 0);
});

test("a seleção padrão acompanha o tipo e rejeita portas inválidas", (t) => {
  const raiz = raizSintetica(t);
  for (const tipo of ["caddy", "nginx"]) {
    const resultado = cli(raiz, ["planejar", "--proxy", tipo]);
    assert.equal(resultado.codigo, 0);
    const proxy = preflight(resultado).detalhes.proxy;
    assert.equal(proxy.modo, "container");
    assert.deepEqual(proxy.arquivosCompose, [
      "compose.yml",
      "compose.servidor.yml",
      `compose.servidor-${tipo}.yml`,
      "compose.observabilidade.yml",
    ]);
  }
  for (const args of [
    ["--proxy-modo", "automatico"],
    ["--proxy-modo", "sistema"],
    ["--proxy-host-porta", PORTA],
    ...["0", "65536", "0x8000", "03000", "443", "127.0.0.1:3000"].map((porta) => [
      "--proxy-modo",
      "sistema",
      "--proxy-host-porta",
      porta,
    ]),
  ]) {
    const resultado = cli(raiz, ["planejar", ...args]);
    assert.notEqual(resultado.codigo, 0);
    assert.match(resultado.dados.erros[0].mensagem, /proxy-modo|proxy-host-porta|PROXY_HOST_PORTA/);
  }
});

function prepararCompose(t) {
  const raiz = raizSintetica(t);
  const env = {
    PATH: `${path.dirname(process.execPath)}:${process.env.PATH}`,
    HOME: raiz,
    DOCKER_CONFIG: path.join(raiz, "docker"),
    DOCKER_HOST: `unix://${path.join(raiz, "inexistente.sock")}`,
    APP_DIR: REPO,
    APP_ENV_FILE: path.join(raiz, "app.env"),
    OPS_ENV_FILE: path.join(raiz, "ops.env"),
    SERVIDOR_CONFIG_DIR: raiz,
    ESTADO_DIR: raiz,
  };
  if (spawnSync("docker", ["compose", "version"], { cwd: raiz, env }).status !== 0) {
    t.skip("Plugin Compose não está disponível para renderização sem daemon.");
    return null;
  }
  fs.writeFileSync(
    env.APP_ENV_FILE,
    "AUTH_SECRET=segredo-sintetico-sem-uso-externo\nMETRICAS_TOKEN=token-sintetico-sem-uso-externo\n",
    { mode: 0o600 },
  );
  const compose = (linhas, parametros = ["--format", "json"]) => {
    fs.writeFileSync(
      env.OPS_ENV_FILE,
      ["COMPOSE_PROJECT_NAME=proxy-qa", "DOMINIO=frequencia.exemplo.test", ...linhas, ""].join(
        "\n",
      ),
      { mode: 0o600 },
    );
    return spawnSync(
      "bash",
      [
        "-c",
        '. "$1/scripts/servidor/comum.sh"; shift; carregar_ambiente; montar_compose; compose --profile "*" config "$@"',
        "compose",
        REPO,
        ...parametros,
      ],
      { cwd: raiz, env, encoding: "utf8", timeout: 20000 },
    );
  };
  return { compose, raiz, env };
}

function saidaCompose(resultado) {
  assert.ifError(resultado.error);
  assert.equal(resultado.status, 0, resultado.stderr);
  return resultado.stdout;
}

test("render do servidor publica só o app no loopback no modo sistema e mantém o banco nos dois modos", (t) => {
  const fixture = prepararCompose(t);
  if (!fixture) return;
  const { compose } = fixture;
  for (const imagem of ["", `postgres:17-alpine@sha256:${"ab".repeat(32)}`]) {
    const fixos = [`POSTGRES_IMAGEM=${imagem}`, "OBSERVABILIDADE_HABILITADA=true"];
    const base = JSON.parse(saidaCompose(compose(fixos)));
    const hashBanco = saidaCompose(compose(fixos, ["--hash", "db"]));
    assert.match(hashBanco, /^db [a-f0-9]{64}\s*$/);
    assert.equal(base.services.db.image, imagem || "postgres:17-alpine");
    assert.deepEqual(base.services.db.ports ?? [], []);
    assert.deepEqual(base.services.app.ports ?? [], []);
    assert.equal(base.services["blackbox-exporter"].environment.PROXY_MODO, "container");
    assert.equal(base.services["blackbox-exporter"].environment.PROXY_HTTPS_PORTA, "443");
    assert.ok(base.services.caddy);
    assert.equal(base.services.nginx, undefined);
    for (const tipo of ["caddy", "nginx"]) {
      const vars = [...fixos, `PROXY_TIPO=${tipo}`];
      const interno = JSON.parse(saidaCompose(compose(vars)));
      assert.ok(interno.services[tipo]);
      assert.deepEqual(interno.services.app.ports ?? [], []);
      const host = [
        ...vars,
        "PROXY_MODO=sistema",
        `PROXY_HOST_PORTA=${PORTA}`,
        "PROXY_HTTPS_PORTA=8443",
      ];
      const externo = JSON.parse(saidaCompose(compose(host)));
      assert.deepEqual(externo.services.db, base.services.db);
      assert.equal(saidaCompose(compose(host, ["--hash", "db"])), hashBanco);
      const { ports, ...app } = externo.services.app;
      assert.deepEqual(app, base.services.app);
      assert.deepEqual(ports, [
        { mode: "ingress", target: 3000, published: PORTA, protocol: "tcp", host_ip: "127.0.0.1" },
      ]);
      assert.equal(externo.services.caddy, undefined);
      assert.equal(externo.services.nginx, undefined);
      assert.equal(externo.services.certbot, undefined);
      assert.deepEqual(externo.networks.interna, base.networks.interna);
      assert.deepEqual(externo.services["prometheus-ui"], base.services["prometheus-ui"]);
      assert.equal(externo.services.prometheus.environment.PROXY_MODO, "sistema");
      assert.equal(externo.services.prometheus.environment.PROXY_HTTPS_PORTA, "8443");
      assert.equal(externo.services["blackbox-exporter"].environment.PROXY_MODO, "sistema");
      assert.equal(externo.services["blackbox-exporter"].environment.PROXY_HTTPS_PORTA, "8443");
    }
  }
});

test("compose.sh no modo sistema valida e renderiza logs com todas as pontes em loopback", (t) => {
  const fixture = prepararCompose(t);
  if (!fixture) return;
  const { raiz, env } = fixture;
  const segredos = path.join(raiz, "segredos");
  const externos = path.join(raiz, "logs-proxy-externo");
  fs.mkdirSync(segredos, { recursive: true });
  fs.mkdirSync(externos, { recursive: true });
  const senha = path.join(segredos, "grafana-admin.password");
  const chave = path.join(segredos, "grafana-secret.key");
  fs.writeFileSync(senha, "senha-sintetica-de-validacao", { mode: 0o640 });
  fs.writeFileSync(chave, "chave-sintetica-de-validacao-com-32-caracteres", { mode: 0o640 });
  const lista = [
    "compose.yml",
    "compose.servidor.yml",
    "compose.servidor-proxy-host.yml",
    "compose.observabilidade.yml",
    "compose.logs.yml",
    "compose.logs-proxy-host.yml",
  ].join(":");
  fs.writeFileSync(
    env.OPS_ENV_FILE,
    [
      "COMPOSE_PROJECT_NAME=proxy-qa",
      "DOMINIO=frequencia.exemplo.test",
      "PROXY_TIPO=caddy",
      "PROXY_MODO=sistema",
      `PROXY_HOST_PORTA=${PORTA}`,
      "OBSERVABILIDADE_HABILITADA=true",
      `COMPOSE_ARQUIVOS=${lista}`,
      "GRAFANA_PORTA=3901",
      `GRAFANA_ADMIN_SENHA_ARQUIVO=${senha}`,
      `GRAFANA_SECRET_KEY_ARQUIVO=${chave}`,
      `LOGS_PROXY_EXTERNO_DIR=${externos}`,
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
  const resultado = spawnSync(
    "bash",
    [
      path.join(REPO, "scripts/servidor/compose.sh"),
      "--profile",
      "*",
      "config",
      "--format",
      "json",
    ],
    { cwd: raiz, env, encoding: "utf8", timeout: 20000 },
  );
  assert.ifError(resultado.error);
  assert.equal(resultado.status, 0, resultado.stderr);
  const modelo = JSON.parse(resultado.stdout);
  assert.deepEqual(modelo.services["grafana-ui"].ports, [
    { mode: "ingress", target: 3000, published: "3901", protocol: "tcp", host_ip: "127.0.0.1" },
  ]);
  assert.deepEqual(modelo.services["prometheus-ui"].ports, [
    { mode: "ingress", target: 9090, published: "9090", protocol: "tcp", host_ip: "127.0.0.1" },
  ]);
  assert.deepEqual(modelo.services.app.ports, [
    {
      mode: "ingress",
      target: 3000,
      published: PORTA,
      protocol: "tcp",
      host_ip: "127.0.0.1",
    },
  ]);
});

test("a composição recusa juntar proxies, inverter camadas ou publicar portas extras", (t) => {
  const fixture = prepararCompose(t);
  if (!fixture) return;
  const { compose, raiz } = fixture;
  const base = "compose.yml:compose.servidor.yml";
  const host = "compose.servidor-proxy-host.yml";
  const sistema = ["PROXY_MODO=sistema", `PROXY_HOST_PORTA=${PORTA}`];
  for (const [lista, mensagem] of [
    [`${base}:${host}:compose.servidor-caddy.yml`, /não admite a camada/],
    [`compose.yml:${host}:compose.servidor.yml`, /exige esta ordem/],
    [base, /exige esta ordem/],
  ]) {
    const recusado = compose([...sistema, `COMPOSE_ARQUIVOS=${lista}`]);
    assert.equal(recusado.status, 1);
    assert.match(recusado.stderr, mensagem);
    assert.equal(recusado.stdout, "");
  }
  const implicito = compose([`COMPOSE_ARQUIVOS=${base}:${host}`]);
  assert.equal(implicito.status, 1);
  assert.match(implicito.stderr, /exige PROXY_MODO=sistema/);
  const extra = path.join(raiz, "extra.yml");
  for (const [servico, propriedade, mensagem] of [
    ["app", 'ports: ["0.0.0.0:31848:3000"]', /aplicativo deve publicar apenas/],
    ["db", 'ports: ["127.0.0.1:35432:5432"]', /banco não pode publicar/],
  ]) {
    fs.writeFileSync(extra, `services:\n  ${servico}:\n    ${propriedade}\n`);
    const recusado = compose([...sistema, `COMPOSE_ARQUIVOS=${base}:${host}:${extra}`]);
    assert.equal(recusado.status, 1);
    assert.match(recusado.stderr, mensagem);
    assert.equal(recusado.stdout, "");
  }
});
