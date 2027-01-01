// Testa configuração pt-BR, build pinado, publicação atômica e operação do executor.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { principal } from "../../scripts/instalador/cli.mjs";
import { executarPadrao } from "../../scripts/instalador/detectar.mjs";
import { ErroInstalador } from "../../scripts/instalador/json.mjs";
import {
  IMAGEM_GO_PINADA,
  arquivosComposeEfetivos,
  caminhosExecutor,
  executarParExecutor,
  lerAmbienteInstalacao,
  lerParAtivo,
  montarConfiguracaoManutencao,
  validarConfiguracaoManutencao,
} from "../../scripts/instalador/manutencao-executor.mjs";
import { caminhosOperacao } from "../../scripts/instalador/passos/contexto.mjs";
import { gravarArquivoAtomico } from "../../scripts/instalador/estado.mjs";
import { identidadeCompose } from "../../scripts/servidor/identidade.mjs";

const AGORA = "2026-12-15T12:00:00Z";
const MODULO_GO = "module exemplo/manutencao\n";
const MEMBRO = "cmd/dados.bin";
const BYTES_MEMBRO = Buffer.from([0, 10, 255]);
const DIRETORIOS = [];
const RAIZ = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
let origemGit;
let COMMIT;
const OUTRO_COMMIT = "fedcba9876543210fedcba9876543210fedcba98";

function temporario() {
  const diretorio = fs.mkdtempSync(path.join(os.tmpdir(), "frequenciapp-executor-"));
  DIRETORIOS.push(diretorio);
  return diretorio;
}

function escrever(caminho, conteudo, modo = 0o600) {
  fs.mkdirSync(path.dirname(caminho), { recursive: true });
  fs.writeFileSync(caminho, conteudo);
  fs.chmodSync(caminho, modo);
}

function gitDaFixture(diretorio, ...args) {
  const resultado = executarPadrao("git", ["-C", diretorio, ...args], {
    env: {
      PATH: process.env.PATH,
      HOME: diretorio,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_ALLOW_PROTOCOL: "",
      GIT_OPTIONAL_LOCKS: "0",
    },
  });
  assert.equal(resultado.status, 0, resultado.stderr);
  return resultado.stdout;
}

before(() => {
  origemGit = temporario();
  const git = (...args) => gitDaFixture(origemGit, ...args);
  git("-c", "init.templateDir=", "init", "-q");
  git("config", "user.name", "Ensaio");
  git("config", "user.email", "ensaio@example.invalid");
  escrever(path.join(origemGit, "manutencao/go.mod"), MODULO_GO, 0o644);
  escrever(path.join(origemGit, "manutencao", MEMBRO), BYTES_MEMBRO, 0o644);
  git("add", "manutencao");
  git("commit", "-qm", "test: grava revisão sintética");
  COMMIT = git("rev-parse", "HEAD");
});

function hash(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function elf(machine = 62) {
  const bytes = Buffer.alloc(64);
  bytes[0] = 0x7f;
  bytes[1] = 0x45;
  bytes[2] = 0x4c;
  bytes[3] = 0x46;
  bytes[4] = 2;
  bytes[5] = 1;
  bytes.writeUInt16LE(machine, 18);
  return bytes;
}

function cenarios(extras = {}) {
  return {
    imagemPresente: true,
    pullFalha: false,
    buildFalha: false,
    maquinaElf: 62,
    versaoRevisao: null,
    versaoFalha: false,
    comandos: ["situacao", "backup", "verificar", "restaurar", "validar-config", "versao"],
    validarFalha: false,
    modeloBanco: { POSTGRES_DB: "frequencia", POSTGRES_USER: "frequencia" },
    situacaoFalha: false,
    gitSujo: false,
    travaFalha: false,
    mutarCronNoBuild: false,
    ...extras,
  };
}

function prepararRaiz(extras = {}) {
  const raiz = temporario();
  const caminhos = caminhosOperacao(raiz, { diretorioFonte: "/opt/frequenciapp" }, true);
  caminhos.lockDir = path.join(raiz, "var/lock/frequenciapp");
  for (const [caminho, modo] of [
    [caminhos.configDir, 0o700],
    [caminhos.estadoDir, 0o700],
    [caminhos.backupDir, 0o700],
    [caminhos.backupBancoDir, 0o700],
    [caminhos.lockDir, 0o700],
    [caminhos.logDir, 0o750],
    [caminhos.appDir, 0o755],
    [path.join(raiz, "etc/cron.d"), 0o755],
    [path.join(raiz, "etc/logrotate.d"), 0o755],
  ]) {
    fs.mkdirSync(caminho, { recursive: true });
    fs.chmodSync(caminho, modo);
  }
  const arquivos = extras.arquivos ?? [
    "compose.yml",
    "compose.servidor.yml",
    "compose.servidor-caddy.yml",
  ];
  for (const arquivo of arquivos) {
    escrever(path.join(caminhos.appDir, arquivo), "services: {}\n", 0o644);
  }
  for (const nome of [".git", "manutencao"]) {
    fs.cpSync(path.join(origemGit, nome), path.join(caminhos.appDir, nome), { recursive: true });
  }
  escrever(
    caminhos.appEnv,
    ["POSTGRES_DB=frequencia", "POSTGRES_USER=frequencia", ""].join("\n"),
    0o600,
  );
  const ageKey = path.join(caminhos.configDir, "age.txt");
  escrever(ageKey, "# destinatário sintético\nage1teste000000000000000000\n", 0o600);
  const rclone = path.join(caminhos.configDir, "rclone.conf");
  escrever(rclone, "[destino]\ntype = local\n", 0o600);
  const opsLinhas = [
    "PROXY_TIPO=caddy",
    "COMPOSE_PROJECT_NAME=frequenciapp",
    `BACKUP_BANCO_DIR=${caminhos.backupBancoDir}`,
    `SERVIDOR_LOCK_DIR=${caminhos.lockDir}`,
    "BACKUP_CRIPTOGRAFIA=age",
    `BACKUP_AGE_DESTINATARIOS=${ageKey}`,
    `BACKUP_AGE_DESTINATARIOS_SHA256=${hash(fs.readFileSync(ageKey))}`,
    "BACKUP_REMOTO=destino:copias/banco",
    `BACKUP_RCLONE_CONFIG=${rclone}`,
    "ATUALIZAR_HABILITADO=false",
    "ATUALIZAR_MODO=auto",
    "ATUALIZAR_REF=origin/main",
    "ATUALIZAR_PERMITIR_MIGRACOES=false",
    "ATUALIZAR_APROVAR_MIGRACOES_AUTOMATICAMENTE=false",
    "APP_IMAGEM_REPOSITORIO=ghcr.io/escola/frequenciapp",
    ...(extras.ops ?? []),
  ];
  escrever(caminhos.opsEnv, `${opsLinhas.join("\n")}\n`, 0o600);
  const cron = path.join(raiz, "etc/cron.d/frequenciapp");
  if (extras.cron !== undefined) escrever(cron, extras.cron, 0o644);
  return { raiz, caminhos };
}

function modeloComposeLegado() {
  return {
    name: "frequenciapp",
    services: {
      app: {},
      db: {
        environment: { POSTGRES_DB: "frequencia", POSTGRES_USER: "frequencia" },
        volumes: [{ type: "volume", source: "dados", target: "/var/lib/postgresql/data" }],
      },
    },
    volumes: { dados: { name: "frequenciapp_dados" } },
  };
}

function containersLegado(origem = "/var/lib/docker/volumes/frequenciapp_dados/_data") {
  return [
    {
      Id: "container-app",
      Config: {
        Labels: {
          "com.docker.compose.service": "app",
          "com.docker.compose.project": "frequenciapp",
        },
      },
      Mounts: [],
    },
    {
      Id: "container-db",
      Config: {
        Labels: {
          "com.docker.compose.service": "db",
          "com.docker.compose.project": "frequenciapp",
        },
      },
      Mounts: [
        {
          Type: "volume",
          Name: "frequenciapp_dados",
          Source: origem,
          Destination: "/var/lib/postgresql/data",
        },
      ],
    },
  ];
}

function identidadeLegada(
  daemon = "daemon-local-qa",
  containers = containersLegado(),
  modelo = modeloComposeLegado(),
) {
  return identidadeCompose(
    modelo,
    { ID: daemon },
    containers,
    { projeto: "frequenciapp", app: "app", db: "db" },
    "conferir",
  );
}

function dublarLegado(
  deps,
  {
    uid = process.getuid(),
    daemon = "daemon-local-qa",
    modelo = modeloComposeLegado(),
    containers = containersLegado(),
  } = {},
  chamadas,
) {
  const executar = deps.executar;
  const registrar = (comando, argumentos, opcoes) => {
    if (chamadas) chamadas.push({ comando, argumentos, opcoes });
  };
  deps.executar = (comando, argumentos = [], opcoes = {}) => {
    if (comando === "id") {
      registrar(comando, argumentos, opcoes);
      return ok(`${uid}\n`);
    }
    if (path.basename(String(comando)) === "docker") {
      if (argumentos[0] === "info") {
        registrar(comando, argumentos, opcoes);
        return ok(`${daemon}\n`);
      }
      if (argumentos[0] === "compose" && argumentos.includes("config")) {
        registrar(comando, argumentos, opcoes);
        return ok(JSON.stringify(modelo));
      }
      if (argumentos[0] === "compose" && argumentos.includes("ps")) {
        registrar(comando, argumentos, opcoes);
        return ok(`${containers.map(({ Id }) => Id).join("\n")}\n`);
      }
      if (argumentos[0] === "compose" && argumentos.includes("exec")) {
        registrar(comando, argumentos, opcoes);
        return ok("");
      }
      if (argumentos[0] === "inspect") {
        registrar(comando, argumentos, opcoes);
        return ok(JSON.stringify(containers));
      }
    }
    return executar(comando, argumentos, opcoes);
  };
}

function criarDeps({
  raiz,
  cenario = cenarios(),
  chamadas = [],
  validacoes = [],
  revisoes = new Map(),
}) {
  const deps = {
    raiz,
    uid: () => 0,
    agora: () => AGORA,
    detectarBasico: () => ({
      distro: "ubuntu",
      versaoDistro: "26.04",
      codename: "sintetico",
      familia: "debian",
      tier: 1,
      gerenciador: "apt",
      iniciador: "systemd",
      iniciadorOrigem: "sistema",
      arquitetura: "amd64",
      firewall: "nenhum",
      selinux: "ausente",
      apparmor: "ausente",
    }),
    adquirirTravaManutencao: (caminho) => {
      chamadas.push({ comando: "trava", argumentos: [caminho], opcoes: {} });
      if (cenario.travaFalha) {
        throw new ErroInstalador(
          "E_VALIDACAO",
          "A trava dos comandos de manutenção está ocupada.",
          {
            dica: "Aguarde a operação em andamento.",
          },
        );
      }
      return { liberar() {} };
    },
    executar: (comando, argumentos = [], opcoes = {}) => {
      chamadas.push({ comando, argumentos, opcoes });
      return simular({ raiz, cenario, validacoes, revisoes }, comando, argumentos, opcoes);
    },
  };
  return { deps, chamadas, validacoes, revisoes };
}

function ok(stdout = "") {
  return { status: 0, stdout, stderr: "", erro: null };
}

function falha(stderr = "") {
  return { status: 1, stdout: "", stderr, erro: null };
}

function respostaJson(comando, dados = {}) {
  return ok(
    `${JSON.stringify({
      esquema: 1,
      ok: true,
      comando,
      codigo: 0,
      motivo: "ok",
      mensagem: "ok",
      dados,
    })}\n`,
  );
}

function simular(contexto, comando, argumentos, opcoes) {
  const { raiz, cenario, validacoes, revisoes } = contexto;
  const nome = path.basename(String(comando));
  if (nome === "docker") {
    if (argumentos[0] === "image" && argumentos[1] === "inspect") {
      return cenario.imagemPresente ? ok("[]\n") : falha("imagem ausente");
    }
    if (argumentos[0] === "pull") {
      if (cenario.pullFalha) return falha("pull recusado");
      cenario.imagemPresente = true;
      return ok("pulled\n");
    }
    if (argumentos[0] === "compose" && argumentos.includes("--format")) {
      return ok(
        JSON.stringify({
          name: argumentos[argumentos.indexOf("--project-name") + 1],
          services: { db: { environment: cenario.modeloBanco } },
        }),
      );
    }
    if (argumentos[0] === "run") {
      if (cenario.buildFalha) return falha("falha sintética de compilação");
      const volumes = [];
      for (let i = 0; i < argumentos.length; i += 1) {
        if (argumentos[i] === "-v") volumes.push(String(argumentos[i + 1] ?? ""));
      }
      const saida = volumes.find((valor) => valor.endsWith(":/saida:rw"));
      assert.ok(saida, "montagem de saída ausente");
      const host = saida.slice(0, -":/saida:rw".length);
      const indiceLd = argumentos.indexOf("-ldflags");
      const ld = indiceLd >= 0 ? String(argumentos[indiceLd + 1] ?? "") : "";
      const revisao = /-X main\.revisao=([a-f0-9]{40}|[a-f0-9]{64})/.exec(ld)?.[1] ?? "";
      const destino = path.join(host, "frequenciapp-manutencao");
      fs.writeFileSync(destino, elf(cenario.maquinaElf), { mode: 0o755 });
      fs.chmodSync(destino, 0o755);
      revisoes.set(destino, revisao);
      if (cenario.mutarCronNoBuild) {
        const cron = path.join(raiz, "etc/cron.d/frequenciapp");
        fs.mkdirSync(path.dirname(cron), { recursive: true });
        fs.appendFileSync(cron, "# alterado durante o build\n");
      }
      return ok("");
    }
    return ok("");
  }
  if (nome === "git") {
    if (cenario.gitSujo && argumentos.includes("status")) return ok(" M manutencao/cmd/main.go\n");
    return executarPadrao(comando, argumentos, opcoes);
  }
  if (nome === "tar") return executarPadrao(comando, argumentos, opcoes);
  if (nome === "rclone") {
    assert.equal(argumentos.at(-1), "listremotes");
    return ok("destino:\n");
  }
  if (String(comando).endsWith("frequenciapp-manutencao")) {
    const args = argumentos;
    if (args[0] === "versao" && args.includes("--json")) {
      if (cenario.versaoFalha) return falha("versão recusada");
      const revisao = cenario.versaoRevisao ?? revisoes.get(String(comando)) ?? COMMIT;
      return respostaJson("versao", {
        versao: "0.2.0-dev",
        revisao,
        esquema: 1,
        go: "go1.27.5",
        comandos: cenario.comandos,
        ...(cenario.subcomandos ? { subcomandos: cenario.subcomandos } : {}),
      });
    }
    if (args[0] === "validar-config" && args.includes("--json")) {
      if (cenario.validarFalha)
        return {
          status: 2,
          stderr: "marcador privado sintético",
          stdout: JSON.stringify({
            esquema: 1,
            comando: "validar-config",
            ok: false,
            motivo: "instalacao_ausente",
            mensagem: "marcador privado sintético",
          }),
        };
      validacoes.push({ comando: args[0], config: args[args.indexOf("--config") + 1] });
      return respostaJson("validar-config", { config: args[args.indexOf("--config") + 1] });
    }
    if (args[0] === "situacao" && args.includes("--json")) {
      if (cenario.situacaoFalha) return falha("situação recusada");
      validacoes.push({ comando: args[0], config: args[args.indexOf("--config") + 1] });
      return respostaJson("situacao", { quantidade: 0 });
    }
    if (args[0] === "backup" && args.includes("--simular")) {
      return respostaJson("backup", { simulado: true });
    }
  }
  return ok("");
}

function executarCli(argv, deps) {
  let stdout = "";
  let stderr = "";
  const codigo = principal(
    argv,
    {
      stdout: { write: (texto) => (stdout += texto) },
      stderr: { write: (texto) => (stderr += texto) },
    },
    deps,
  );
  let json = null;
  try {
    json = JSON.parse(stdout);
  } catch {
    json = null;
  }
  return { codigo, stdout, stderr, json };
}

function argumentosExecutor(extras = []) {
  return ["executor", "--json", "--modo-teste", "--sim", "--ref", COMMIT, ...extras];
}

function publicarInicial({ raiz, cenario = cenarios(), extras = [] } = {}) {
  const chamadas = [];
  const validacoes = [];
  const revisoes = new Map();
  const { deps } = criarDeps({ raiz, cenario, chamadas, validacoes, revisoes });
  const resultado = executarCli(argumentosExecutor(extras), deps);
  assert.equal(resultado.codigo, 0, resultado.stderr || JSON.stringify(resultado.json?.erros));
  return { resultado, chamadas, validacoes, revisoes, deps };
}

function estadoAtivo(raiz) {
  const caminhos = caminhosExecutor(raiz);
  const diretorio = fs.realpathSync(caminhos.atual);
  return {
    caminhos,
    diretorio,
    versaoId: path.basename(diretorio),
    manifesto: JSON.parse(fs.readFileSync(path.join(diretorio, "manifesto.json"), "utf8")),
    config: JSON.parse(fs.readFileSync(path.join(diretorio, "manutencao.json"), "utf8")),
  };
}

function criarParAtivoSintetico(
  raiz,
  { comandos, versaoFalha, revisao = COMMIT, configuracao = { esquema: 1 } } = {},
) {
  const caminhos = caminhosExecutor(raiz);
  const versaoId = `${revisao}-sintetico0000000`;
  const diretorio = path.join(caminhos.versoes, versaoId);
  fs.mkdirSync(diretorio, { recursive: true, mode: 0o755 });
  fs.chmodSync(diretorio, 0o755);
  const binario = elf();
  const config = Buffer.from(`${JSON.stringify(configuracao, null, 2)}\n`);
  escrever(path.join(diretorio, "frequenciapp-manutencao"), binario, 0o555);
  escrever(path.join(diretorio, "manutencao.json"), config, 0o600);
  const manifesto = {
    esquema: 1,
    revisao,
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
    diretorio,
    versaoId,
    binario: path.join(diretorio, "frequenciapp-manutencao"),
    comandos,
    versaoFalha,
  };
}

function opcoesContextoConfiguracao(raiz, caminhos, configuracao = {}, definidos = new Set()) {
  return {
    raiz,
    caminhos,
    configuracao,
    definidos,
    estado: { canal: "release", tag: "" },
    deteccao: { arquitetura: "amd64" },
    executar: executarPadrao,
    opcoes: { booleanos: new Map(), booleanas: new Set(), valores: new Map() },
    ambienteBase: { PATH: process.env.PATH ?? "", HOME: "/tmp", TMPDIR: "/tmp" },
  };
}

after(() => {
  for (const diretorio of DIRETORIOS) fs.rmSync(diretorio, { recursive: true, force: true });
});

describe("configuração pt-BR do executor", () => {
  it("recusa seleção Docker que o produtor Go não preserva", () => {
    for (const selecao of [
      "DOCKER_HOST=unix:///tmp/sintetico.sock",
      "DOCKER_CONTEXT=sintetico",
      "DOCKER_CONFIG=/tmp/config-docker-sintetico",
    ]) {
      const { raiz } = prepararRaiz({ ops: [selecao] });
      const { deps, chamadas } = criarDeps({ raiz });
      const resultado = executarCli(argumentosExecutor(["--simular"]), deps);
      assert.equal(resultado.codigo, 7);
      assert.match(JSON.stringify(resultado.json.erros), /seleção Docker.*produtor legado/);
      assert.deepEqual(chamadas, []);
    }
  });

  it("recusa --migrar-configuracao sem adoção com par ativo", () => {
    const { raiz } = prepararRaiz();
    const { deps } = criarDeps({ raiz });
    const resultado = executarCli(argumentosExecutor(["--simular", "--migrar-configuracao"]), deps);
    assert.equal(resultado.codigo, 7, JSON.stringify(resultado.json?.erros));
    assert.match(resultado.json.erros[0].mensagem, /exige uma adoção com par ativo/i);
  });

  it("recusa prévia do executor com observabilidade versionada ilegível", () => {
    const { raiz, caminhos } = prepararRaiz({
      arquivos: [
        "compose.yml",
        "compose.servidor.yml",
        "compose.servidor-caddy.yml",
        "compose.observabilidade.yml",
      ],
      ops: ["OBSERVABILIDADE_HABILITADA=true"],
    });
    const arquivos = [
      "infra/observabilidade/prometheus/prometheus.yml",
      "infra/observabilidade/prometheus/regras.yml",
      "infra/observabilidade/prometheus/entrypoint.sh",
      "infra/observabilidade/blackbox/blackbox.yml",
      "infra/observabilidade/blackbox/entrypoint.sh",
      "infra/observabilidade/alertmanager/alertmanager.yml",
      "infra/observabilidade/alertmanager/entrypoint.sh",
    ];
    for (const relativo of arquivos) {
      const caminho = path.join(caminhos.appDir, relativo);
      fs.mkdirSync(path.dirname(caminho), { recursive: true, mode: 0o755 });
      fs.writeFileSync(caminho, "# fixture\n", { mode: 0o644 });
      fs.chmodSync(caminho, 0o644);
    }
    for (const relativo of [
      "infra",
      "infra/observabilidade",
      "infra/observabilidade/prometheus",
      "infra/observabilidade/blackbox",
      "infra/observabilidade/alertmanager",
    ]) {
      fs.chmodSync(path.join(caminhos.appDir, relativo), 0o755);
    }
    const regras = path.join(caminhos.appDir, "infra/observabilidade/prometheus/regras.yml");
    fs.chmodSync(regras, 0o600);
    const { deps } = criarDeps({ raiz });
    const recusado = executarCli(argumentosExecutor(["--simular"]), deps);
    assert.equal(recusado.codigo, 7, JSON.stringify(recusado.json?.erros));
    assert.match(
      JSON.stringify(recusado.json.erros),
      /observabilidade.*não podem ser lidos.*regras\.yml.*modo 600/,
    );
    fs.chmodSync(regras, 0o644);
    const aceito = executarCli(argumentosExecutor(["--simular"]), deps);
    assert.equal(aceito.codigo, 0, JSON.stringify(aceito.json?.erros));
    for (const relativo of [
      "infra/observabilidade/alertmanager/alertmanager.yml",
      "infra/observabilidade/alertmanager/entrypoint.sh",
    ]) {
      fs.chmodSync(path.join(caminhos.appDir, relativo), 0o600);
    }
    const semAlertmanager = executarCli(argumentosExecutor(["--simular"]), deps);
    assert.equal(semAlertmanager.codigo, 0, JSON.stringify(semAlertmanager.json?.erros));
    fs.appendFileSync(caminhos.opsEnv, "COMPOSE_PROFILES=alertas\n");
    const comAlertmanager = executarCli(argumentosExecutor(["--simular"]), deps);
    assert.equal(comAlertmanager.codigo, 7, JSON.stringify(comAlertmanager.json?.erros));
    assert.match(JSON.stringify(comAlertmanager.json.erros), /Alertmanager.*alertmanager\.yml/);
  });

  it("recusa destino inline e perfil rclone ausente sem revelar a origem", () => {
    for (const destino of ["destino,opcao=marcadorprivado:copias", "inexistente:copias"]) {
      const { raiz } = prepararRaiz({ ops: [`BACKUP_REMOTO=${destino}`] });
      const { deps, chamadas } = criarDeps({ raiz });
      const resultado = executarCli(argumentosExecutor(["--simular"]), deps);
      const erro = JSON.stringify(resultado.json.erros);
      assert.equal(resultado.codigo, 7);
      assert.match(erro, /perfil.*rclone/);
      assert.doesNotMatch(erro, /marcadorprivado/);
      assert.deepEqual(
        chamadas.map(({ comando }) => comando),
        destino.includes(",") ? [] : ["rclone"],
      );
    }
  });

  it("confere o perfil com o parser local do rclone e sem opções herdadas", () => {
    for (const [conteudo, codigo] of [
      ["[ destino ]\ntype = local\n", 0],
      ["[destino]\ntype = local\nlinha sintética inválida\n", 7],
    ]) {
      const { raiz, caminhos } = prepararRaiz();
      const config = path.join(caminhos.configDir, "rclone.conf");
      escrever(config, conteudo);
      const antes = fs.statSync(config, { bigint: true });
      const { deps, chamadas } = criarDeps({ raiz });
      deps.ambienteBase = {
        RCLONE_CONFIG: path.join(raiz, "outra.conf"),
        RCLONE_CONFIG_DESTINO_TYPE: "local",
        RCLONE_CONFIG_PASS: "senha-sintetica",
        RCLONE_TRANSFERS: "2",
      };
      const executar = deps.executar;
      deps.executar = (comando, args, opcoes) => {
        if (comando !== "rclone") return executar(comando, args, opcoes);
        chamadas.push({ comando, argumentos: args, opcoes });
        assert.deepEqual(args, ["--config", config, "--ask-password=false", "listremotes"]);
        assert.deepEqual(Object.keys(opcoes.env).sort(), ["HOME", "PATH", "TMPDIR"]);
        return executarPadrao(comando, args, opcoes);
      };
      const resultado = executarCli(argumentosExecutor(["--simular"]), deps);
      assert.equal(resultado.codigo, codigo, JSON.stringify(resultado.json?.erros));
      assert.equal(chamadas.filter(({ comando }) => comando === "rclone").length, 1);
      assert.ok(chamadas.every(({ comando }) => comando === "rclone" || comando === "git"));
      assert.doesNotMatch(resultado.stdout + resultado.stderr, /linha sintética inválida/);
      const depois = fs.statSync(config, { bigint: true });
      assert.deepEqual(
        [depois.ino, depois.mtimeNs, depois.mode],
        [antes.ino, antes.mtimeNs, antes.mode],
      );
      assert.equal(fs.readFileSync(config, "utf8"), conteudo);
      assert.equal(fs.existsSync(caminhosExecutor(raiz).base), false);
    }
  });

  it("recusa adaptar arquivo age legado sem pin independente", () => {
    const { raiz } = prepararRaiz({ ops: ["BACKUP_AGE_DESTINATARIOS_SHA256="] });
    const { deps, chamadas } = criarDeps({ raiz });
    const resultado = executarCli(argumentosExecutor(["--simular"]), deps);
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /pin SHA-256.*age/);
    assert.deepEqual(chamadas, []);
  });

  it("grava no par GPG somente a chave de cifra conferida contra o pin legado", () => {
    const primario = "A".repeat(40);
    const cifra = "B".repeat(40);
    for (const pin of [primario, "C".repeat(40)]) {
      const { raiz, caminhos } = prepararRaiz();
      const arquivo = path.join(caminhos.configDir, "publica-teste.asc ");
      escrever(arquivo.trimEnd(), "outro arquivo de chave pública sintético\n");
      escrever(arquivo, "chave pública sintética\n", 0o600);
      fs.appendFileSync(
        caminhos.opsEnv,
        `BACKUP_CRIPTOGRAFIA=gpg\nBACKUP_GPG_DESTINATARIO=${primario}\nBACKUP_GPG_FINGERPRINT=${pin}\nBACKUP_GPG_CHAVE_PUBLICA='${arquivo}'\n`,
      );
      const { deps } = criarDeps({ raiz });
      const executar = deps.executar;
      deps.executar = (cmd, args, opcoes) => {
        if (path.basename(cmd) !== "gpg") return executar(cmd, args, opcoes);
        assert.ok(args.includes("--show-keys"));
        assert.ok(args.includes("--no-autostart"));
        assert.equal(args.at(-1), arquivo);
        const chave = (tipo, capacidades) =>
          [tipo, "u", "", "", "", "", "0", "", "", "", "", capacidades].join(":");
        return ok(
          [
            chave("pub", "sc"),
            `fpr:::::::::${primario}:`,
            chave("sub", "e"),
            `fpr:::::::::${cifra}:`,
          ].join("\n"),
        );
      };
      const resultado = executarCli(argumentosExecutor(["--simular"]), deps);
      if (pin === primario) {
        assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json.erros));
        assert.equal(
          resultado.json.etapas[0].detalhes.configuracao.cifra.destinatario,
          `${cifra}!`,
        );
      } else {
        assert.equal(resultado.codigo, 7);
        assert.match(JSON.stringify(resultado.json.erros), /destinatário de cifra GPG.*pin/);
      }
    }
  });

  it("recusa o modo URL ou a perda de uma cópia externa obrigatória", () => {
    for (const [ops, motivo] of [
      [["BACKUP_MODO=url"], /modo.*compose/],
      [["BACKUP_EXIGIR_REMOTO=true", "BACKUP_REMOTO="], /destino remoto obrigatório/],
      [["BACKUP_EXIGIR_REMOTO=true", "BACKUP_VERIFICAR_REMOTO=false"], /verificação do remoto/],
    ]) {
      const { raiz } = prepararRaiz({ ops });
      const { deps, chamadas } = criarDeps({ raiz });
      const resultado = executarCli(argumentosExecutor(["--simular"]), deps);
      assert.equal(resultado.codigo, 7);
      assert.match(JSON.stringify(resultado.json.erros), motivo);
      assert.equal(chamadas.length, 0);
    }
  });

  it("não reduz a lista de destinatários de um arquivo age", () => {
    const { raiz, caminhos } = prepararRaiz();
    const lista = "age1destinoum\nage1destinodois\n";
    escrever(path.join(caminhos.configDir, "age.txt"), lista);
    fs.appendFileSync(caminhos.opsEnv, `BACKUP_AGE_DESTINATARIOS_SHA256=${hash(lista)}\n`);
    const { deps } = criarDeps({ raiz });
    for (const escolha of [[], ["--destinatarios-age", "age1destinoum"]]) {
      const resultado = executarCli(argumentosExecutor(["--simular", ...escolha]), deps);
      assert.equal(resultado.codigo, 7);
      assert.match(JSON.stringify(resultado.json.erros), /preserva.*destinatário/);
      assert.equal(fs.existsSync(caminhosExecutor(raiz).base), false);
    }
  });

  it("a escolha age não substitui o destinatário legado pinado", () => {
    const { raiz } = prepararRaiz();
    const { deps } = criarDeps({ raiz });
    const errou = executarCli(
      argumentosExecutor(["--simular", "--destinatarios-age", "age1diferente000"]),
      deps,
    );
    assert.equal(errou.codigo, 7);
    assert.match(JSON.stringify(errou.json.erros), /destinatário age.*diverge.*lista legada/);
    const igual = executarCli(
      argumentosExecutor(["--simular", "--destinatarios-age", "age1teste000000000000000000"]),
      deps,
    );
    assert.equal(igual.codigo, 0, JSON.stringify(igual.json?.erros));
  });

  it("preserva BACKUP_DIR/banco quando BACKUP_BANCO_DIR está vazio", () => {
    const { raiz, caminhos } = prepararRaiz();
    const base = path.join(raiz, "outras-copias");
    const dedicado = path.join(raiz, "backup-dedicado");
    for (const [banco, esperado] of [
      ["", path.join(base, "banco")],
      [dedicado, dedicado],
    ]) {
      fs.appendFileSync(caminhos.opsEnv, `BACKUP_DIR=${base}\nBACKUP_BANCO_DIR=${banco}\n`);
      const { deps } = criarDeps({ raiz });
      const resultado = executarCli(argumentosExecutor(["--simular"]), deps);
      assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
      assert.equal(resultado.json.etapas[0].detalhes.configuracao.diretorioBackup, esperado);
    }
    assert.equal(fs.existsSync(base), false);
    assert.equal(fs.existsSync(dedicado), false);
  });

  for (const [chave, sufixo] of [
    ["BACKUP_BANCO_DIR", ""],
    ["BACKUP_DIR", "/banco"],
  ]) {
    it(`preserva espaços de ${chave} ao publicar e reutilizar o par`, () => {
      const { raiz, caminhos } = prepararRaiz();
      const base = path.join(raiz, "copias");
      const esperado = `${base} ${sufixo}`;
      for (const destino of [esperado, `${base}${sufixo}`]) {
        fs.mkdirSync(destino, { recursive: true, mode: 0o700 });
      }
      fs.appendFileSync(caminhos.opsEnv, `BACKUP_BANCO_DIR=\n${chave}='${base} '\n`);
      publicarInicial({ raiz });
      const ativo = estadoAtivo(raiz);
      assert.equal(ativo.config.diretorioBackup, esperado);

      publicarInicial({ raiz });
      assert.equal(estadoAtivo(raiz).versaoId, ativo.versaoId);
    });
  }

  for (const chave of ["BACKUP_BANCO_DIR", "BACKUP_DIR"]) {
    it(`recusa destino de backup ausente de ${chave} no preparo e no reuso`, () => {
      const cron = "# cron anterior sintético\n";
      const { raiz, caminhos } = prepararRaiz({ cron, ops: ["BACKUP_REMOTO="] });
      const direto = chave === "BACKUP_BANCO_DIR";
      const base = caminhos.backupDir;
      const ausente = path.join(base, "ausente");
      const equivalente = direto ? `${base}//./banco` : `${base}//.`;
      assert.equal(
        fs.statSync(direto ? equivalente : `${equivalente}/banco`).ino,
        fs.statSync(caminhos.backupBancoDir).ino,
      );

      let versaoAnterior;
      for (const extras of [[], ["--somente-config"]]) {
        fs.appendFileSync(caminhos.opsEnv, `BACKUP_BANCO_DIR=\n${chave}='${ausente}'\n`);
        const { deps, chamadas } = criarDeps({ raiz });
        const recusado = executarCli(argumentosExecutor(extras), deps);
        assert.equal(recusado.codigo, 7);
        assert.match(JSON.stringify(recusado.json.erros), /diretório de backup/);
        assert.equal(
          chamadas.some(({ comando }) => ["docker", "trava"].includes(comando)),
          false,
        );
        if (versaoAnterior) assert.equal(estadoAtivo(raiz).versaoId, versaoAnterior);
        else assert.equal(fs.existsSync(caminhosExecutor(raiz).atual), false);
        assert.equal(fs.readFileSync(caminhos.cronFrequenciapp, "utf8"), cron);

        fs.appendFileSync(caminhos.opsEnv, `${chave}='${equivalente}'\n`);
        publicarInicial({ raiz, extras });
        const ativo = estadoAtivo(raiz);
        assert.equal(ativo.config.diretorioBackup, caminhos.backupBancoDir);
        if (versaoAnterior) assert.equal(ativo.versaoId, versaoAnterior);
        versaoAnterior = ativo.versaoId;
      }
    });
  }

  it("recusa grafia longa que o realpath nativo encurta mas o literal não abre", () => {
    const cron = "# cron anterior sintético\n";
    const { raiz, caminhos } = prepararRaiz({ cron, ops: ["BACKUP_REMOTO="] });
    const consulta = spawnSync("getconf", ["PATH_MAX", caminhos.backupDir], { encoding: "utf8" });
    assert.equal(consulta.status, 0, consulta.stderr);
    const limite = Number(consulta.stdout.trim());
    assert.ok(Number.isSafeInteger(limite) && limite > Buffer.byteLength(caminhos.backupDir));
    const literal = `${caminhos.backupDir}${"/".repeat(limite)}banco`;
    assert.equal(path.resolve(literal), caminhos.backupBancoDir);
    assert.equal(fs.realpathSync.native(literal), caminhos.backupBancoDir);
    assert.throws(() => fs.lstatSync(literal), { code: "ENAMETOOLONG" });

    fs.appendFileSync(caminhos.opsEnv, `BACKUP_BANCO_DIR='${literal}'\n`);
    const { deps, chamadas } = criarDeps({ raiz });
    const recusado = executarCli(argumentosExecutor(), deps);
    assert.equal(recusado.codigo, 7);
    assert.match(JSON.stringify(recusado.json.erros), /consultar BACKUP_BANCO_DIR/);
    assert.equal(
      chamadas.some(({ comando }) => ["docker", "trava"].includes(comando)),
      false,
    );
    assert.equal(fs.existsSync(caminhosExecutor(raiz).atual), false);
    assert.equal(fs.readFileSync(caminhos.cronFrequenciapp, "utf8"), cron);

    const equivalente = `${caminhos.backupDir}//./banco`;
    fs.appendFileSync(caminhos.opsEnv, `BACKUP_BANCO_DIR='${equivalente}'\n`);
    publicarInicial({ raiz });
    assert.equal(estadoAtivo(raiz).config.diretorioBackup, caminhos.backupBancoDir);
  });

  it("preserva os caminhos efetivos do Compose e do rclone na publicação e no reuso", () => {
    const adicional = "compose.local.yml ";
    const arquivos = ["compose.yml", "compose.local.yml", adicional];
    const { raiz, caminhos } = prepararRaiz({ arquivos });
    const arquivoRclone = path.join(caminhos.configDir, "rclone.conf ");
    const remoto = "destino:copias/banco ";
    escrever(arquivoRclone, "[destino]\ntype = local\n");
    fs.appendFileSync(
      caminhos.opsEnv,
      `COMPOSE_ARQUIVOS='compose.yml:${adicional}'\nBACKUP_RCLONE_CONFIG='${arquivoRclone}'\nBACKUP_REMOTO='${remoto}'\n`,
    );

    for (const extras of [[], ["--somente-config"]]) {
      const { chamadas } = publicarInicial({ raiz, extras });
      const config = estadoAtivo(raiz).config;
      assert.deepEqual(
        [config.arquivosCompose, config.arquivoRclone, config.remoto],
        [["compose.yml", adicional], arquivoRclone, remoto],
      );
      assert.ok(
        chamadas.some(
          ({ comando, argumentos }) =>
            comando === "docker" && argumentos.includes(path.join(caminhos.appDir, adicional)),
        ),
      );
      assert.ok(
        chamadas.some(
          ({ comando, argumentos }) =>
            comando === "rclone" &&
            argumentos[argumentos.indexOf("--config") + 1] === arquivoRclone,
        ),
      );
    }
  });

  for (const reuso of [false, true]) {
    it(`${reuso ? "reutiliza" : "publica"} o par com uma grafia equivalente do arquivo rclone`, () => {
      const cron = "# cron anterior sintético\n";
      const { raiz, caminhos } = prepararRaiz({ cron });
      const arquivo = path.join(caminhos.configDir, "rclone.conf ");
      escrever(arquivo, "[destino]\ntype = local\n");
      fs.appendFileSync(caminhos.opsEnv, `BACKUP_RCLONE_CONFIG='${arquivo}'\n`);
      let versaoAnterior;
      if (reuso) {
        publicarInicial({ raiz });
        versaoAnterior = estadoAtivo(raiz).versaoId;
      }

      const extras = reuso ? ["--somente-config"] : [];
      const equivalente = `${caminhos.configDir}//${reuso ? "./" : ""}rclone.conf `;
      assert.equal(fs.statSync(equivalente).ino, fs.statSync(arquivo).ino);
      fs.appendFileSync(caminhos.opsEnv, `BACKUP_RCLONE_CONFIG='${equivalente}'\n`);
      const { chamadas } = publicarInicial({ raiz, extras });
      const ativo = estadoAtivo(raiz);
      assert.equal(ativo.config.arquivoRclone, arquivo);
      assert.ok(
        chamadas.some(
          ({ comando, argumentos }) =>
            comando === "rclone" && argumentos[argumentos.indexOf("--config") + 1] === arquivo,
        ),
      );
      if (reuso) assert.equal(ativo.versaoId, versaoAnterior);
      assert.equal(fs.readFileSync(caminhos.cronFrequenciapp, "utf8"), cron);
    });
  }

  it("recusa caminhos de rclone com link, pai ou sufixo de diretório", () => {
    const { raiz, caminhos } = prepararRaiz();
    const arquivo = path.join(caminhos.configDir, "rclone.conf");
    const alias = path.join(raiz, "config-alias");
    fs.symlinkSync(caminhos.configDir, alias);
    for (const [caminho, mensagem] of [
      [`${alias}//rclone.conf`, /arquivo do rclone precisa usar caminho canônico/],
      [
        `${caminhos.configDir}/../${path.basename(caminhos.configDir)}/rclone.conf`,
        /diretório pai/,
      ],
      [`${arquivo}/.`, /consultar O arquivo do rclone/],
    ]) {
      fs.appendFileSync(caminhos.opsEnv, `BACKUP_RCLONE_CONFIG='${caminho}'\n`);
      const { deps, chamadas } = criarDeps({ raiz });
      const resultado = executarCli(argumentosExecutor(), deps);
      assert.equal(resultado.codigo, 7, JSON.stringify(resultado.json?.erros));
      assert.match(JSON.stringify(resultado.json.erros), mensagem);
      assert.deepEqual(chamadas, []);
      assert.equal(fs.existsSync(caminhosExecutor(raiz).atual), false);
    }
  });

  it("recusa arquivo explícito do rclone inacessível sem destino remoto", () => {
    const cron = "# cron anterior sintético\n";
    const { raiz, caminhos } = prepararRaiz({
      cron,
      ops: ["BACKUP_REMOTO=", "BACKUP_RCLONE_CONFIG="],
    });
    const arquivo = path.join(caminhos.configDir, "rclone.conf ");
    escrever(arquivo, "[destino]\ntype = local\n");
    const grafia = `${arquivo}/.`;
    assert.throws(() => fs.statSync(grafia), { code: "ENOTDIR" });
    const { deps, chamadas } = criarDeps({ raiz });
    const recusado = executarCli(argumentosExecutor(["--config-rclone", grafia]), deps);
    assert.equal(recusado.codigo, 7);
    assert.match(JSON.stringify(recusado.json.erros), /consultar O arquivo do rclone/);
    assert.deepEqual(chamadas, []);
    assert.equal(fs.existsSync(caminhosExecutor(raiz).atual), false);
    assert.equal(fs.readFileSync(caminhos.cronFrequenciapp, "utf8"), cron);

    const semArquivo = publicarInicial({ raiz });
    assert.equal(estadoAtivo(raiz).config.arquivoRclone, "");
    const equivalente = `${caminhos.configDir}//./rclone.conf `;
    const comArquivo = publicarInicial({
      raiz,
      extras: ["--somente-config", "--config-rclone", equivalente],
    });
    assert.equal(estadoAtivo(raiz).config.arquivoRclone, arquivo);
    assert.equal(
      [...semArquivo.chamadas, ...comArquivo.chamadas].some(({ comando }) => comando === "rclone"),
      false,
    );
    assert.equal(fs.readFileSync(caminhos.cronFrequenciapp, "utf8"), cron);
  });

  it("recusa arquivo herdado do rclone inacessível sem destino remoto", () => {
    const cron = "# cron anterior sintético\n";
    const { raiz, caminhos } = prepararRaiz({ cron, ops: ["BACKUP_REMOTO="] });
    const configuracao = montarConfiguracaoManutencao(opcoesContextoConfiguracao(raiz, caminhos), {
      base: null,
    });
    const grafia = `${configuracao.arquivoRclone}/.`;
    assert.throws(() => fs.statSync(grafia), { code: "ENOTDIR" });
    const anterior = criarParAtivoSintetico(raiz, {
      configuracao: { ...configuracao, arquivoRclone: grafia },
    });
    const { deps, chamadas } = criarDeps({ raiz });
    const recusado = executarCli(argumentosExecutor(["--somente-config"]), deps);
    assert.equal(recusado.codigo, 7);
    assert.match(JSON.stringify(recusado.json.erros), /consultar O arquivo do rclone/);
    assert.deepEqual(chamadas, []);
    const ativo = estadoAtivo(raiz);
    assert.equal(ativo.versaoId, anterior.versaoId);
    assert.equal(ativo.config.arquivoRclone, grafia);
    assert.deepEqual(fs.readdirSync(ativo.caminhos.versoes), [anterior.versaoId]);
    assert.equal(fs.readFileSync(caminhos.cronFrequenciapp, "utf8"), cron);
  });

  it("usa o proxy padrão do legado quando o ambiente não escolhe a sobreposição", () => {
    const arquivos = ["compose.yml", "compose.servidor.yml", "compose.servidor-caddy.yml"];
    const { raiz, caminhos } = prepararRaiz({
      arquivos: [...arquivos, "compose.servidor-nginx.yml"],
      ops: ["PROXY_TIPO=", "BACKUP_REMOTO="],
    });
    const ctx = opcoesContextoConfiguracao(raiz, caminhos, { proxy: "nginx" });
    assert.deepEqual(montarConfiguracaoManutencao(ctx, { base: null }).arquivosCompose, arquivos);
  });

  it("usa a lista Compose explícita sem derivar sobreposição pelo proxy", () => {
    const { raiz, caminhos } = prepararRaiz({
      ops: ["COMPOSE_ARQUIVOS=compose.yml", "PROXY_TIPO='caddy '", "SERVIDOR_SERVICO_PROXY=caddy"],
    });
    const ctx = opcoesContextoConfiguracao(raiz, caminhos);
    assert.deepEqual(montarConfiguracaoManutencao(ctx, { base: null }).arquivosCompose, [
      "compose.yml",
    ]);
  });

  it("recusa cifra legada declarada inválida no reuso sem publicar nova versão", () => {
    const cron = "# cron anterior sintético\n";
    const { raiz, caminhos } = prepararRaiz({ cron });
    publicarInicial({ raiz });
    const ativo = estadoAtivo(raiz);
    fs.appendFileSync(caminhos.opsEnv, "BACKUP_CRIPTOGRAFIA='age '\n");
    const { deps, chamadas } = criarDeps({ raiz });
    const resultado = executarCli(
      argumentosExecutor(["--somente-config", "--ref-atualizacao", "origin/novo"]),
      deps,
    );
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /criptografia/);
    assert.equal(
      chamadas.some(({ comando }) => ["docker", "trava"].includes(comando)),
      false,
    );
    assert.equal(estadoAtivo(raiz).versaoId, ativo.versaoId);
    assert.deepEqual(fs.readdirSync(ativo.caminhos.versoes), [ativo.versaoId]);
    assert.equal(fs.readFileSync(caminhos.cronFrequenciapp, "utf8"), cron);
  });

  it("mantém a seleção literal do Compose e as recusas do produtor legado", () => {
    const arquivos = [
      "compose.yml",
      "compose.servidor.yml",
      "compose.servidor-caddy.yml",
      "compose.observabilidade.yml",
      "compose.fila.yml",
    ];
    for (const chave of ["FILA_HABILITADA", "OBSERVABILIDADE_HABILITADA"]) {
      for (const valor of ["true", "true "]) {
        const { raiz, caminhos } = prepararRaiz({
          arquivos,
          ops: [`${chave}='${valor}'`],
        });
        const ctx = opcoesContextoConfiguracao(raiz, caminhos);
        const mapa = lerAmbienteInstalacao(ctx);
        assert.equal(mapa.get(chave), valor);
        const executor = arquivosComposeEfetivos(ctx, mapa).map((nome) => path.basename(nome));
        const legado = spawnSync(
          "/bin/bash",
          [
            "--noprofile",
            "--norc",
            "-ec",
            '. "$1/scripts/servidor/comum.sh"; carregar_ambiente; listar_compose_em "$2"',
            "sonda",
            RAIZ,
            caminhos.appDir,
          ],
          {
            env: {
              PATH: process.env.PATH,
              HOME: raiz,
              LC_ALL: "C",
              APP_ENV_FILE: caminhos.appEnv,
              OPS_ENV_FILE: caminhos.opsEnv,
            },
            encoding: "utf8",
            timeout: 5000,
          },
        );
        assert.equal(legado.status, 0, legado.stderr);
        const lista = legado.stdout
          .trimEnd()
          .split("\n")
          .map((nome) => path.basename(nome));
        assert.deepEqual(executor, lista);
        const overlay =
          chave === "FILA_HABILITADA" ? "compose.fila.yml" : "compose.observabilidade.yml";
        assert.equal(executor.includes(overlay), valor === "true");
      }
    }

    for (const [chave, valor, motivo] of [
      ["PROXY_TIPO", "'caddy '", /PROXY_TIPO inválido/],
      ["COMPOSE_PROJECT_NAME", "'frequenciapp '", /projeto Compose/],
      ["COMPOSE_PROJECT_NAME", "''", /projeto Compose/],
      ["SERVIDOR_SERVICO_DB", "''", /serviço do banco/],
      ["BACKUP_MODO", "'compose '", /modo compose/],
      ["BACKUP_CRIPTOGRAFIA", "'age '", /criptografia/],
    ]) {
      const { raiz } = prepararRaiz({ ops: [`${chave}=${valor}`] });
      const { deps, chamadas } = criarDeps({ raiz });
      const resultado = executarCli(argumentosExecutor(["--simular"]), deps);
      assert.equal(resultado.codigo, 7, `${chave}: ${JSON.stringify(resultado.json?.erros)}`);
      assert.match(JSON.stringify(resultado.json.erros), motivo);
      assert.equal(
        chamadas.some(({ comando }) => ["docker", "trava"].includes(comando)),
        false,
      );
      assert.equal(fs.existsSync(caminhosExecutor(raiz).atual), false);
    }

    {
      const { raiz, caminhos } = prepararRaiz();
      const age = path.join(caminhos.configDir, "age.txt");
      fs.appendFileSync(
        caminhos.opsEnv,
        `BACKUP_AGE_DESTINATARIOS_SHA256='${hash(fs.readFileSync(age))} '\n`,
      );
      const { deps, chamadas } = criarDeps({ raiz });
      const resultado = executarCli(argumentosExecutor(["--simular"]), deps);
      assert.equal(resultado.codigo, 7, JSON.stringify(resultado.json?.erros));
      assert.match(JSON.stringify(resultado.json.erros), /pin SHA-256/);
      assert.equal(
        chamadas.some(({ comando }) => ["docker", "trava"].includes(comando)),
        false,
      );
    }
  });

  it("recusa lista Compose com um diretório intermediário ausente", () => {
    const { raiz, caminhos } = prepararRaiz({
      ops: ["COMPOSE_ARQUIVOS=ausente/../compose.yml"],
    });
    assert.equal(fs.existsSync(path.join(caminhos.appDir, "compose.yml")), true);
    const { deps, chamadas } = criarDeps({ raiz });
    const resultado = executarCli(argumentosExecutor(), deps);
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /arquivo Compose não foi encontrado/);
    assert.equal(
      chamadas.some(({ comando }) => comando === "docker"),
      false,
    );
    assert.equal(fs.existsSync(caminhosExecutor(raiz).atual), false);
  });

  it("recusa remoto legado sem arquivo rclone em vez de usar o arquivo padrão", () => {
    const { raiz, caminhos } = prepararRaiz({
      ops: ["BACKUP_RCLONE_CONFIG=", "BACKUP_EXIGIR_REMOTO=true"],
    });
    assert.equal(fs.existsSync(path.join(caminhos.configDir, "rclone.conf")), true);
    const { deps, chamadas } = criarDeps({ raiz });
    const resultado = executarCli(argumentosExecutor(), deps);
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /destino remoto obrigatório/);
    assert.deepEqual(chamadas, []);

    const arquivo = path.join(caminhos.configDir, "rclone.conf ");
    escrever(arquivo, "[destino]\ntype = local\n");
    const explicito = executarCli(
      argumentosExecutor(["--simular", "--config-rclone", arquivo]),
      deps,
    );
    assert.equal(explicito.codigo, 0, JSON.stringify(explicito.json?.erros));
    assert.equal(explicito.json.etapas[0].detalhes.configuracao.arquivoRclone, arquivo);
  });

  it("reutiliza o mesmo diretório de backup com barras repetidas no legado", () => {
    const { raiz, caminhos } = prepararRaiz();
    publicarInicial({ raiz });
    const anterior = estadoAtivo(raiz);
    fs.appendFileSync(caminhos.opsEnv, `BACKUP_BANCO_DIR=${caminhos.backupDir}//banco\n`);
    publicarInicial({ raiz, extras: ["--somente-config"] });
    assert.equal(estadoAtivo(raiz).versaoId, anterior.versaoId);
    assert.equal(estadoAtivo(raiz).config.diretorioBackup, caminhos.backupBancoDir);
  });

  it("recusa o diretório de backup simbólico antes de Docker", () => {
    const { raiz, caminhos } = prepararRaiz();
    const outro = path.join(caminhos.backupDir, "outro-banco");
    fs.renameSync(caminhos.backupBancoDir, outro);
    fs.symlinkSync(outro, caminhos.backupBancoDir);
    const { deps, chamadas } = criarDeps({ raiz });
    const resultado = executarCli(argumentosExecutor(), deps);
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /diretório de backup.*diretório regular/);
    assert.equal(
      chamadas.some(({ comando }) => comando === "docker"),
      false,
    );
    assert.equal(fs.existsSync(caminhosExecutor(raiz).atual), false);
  });

  it("recusa BACKUP_DIR vazio definido no ambiente quando o destino é derivado", () => {
    const { raiz, caminhos } = prepararRaiz();
    fs.appendFileSync(caminhos.opsEnv, "BACKUP_BANCO_DIR=\nBACKUP_DIR=''\n");
    const chamadas = [];
    const { deps } = criarDeps({ raiz, chamadas });
    const resultado = executarCli(argumentosExecutor(), deps);
    assert.equal(resultado.codigo, 7);
    assert.match(
      JSON.stringify(resultado.json.erros),
      /BACKUP_DIR precisa ser um caminho absoluto/,
    );
    assert.equal(
      chamadas.some(({ comando }) => comando === "docker"),
      false,
    );
    assert.equal(fs.existsSync(caminhosExecutor(raiz).atual), false);
  });

  it("recusa BACKUP_BANCO_DIR com componente .. antes do build", () => {
    const { raiz, caminhos } = prepararRaiz();
    fs.mkdirSync(path.join(raiz, "copias"), { mode: 0o700 });
    fs.appendFileSync(caminhos.opsEnv, `BACKUP_BANCO_DIR=${raiz}/dados/../copias\n`);
    const chamadas = [];
    const { deps } = criarDeps({ raiz, chamadas });
    const resultado = executarCli(argumentosExecutor(), deps);
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /BACKUP_BANCO_DIR.*componente/);
    assert.equal(
      chamadas.some(({ comando }) => comando === "docker"),
      false,
    );
    assert.equal(fs.existsSync(caminhosExecutor(raiz).atual), false);
  });

  it("recusa seletores de Compose e de identidade apontando para outros caminhos", () => {
    for (const [chave, campo] of [
      ["COMPOSE_DIR", "appDir"],
      ["SERVIDOR_IDENTIDADE_ARQUIVO", "identidade"],
    ]) {
      const { raiz, caminhos } = prepararRaiz();
      const divergente = `${caminhos[campo]} `;
      if (campo === "appDir") fs.mkdirSync(divergente, { mode: 0o700 });
      else escrever(divergente, "{}\n");
      fs.appendFileSync(caminhos.opsEnv, `${chave}='${divergente}'\n`);
      const { deps, chamadas } = criarDeps({ raiz });
      const resultado = executarCli(argumentosExecutor(), deps);
      assert.equal(resultado.codigo, 7);
      assert.match(JSON.stringify(resultado.json.erros), new RegExp(`${chave} divergente`));
      assert.deepEqual(chamadas, []);
    }
  });

  it("recusa divergência de APP_DIR e SERVIDOR_CONFIG_DIR antes de Docker", () => {
    for (const [chave, valor] of [
      ["APP_DIR", "outro-app"],
      ["SERVIDOR_CONFIG_DIR", "outro-config"],
    ]) {
      const { raiz, caminhos } = prepararRaiz();
      const divergente = path.join(raiz, valor);
      fs.appendFileSync(caminhos.opsEnv, `${chave}=${divergente}\n`);
      const chamadas = [];
      const deps = criarDeps({ raiz, chamadas }).deps;
      const resultado = executarCli(argumentosExecutor(), deps);
      assert.equal(resultado.codigo, 7);
      assert.match(JSON.stringify(resultado.json.erros), new RegExp(`${chave} divergente`));
      assert.equal(
        chamadas.some(({ comando }) => comando === "docker"),
        false,
      );
    }
  });

  it("recusa par existente com diretorioBackup divergente do destino legado antes de Docker", () => {
    const { raiz, caminhos } = prepararRaiz({ cron: "# cron anterior\n" });
    publicarInicial({ raiz });
    const ativo = estadoAtivo(raiz);
    const outro = `${caminhos.backupBancoDir} `;
    fs.mkdirSync(outro, { mode: 0o700 });
    fs.appendFileSync(caminhos.opsEnv, `BACKUP_BANCO_DIR='${outro}'\n`);
    const chamadas = [];
    const deps = criarDeps({ raiz, chamadas }).deps;
    const resultado = executarCli(argumentosExecutor(), deps);
    assert.equal(resultado.codigo, 7);
    assert.match(
      JSON.stringify(resultado.json.erros),
      /diretório de backup do par diverge do destino legado efetivo/,
    );
    assert.equal(
      chamadas.some(({ comando }) => comando === "docker"),
      false,
    );
    assert.equal(estadoAtivo(raiz).versaoId, ativo.versaoId);
    assert.deepEqual(fs.readdirSync(ativo.caminhos.versoes), [ativo.versaoId]);
    assert.equal(fs.readFileSync(caminhos.cronFrequenciapp, "utf8"), "# cron anterior\n");
  });

  it("recusa seletor GPG sem fingerprint completo", () => {
    const { raiz, caminhos } = prepararRaiz({
      ops: ["BACKUP_CRIPTOGRAFIA=gpg", "BACKUP_GPG_DESTINATARIO=operador@example.invalid"],
    });
    assert.throws(
      () =>
        montarConfiguracaoManutencao(opcoesContextoConfiguracao(raiz, caminhos), { base: null }),
      /fingerprint completo/,
    );
  });

  it("mapeia o ambiente legado, composição efetiva, cifra age e atualização", () => {
    const { raiz, caminhos } = prepararRaiz({
      arquivos: [
        "compose.yml",
        "compose.servidor.yml",
        "compose.servidor-nginx.yml",
        "compose.observabilidade.yml",
        "compose.fila.yml",
      ],
      ops: [
        "PROXY_TIPO=nginx",
        "OBSERVABILIDADE_HABILITADA=true",
        "FILA_HABILITADA=true",
        "COMPOSE_PROJECT_NAME=escola",
        "SERVIDOR_SERVICO_DB=postgres",
        "ATUALIZAR_HABILITADO=true",
        "ATUALIZAR_MODO=main",
        "ATUALIZAR_REF=origin/producao",
        "ATUALIZAR_PERMITIR_MIGRACOES=true",
        "APP_IMAGEM_REPOSITORIO=ghcr.io/escola/app:v9.9.9",
      ],
    });
    fs.writeFileSync(
      caminhos.opsEnv,
      fs
        .readFileSync(caminhos.opsEnv, "utf8")
        .replace(
          "ATUALIZAR_APROVAR_MIGRACOES_AUTOMATICAMENTE=false",
          "ATUALIZAR_APROVAR_MIGRACOES_AUTOMATICAMENTE=true",
        ),
      { mode: 0o600 },
    );
    escrever(
      caminhos.appEnv,
      "POSTGRES_DB=escola_db\nPOSTGRES_USER=coord\nPOSTGRES_PASSWORD=sintetica\n",
      0o600,
    );
    const ctx = opcoesContextoConfiguracao(raiz, caminhos, { tag: "" });
    ctx.estado = { canal: "main", tag: "v1.2.3" };
    const config = montarConfiguracaoManutencao(ctx, { ambiente: undefined, base: null });
    assert.deepEqual(Object.keys(config).sort(), [
      "arquivoEnvCompose",
      "arquivoEnvOperacao",
      "arquivoRclone",
      "arquivosCompose",
      "atualizacao",
      "caminhoTrava",
      "cifra",
      "diretorioBackup",
      "diretorioCompose",
      "diretorioEstado",
      "esquema",
      "nomeBanco",
      "projeto",
      "remoto",
      "servicoBanco",
      "usuarioBanco",
      "usuarioRestauracao",
    ]);
    assert.equal(config.diretorioCompose, caminhos.appDir);
    assert.deepEqual(config.arquivosCompose, [
      "compose.yml",
      "compose.servidor.yml",
      "compose.servidor-nginx.yml",
      "compose.observabilidade.yml",
      "compose.fila.yml",
    ]);
    assert.equal(config.projeto, "escola");
    assert.equal(config.servicoBanco, "postgres");
    assert.equal(config.nomeBanco, "escola_db");
    assert.equal(config.usuarioBanco, "coord");
    assert.equal(config.usuarioRestauracao, "coord_restauracao");
    assert.equal(config.diretorioEstado, path.join(raiz, "var/lib/frequenciapp-manutencao"));
    assert.equal(config.caminhoTrava, path.join(config.diretorioEstado, "manutencao.lock"));
    assert.equal(config.remoto, "destino:copias/banco");
    assert.equal(config.arquivoRclone, path.join(caminhos.configDir, "rclone.conf"));
    assert.deepEqual(config.cifra, {
      tipo: "age",
      destinatario: "age1teste000000000000000000",
    });
    assert.deepEqual(config.atualizacao, {
      habilitada: true,
      canal: "main",
      release: "v1.2.3",
      referenciaMain: "origin/producao",
      permitirMigracoes: true,
      automacao: "manual",
      imagem: "ghcr.io/escola/app",
    });
  });

  it("preserva a revogação canônica ao migrar a política legada pela primeira vez", () => {
    const permitir = "ATUALIZAR_PERMITIR_MIGRACOES";
    const aprovar = "ATUALIZAR_APROVAR_MIGRACOES_AUTOMATICAMENTE";
    const alias = "ATUALIZAR_APROVAR_MIGRACOES_AUTOMATICAS";
    for (const [manual, canonica, legada, esperado] of [
      [true, false, true, false],
      [false, true, true, false],
      [undefined, undefined, true, false],
      [true, undefined, true, true],
      [true, undefined, undefined, false],
      [true, true, false, true],
    ]) {
      const { raiz, caminhos } = prepararRaiz();
      const texto = fs.readFileSync(caminhos.opsEnv, "utf8");
      const linhas = texto
        .split("\n")
        .filter((linha) => ![permitir, aprovar].some((chave) => linha.startsWith(`${chave}=`)));
      for (const [chave, valor] of [
        [permitir, manual],
        [aprovar, canonica],
        [alias, legada],
      ]) {
        if (valor !== undefined) linhas.push(`${chave}=${valor}`);
      }
      escrever(caminhos.opsEnv, `${linhas.join("\n")}\n`);
      const config = montarConfiguracaoManutencao(opcoesContextoConfiguracao(raiz, caminhos), {
        base: null,
      });
      assert.equal(
        config.atualizacao.permitirMigracoes,
        esperado,
        `Legado: ${manual}, ${canonica}, ${legada}`,
      );
    }
  });

  it("mapeia gpg, destinatários e remove tag da imagem", () => {
    const primario = "ABCDEF0123456789ABCDEF0123456789ABCDEF01";
    const { raiz, caminhos } = prepararRaiz({
      ops: [
        "BACKUP_CRIPTOGRAFIA=gpg",
        `BACKUP_GPG_DESTINATARIO=${primario.toLowerCase()}`,
        `BACKUP_GPG_FINGERPRINT=${primario}`,
        "BACKUP_REMOTO=",
        "ATUALIZAR_MODO=auto",
      ],
    });
    escrever(
      path.join(caminhos.configDir, "backup-publica.asc"),
      "-----BEGIN PGP PUBLIC KEY BLOCK-----\n",
      0o600,
    );
    const ctx = opcoesContextoConfiguracao(raiz, caminhos);
    ctx.executar = (cmd) => {
      assert.equal(cmd, "gpg");
      return ok(`pub:u:::::0:::::e:\nfpr:::::::::${primario}:\n`);
    };
    assert.throws(
      () => montarConfiguracaoManutencao(ctx, { base: null }),
      /BACKUP_GPG_CHAVE_PUBLICA/,
    );
    fs.appendFileSync(
      caminhos.opsEnv,
      `BACKUP_GPG_CHAVE_PUBLICA=${path.join(caminhos.configDir, "backup-publica.asc")}\n`,
    );
    const config = montarConfiguracaoManutencao(ctx, { base: null });
    assert.deepEqual(config.cifra, {
      tipo: "gpg",
      destinatario: `${primario}!`,
      arquivoChavePublica: path.join(caminhos.configDir, "backup-publica.asc"),
    });
    assert.equal(config.remoto, "");
    assert.equal(config.arquivoRclone, path.join(caminhos.configDir, "rclone.conf"));
    assert.equal(config.atualizacao.canal, "release");
    assert.equal(config.atualizacao.imagem, "ghcr.io/escola/frequenciapp");
  });

  it("não deixa JSON implícito escolher main e vincula autorização de migrações ao ops.env", () => {
    const { raiz, caminhos } = prepararRaiz();
    const ctx = opcoesContextoConfiguracao(raiz, caminhos);
    ctx.configuracao = { canal: "main" };
    ctx.estado = { canal: "", tag: "" };
    const config = montarConfiguracaoManutencao(ctx, { base: null });
    assert.equal(config.atualizacao.canal, "release");

    ctx.configuracao = { canalAtualizacao: "main" };
    ctx.definidos = new Set(["canalAtualizacao"]);
    const explicito = montarConfiguracaoManutencao(ctx, { base: null });
    assert.equal(explicito.atualizacao.canal, "main");

    const appAnterior = fs.readFileSync(caminhos.appEnv, "utf8");
    fs.writeFileSync(
      caminhos.appEnv,
      `${appAnterior}ATUALIZAR_APROVAR_MIGRACOES_AUTOMATICAMENTE=true\n`,
      { mode: 0o600 },
    );
    assert.throws(
      () =>
        montarConfiguracaoManutencao(opcoesContextoConfiguracao(raiz, caminhos), { base: null }),
      /migrações automáticas.*ambiente|somente no ops\.env/,
    );
  });

  it("não deixa JSON implícito escolher tag ou imagem na primeira geração", () => {
    const { raiz, caminhos } = prepararRaiz();
    const implicito = { tag: "v9.9.9", imagem: "exemplo/implicito" };
    const ctx = opcoesContextoConfiguracao(raiz, caminhos, implicito);
    ctx.estado = { canal: "release", tag: "" };
    const config = montarConfiguracaoManutencao(ctx, { base: null });
    assert.equal(config.atualizacao.release, "ultima");
    assert.equal(config.atualizacao.imagem, "ghcr.io/escola/frequenciapp");

    ctx.definidos = new Set(["tag", "imagem"]);
    const explicito = montarConfiguracaoManutencao(ctx, { base: null });
    assert.equal(explicito.atualizacao.release, "v9.9.9");
    assert.equal(explicito.atualizacao.imagem, "exemplo/implicito");

    const preservado = montarConfiguracaoManutencao(
      opcoesContextoConfiguracao(raiz, caminhos, implicito),
      {
        base: {
          atualizacao: {
            habilitada: false,
            canal: "release",
            release: "v1.0.0",
            referenciaMain: "origin/main",
            permitirMigracoes: false,
            imagem: "ghcr.io/escola/antiga",
          },
        },
      },
    );
    assert.equal(preservado.atualizacao.release, "v1.0.0");
    assert.equal(preservado.atualizacao.imagem, "ghcr.io/escola/antiga");
  });

  it("mapeia auto pelo canal registrado e recusa destinatários sem age1", () => {
    const { raiz, caminhos } = prepararRaiz();
    const ctx = opcoesContextoConfiguracao(raiz, caminhos);
    ctx.estado = { canal: "main", tag: "" };
    const config = montarConfiguracaoManutencao(ctx, { base: null });
    assert.equal(config.atualizacao.canal, "main");
    const invalida = "chave-invalida\n";
    fs.writeFileSync(path.join(caminhos.configDir, "age.txt"), invalida);
    fs.appendFileSync(caminhos.opsEnv, `BACKUP_AGE_DESTINATARIOS_SHA256=${hash(invalida)}\n`);
    assert.throws(() => montarConfiguracaoManutencao(ctx, { base: null }), /age1/);
  });

  it("recusa lista Compose explícita sem overlay obrigatório", () => {
    const { raiz, caminhos } = prepararRaiz({
      arquivos: [
        "compose.yml",
        "compose.servidor.yml",
        "compose.servidor-caddy.yml",
        "compose.observabilidade.yml",
      ],
      ops: [
        "COMPOSE_ARQUIVOS=compose.yml:compose.servidor.yml:compose.servidor-caddy.yml",
        "OBSERVABILIDADE_HABILITADA=true",
      ],
    });
    const ctx = opcoesContextoConfiguracao(raiz, caminhos);
    assert.throws(
      () => montarConfiguracaoManutencao(ctx, { base: null }),
      /compose\.observabilidade\.yml/,
    );
  });

  it("recusa redirecionamento dos env-files em qualquer arquivo da instalação", () => {
    for (const [arquivo, chave] of [
      ["appEnv", "OPS_ENV_FILE"],
      ["appEnv", "APP_ENV_FILE"],
      ["opsEnv", "OPS_ENV_FILE"],
      ["opsEnv", "APP_ENV_FILE"],
    ]) {
      const { raiz, caminhos } = prepararRaiz();
      fs.appendFileSync(caminhos[arquivo], `${chave}=/outro/arquivo.env\n`);
      assert.throws(
        () =>
          montarConfiguracaoManutencao(opcoesContextoConfiguracao(raiz, caminhos), { base: null }),
        new RegExp(`redireciona ${chave}`),
      );
    }
  });

  it("compara o valor literal do env-file sem trim e aceita aspas no caminho esperado", () => {
    {
      const { raiz, caminhos } = prepararRaiz();
      fs.appendFileSync(caminhos.appEnv, `OPS_ENV_FILE="${caminhos.opsEnv} "\n`);
      assert.throws(
        () =>
          montarConfiguracaoManutencao(opcoesContextoConfiguracao(raiz, caminhos), { base: null }),
        /redireciona OPS_ENV_FILE/,
      );
    }
    {
      const { raiz, caminhos } = prepararRaiz();
      fs.appendFileSync(caminhos.appEnv, `OPS_ENV_FILE='${caminhos.opsEnv}'\n`);
      assert.doesNotThrow(() =>
        montarConfiguracaoManutencao(opcoesContextoConfiguracao(raiz, caminhos), { base: null }),
      );
    }
  });

  it("recusa sintaxe e modo de env-file fora da regra do produtor legado", () => {
    for (const [ajuste, motivo] of [
      [(caminhos) => fs.appendFileSync(caminhos.opsEnv, "linha inválida\n"), /sintaxe inválida/],
      [(caminhos) => fs.chmodSync(caminhos.appEnv, 0o710), /execução ou escrita de grupo/],
      [(caminhos) => fs.chmodSync(caminhos.opsEnv, 0o720), /execução ou escrita de grupo/],
    ]) {
      const { raiz, caminhos } = prepararRaiz();
      ajuste(caminhos);
      assert.throws(
        () =>
          montarConfiguracaoManutencao(opcoesContextoConfiguracao(raiz, caminhos), { base: null }),
        motivo,
      );
    }
  });
});

describe("build e publicação do executor", () => {
  it("compila na imagem pinada, valida o par e publica sem tocar o cron", () => {
    const cronAnterior = "# cron anterior sintético\n";
    const { raiz, caminhos } = prepararRaiz({ cron: cronAnterior });
    const cenario = cenarios({ imagemPresente: false });
    const chamadas = [];
    const validacoes = [];
    const revisoes = new Map();
    const deps = criarDeps({ raiz, cenario, chamadas, validacoes, revisoes }).deps;
    const resultado = executarCli(
      argumentosExecutor([
        "--habilitar-atualizacoes",
        "--canal-atualizacao",
        "main",
        "--permitir-instavel",
      ]),
      deps,
    );
    assert.equal(resultado.codigo, 0, resultado.stderr || JSON.stringify(resultado.json?.erros));
    assert.equal(resultado.json.comando, "executor");
    assert.equal(resultado.json.ok, true);
    assert.equal(resultado.json.etapas[0].detalhes.revisao, COMMIT);
    assert.equal(resultado.json.etapas[0].detalhes.cronIntacto, true);
    assert.equal(resultado.json.etapas[0].detalhes.simulado, false);

    const pull = chamadas.find(
      ({ comando, argumentos }) => comando === "docker" && argumentos[0] === "pull",
    );
    assert.ok(pull);
    assert.deepEqual(pull.argumentos, ["pull", IMAGEM_GO_PINADA]);
    const build = chamadas.find(
      ({ comando, argumentos }) => comando === "docker" && argumentos[0] === "run",
    );
    assert.ok(build);
    const args = build.argumentos;
    assert.equal(args[args.indexOf("--network") + 1], "none");
    assert.equal(args[args.indexOf("--cap-drop") + 1], "ALL");
    assert.equal(args[args.indexOf("--security-opt") + 1], "no-new-privileges");
    assert.ok(args.includes("--read-only"));
    assert.ok(args.includes("--pull"));
    assert.equal(args[args.indexOf("--pull") + 1], "never");
    assert.equal(args.at(-1), "./cmd/frequenciapp-manutencao");
    assert.ok(args.includes("-trimpath"));
    assert.ok(args.includes("-buildvcs=false"));
    assert.equal(args[args.indexOf("-ldflags") + 1], `-X main.revisao=${COMMIT}`);
    assert.equal(args[args.indexOf("-e", 0) + 1], "CGO_ENABLED=0");
    for (const env of [
      "CGO_ENABLED=0",
      "GOOS=linux",
      "GOARCH=amd64",
      "GOENV=off",
      "GOPROXY=off",
      "GOSUMDB=off",
      "GOTOOLCHAIN=local",
      "GOWORK=off",
    ]) {
      assert.ok(args.includes(env), `ambiente ausente: ${env}`);
    }
    const modulo = path.join(caminhos.appDir, "manutencao");
    const fonte = args.find((valor) => String(valor).endsWith(":/src:ro"));
    assert.ok(fonte);
    assert.notEqual(fonte, `${modulo}:/src:ro`);
    const saida = args.find((valor) => String(valor).endsWith(":/saida:rw"));
    assert.ok(saida);
    assert.equal(
      args.some((valor) => String(valor).includes("docker.sock")),
      false,
    );
    assert.equal(build.opcoes.env.DOCKER_HOST, "unix:///var/run/docker.sock");
    assert.equal(build.opcoes.env.DOCKER_CONTEXT, "default");
    assert.ok(validacoes.length >= 2);
    assert.equal(fs.readFileSync(path.join(raiz, "etc/cron.d/frequenciapp"), "utf8"), cronAnterior);

    const ativo = estadoAtivo(raiz);
    assert.equal(ativo.versaoId, resultado.json.etapas[0].detalhes.versaoId);
    assert.equal(ativo.manifesto.revisao, COMMIT);
    assert.equal(ativo.config.diretorioCompose, caminhos.appDir);
    assert.equal(ativo.config.atualizacao.habilitada, true);
    assert.equal(ativo.config.atualizacao.canal, "main");
    assert.equal(fs.statSync(path.join(ativo.diretorio, "manutencao.json")).mode & 0o777, 0o600);
    assert.equal(
      fs.statSync(path.join(ativo.diretorio, "frequenciapp-manutencao")).mode & 0o111,
      0o111,
    );
    assert.equal(fs.readlinkSync(ativo.caminhos.atual), path.join("versoes", ativo.versaoId));
    assert.equal(
      lerParAtivo({ raiz }).configCaminho,
      path.join(ativo.diretorio, "manutencao.json"),
    );
  });

  it("recusa revisão declarada sem objetos Git antes de chamar Docker", () => {
    const { raiz, caminhos } = prepararRaiz();
    fs.rmSync(path.join(caminhos.appDir, ".git"), { recursive: true, force: true });
    const { deps, chamadas } = criarDeps({ raiz });
    const resultado = executarCli(argumentosExecutor(), deps);
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /origem Git verificável/);
    assert.equal(
      chamadas.some(({ comando }) => comando === "docker"),
      false,
    );
    assert.equal(fs.existsSync(caminhosExecutor(raiz).base), false);
  });

  it("recusa membros omitidos ou alterados por atributos locais do repositório", () => {
    for (const modo of ["omitir", "alterar"]) {
      const { raiz, caminhos } = prepararRaiz();
      let revisao = COMMIT;
      fs.mkdirSync(path.join(caminhos.appDir, ".git/info"), { recursive: true });
      if (modo === "omitir") {
        fs.writeFileSync(
          path.join(caminhos.appDir, ".git/info/attributes"),
          "manutencao/cmd/dados.bin export-ignore\n",
        );
      } else {
        const arquivo = path.join(caminhos.appDir, "manutencao/cmd/format.txt");
        escrever(arquivo, "$Format:%H$\n", 0o644);
        gitDaFixture(caminhos.appDir, "add", "manutencao/cmd/format.txt");
        gitDaFixture(
          caminhos.appDir,
          "-c",
          "user.name=Ensaio",
          "-c",
          "user.email=ensaio@example.invalid",
          "-c",
          "commit.gpgsign=false",
          "commit",
          "-qm",
          "test: acrescenta membro com marcador de atributo",
        );
        revisao = gitDaFixture(caminhos.appDir, "rev-parse", "HEAD");
        fs.writeFileSync(
          path.join(caminhos.appDir, ".git/info/attributes"),
          "manutencao/cmd/format.txt export-subst\n",
        );
      }
      const { deps } = criarDeps({ raiz });
      const resultado = executarCli(
        ["executor", "--json", "--modo-teste", "--sim", "--ref", revisao],
        deps,
      );
      assert.equal(resultado.codigo, 7);
      assert.match(JSON.stringify(resultado.json.erros), /fonte do executor diverge da árvore/);
      assert.equal(fs.existsSync(caminhosExecutor(raiz).atual), false);
      assert.equal(fs.existsSync(caminhosExecutor(raiz).versoes), false);
    }
  });

  it("compila os bytes da revisão sem incluir arquivo ignorado nem alterar o índice", () => {
    const { raiz, caminhos } = prepararRaiz();
    const arquivo = path.join(caminhos.appDir, "manutencao/go.mod");
    const instalada = gitDaFixture(caminhos.appDir, "rev-parse", "HEAD");
    assert.equal(instalada, COMMIT);
    fs.mkdirSync(path.join(caminhos.appDir, ".git/info"), { recursive: true });
    fs.writeFileSync(path.join(caminhos.appDir, ".git/info/exclude"), "manutencao/ignorado.bin\n");
    const ignorado = path.join(caminhos.appDir, "manutencao/ignorado.bin");
    fs.writeFileSync(ignorado, "ignorado\n");
    const indice = path.join(caminhos.appDir, ".git/index");
    const hashIndice = hash(fs.readFileSync(indice));
    const antes = fs.statSync(indice, { bigint: true });
    const { deps } = criarDeps({ raiz, cenario: cenarios({ versaoRevisao: COMMIT }) });
    const executar = deps.executar;
    let modulo;
    let membro;
    let montagemVista;
    let ignoradoNaFonte;
    deps.executar = (comando, argumentos, opcoes) => {
      if (comando === "docker" && argumentos[0] === "run") {
        const montagem = argumentos.find((valor) => valor.endsWith(":/src:ro"));
        montagemVista = montagem.slice(0, -":/src:ro".length);
        modulo = fs.readFileSync(path.join(montagemVista, "go.mod"), "utf8");
        membro = fs.readFileSync(path.join(montagemVista, MEMBRO));
        ignoradoNaFonte = fs.existsSync(path.join(montagemVista, "ignorado.bin"));
      }
      return executar(comando, argumentos, opcoes);
    };
    const args = ["executor", "--modo-teste", "--json", "--ref", COMMIT.slice(0, 12)];
    const previa = executarCli([...args, "--simular"], deps);
    assert.equal(previa.codigo, 0, JSON.stringify(previa.json?.erros));
    assert.equal(previa.json.etapas[0].detalhes.revisao, COMMIT);
    const depois = fs.statSync(indice, { bigint: true });
    assert.deepEqual([depois.ino, depois.mtimeNs], [antes.ino, antes.mtimeNs]);
    assert.equal(hash(fs.readFileSync(indice)), hashIndice);
    assert.equal(modulo, undefined);
    const publicacao = executarCli([...args, "--sim"], deps);
    assert.equal(publicacao.codigo, 0, JSON.stringify(publicacao.json?.erros));
    assert.equal(estadoAtivo(raiz).manifesto.revisao, COMMIT);
    assert.notEqual(montagemVista, path.join(caminhos.appDir, "manutencao"));
    assert.equal(modulo, MODULO_GO);
    assert.deepEqual(membro, BYTES_MEMBRO);
    assert.equal(ignoradoNaFonte, false);
    assert.equal(gitDaFixture(caminhos.appDir, "rev-parse", "HEAD"), instalada);
    assert.equal(fs.readFileSync(arquivo, "utf8"), MODULO_GO);
  });

  it("falha no pull sem fallback e sem publicar par", () => {
    const { raiz } = prepararRaiz();
    const cenario = cenarios({ imagemPresente: false, pullFalha: true });
    const chamadas = [];
    const deps = criarDeps({ raiz, cenario, chamadas }).deps;
    const resultado = executarCli(argumentosExecutor(), deps);
    assert.equal(resultado.codigo, 6);
    assert.equal(resultado.json.codigo, "E_REDE");
    assert.equal(
      chamadas.some(({ comando, argumentos }) => comando === "docker" && argumentos[0] === "run"),
      false,
    );
    assert.equal(fs.existsSync(caminhosExecutor(raiz).atual), false);
    assert.deepEqual(
      fs.existsSync(caminhosExecutor(raiz).versoes)
        ? fs.readdirSync(caminhosExecutor(raiz).versoes)
        : [],
      [],
    );
  });

  it("recusa divergência de revisão, ELF incorreto e árvore suja sem ativar", () => {
    for (const [ajuste, motivo] of [
      [{ versaoRevisao: OUTRO_COMMIT }, /revisão do binário candidato/],
      [{ maquinaElf: 183 }, /arquitetura do binário/],
    ]) {
      const { raiz } = prepararRaiz();
      const chamadas = [];
      const deps = criarDeps({ raiz, cenario: cenarios(ajuste), chamadas }).deps;
      const resultado = executarCli(argumentosExecutor(), deps);
      assert.equal(resultado.codigo, 7);
      assert.match(JSON.stringify(resultado.json.erros), motivo);
      assert.equal(fs.existsSync(caminhosExecutor(raiz).atual), false);
      assert.deepEqual(
        fs.existsSync(caminhosExecutor(raiz).versoes)
          ? fs.readdirSync(caminhosExecutor(raiz).versoes)
          : [],
        [],
      );
    }
    const { raiz, caminhos } = prepararRaiz();
    fs.mkdirSync(path.join(caminhos.appDir, ".git"), { recursive: true });
    const chamadas = [];
    const deps = criarDeps({ raiz, cenario: cenarios({ gitSujo: true }), chamadas }).deps;
    const resultado = executarCli(argumentosExecutor(), deps);
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /alterações locais/);
    assert.equal(
      chamadas.some(({ comando }) => comando === "docker"),
      false,
    );
  });

  it("simula sem compilar nem publicar e aceita alias manutencao", () => {
    const { raiz } = prepararRaiz();
    const chamadas = [];
    const deps = criarDeps({ raiz, chamadas }).deps;
    const resultado = executarCli(
      ["manutencao", "--json", "--modo-teste", "--simular", "--ref", COMMIT],
      deps,
    );
    assert.equal(resultado.codigo, 0, resultado.stderr || JSON.stringify(resultado.json?.erros));
    assert.equal(resultado.json.comando, "executor");
    assert.equal(resultado.json.dry_run, true);
    assert.equal(resultado.json.etapas[0].detalhes.simulado, true);
    assert.equal(
      resultado.json.etapas[0].detalhes.configuracao.diretorioCompose,
      path.join(raiz, "opt/frequenciapp"),
    );
    assert.equal(
      chamadas.some(({ comando }) => ["docker", "trava"].includes(comando)),
      false,
    );
    assert.equal(fs.existsSync(caminhosExecutor(raiz).base), false);
  });

  it("recusa somente configuração sem par ativo e não cria diretórios", () => {
    const { raiz } = prepararRaiz();
    assert.equal(lerParAtivo({ raiz }), null);
    const chamadas = [];
    const deps = criarDeps({ raiz, chamadas }).deps;
    const resultado = executarCli(argumentosExecutor(["--somente-config"]), deps);
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /Não há par ativo/);
    assert.equal(fs.existsSync(caminhosExecutor(raiz).base), false);
    assert.equal(
      chamadas.some(({ comando }) => comando === "docker"),
      false,
    );
  });
});

describe("par versionado e somente configuração", () => {
  it("recusa o daemon Docker local se divergir do registro legado", () => {
    const { raiz, caminhos } = prepararRaiz({ cron: "# cron anterior\n" });
    escrever(
      caminhos.identidade,
      `${JSON.stringify(identidadeLegada("daemon-legado-qa"))}\n`,
      0o600,
    );
    const { deps, chamadas, validacoes } = criarDeps({
      raiz,
      cenario: cenarios({ imagemPresente: false }),
    });
    dublarLegado(deps, { daemon: "daemon-local-qa" }, chamadas);
    const resultado = executarCli(argumentosExecutor(), deps);
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /daemon Docker local.*identidade legada/);
    const info = chamadas.find(
      ({ comando, argumentos }) => comando === "docker" && argumentos[0] === "info",
    );
    assert.equal(info.opcoes.env.DOCKER_HOST, "unix:///var/run/docker.sock");
    assert.deepEqual(
      chamadas.filter(({ comando }) => comando === "docker").map(({ argumentos }) => argumentos),
      [["info", "--format", "{{.ID}}"]],
    );
    assert.deepEqual(validacoes, []);
    assert.equal(fs.existsSync(caminhosExecutor(raiz).base), false);
    assert.equal(fs.existsSync(path.join(raiz, "var/lib/frequenciapp-manutencao")), false);
    assert.equal(fs.readFileSync(caminhos.cronFrequenciapp, "utf8"), "# cron anterior\n");
  });

  it("aceita a identidade legada do daemon sem alterar o registro", () => {
    const { raiz, caminhos } = prepararRaiz();
    publicarInicial({ raiz });
    const anterior = estadoAtivo(raiz);
    const registro = `${JSON.stringify(identidadeLegada())}\n`;
    escrever(caminhos.identidade, registro);
    const chamadas = [];
    const { deps } = criarDeps({ raiz, chamadas });
    dublarLegado(deps, {}, chamadas);
    const args = argumentosExecutor(["--somente-config", "--ref-atualizacao", "origin/novo"]);
    const aceito = executarCli(args, deps);
    assert.equal(aceito.codigo, 0, JSON.stringify(aceito.json?.erros));
    assert.notEqual(estadoAtivo(raiz).versaoId, anterior.versaoId);
    assert.equal(
      chamadas.filter(({ comando, argumentos }) => comando === "docker" && argumentos[0] === "info")
        .length,
      1,
    );
    assert.ok(chamadas.every(({ comando }) => !["chmod", "chown"].includes(comando)));
    assert.equal(fs.readFileSync(caminhos.identidade, "utf8"), registro);
    assert.equal(fs.statSync(caminhos.identidade).mode & 0o777, 0o600);
  });

  it("recusa conta operacional divergente antes de pull ou run", () => {
    const { raiz, caminhos } = prepararRaiz({ cron: "# cron anterior\n" });
    const registro = `${JSON.stringify(identidadeLegada())}\n`;
    escrever(caminhos.identidade, registro);
    const { deps, chamadas } = criarDeps({
      raiz,
      cenario: cenarios({ imagemPresente: false }),
    });
    const outroUid = process.getuid() === 65534 ? 0 : 65534;
    dublarLegado(deps, { uid: outroUid }, chamadas);
    const resultado = executarCli(argumentosExecutor(), deps);
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /conta operacional diverge/);
    assert.equal(
      chamadas.some(
        ({ comando, argumentos }) =>
          comando === "docker" && ["pull", "run"].includes(argumentos[0]),
      ),
      false,
    );
    assert.equal(
      chamadas.some(({ comando }) => comando === "git"),
      false,
    );
    assert.equal(fs.readFileSync(caminhos.identidade, "utf8"), registro);
    assert.equal(fs.statSync(caminhos.identidade).mode & 0o777, 0o600);
    assert.equal(fs.readFileSync(caminhos.cronFrequenciapp, "utf8"), "# cron anterior\n");
    assert.equal(fs.existsSync(caminhosExecutor(raiz).base), false);
  });

  it("aceita bind residual de partida manual somente com revogação comprovada", () => {
    for (const comprovada of [true, false]) {
      const { raiz, caminhos } = prepararRaiz({ cron: "# cron anterior\n" });
      const registro = `${JSON.stringify(identidadeLegada())}\n`;
      escrever(caminhos.identidade, registro);
      const containers = containersLegado();
      const app = containers[0];
      const commit = "c".repeat(40);
      const imagem = `sha256:${"d".repeat(64)}`;
      const operacao = "f919f937-d074-4b17-8ffc-ae945728ec90";
      const estadoLegado = `${caminhos.estadoDir} `;
      fs.mkdirSync(estadoLegado, { mode: 0o700 });
      fs.appendFileSync(caminhos.opsEnv, `ESTADO_DIR='${estadoLegado}'\n`);
      const origem = path.join(estadoLegado, "migracao-partida.abcdefghijkl", "entrada");
      fs.mkdirSync(path.dirname(origem), { recursive: true, mode: 0o700 });
      fs.chmodSync(path.dirname(origem), 0o700);
      fs.mkdirSync(origem, { mode: 0o755 });
      fs.chmodSync(origem, 0o755);
      const stat = fs.statSync(origem, { bigint: true });
      app.Id = "a".repeat(64);
      app.Image = imagem;
      app.Mounts = [
        {
          Type: "bind",
          Source: origem,
          Destination: "/run/frequenciapp-migracao",
          RW: false,
        },
      ];
      if (comprovada) {
        escrever(
          path.join(estadoLegado, "estado.json"),
          `${JSON.stringify({
            commit,
            partidaManual: {
              versao: 1,
              operacao,
              revisao: commit,
              container: app.Id,
              imagem,
              origem,
              inode: `${stat.dev}:${stat.ino}`,
            },
          })}\n`,
          0o600,
        );
      }
      const { deps, chamadas } = criarDeps({ raiz });
      dublarLegado(deps, { containers }, chamadas);
      const resultado = executarCli(argumentosExecutor(), deps);
      if (comprovada) {
        assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
        assert.equal(fs.existsSync(caminhosExecutor(raiz).atual), true);
      } else {
        assert.equal(resultado.codigo, 7);
        assert.match(JSON.stringify(resultado.json.erros), /alvo físico do banco diverge/);
        assert.equal(fs.existsSync(caminhosExecutor(raiz).atual), false);
      }
      assert.equal(fs.readFileSync(caminhos.cronFrequenciapp, "utf8"), "# cron anterior\n");
    }
  });

  it("recusa mudança da identidade legada durante o build antes de selecionar atual", () => {
    const { raiz, caminhos } = prepararRaiz({ cron: "# cron anterior\n" });
    const registro = `${JSON.stringify(identidadeLegada())}\n`;
    escrever(caminhos.identidade, registro);
    const { deps, chamadas } = criarDeps({ raiz });
    dublarLegado(deps, {}, chamadas);
    const executar = deps.executar;
    deps.executar = (comando, argumentos, opcoes) => {
      if (comando === "docker" && argumentos[0] === "run") {
        fs.writeFileSync(
          caminhos.identidade,
          `${JSON.stringify(identidadeLegada("daemon-legado-outro"))}\n`,
          { mode: 0o600 },
        );
      }
      return executar(comando, argumentos, opcoes);
    };
    const resultado = executarCli(argumentosExecutor(), deps);
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /daemon Docker local diverge/);
    assert.equal(fs.existsSync(caminhosExecutor(raiz).atual), false);
    assert.equal(fs.existsSync(caminhosExecutor(raiz).versoes), false);
    assert.equal(fs.readFileSync(caminhos.cronFrequenciapp, "utf8"), "# cron anterior\n");
  });

  it("recusa montagens do banco divergentes antes de pull ou run", () => {
    const { raiz, caminhos } = prepararRaiz({ cron: "# cron anterior\n" });
    const registro = `${JSON.stringify(identidadeLegada())}\n`;
    escrever(caminhos.identidade, registro);
    const { deps, chamadas } = criarDeps({
      raiz,
      cenario: cenarios({ imagemPresente: false }),
    });
    dublarLegado(
      deps,
      { containers: containersLegado("/var/lib/docker/volumes/frequenciapp_dados-outro/_data") },
      chamadas,
    );
    const resultado = executarCli(argumentosExecutor(), deps);
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /alvo físico do banco diverge/);
    assert.equal(
      chamadas.some(
        ({ comando, argumentos }) =>
          comando === "docker" && ["pull", "run"].includes(argumentos[0]),
      ),
      false,
    );
    assert.equal(fs.readFileSync(caminhos.identidade, "utf8"), registro);
    assert.equal(fs.readFileSync(caminhos.cronFrequenciapp, "utf8"), "# cron anterior\n");
    assert.equal(fs.existsSync(caminhosExecutor(raiz).base), false);
  });

  it("recusa seletores libpq legados do contêiner apesar de nome e usuário iguais", () => {
    const { raiz } = prepararRaiz();
    const { deps, validacoes } = criarDeps({ raiz });
    const executar = deps.executar;
    deps.executar = (cmd, args, opcoes) => {
      if (cmd === "docker" && args[0] === "compose" && args.includes("exec")) {
        assert.equal(args[args.indexOf("exec") + 1], "-T");
        assert.deepEqual(args.slice(-3, -1), ["sh", "-c"]);
        const verificar = (env) => spawnSync("/bin/sh", ["-c", args.at(-1)], { env }).status;
        assert.equal(verificar({}), 0);
        assert.equal(verificar({ PGHOST: "/var/run/postgresql", PGPORT: "5432" }), 0);
        for (const env of [
          { PGHOST: "/tmp/postgres-sintetico" },
          { PGHOSTADDR: "127.0.0.2" },
          { PGPORT: "6543" },
          { PGSERVICE: "" },
          { PGOPTIONS: "-c application_name=sintetico" },
        ])
          assert.equal(verificar(env), 1);
        return { ...ok(), status: verificar({ PGPORT: "6543" }) };
      }
      return executar(cmd, args, opcoes);
    };
    const resultado = executarCli(argumentosExecutor(), deps);
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /seletores libpq.*backup legado/);
    assert.deepEqual(validacoes, []);
    assert.equal(fs.existsSync(caminhosExecutor(raiz).atual), false);
  });

  it("recusa nome ou usuário divergente do serviço Compose renderizado", () => {
    for (const modeloBanco of [
      { POSTGRES_DB: "outra_base", POSTGRES_USER: "frequencia" },
      { POSTGRES_DB: "frequencia", POSTGRES_USER: "outra_conta" },
    ]) {
      const { raiz } = prepararRaiz();
      const { deps, validacoes } = criarDeps({ raiz, cenario: cenarios({ modeloBanco }) });
      const resultado = executarCli(argumentosExecutor(), deps);
      assert.equal(resultado.codigo, 7);
      assert.match(JSON.stringify(resultado.json.erros), /nome ou usuário do banco.*Compose/);
      assert.deepEqual(validacoes, []);
      assert.equal(fs.existsSync(caminhosExecutor(raiz).atual), false);
    }
  });

  it("mantém o par quando o nome ou usuário legado diverge da configuração já publicada", () => {
    const { raiz, caminhos } = prepararRaiz();
    publicarInicial({ raiz });
    const anterior = estadoAtivo(raiz);
    escrever(caminhos.appEnv, "POSTGRES_DB=frequencia\nPOSTGRES_USER=outra_conta\n");
    const { deps, chamadas } = criarDeps({ raiz });
    const resultado = executarCli(argumentosExecutor(["--somente-config"]), deps);
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /identidade do backup legado/);
    assert.equal(chamadas.length, 0);
    assert.equal(estadoAtivo(raiz).versaoId, anterior.versaoId);
  });

  it("recusa o ELF reutilizado incompatível antes de executar o candidato", () => {
    const { raiz, caminhos } = prepararRaiz({ cron: "# cron anterior\n" });
    publicarInicial({ raiz });
    const ativo = estadoAtivo(raiz);
    const binario = elf(183);
    const caminhoBinario = path.join(ativo.diretorio, "frequenciapp-manutencao");
    fs.unlinkSync(caminhoBinario);
    escrever(caminhoBinario, binario, 0o555);
    ativo.manifesto.binario.sha256 = hash(binario);
    escrever(path.join(ativo.diretorio, "manifesto.json"), JSON.stringify(ativo.manifesto));
    const { deps, chamadas } = criarDeps({ raiz });
    const resultado = executarCli(argumentosExecutor(["--somente-config"]), deps);
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /arquitetura do binário/);
    assert.ok(chamadas.every(({ comando }) => comando === "rclone"));
    assert.equal(estadoAtivo(raiz).versaoId, ativo.versaoId);
    assert.deepEqual(fs.readdirSync(ativo.caminhos.versoes), [ativo.versaoId]);
    assert.equal(fs.readFileSync(caminhos.cronFrequenciapp, "utf8"), "# cron anterior\n");
  });

  it("preserva versões, aplica respostas explícitas e conserva valores do operador", () => {
    const { raiz, caminhos } = prepararRaiz();
    const inicial = publicarInicial({ raiz });
    const ativoInicial = estadoAtivo(raiz);
    assert.equal(ativoInicial.config.atualizacao.habilitada, false);
    assert.equal(ativoInicial.config.atualizacao.canal, "release");
    assert.equal(ativoInicial.config.usuarioRestauracao, "frequencia_restauracao");

    // O ambiente legado muda, mas a configuração já publicada prevalece sem
    // escolha explícita correspondente.
    fs.appendFileSync(
      caminhos.opsEnv,
      `\nBACKUP_REMOTO=outro:destino\nATUALIZAR_HABILITADO=true\nATUALIZAR_MODO=main\n`,
    );
    const chamadas = [];
    const cenario = cenarios();
    const deps = criarDeps({ raiz, cenario, chamadas }).deps;
    const resultado = executarCli(
      argumentosExecutor([
        "--somente-config",
        "--habilitar-atualizacoes",
        "--canal-atualizacao",
        "main",
        "--permitir-instavel",
        "--ref-atualizacao",
        "origin/develop",
      ]),
      deps,
    );
    assert.equal(resultado.codigo, 0, resultado.stderr || JSON.stringify(resultado.json?.erros));
    assert.equal(
      chamadas.some(({ comando, argumentos }) => comando === "docker" && argumentos[0] === "run"),
      false,
    );
    const ativoNovo = estadoAtivo(raiz);
    assert.notEqual(ativoNovo.versaoId, ativoInicial.versaoId);
    assert.equal(fs.existsSync(ativoInicial.diretorio), true);
    assert.equal(ativoNovo.config.atualizacao.habilitada, true);
    assert.equal(ativoNovo.config.atualizacao.canal, "main");
    assert.equal(ativoNovo.config.atualizacao.referenciaMain, "origin/develop");
    assert.equal(ativoNovo.config.atualizacao.release, ativoInicial.config.atualizacao.release);
    assert.equal(ativoNovo.config.remoto, ativoInicial.config.remoto);
    assert.equal(ativoNovo.config.cifra.destinatario, ativoInicial.config.cifra.destinatario);
    assert.equal(ativoNovo.config.usuarioRestauracao, ativoInicial.config.usuarioRestauracao);
    assert.equal(ativoNovo.manifesto.revisao, inicial.resultado.json.etapas[0].detalhes.revisao);
    assert.deepEqual(
      fs.readdirSync(caminhosExecutor(raiz).versoes).sort(),
      [ativoInicial.versaoId, ativoNovo.versaoId].sort(),
    );
  });

  it("migra configuração sem chave nova preservando os valores existentes", () => {
    const { raiz, caminhos } = prepararRaiz();
    publicarInicial({ raiz });
    const ativo = estadoAtivo(raiz);
    const configCaminho = path.join(ativo.diretorio, "manutencao.json");
    const migrada = { ...ativo.config, esquema: 0 };
    delete migrada.usuarioRestauracao;
    migrada.usuarioBanco = "coordenacao";
    escrever(caminhos.appEnv, "POSTGRES_DB=frequencia\nPOSTGRES_USER=coordenacao\n");
    escrever(configCaminho, `${JSON.stringify(migrada, null, 2)}\n`, 0o600);
    const manifesto = {
      ...ativo.manifesto,
      config: { arquivo: "manutencao.json", sha256: hash(fs.readFileSync(configCaminho)) },
    };
    escrever(
      path.join(ativo.diretorio, "manifesto.json"),
      `${JSON.stringify(manifesto, null, 2)}\n`,
      0o600,
    );
    const chamadas = [];
    const deps = criarDeps({
      raiz,
      chamadas,
      cenario: cenarios({
        modeloBanco: { POSTGRES_DB: "frequencia", POSTGRES_USER: "coordenacao" },
      }),
    }).deps;
    const resultado = executarCli(
      argumentosExecutor(["--somente-config", "--habilitar-atualizacoes"]),
      deps,
    );
    assert.equal(resultado.codigo, 0, resultado.stderr || JSON.stringify(resultado.json?.erros));
    const novo = estadoAtivo(raiz);
    assert.equal(novo.config.esquema, 1);
    assert.equal(novo.config.usuarioBanco, "coordenacao");
    assert.equal(novo.config.usuarioRestauracao, "coordenacao_restauracao");
    assert.equal(novo.config.atualizacao.habilitada, true);
  });

  it("recusa par ativo adulterado antes de compilar", () => {
    const { raiz } = prepararRaiz();
    publicarInicial({ raiz });
    const ativo = estadoAtivo(raiz);
    fs.appendFileSync(path.join(ativo.diretorio, "manutencao.json"), "\n");
    assert.throws(() => lerParAtivo({ raiz }), /diverge do manifesto/);
    const chamadas = [];
    const deps = criarDeps({ raiz, chamadas }).deps;
    const resultado = executarCli(argumentosExecutor(), deps);
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /diverge do manifesto/);
    assert.equal(
      chamadas.some(({ comando }) => comando === "docker"),
      false,
    );
  });
});

describe("atomicidade, trava e interrupções", () => {
  it("protege a custódia mesmo ao repetir uma publicação", () => {
    const { raiz } = prepararRaiz();
    publicarInicial({ raiz });
    const ativo = estadoAtivo(raiz);
    fs.chmodSync(ativo.caminhos.base, 0o775);
    const { deps, chamadas } = criarDeps({ raiz });
    const resultado = executarCli(argumentosExecutor(["--somente-config"]), deps);
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /custódia/);
    assert.equal(
      chamadas.some(({ comando }) => comando.endsWith("frequenciapp-manutencao")),
      false,
    );
    assert.equal(estadoAtivo(raiz).versaoId, ativo.versaoId);
  });

  it("mantém a pendência e recusa outra configuração sob a trava", () => {
    const { raiz } = prepararRaiz();
    publicarInicial({ raiz });
    const ativo = estadoAtivo(raiz);
    const pendencia = path.join(ativo.config.diretorioEstado, "tentativa-pendente.json");
    escrever(pendencia, "{}\n");
    const { deps, chamadas } = criarDeps({ raiz });
    const resultado = executarCli(
      argumentosExecutor(["--somente-config", "--ref-atualizacao", "origin/novo"]),
      deps,
    );
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /pendência de manutenção/);
    assert.deepEqual(
      chamadas.filter(({ comando }) => comando !== "rclone").map(({ comando }) => comando),
      ["trava"],
    );
    assert.equal(estadoAtivo(raiz).versaoId, ativo.versaoId);
    assert.equal(fs.readFileSync(pendencia, "utf8"), "{}\n");
  });

  for (const [impedimento, mensagem] of [
    ["pendência", /pendência de manutenção/],
    ["trava", /trava dos comandos de manutenção está ocupada/],
  ]) {
    it(`preserva estado e trava literais do par com ${impedimento}`, () => {
      const anterior = "# cron anterior sintético\n";
      const { raiz, caminhos } = prepararRaiz({ cron: anterior });
      const diretorioEstado = path.join(raiz, "estado-do-executor ");
      const caminhoTrava = path.join(raiz, "exclusao", "manutencao.lock ");
      for (const pasta of [
        diretorioEstado,
        diretorioEstado.trimEnd(),
        path.dirname(caminhoTrava),
      ]) {
        fs.mkdirSync(pasta, { mode: 0o700 });
      }
      escrever(caminhoTrava, "");
      escrever(caminhoTrava.trimEnd(), "");
      const ativo = criarParAtivoSintetico(raiz, {
        configuracao: { esquema: 1, diretorioEstado, caminhoTrava },
      });
      const pendencia = path.join(diretorioEstado, "tentativa-pendente.json");
      const extras = ["--somente-config", "--ref-atualizacao", "origin/novo"];
      const { deps } = criarDeps({ raiz });
      delete deps.adquirirTravaManutencao;
      let fd;
      try {
        if (impedimento === "pendência") {
          escrever(pendencia, "{}\n");
        } else {
          fd = fs.openSync(caminhoTrava, "r+");
          const ocupada = spawnSync("flock", ["-n", "3"], {
            stdio: ["ignore", "ignore", "pipe", fd],
          });
          assert.ifError(ocupada.error);
          assert.equal(ocupada.status, 0, String(ocupada.stderr));
        }
        const resultado = executarCli(argumentosExecutor(extras), deps);
        assert.equal(resultado.codigo, 7, JSON.stringify(resultado.json?.erros));
        assert.match(JSON.stringify(resultado.json.erros), mensagem);
        assert.equal(estadoAtivo(raiz).versaoId, ativo.versaoId);
        assert.equal(fs.readFileSync(caminhos.cronFrequenciapp, "utf8"), anterior);
      } finally {
        if (fd !== undefined) fs.closeSync(fd);
      }
      if (impedimento === "pendência") {
        assert.equal(fs.readFileSync(pendencia, "utf8"), "{}\n");
        fs.unlinkSync(pendencia);
      }
      const liberado = executarCli(argumentosExecutor(extras), deps);
      assert.equal(liberado.codigo, 0, JSON.stringify(liberado.json?.erros));
      const novo = estadoAtivo(raiz);
      assert.notEqual(novo.versaoId, ativo.versaoId);
      assert.equal(novo.config.diretorioEstado, diretorioEstado);
      assert.equal(novo.config.caminhoTrava, caminhoTrava);
    });
  }

  it("recusa reuso do arquivo rclone que diverge do ambiente", () => {
    const { raiz, caminhos } = prepararRaiz();
    publicarInicial({ raiz });
    const anterior = estadoAtivo(raiz);
    const arquivoLegado = `${anterior.config.arquivoRclone} `;
    escrever(arquivoLegado, "[destino]\ntype = local\n");
    fs.appendFileSync(caminhos.opsEnv, `BACKUP_RCLONE_CONFIG='${arquivoLegado}'\n`);
    const { deps, chamadas } = criarDeps({ raiz });
    const extras = ["--somente-config", "--ref-atualizacao", "origin/novo"];
    const resultado = executarCli(argumentosExecutor(extras), deps);
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /rclone do par diverge/);
    assert.deepEqual(chamadas, []);
    assert.equal(estadoAtivo(raiz).versaoId, anterior.versaoId);

    publicarInicial({ raiz, extras: [...extras, "--config-rclone", arquivoLegado] });
    assert.equal(estadoAtivo(raiz).config.arquivoRclone, arquivoLegado);
  });

  it("recusa base anterior que mudou durante o preparo da publicação", () => {
    const { raiz } = prepararRaiz();
    publicarInicial({ raiz });
    const { deps } = criarDeps({ raiz });
    // Isola a rechecagem da base na trava Go. A trava externa da CLI tem ensaio próprio.
    deps.adquirirTrava = () => ({ liberar() {} });
    deps.adquirirTravaManutencao = () => {
      const concorrente = executarCli(
        argumentosExecutor(["--somente-config", "--ref-atualizacao", "origin/concorrente"]),
        criarDeps({ raiz }).deps,
      );
      assert.equal(concorrente.codigo, 0);
      return { liberar() {} };
    };
    const resultado = executarCli(
      argumentosExecutor(["--somente-config", "--ref-atualizacao", "origin/outro"]),
      deps,
    );
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /par ativo mudou/);
    assert.equal(estadoAtivo(raiz).config.atualizacao.referenciaMain, "origin/concorrente");
  });

  it("revalida uma versão arquivada antes de selecioná-la de novo", () => {
    const { raiz } = prepararRaiz();
    publicarInicial({ raiz });
    publicarInicial({ raiz, extras: ["--somente-config", "--ref-atualizacao", "origin/novo"] });
    const novo = estadoAtivo(raiz);
    const { deps } = criarDeps({ raiz, cenario: cenarios({ validarFalha: true }) });
    const resultado = executarCli(
      argumentosExecutor(["--somente-config", "--ref-atualizacao", "origin/main"]),
      deps,
    );
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /validar-config/);
    assert.match(JSON.stringify(resultado.json.erros), /serviço do banco não está em execução/);
    assert.doesNotMatch(JSON.stringify(resultado.json.erros), /marcador privado/);
    assert.equal(estadoAtivo(raiz).versaoId, novo.versaoId);
  });

  it("recusa trava ocupada sem trocar a referência ativa", () => {
    const { raiz } = prepararRaiz();
    publicarInicial({ raiz });
    const ativoAntes = estadoAtivo(raiz);
    const chamadas = [];
    const deps = criarDeps({ raiz, cenario: cenarios({ travaFalha: true }), chamadas }).deps;
    const resultado = executarCli(
      argumentosExecutor(["--somente-config", "--ref-atualizacao", "origin/develop"]),
      deps,
    );
    assert.equal(resultado.codigo, 7);
    assert.match(
      JSON.stringify(resultado.json.erros),
      /trava dos comandos de manutenção está ocupada/,
    );
    const ativoDepois = estadoAtivo(raiz);
    assert.equal(ativoDepois.versaoId, ativoAntes.versaoId);
    assert.equal(ativoDepois.config.atualizacao.referenciaMain, "origin/main");
    assert.deepEqual(fs.readdirSync(caminhosExecutor(raiz).versoes), [ativoAntes.versaoId]);
  });

  it("retém o inode da trava do Go durante validação e seleção", () => {
    const { raiz } = prepararRaiz();
    publicarInicial({ raiz });
    const ativo = estadoAtivo(raiz);
    const { deps } = criarDeps({ raiz });
    delete deps.adquirirTravaManutencao;
    const executar = deps.executar;
    let observada;
    const disputar = () => {
      const resultado = spawnSync("flock", ["-n", ativo.config.caminhoTrava, "true"]);
      assert.ifError(resultado.error);
      return resultado.status;
    };
    deps.executar = (comando, args, opcoes) => {
      if (path.isAbsolute(comando) && args[0] === "validar-config") {
        observada = fs.statSync(ativo.config.caminhoTrava);
        assert.equal(disputar(), 1);
      }
      return executar(comando, args, opcoes);
    };
    const resultado = executarCli(
      argumentosExecutor(["--somente-config", "--ref-atualizacao", "origin/validada"]),
      deps,
    );
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
    assert.ok(observada);
    const depois = fs.statSync(ativo.config.caminhoTrava);
    assert.deepEqual([depois.dev, depois.ino], [observada.dev, observada.ino]);
    assert.equal(disputar(), 0);
  });

  it("recusa substituição da trava durante o preparo antes de compilar", () => {
    const { raiz, caminhos } = prepararRaiz({ cron: "# cron anterior\n" });
    publicarInicial({ raiz });
    const ativo = estadoAtivo(raiz);
    const trava = ativo.config.caminhoTrava;
    escrever(trava, "trava anterior\n");
    const anterior = fs.statSync(trava, { bigint: true });
    const { deps, chamadas, validacoes } = criarDeps({ raiz });
    let substituida = false;
    const executar = deps.executar;
    deps.executar = (cmd, args, opcoes) => {
      if (!substituida && args.at(-1) === "listremotes") {
        fs.renameSync(trava, `${trava}.anterior`);
        escrever(trava, "trava substituta\n");
        substituida = true;
      }
      return executar(cmd, args, opcoes);
    };
    const resultado = executarCli(argumentosExecutor(["--ref-atualizacao", "origin/novo"]), deps);
    assert.equal(substituida, true);
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /identidade.*trava/);
    assert.deepEqual(validacoes, []);
    assert.equal(
      chamadas.some(({ comando }) => comando === "docker" || comando === "trava"),
      false,
    );
    assert.equal(estadoAtivo(raiz).versaoId, ativo.versaoId);
    assert.deepEqual(fs.readdirSync(ativo.caminhos.versoes), [ativo.versaoId]);
    assert.equal(fs.statSync(`${trava}.anterior`, { bigint: true }).ino, anterior.ino);
    assert.equal(fs.readFileSync(trava, "utf8"), "trava substituta\n");
    assert.equal(fs.readFileSync(caminhos.cronFrequenciapp, "utf8"), "# cron anterior\n");
  });

  for (const fase of ["run", "validar-config"]) {
    it(`recusa substituição da trava ativa durante ${fase}`, () => {
      const { raiz, caminhos } = prepararRaiz({ cron: "# cron anterior\n" });
      publicarInicial({ raiz });
      const ativo = estadoAtivo(raiz);
      const trava = ativo.config.caminhoTrava;
      escrever(trava, "trava anterior\n");
      const anterior = fs.statSync(trava, { bigint: true });
      const { deps, validacoes } = criarDeps({ raiz });
      delete deps.adquirirTravaManutencao;
      let observada = false;
      const executar = deps.executar;
      deps.executar = (cmd, args, opcoes) => {
        if (args[0] === fase) {
          fs.renameSync(trava, `${trava}.anterior`);
          escrever(trava, "trava substituta\n");
          observada = true;
        }
        return executar(cmd, args, opcoes);
      };
      const resultado = executarCli(argumentosExecutor(["--ref-atualizacao", "origin/novo"]), deps);
      assert.ok(observada);
      assert.equal(resultado.codigo, 7);
      assert.match(JSON.stringify(resultado.json.erros), /identidade.*trava/);
      if (fase === "run") assert.deepEqual(validacoes, []);
      assert.equal(estadoAtivo(raiz).versaoId, ativo.versaoId);
      assert.deepEqual(fs.readdirSync(ativo.caminhos.versoes), [ativo.versaoId]);
      assert.equal(fs.statSync(`${trava}.anterior`, { bigint: true }).ino, anterior.ino);
      assert.equal(fs.readFileSync(trava, "utf8"), "trava substituta\n");
      assert.equal(fs.readFileSync(caminhos.cronFrequenciapp, "utf8"), "# cron anterior\n");
    });
  }

  it("interrupção antes do rename preserva o par ativo e remove temporários", (t) => {
    const { raiz } = prepararRaiz();
    publicarInicial({ raiz });
    const ativoAntes = estadoAtivo(raiz);
    const chamadas = [];
    const deps = criarDeps({ raiz, chamadas }).deps;
    t.mock.method(fs, "symlinkSync", () => {
      throw Object.assign(new Error("falha sintética de symlink"), { code: "EIO" });
    });
    const resultado = executarCli(
      argumentosExecutor(["--somente-config", "--ref-atualizacao", "origin/develop"]),
      deps,
    );
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /trocar a referência atual/);
    const ativoDepois = estadoAtivo(raiz);
    assert.equal(ativoDepois.versaoId, ativoAntes.versaoId);
    assert.equal(ativoDepois.config.atualizacao.referenciaMain, "origin/main");
    assert.equal(
      fs.readdirSync(caminhosExecutor(raiz).base).some((nome) => nome.startsWith(".atual.tmp-")),
      false,
    );
    assert.equal(
      fs.readdirSync(caminhosExecutor(raiz).versoes).some((nome) => nome.startsWith(".staging-")),
      false,
    );
  });

  it("interrupção depois do rename deixa o par novo íntegro e ativo", (t) => {
    const { raiz } = prepararRaiz();
    publicarInicial({ raiz });
    const ativoAntes = estadoAtivo(raiz);
    const base = fs.statSync(caminhosExecutor(raiz).base);
    let sincronizacoes = 0;
    const original = fs.fsyncSync;
    t.mock.method(fs, "fsyncSync", (descritor) => {
      const info = fs.fstatSync(descritor);
      if (info.isDirectory() && info.dev === base.dev && info.ino === base.ino) {
        sincronizacoes++;
        if (sincronizacoes === 1) {
          throw Object.assign(new Error("falha sintética de fsync"), { code: "EIO" });
        }
      }
      return original(descritor);
    });
    const chamadas = [];
    const deps = criarDeps({ raiz, chamadas }).deps;
    const resultado = executarCli(
      argumentosExecutor(["--somente-config", "--ref-atualizacao", "origin/develop"]),
      deps,
    );
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /não foi sincronizado/);
    const ativoDepois = estadoAtivo(raiz);
    assert.notEqual(ativoDepois.versaoId, ativoAntes.versaoId);
    assert.equal(fs.existsSync(ativoAntes.diretorio), true);
    assert.equal(ativoDepois.config.atualizacao.referenciaMain, "origin/develop");
    const binario = fs.readFileSync(path.join(ativoDepois.diretorio, "frequenciapp-manutencao"));
    assert.equal(hash(binario), ativoDepois.manifesto.binario.sha256);
    assert.equal(
      hash(fs.readFileSync(path.join(ativoDepois.diretorio, "manutencao.json"))),
      ativoDepois.manifesto.config.sha256,
    );
    const repeticao = executarCli(
      argumentosExecutor(["--somente-config", "--ref-atualizacao", "origin/develop"]),
      deps,
    );
    assert.equal(repeticao.codigo, 0);
    assert.equal(repeticao.json.etapas[0].detalhes.semMudancas, true);
    assert.equal(sincronizacoes, 2, "a retomada precisa tornar durável a referência já visível");
  });

  it("sincroniza a base antes do primeiro atual, inclusive após retomar uma falha de fsync", (t) => {
    const { raiz } = prepararRaiz();
    const caminhos = caminhosExecutor(raiz);
    const fases = [];
    const original = fs.fsyncSync;
    t.mock.method(fs, "fsyncSync", (descritor) => {
      const base = fs.lstatSync(caminhos.base, { throwIfNoEntry: false });
      const info = fs.fstatSync(descritor);
      if (info.dev === base?.dev && info.ino === base.ino) {
        const visivel = fs.lstatSync(caminhos.atual, { throwIfNoEntry: false })?.isSymbolicLink();
        fases.push(visivel ? "depois do rename" : "antes do rename");
        if (fases.length === 1 && !visivel) {
          throw Object.assign(new Error("falha sintética ao sincronizar a base"), { code: "EIO" });
        }
      }
      return original(descritor);
    });
    const { deps } = criarDeps({ raiz });
    const falhou = executarCli(argumentosExecutor(), deps);
    assert.deepEqual(fases, ["antes do rename"]);
    assert.equal(falhou.codigo, 7);
    assert.match(JSON.stringify(falhou.json.erros), /diretório versionado.*não foi sincronizado/);
    assert.equal(fs.lstatSync(caminhos.atual, { throwIfNoEntry: false }), undefined);
    const versoes = fs.readdirSync(caminhos.versoes);
    assert.equal(versoes.length, 1);
    const publicada = path.join(caminhos.versoes, versoes[0]);
    const antes = fs.statSync(publicada);
    const repeticao = executarCli(argumentosExecutor(), deps);
    assert.equal(repeticao.codigo, 0, JSON.stringify(repeticao.json?.erros));
    t.diagnostic(`fsync na base: ${fases.join(", ")}`);
    assert.deepEqual(fases, ["antes do rename", "antes do rename", "depois do rename"]);
    assert.deepEqual(fs.readdirSync(caminhos.versoes), versoes);
    const ativo = estadoAtivo(raiz);
    const depois = fs.statSync(ativo.diretorio);
    assert.equal(ativo.diretorio, publicada);
    assert.deepEqual([depois.dev, depois.ino], [antes.dev, antes.ino]);
  });

  it("sincroniza de novo a versão visível após falha anterior à troca de atual", (t) => {
    const { raiz } = prepararRaiz();
    publicarInicial({ raiz });
    const anterior = estadoAtivo(raiz);
    const pasta = fs.statSync(anterior.caminhos.versoes);
    const original = fs.fsyncSync;
    let sincronizacoes = 0;
    t.mock.method(fs, "fsyncSync", (descritor) => {
      const info = fs.fstatSync(descritor);
      if (info.dev === pasta.dev && info.ino === pasta.ino && ++sincronizacoes === 1) {
        throw Object.assign(new Error("falha sintética no diretório de versões"), { code: "EIO" });
      }
      return original(descritor);
    });
    const { deps } = criarDeps({ raiz });
    const args = argumentosExecutor(["--somente-config", "--ref-atualizacao", "origin/retomada"]);
    const falhou = executarCli(args, deps);
    assert.equal(falhou.codigo, 7);
    assert.match(JSON.stringify(falhou.json.erros), /diretório versionado.*não foi sincronizado/);
    assert.equal(estadoAtivo(raiz).versaoId, anterior.versaoId);
    const versoes = fs.readdirSync(anterior.caminhos.versoes).sort();
    assert.equal(versoes.length, 2);
    const repeticao = executarCli(args, deps);
    assert.equal(repeticao.codigo, 0, JSON.stringify(repeticao.json?.erros));
    assert.equal(sincronizacoes, 2);
    assert.equal(estadoAtivo(raiz).config.atualizacao.referenciaMain, "origin/retomada");
    assert.deepEqual(fs.readdirSync(anterior.caminhos.versoes).sort(), versoes);
  });

  it("retoma após SIGKILL do instalador antes e depois da troca de atual", () => {
    const caminhoExecutor = new URL(
      "../../scripts/instalador/manutencao-executor.mjs",
      import.meta.url,
    ).href;
    const caminhoContexto = new URL("../../scripts/instalador/passos/contexto.mjs", import.meta.url)
      .href;
    const programa = `
      import fs from "node:fs";
      import { caminhosExecutor, executarParExecutor } from ${JSON.stringify(caminhoExecutor)};
      import { caminhosOperacao } from ${JSON.stringify(caminhoContexto)};
      const [raiz, fase, revisao] = process.argv.slice(1);
      const { atual } = caminhosExecutor(raiz);
      const renomear = fs.renameSync;
      fs.renameSync = (antigo, novo) => {
        if (novo !== atual) return renomear(antigo, novo);
        if (fase === "depois") renomear(antigo, novo);
        process.kill(process.pid, "SIGKILL");
      };
      const caminhos = caminhosOperacao(raiz, { diretorioFonte: "/opt/frequenciapp" }, true);
      const executar = (comando, args) => {
        if (comando === "rclone" && args.at(-1) === "listremotes") {
          return { status: 0, stdout: "destino:\\n" };
        }
        if (comando === "docker" && args[0] === "compose") {
          return { status: 0, stdout: JSON.stringify({ name: "frequenciapp", services: {
            db: { environment: { POSTGRES_DB: "frequencia", POSTGRES_USER: "frequencia" } }
          } }) };
        }
        if (!comando.endsWith("frequenciapp-manutencao")) throw new Error("Comando fora do ensaio.");
        return { status: 0, stdout: JSON.stringify({ esquema: 1, ok: true, comando: args[0], codigo: 0, dados: {
          revisao, simulado: true, comandos: ["backup"]
        } }) };
      };
      const ctx = { raiz, caminhos, executar, modoTeste: true, deteccao: { arquitetura: "amd64" },
        definidos: new Set(["refAtualizacao"]),
        configuracao: { refAtualizacao: "origin/retomada" } };
      const resultado = executarParExecutor(ctx, { somenteConfig: true });
      process.stderr.write(JSON.stringify(resultado.erros ?? resultado));
      process.exitCode = 1;
    `;
    for (const fase of ["antes", "depois"]) {
      const { raiz } = prepararRaiz({ cron: "# intacto\n" });
      publicarInicial({ raiz });
      const anterior = estadoAtivo(raiz);
      const filho = spawnSync(
        process.execPath,
        ["--input-type=module", "-e", programa, raiz, fase, COMMIT],
        {
          env: { PATH: process.env.PATH, HOME: raiz },
          encoding: "utf8",
          timeout: 15000,
        },
      );
      assert.ifError(filho.error);
      assert.equal(filho.signal, "SIGKILL", filho.stderr);
      assert.equal(estadoAtivo(raiz).versaoId === anterior.versaoId, fase === "antes");
      const { deps } = criarDeps({ raiz });
      const repeticao = executarCli(
        argumentosExecutor(["--somente-config", "--ref-atualizacao", "origin/retomada"]),
        deps,
      );
      assert.equal(repeticao.codigo, 0, JSON.stringify(repeticao.json?.erros));
      const atual = estadoAtivo(raiz);
      assert.equal(atual.config.atualizacao.referenciaMain, "origin/retomada");
      assert.equal(
        hash(fs.readFileSync(path.join(atual.diretorio, "manutencao.json"))),
        atual.manifesto.config.sha256,
      );
      assert.equal(
        fs.readFileSync(path.join(raiz, "etc/cron.d/frequenciapp"), "utf8"),
        "# intacto\n",
      );
      assert.equal(fs.readdirSync(anterior.caminhos.versoes).length, 2);
    }
  });

  it("recusa mudança do cron durante a preparação sem ativar", () => {
    const { raiz } = prepararRaiz({ cron: "# cron inicial\n" });
    const chamadas = [];
    const deps = criarDeps({ raiz, cenario: cenarios({ mutarCronNoBuild: true }), chamadas }).deps;
    const resultado = executarCli(argumentosExecutor(), deps);
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /cron mudou durante a preparação/);
    assert.equal(fs.existsSync(caminhosExecutor(raiz).atual), false);
    assert.equal(fs.existsSync(caminhosExecutor(raiz).versoes), false);
    assert.equal(fs.existsSync(caminhosExecutor(raiz).base), false);
  });
});

describe("adoção explícita da manutenção", () => {
  function alvoExistente(nomeConfig = "config", { semDiretoriosLegados = false } = {}) {
    const { raiz, caminhos } = prepararRaiz();
    fs.chmodSync(path.join(raiz, "opt"), 0o755);
    const local = path.join(raiz, "srv", "outra-instalacao");
    fs.mkdirSync(local, { recursive: true, mode: 0o700 });
    const diretorioCompose = path.join(local, "checkout");
    const diretorioConfig = path.join(local, nomeConfig);
    const diretorioEstado = path.join(local, "estado");
    for (const [origem, destino] of [
      [caminhos.appDir, diretorioCompose],
      [caminhos.configDir, diretorioConfig],
      [caminhos.estadoDir, diretorioEstado],
    ])
      fs.renameSync(origem, destino);
    const adocaoManutencao = {
      diretorioCompose,
      diretorioConfig,
      diretorioEstado,
      projeto: "escola-teste",
      montagemBackup: {
        diretorio: caminhos.backupDir,
        uuid: "ff09a003-72f1-4cc4-abcf-a787bf8c22c2",
      },
    };
    const ops = path.join(diretorioConfig, "ops.env");
    const texto = fs
      .readFileSync(ops, "utf8")
      .replace("COMPOSE_PROJECT_NAME=frequenciapp", "COMPOSE_PROJECT_NAME=escola-teste")
      .replace(
        /^BACKUP_AGE_DESTINATARIOS=.*$/m,
        `BACKUP_AGE_DESTINATARIOS="${diretorioConfig}/age.txt"`,
      )
      .replace(/^BACKUP_(?:REMOTO|RCLONE_CONFIG)=.*$/gm, "");
    let opsTexto = `${texto}ESTADO_DIR=${diretorioEstado}\nSERVIDOR_USUARIO=escola\n`;
    if (semDiretoriosLegados) {
      opsTexto = opsTexto.replace(/^(?:BACKUP_BANCO_DIR|BACKUP_DIR|LOG_DIR)=.*\n/gm, "");
    }
    fs.writeFileSync(ops, opsTexto);
    escrever(
      path.join(diretorioConfig, "identidade.json"),
      JSON.stringify({
        ...identidadeLegada(),
        projeto: adocaoManutencao.projeto,
      }),
    );
    escrever(caminhos.estado, "registro de outra instalação, não é lido nem escrito\n");
    const config = path.join(raiz, "adocao.json");
    escrever(config, JSON.stringify({ adocaoManutencao }));
    return { raiz, caminhos, config, adocaoManutencao };
  }

  function configurarBackupAdocao({ raiz, config, alvo, linhas = [], removerPadrao, montagem }) {
    if (removerPadrao)
      fs.rmSync(path.join(raiz, "var/backups/frequenciapp"), {
        recursive: true,
        force: true,
      });
    const ops = path.join(alvo.diretorioConfig, "ops.env");
    if (linhas.length) fs.appendFileSync(ops, `${linhas.join("\n")}\n`);
    if (montagem === null) delete alvo.montagemBackup;
    else if (montagem !== undefined) alvo.montagemBackup = montagem;
    escrever(config, JSON.stringify({ adocaoManutencao: alvo }));
  }

  it("resolve os diretórios de backup da adoção sem exigir a raiz padrão isolada", () => {
    const montagem = (diretorio) => ({
      diretorio,
      uuid: "ff09a003-72f1-4cc4-abcf-a787bf8c22c2",
    });
    const simulacao = ({ config, raiz }) => {
      const { deps, chamadas } = criarDeps({ raiz });
      dublarLegado(deps, {}, chamadas);
      return executarCli(
        ["executor", "--modo-teste", "--json", "--simular", "--config", config],
        deps,
      );
    };

    const padrao = alvoExistente("config", { semDiretoriosLegados: true });
    const padraoResultado = simulacao(padrao);
    assert.equal(padraoResultado.codigo, 0, JSON.stringify(padraoResultado.json?.erros));
    assert.equal(
      padraoResultado.json.etapas[0].detalhes.configuracao.diretorioBackup,
      padrao.caminhos.backupBancoDir,
    );

    const derivado = alvoExistente("config", { semDiretoriosLegados: true });
    const base = path.join(derivado.raiz, "mnt/copias");
    const bancoDerivado = path.join(base, "banco");
    fs.mkdirSync(bancoDerivado, { recursive: true, mode: 0o700 });
    configurarBackupAdocao({
      raiz: derivado.raiz,
      config: derivado.config,
      alvo: derivado.adocaoManutencao,
      removerPadrao: true,
      linhas: [`BACKUP_DIR=${base}`],
      montagem: montagem(base),
    });
    const derivadoResultado = simulacao(derivado);
    assert.equal(derivadoResultado.codigo, 0, JSON.stringify(derivadoResultado.json?.erros));
    assert.equal(
      derivadoResultado.json.etapas[0].detalhes.configuracao.diretorioBackup,
      bancoDerivado,
    );
    assert.equal(fs.existsSync(path.join(derivado.raiz, "var/backups/frequenciapp")), false);

    const somenteDireto = alvoExistente("config", { semDiretoriosLegados: true });
    const direto = path.join(somenteDireto.raiz, "mnt/outro-disco/banco");
    fs.mkdirSync(direto, { recursive: true, mode: 0o700 });
    configurarBackupAdocao({
      raiz: somenteDireto.raiz,
      config: somenteDireto.config,
      alvo: somenteDireto.adocaoManutencao,
      removerPadrao: true,
      linhas: [`BACKUP_BANCO_DIR=${direto}`],
      montagem: montagem(path.dirname(direto)),
    });
    const diretoResultado = simulacao(somenteDireto);
    assert.equal(diretoResultado.codigo, 0, JSON.stringify(diretoResultado.json?.erros));
    assert.equal(diretoResultado.json.etapas[0].detalhes.configuracao.diretorioBackup, direto);
    assert.equal(fs.existsSync(path.join(somenteDireto.raiz, "var/backups/frequenciapp")), false);

    const ambos = alvoExistente("config", { semDiretoriosLegados: true });
    const baseAmbos = path.join(ambos.raiz, "mnt/base");
    const diretoAmbos = path.join(ambos.raiz, "mnt/direto/banco");
    fs.mkdirSync(baseAmbos, { recursive: true, mode: 0o700 });
    fs.mkdirSync(diretoAmbos, { recursive: true, mode: 0o700 });
    configurarBackupAdocao({
      raiz: ambos.raiz,
      config: ambos.config,
      alvo: ambos.adocaoManutencao,
      removerPadrao: true,
      linhas: [`BACKUP_DIR=${baseAmbos}`, `BACKUP_BANCO_DIR=${diretoAmbos}`],
      montagem: montagem(path.dirname(diretoAmbos)),
    });
    const ambosResultado = simulacao(ambos);
    assert.equal(ambosResultado.codigo, 0, JSON.stringify(ambosResultado.json?.erros));
    assert.equal(ambosResultado.json.etapas[0].detalhes.configuracao.diretorioBackup, diretoAmbos);

    const vazio = alvoExistente("config", { semDiretoriosLegados: true });
    configurarBackupAdocao({
      raiz: vazio.raiz,
      config: vazio.config,
      alvo: vazio.adocaoManutencao,
      removerPadrao: true,
      linhas: ["BACKUP_BANCO_DIR=", "BACKUP_DIR=''"],
      montagem: null,
    });
    const vazioResultado = simulacao(vazio);
    assert.equal(vazioResultado.codigo, 7, JSON.stringify(vazioResultado.json?.erros));
    assert.equal(fs.existsSync(path.join(vazio.raiz, "var/backups/frequenciapp")), false);
  });

  it("recusa estado ou trava dentro do destino efetivo de backup e aceita fora dele", () => {
    const executarSimulacao = (destino) => {
      const {
        raiz,
        config,
        adocaoManutencao: alvo,
      } = alvoExistente("config", {
        semDiretoriosLegados: true,
      });
      const base = path.join(raiz, "mnt/base");
      const banco = destino(raiz);
      fs.mkdirSync(base, { recursive: true, mode: 0o700 });
      fs.mkdirSync(banco, { recursive: true, mode: 0o700 });
      configurarBackupAdocao({
        raiz,
        config,
        alvo,
        removerPadrao: true,
        linhas: [`BACKUP_DIR=${base}`, `BACKUP_BANCO_DIR=${banco}`],
        montagem: null,
      });
      const { deps, chamadas } = criarDeps({ raiz });
      dublarLegado(deps, {}, chamadas);
      const resultado = executarCli(
        ["executor", "--modo-teste", "--json", "--simular", "--config", config],
        deps,
      );
      return { raiz, resultado };
    };

    const dentro = executarSimulacao((raiz) =>
      path.join(raiz, "var/lib/frequenciapp-manutencao-escola-teste"),
    );
    assert.equal(dentro.resultado.codigo, 7, JSON.stringify(dentro.resultado.json?.erros));
    assert.match(
      JSON.stringify(dentro.resultado.json.erros),
      /trava ou o estado do executor está sob custódia do instalador legado/i,
    );
    assert.equal(
      fs.existsSync(caminhosExecutor(dentro.raiz, { projeto: "escola-teste" }).atual),
      false,
    );

    const fora = executarSimulacao((raiz) => path.join(raiz, "mnt/backups/banco"));
    assert.equal(fora.resultado.codigo, 0, JSON.stringify(fora.resultado.json?.erros));
    assert.equal(
      fora.resultado.json.etapas[0].detalhes.configuracao.diretorioBackup,
      path.join(fora.raiz, "mnt/backups/banco"),
    );
  });

  it("aceita env-files legados com leitura de grupo e recusa acesso de outros", () => {
    const { raiz, config, adocaoManutencao: alvo } = alvoExistente();
    for (const arquivo of ["app.env", "ops.env"]) {
      fs.chmodSync(path.join(alvo.diretorioConfig, arquivo), 0o640);
    }
    const { deps } = criarDeps({ raiz });
    dublarLegado(deps);
    const args = ["executor", "--modo-teste", "--json", "--simular", "--config", config];
    const aceito = executarCli(args, deps);
    assert.equal(aceito.codigo, 0, JSON.stringify(aceito.json?.erros));
    fs.chmodSync(path.join(alvo.diretorioConfig, "ops.env"), 0o644);
    const recusado = executarCli(args, deps);
    assert.equal(recusado.codigo, 7, JSON.stringify(recusado.json?.erros));
    assert.match(recusado.json.erros[0].mensagem, /arquivo da adoção/i);
  });

  it("simula o par do alvo explícito sem reutilizar o registro padrão", () => {
    const { raiz, caminhos, config, adocaoManutencao } = alvoExistente();
    const { deps, chamadas } = criarDeps({ raiz });
    dublarLegado(deps);
    const anterior = fs.readFileSync(caminhos.estado);
    const resultado = executarCli(
      ["executor", "--modo-teste", "--json", "--simular", "--config", config],
      deps,
    );
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros) || resultado.stderr);
    const gerado = resultado.json.etapas[0].detalhes.configuracao;
    assert.equal(gerado.projeto, "escola-teste");
    assert.equal(gerado.arquivoEnvOperacao, path.join(adocaoManutencao.diretorioConfig, "ops.env"));
    assert.deepEqual(gerado.montagemBackup, adocaoManutencao.montagemBackup);
    assert.ok(caminhos.estadoDir !== gerado.diretorioEstado);
    assert.deepEqual(fs.readFileSync(caminhos.estado), anterior);
    assert.equal(fs.existsSync(path.join(raiz, "opt/frequenciapp-executor-escola-teste")), false);
    assert.equal(
      chamadas.some(({ comando }) => comando === "docker"),
      false,
    );
  });

  it("recusa usar a identidade de outro projeto antes de criar par ou cron", () => {
    const { raiz, config, adocaoManutencao } = alvoExistente();
    escrever(
      path.join(adocaoManutencao.diretorioConfig, "identidade.json"),
      JSON.stringify(identidadeLegada()),
    );
    const { deps } = criarDeps({ raiz });
    const resultado = executarCli(
      ["executor", "--modo-teste", "--json", "--simular", "--config", config],
      deps,
    );
    assert.equal(resultado.codigo, 7);
    assert.match(resultado.json.erros[0].mensagem, /identidade.+projeto/i);
    assert.equal(fs.existsSync(path.join(raiz, "etc/cron.d/frequenciapp-escola-teste")), false);
  });

  it("recusa ESTADO_DIR ausente quando o Bash usaria o estado padrão de outro alvo", () => {
    const { raiz, config, adocaoManutencao: alvo } = alvoExistente();
    const ops = path.join(alvo.diretorioConfig, "ops.env");
    const original = fs.readFileSync(ops, "utf8");
    escrever(ops, original.replace(/^ESTADO_DIR=.*\n/m, ""));
    const { deps, chamadas } = criarDeps({ raiz });
    dublarLegado(deps, {}, chamadas);
    const cmd = ["executor", "--modo-teste", "--json", "--simular", "--config", config];
    const recusado = executarCli(cmd, deps);
    assert.equal(recusado.codigo, 7, JSON.stringify(recusado.json?.erros));
    assert.match(recusado.json.erros[0].mensagem, /ESTADO_DIR/);
    escrever(ops, original);
    const aceito = executarCli(cmd, deps);
    assert.equal(aceito.codigo, 0, JSON.stringify(aceito.json?.erros));
    assert.equal(fs.existsSync(caminhosExecutor(raiz, alvo).base), false);
    assert.ok(chamadas.every(({ comando }) => comando !== "docker" && comando !== "trava"));
  });

  it("simula a adoção com a camada do proxy do host do ambiente efetivo", () => {
    const { raiz, config, adocaoManutencao: alvo } = alvoExistente();
    const camada = "compose.servidor-proxy-host.yml";
    escrever(path.join(alvo.diretorioCompose, camada), "services: {}\n", 0o644);
    const ops = path.join(alvo.diretorioConfig, "ops.env");
    fs.appendFileSync(ops, "PROXY_MODO=sistema\nPROXY_HOST_PORTA=13000\n");
    const { deps, chamadas } = criarDeps({ raiz });
    dublarLegado(deps, {}, chamadas);
    const args = ["executor", "--modo-teste", "--json", "--simular", "--config", config];
    const resultado = executarCli(args, deps);
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
    assert.deepEqual(resultado.json.etapas[0].detalhes.configuracao.arquivosCompose, [
      "compose.yml",
      "compose.servidor.yml",
      camada,
    ]);
    fs.appendFileSync(
      ops,
      `COMPOSE_ARQUIVOS=compose.yml:compose.servidor.yml:compose.servidor-caddy.yml:${camada}\n`,
    );
    const recusado = executarCli(args, deps);
    assert.equal(recusado.codigo, 7);
    assert.match(recusado.json.erros[0].mensagem, /modo sistema.*contêiner/i);
    assert.equal(
      chamadas.some(({ comando }) => comando === "docker"),
      false,
    );
  });

  it("recusa migrações automáticas no primeiro par da adoção", () => {
    const { raiz, config, adocaoManutencao: alvo } = alvoExistente();
    const { deps, chamadas } = criarDeps({ raiz });
    dublarLegado(deps, {}, chamadas);
    const resultado = executarCli(
      [
        "executor",
        "--modo-teste",
        "--json",
        "--simular",
        "--config",
        config,
        "--permitir-migracoes",
      ],
      deps,
    );
    assert.equal(resultado.codigo, 7);
    assert.match(resultado.json.erros[0].mensagem, /primeiro par.*migrações automáticas/i);
    assert.equal(fs.existsSync(caminhosExecutor(raiz, alvo).base), false);
    assert.equal(
      chamadas.some(({ comando }) => comando === "docker"),
      false,
    );
  });

  function dublarAlvoAdotado(
    raiz,
    alvo,
    {
      pgdata = "/var/lib/postgresql/data",
      pgdataReal = pgdata,
      schema = "public",
      arquivos = ["compose.yml", "compose.servidor.yml", "compose.servidor-caddy.yml"],
      ajustarModelo = () => {},
    } = {},
  ) {
    const modelo = modeloComposeLegado();
    modelo.name = alvo.projeto;
    const containers = containersLegado();
    const bancoId = "b".repeat(64);
    const url = "postgresql://frequencia@db:5432/frequencia";
    const ambienteApp = { DATABASE_URL: url, DIRECT_URL: url };
    if (schema !== "public") ambienteApp.DATABASE_SCHEMA = schema;
    modelo.services.app.environment = ambienteApp;
    ajustarModelo(modelo);
    containers[0].Id = "a".repeat(64);
    containers[0].Config.Env = Object.entries(ambienteApp).map(
      ([chave, valor]) => `${chave}=${valor}`,
    );
    containers[1].Id = bancoId;
    containers[1].Config.Env = [`PGDATA=${pgdata}`];
    const hashBanco = "d".repeat(64);
    for (const item of containers) {
      item.Config.Labels = {
        ...item.Config.Labels,
        "com.docker.compose.project": alvo.projeto,
        "com.docker.compose.project.working_dir": alvo.diretorioCompose,
        "com.docker.compose.project.environment_file": `${alvo.diretorioConfig}/app.env,${alvo.diretorioConfig}/ops.env`,
        "com.docker.compose.project.config_files": arquivos
          .map((arquivo) => path.join(alvo.diretorioCompose, arquivo))
          .join(","),
        "com.docker.compose.config-hash": hashBanco,
      };
    }
    const identidade = identidadeCompose(modelo, { ID: "daemon-local-qa" }, containers, {
      projeto: alvo.projeto,
      app: "app",
      db: "db",
    });
    escrever(path.join(alvo.diretorioConfig, "identidade.json"), JSON.stringify(identidade));
    const cenario = cenarios({ subcomandos: ["atualizar automatico"] });
    const { deps, chamadas } = criarDeps({ raiz, cenario });
    dublarLegado(deps, { modelo, containers }, chamadas);
    const executar = deps.executar;
    let hashEfetivo = hashBanco;
    const provas = [];
    deps.executar = (comando, args, opcoes) => {
      if (comando === "docker" && args.includes("--hash")) return ok(`db ${hashEfetivo}\n`);
      if (comando === "docker" && args[0] === "exec" && args.includes("sh"))
        return ok(`${pgdataReal}\n.`);
      if (comando === "docker" && args.includes("psql")) {
        assert.ok(args.at(-1).startsWith("BEGIN READ ONLY;"));
        provas.push(args);
        return ok(
          JSON.stringify({
            cluster: "42",
            oid: "1024",
            diretorioDados: pgdataReal,
            incompletas: 0,
            ledger: "e".repeat(64),
          }),
        );
      }
      return executar(comando, args, opcoes);
    };
    return {
      deps,
      chamadas,
      identidade,
      bancoId,
      provas,
      hashBanco,
      mudarHash: (hash) => {
        hashEfetivo = hash;
      },
      consultas: () => provas.length,
    };
  }

  it("preserva os overlays de logs no par adotado e valida as pontes no modo sistema", () => {
    const { raiz, config, adocaoManutencao: alvo } = alvoExistente();
    const inicial = dublarAlvoAdotado(raiz, alvo);
    const publicadoInicial = executarCli(argumentosExecutor(["--config", config]), inicial.deps);
    assert.equal(publicadoInicial.codigo, 0, JSON.stringify(publicadoInicial.json?.erros));

    const arquivos = [
      "compose.yml",
      "compose.servidor.yml",
      "compose.servidor-proxy-host.yml",
      "compose.observabilidade.yml",
      "compose.logs.yml",
      "compose.logs-proxy-host.yml",
    ];
    for (const arquivo of arquivos) {
      const caminho = path.join(alvo.diretorioCompose, arquivo);
      if (!fs.existsSync(caminho)) escrever(caminho, "services: {}\n", 0o644);
    }
    const ops = path.join(alvo.diretorioConfig, "ops.env");
    fs.appendFileSync(
      ops,
      [
        "PROXY_MODO=sistema",
        "PROXY_HOST_PORTA=18080",
        `COMPOSE_ARQUIVOS=${arquivos.join(":")}`,
        "GRAFANA_PORTA=3901",
        `GRAFANA_ADMIN_SENHA_ARQUIVO=${path.join(alvo.diretorioConfig, "grafana-admin.password")}`,
        `GRAFANA_SECRET_KEY_ARQUIVO=${path.join(alvo.diretorioConfig, "grafana-secret.key")}`,
        `LOGS_PROXY_EXTERNO_DIR=${path.join(alvo.diretorioConfig, "logs-proxy-externo")}`,
        "",
      ].join("\n"),
    );
    const atualizado = dublarAlvoAdotado(raiz, alvo, {
      arquivos,
      ajustarModelo(modelo) {
        modelo.services.app.ports = [
          { host_ip: "127.0.0.1", published: "18080", target: 3000, protocol: "tcp" },
        ];
        modelo.services["prometheus-ui"] = {
          ports: [{ host_ip: "127.0.0.1", published: "9090", target: 9090, protocol: "tcp" }],
        };
        modelo.services["grafana-ui"] = {
          ports: [{ host_ip: "127.0.0.1", published: "3901", target: 3000, protocol: "tcp" }],
        };
      },
    });

    const chamadasAntesDaPrevia = atualizado.chamadas.length;
    const previa = executarCli(
      ["executor", "--modo-teste", "--json", "--simular", "--config", config, "--somente-config"],
      atualizado.deps,
    );
    assert.equal(previa.codigo, 0, JSON.stringify(previa.json?.erros));
    assert.deepEqual(previa.json.etapas[0].detalhes.configuracao.arquivosCompose, arquivos);
    assert.equal(atualizado.chamadas.length, chamadasAntesDaPrevia);
    assert.equal(
      atualizado.chamadas.some(({ comando }) => comando === "docker"),
      false,
    );

    const rotas = caminhosExecutor(raiz, alvo);
    const versaoAnterior = path.basename(fs.realpathSync(rotas.atual));
    const publicacao = executarCli(
      argumentosExecutor(["--config", config, "--somente-config"]),
      atualizado.deps,
    );
    assert.equal(publicacao.codigo, 0, JSON.stringify(publicacao.json?.erros));
    assert.notEqual(path.basename(fs.realpathSync(rotas.atual)), versaoAnterior);
    const ativo = JSON.parse(fs.readFileSync(rotas.atualConfig, "utf8"));
    assert.deepEqual(ativo.arquivosCompose, arquivos);
    const chamadaModelo = atualizado.chamadas.find(
      ({ comando, argumentos }) =>
        comando === "docker" &&
        argumentos[0] === "compose" &&
        argumentos.includes("config") &&
        argumentos.includes("--profile") &&
        argumentos.includes("*"),
    );
    assert.ok(chamadaModelo, "o executor deve renderizar o modelo com todos os perfis");
    for (const arquivo of arquivos) {
      assert.ok(
        chamadaModelo.argumentos.includes(path.join(alvo.diretorioCompose, arquivo)),
        `o modelo do executor deve incluir ${arquivo}`,
      );
    }
  });

  it("publica somente o par do projeto adotado e recusa divergência do modelo db", () => {
    const { raiz, caminhos, config, adocaoManutencao: alvo } = alvoExistente();
    const { deps, chamadas, hashBanco, mudarHash, consultas } = dublarAlvoAdotado(raiz, alvo);
    const cmd = argumentosExecutor(["--config", config]);
    const rotas = caminhosExecutor(raiz, alvo);
    mudarHash("a".repeat(64));
    const recusado = executarCli(cmd, deps);
    assert.match(recusado.json.erros[0].mensagem, /modelo renderizado de db/);
    assert.equal(fs.existsSync(rotas.atual), false);
    mudarHash(hashBanco);
    const publicado = executarCli(cmd, deps);
    assert.equal(publicado.codigo, 0, JSON.stringify(publicado.json?.erros));
    assert.ok(fs.lstatSync(rotas.atual).isSymbolicLink());
    assert.equal(consultas(), 3);
    assert.equal(fs.existsSync(caminhosExecutor(raiz).atual), false);
    assert.equal(fs.existsSync(path.join(raiz, "etc/cron.d/frequenciapp-escola-teste")), false);
    assert.match(fs.readFileSync(caminhos.estado, "utf8"), /registro de outra instalação/);
    assert.equal(
      chamadas.some(({ argumentos }) => argumentos.includes("up") || argumentos.includes("down")),
      false,
    );
  });

  for (const [mudanca, motivo] of [
    ["ledger", /cluster, o banco ou o histórico mudaram.*promoção/],
    ["env-files", /identidade ou os env-files do alvo mudaram/],
  ]) {
    it(`recusa promoção do par adotado com mudança de ${mudanca} durante a validação`, () => {
      const { raiz, config, adocaoManutencao: alvo } = alvoExistente();
      const { deps, consultas } = dublarAlvoAdotado(raiz, alvo);
      const cmd = argumentosExecutor(["--config", config]);
      const publicado = executarCli(cmd, deps);
      assert.equal(publicado.codigo, 0, JSON.stringify(publicado.json?.erros));
      const rotas = caminhosExecutor(raiz, alvo);
      const anterior = fs.readlinkSync(rotas.atual);
      const configAnterior = fs.readFileSync(rotas.atualConfig);
      const consultasAnteriores = consultas();
      const ops = path.join(alvo.diretorioConfig, "ops.env");
      const opsOriginal = fs.readFileSync(ops);
      const executar = deps.executar;
      let consultasNaValidacao;
      deps.executar = (comando, args, opcoes) => {
        const resposta = executar(comando, args, opcoes);
        if (
          comando.endsWith("frequenciapp-manutencao") &&
          args[0] === "backup" &&
          args.includes("--simular")
        ) {
          assert.equal(resposta.status, 0);
          consultasNaValidacao = consultas() - consultasAnteriores;
          if (mudanca === "env-files") fs.appendFileSync(ops, "\n# revisão da fixture\n");
        }
        if (mudanca === "ledger" && consultasNaValidacao !== undefined && args.includes("psql")) {
          return ok(JSON.stringify({ ...JSON.parse(resposta.stdout), ledger: "f".repeat(64) }));
        }
        return resposta;
      };
      const reconfigurar = [...cmd, "--somente-config", "--ref-atualizacao", "origin/novo"];
      const recusado = executarCli(reconfigurar, deps);
      assert.equal(consultasNaValidacao, 2);
      assert.equal(recusado.codigo, 7, JSON.stringify(recusado.json?.erros));
      assert.match(recusado.json.erros[0].mensagem, motivo);
      assert.equal(fs.readlinkSync(rotas.atual), anterior);
      assert.deepEqual(fs.readFileSync(rotas.atualConfig), configAnterior);

      deps.executar = executar;
      fs.writeFileSync(ops, opsOriginal);
      const aceito = executarCli(reconfigurar, deps);
      assert.equal(aceito.codigo, 0, JSON.stringify(aceito.json?.erros));
      assert.notEqual(fs.readlinkSync(rotas.atual), anterior);
    });
  }

  function prepararConfiguracaoMigrada(raiz, alvoAtual, { montagemBackup } = {}) {
    const base = path.dirname(alvoAtual.diretorioConfig);
    const diretorioConfig = path.join(base, "config-nova");
    const diretorioEstado = path.join(base, "estado-novo");
    fs.mkdirSync(diretorioConfig, { recursive: true, mode: 0o700 });
    fs.mkdirSync(diretorioEstado, { recursive: true, mode: 0o700 });
    fs.cpSync(alvoAtual.diretorioConfig, diretorioConfig, { recursive: true });
    fs.chmodSync(diretorioConfig, 0o700);
    const ops = path.join(diretorioConfig, "ops.env");
    const texto = fs
      .readFileSync(ops, "utf8")
      .replaceAll(alvoAtual.diretorioConfig, diretorioConfig)
      .replace(/^ESTADO_DIR=.*$/m, `ESTADO_DIR=${diretorioEstado}`);
    escrever(ops, texto, 0o600);
    const adocaoManutencao = {
      ...alvoAtual,
      diretorioConfig,
      diretorioEstado,
      ...(montagemBackup !== undefined ? { montagemBackup } : {}),
    };
    const config = path.join(raiz, "adocao-nova.json");
    escrever(config, JSON.stringify({ adocaoManutencao }));
    return { config, adocaoManutencao, diretorioConfig, diretorioEstado };
  }

  function parAdotado(raiz, alvo, prepararDeps = () => {}) {
    const { deps, consultas } = dublarAlvoAdotado(raiz, alvo);
    prepararDeps(deps);
    const publicado = executarCli(
      argumentosExecutor(["--config", path.join(raiz, "adocao.json")]),
      deps,
    );
    assert.equal(publicado.codigo, 0, JSON.stringify(publicado.json?.erros));
    const rotas = caminhosExecutor(raiz, alvo);
    const anterior = path.basename(fs.realpathSync(rotas.atual));
    const configuracao = JSON.parse(fs.readFileSync(rotas.atualConfig, "utf8"));
    return { deps, consultas, rotas, anterior, configuracao };
  }

  it("realoca os env-files de um par adotado somente com --migrar-configuracao", () => {
    const { raiz, adocaoManutencao: alvo } = alvoExistente();
    const inicial = parAdotado(raiz, alvo);
    const nova = prepararConfiguracaoMigrada(raiz, alvo);
    const { deps, consultas } = dublarAlvoAdotado(raiz, nova.adocaoManutencao);
    const base = ["executor", "--modo-teste", "--json", "--config", nova.config];
    const recusado = executarCli([...base, "--simular"], deps);
    assert.equal(recusado.codigo, 7, JSON.stringify(recusado.json?.erros));
    assert.match(recusado.json.erros[0].mensagem, /vinculado a outra instalação/i);
    assert.equal(
      fs.realpathSync(inicial.rotas.atual),
      path.join(inicial.rotas.versoes, inicial.anterior),
    );

    const previa = executarCli([...base, "--simular", "--migrar-configuracao"], deps);
    assert.equal(previa.codigo, 0, JSON.stringify(previa.json?.erros));
    const prevista = previa.json.etapas[0].detalhes.configuracao;
    assert.equal(prevista.arquivoEnvCompose, path.join(nova.diretorioConfig, "app.env"));
    assert.equal(prevista.arquivoEnvOperacao, path.join(nova.diretorioConfig, "ops.env"));
    assert.equal(prevista.diretorioEstado, inicial.configuracao.diretorioEstado);
    assert.equal(prevista.caminhoTrava, inicial.configuracao.caminhoTrava);
    assert.equal(prevista.diretorioBackup, inicial.configuracao.diretorioBackup);
    assert.deepEqual(prevista.atualizacao, inicial.configuracao.atualizacao);
    assert.equal(consultas(), 0);

    const publicado = executarCli([...base, "--sim", "--migrar-configuracao"], deps);
    assert.equal(publicado.codigo, 0, JSON.stringify(publicado.json?.erros));
    const ativa = caminhosExecutor(raiz, nova.adocaoManutencao);
    const atual = JSON.parse(fs.readFileSync(ativa.atualConfig, "utf8"));
    assert.equal(atual.arquivoEnvCompose, path.join(nova.diretorioConfig, "app.env"));
    assert.equal(atual.arquivoEnvOperacao, path.join(nova.diretorioConfig, "ops.env"));
    assert.equal(atual.diretorioEstado, inicial.configuracao.diretorioEstado);
    assert.equal(atual.caminhoTrava, inicial.configuracao.caminhoTrava);
    assert.equal(atual.diretorioBackup, inicial.configuracao.diretorioBackup);
    assert.deepEqual(atual.atualizacao, inicial.configuracao.atualizacao);
    assert.equal(fs.readdirSync(ativa.versoes).length, 2);
  });

  it("recusa mudar outro campo do par durante a migração de configuração", () => {
    const { raiz, adocaoManutencao: alvo } = alvoExistente();
    parAdotado(raiz, alvo);

    const montagemAlterada = prepararConfiguracaoMigrada(raiz, alvo, {
      montagemBackup: {
        diretorio: alvo.montagemBackup.diretorio,
        uuid: "00000000-0000-0000-0000-000000000001",
      },
    });
    const montagemDeps = dublarAlvoAdotado(raiz, montagemAlterada.adocaoManutencao).deps;
    const recusaMontagem = executarCli(
      [
        "executor",
        "--modo-teste",
        "--json",
        "--simular",
        "--config",
        montagemAlterada.config,
        "--migrar-configuracao",
      ],
      montagemDeps,
    );
    assert.equal(recusaMontagem.codigo, 7, JSON.stringify(recusaMontagem.json?.erros));
    assert.match(
      recusaMontagem.json.erros[0].mensagem,
      /só pode alterar os arquivos de ambiente e os caminhos/i,
    );

    const politica = prepararConfiguracaoMigrada(raiz, alvo, {});
    const politicaDeps = dublarAlvoAdotado(raiz, politica.adocaoManutencao).deps;
    const recusaPolitica = executarCli(
      [
        "executor",
        "--modo-teste",
        "--json",
        "--simular",
        "--config",
        politica.config,
        "--migrar-configuracao",
        "--habilitar-atualizacoes",
      ],
      politicaDeps,
    );
    assert.equal(recusaPolitica.codigo, 7, JSON.stringify(recusaPolitica.json?.erros));
    assert.match(
      recusaPolitica.json.erros[0].mensagem,
      /só pode alterar os arquivos de ambiente e os caminhos/i,
    );
  });

  function saidaChaveGpg(primario, cifra) {
    const chave = (tipo, capacidades) =>
      [tipo, "u", "", "", "", "", "0", "", "", "", "", capacidades].join(":");
    return [
      chave("pub", "sc"),
      `fpr:::::::::${primario}:`,
      chave("sub", "e"),
      `fpr:::::::::${cifra}:`,
    ].join("\n");
  }

  function comGpg(deps, saida) {
    const executar = deps.executar;
    deps.executar = (comando, args, opcoes) => {
      if (path.basename(String(comando)) !== "gpg") return executar(comando, args, opcoes);
      assert.ok(args.includes("--show-keys"));
      return ok(saida);
    };
  }

  function configurarGpgInicial(alvo, primario, cifra) {
    const ops = path.join(alvo.diretorioConfig, "ops.env");
    const texto = fs
      .readFileSync(ops, "utf8")
      .replace("BACKUP_CRIPTOGRAFIA=age", "BACKUP_CRIPTOGRAFIA=gpg")
      .replace(/^BACKUP_AGE_DESTINATARIOS=.*\n?/gm, "")
      .replace(/^BACKUP_AGE_DESTINATARIOS_SHA256=.*\n?/gm, "");
    const arquivo = path.join(alvo.diretorioConfig, "backup-publica.asc");
    escrever(arquivo, "-----BEGIN PGP PUBLIC KEY BLOCK-----\nchave-sintetica\n", 0o600);
    escrever(
      ops,
      `${texto}BACKUP_GPG_DESTINATARIO=${primario}\nBACKUP_GPG_FINGERPRINT=${primario}\nBACKUP_GPG_CHAVE_PUBLICA=${arquivo}\n`,
      0o600,
    );
    return { arquivo, primario, cifra };
  }

  function configurarRcloneInicial(alvo) {
    const ops = path.join(alvo.diretorioConfig, "ops.env");
    const arquivo = path.join(alvo.diretorioConfig, "rclone.conf");
    escrever(arquivo, "[destino]\ntype = local\n", 0o600);
    fs.appendFileSync(ops, `BACKUP_REMOTO=destino:copias/banco\nBACKUP_RCLONE_CONFIG=${arquivo}\n`);
    return arquivo;
  }

  it("realoca a chave pública GPG na migração de configuração", () => {
    const primario = "A".repeat(40);
    const cifra = "B".repeat(40);
    const { raiz, adocaoManutencao: alvo } = alvoExistente();
    const chave = configurarGpgInicial(alvo, primario, cifra);
    const inicial = parAdotado(raiz, alvo, (deps) => comGpg(deps, saidaChaveGpg(primario, cifra)));
    assert.equal(inicial.configuracao.cifra.tipo, "gpg");
    assert.equal(inicial.configuracao.cifra.arquivoChavePublica, chave.arquivo);

    const nova = prepararConfiguracaoMigrada(raiz, alvo);
    const chaveNova = path.join(nova.diretorioConfig, "backup-publica.asc");
    assert.equal(fs.readFileSync(chaveNova, "utf8"), fs.readFileSync(chave.arquivo, "utf8"));
    const { deps } = dublarAlvoAdotado(raiz, nova.adocaoManutencao);
    comGpg(deps, saidaChaveGpg(primario, cifra));
    const base = ["executor", "--modo-teste", "--json", "--config", nova.config];

    const previa = executarCli([...base, "--simular", "--migrar-configuracao"], deps);
    assert.equal(previa.codigo, 0, JSON.stringify(previa.json?.erros));
    const prevista = previa.json.etapas[0].detalhes.configuracao;
    assert.deepEqual(prevista.cifra, {
      tipo: "gpg",
      destinatario: `${cifra}!`,
      arquivoChavePublica: chaveNova,
    });

    const publicado = executarCli([...base, "--sim", "--migrar-configuracao"], deps);
    assert.equal(publicado.codigo, 0, JSON.stringify(publicado.json?.erros));
    const ativa = JSON.parse(
      fs.readFileSync(caminhosExecutor(raiz, nova.adocaoManutencao).atualConfig, "utf8"),
    );
    assert.deepEqual(ativa.cifra, {
      tipo: "gpg",
      destinatario: `${cifra}!`,
      arquivoChavePublica: chaveNova,
    });
    assert.equal(JSON.stringify(ativa).includes(chave.arquivo), false);
  });

  it("recusa chave pública GPG diferente na migração de configuração", () => {
    const primario = "A".repeat(40);
    const cifra = "B".repeat(40);
    const { raiz, adocaoManutencao: alvo } = alvoExistente();
    configurarGpgInicial(alvo, primario, cifra);
    parAdotado(raiz, alvo, (deps) => comGpg(deps, saidaChaveGpg(primario, cifra)));
    const nova = prepararConfiguracaoMigrada(raiz, alvo);
    escrever(
      path.join(nova.diretorioConfig, "backup-publica.asc"),
      "-----BEGIN PGP PUBLIC KEY BLOCK-----\noutra-chave-sintetica\n",
      0o600,
    );
    const { deps } = dublarAlvoAdotado(raiz, nova.adocaoManutencao);
    comGpg(deps, saidaChaveGpg(primario, cifra));
    const recusado = executarCli(
      [
        "executor",
        "--modo-teste",
        "--json",
        "--simular",
        "--config",
        nova.config,
        "--migrar-configuracao",
      ],
      deps,
    );
    assert.equal(recusado.codigo, 7, JSON.stringify(recusado.json?.erros));
    assert.match(recusado.json.erros[0].mensagem, /A chave pública GPG mudou de conteúdo/i);
  });

  it("realoca o arquivo do rclone preenchido na migração de configuração", () => {
    const { raiz, adocaoManutencao: alvo } = alvoExistente();
    const arquivo = configurarRcloneInicial(alvo);
    const inicial = parAdotado(raiz, alvo);
    assert.equal(inicial.configuracao.arquivoRclone, arquivo);
    assert.equal(inicial.configuracao.remoto, "destino:copias/banco");

    const nova = prepararConfiguracaoMigrada(raiz, alvo);
    const arquivoNovo = path.join(nova.diretorioConfig, "rclone.conf");
    const { deps } = dublarAlvoAdotado(raiz, nova.adocaoManutencao);
    const base = ["executor", "--modo-teste", "--json", "--config", nova.config];
    const previa = executarCli([...base, "--simular", "--migrar-configuracao"], deps);
    assert.equal(previa.codigo, 0, JSON.stringify(previa.json?.erros));
    const prevista = previa.json.etapas[0].detalhes.configuracao;
    assert.equal(prevista.arquivoRclone, arquivoNovo);
    assert.equal(prevista.remoto, "destino:copias/banco");

    const publicado = executarCli([...base, "--sim", "--migrar-configuracao"], deps);
    assert.equal(publicado.codigo, 0, JSON.stringify(publicado.json?.erros));
    const ativa = JSON.parse(
      fs.readFileSync(caminhosExecutor(raiz, nova.adocaoManutencao).atualConfig, "utf8"),
    );
    assert.equal(ativa.arquivoRclone, arquivoNovo);
    assert.equal(ativa.remoto, "destino:copias/banco");
    assert.equal(JSON.stringify(ativa).includes(arquivo), false);
  });

  it("recusa arquivo do rclone com conteúdo diferente na migração de configuração", () => {
    const { raiz, adocaoManutencao: alvo } = alvoExistente();
    configurarRcloneInicial(alvo);
    parAdotado(raiz, alvo);
    const nova = prepararConfiguracaoMigrada(raiz, alvo);
    escrever(path.join(nova.diretorioConfig, "rclone.conf"), "[outro]\ntype = local\n", 0o600);
    const { deps } = dublarAlvoAdotado(raiz, nova.adocaoManutencao);
    const recusado = executarCli(
      [
        "executor",
        "--modo-teste",
        "--json",
        "--simular",
        "--config",
        nova.config,
        "--migrar-configuracao",
      ],
      deps,
    );
    assert.equal(recusado.codigo, 7, JSON.stringify(recusado.json?.erros));
    assert.match(recusado.json.erros[0].mensagem, /O arquivo do rclone mudou de conteúdo/i);
  });

  it("recusa PGDATA fora da montagem registrada sem consultar o ledger", () => {
    const { raiz, config, adocaoManutencao: alvo } = alvoExistente();
    const { deps, consultas, chamadas } = dublarAlvoAdotado(raiz, alvo, {
      pgdata: "/var/lib/postgresql/data-vizinho",
    });
    const resultado = executarCli(argumentosExecutor(["--config", config]), deps);
    assert.equal(resultado.codigo, 7, JSON.stringify(resultado.json?.erros));
    assert.match(resultado.json.erros[0].mensagem, /PGDATA.*montagem/);
    assert.equal(consultas(), 0);
    assert.ok(chamadas.every(({ argumentos }) => argumentos[0] !== "run"));
    assert.equal(fs.existsSync(caminhosExecutor(raiz, alvo).base), false);
  });

  it("confere o ledger do schema efetivo no contêiner do banco inspecionado", () => {
    const { raiz, config, adocaoManutencao: alvo } = alvoExistente();
    const { deps, bancoId, provas } = dublarAlvoAdotado(raiz, alvo, {
      pgdata: "/var/lib/postgresql/data/cluster",
      schema: "Turmas",
    });
    const resultado = executarCli(argumentosExecutor(["--config", config]), deps);
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
    assert.equal(provas.length, 3);
    for (const args of provas) {
      assert.match(args.at(-1), /\bFROM (?:ONLY )?"Turmas"\._prisma_migrations\b/);
      assert.deepEqual(args.slice(0, 3), ["exec", bancoId, "psql"]);
      assert.equal(args[args.indexOf("-d") + 1], "frequencia");
    }
  });

  it("confirma a adoção sem depender do par padrão inválido de outro alvo", () => {
    const { raiz, config, adocaoManutencao: alvo } = alvoExistente();
    const padrao = caminhosExecutor(raiz).atualConfig;
    const invalido = "par de outra instalação, não deve ser interpretado\n";
    escrever(padrao, invalido);
    const { deps } = dublarAlvoAdotado(raiz, alvo);
    const resultado = executarCli(argumentosExecutor(["--config", config]), deps);
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
    assert.ok(fs.lstatSync(caminhosExecutor(raiz, alvo).atual).isSymbolicLink());
    assert.equal(fs.readFileSync(padrao, "utf8"), invalido);
  });

  function alvoComAgendador({ agenda = false, nomeConfig, semDiretoriosLegados = false } = {}) {
    const {
      raiz,
      caminhos,
      config,
      adocaoManutencao: alvo,
    } = alvoExistente(nomeConfig, {
      semDiretoriosLegados,
    });
    fs.chmodSync(path.join(raiz, "etc"), 0o755);
    fs.appendFileSync(path.join(alvo.diretorioConfig, "ops.env"), `AGENDA_HABILITADA=${agenda}\n`);
    const scripts = path.join(alvo.diretorioCompose, "scripts/servidor");
    const { deps, chamadas, identidade } = dublarAlvoAdotado(raiz, alvo);
    const rotas = caminhosExecutor(raiz, alvo);
    const cron = path.join(raiz, "etc/cron.d", `frequenciapp-${alvo.projeto}`);
    const logrotate = path.join(raiz, "etc/logrotate.d", `frequenciapp-${alvo.projeto}`);
    const principal = path.join(raiz, "etc/logrotate.conf");
    escrever(principal, `weekly\nrotate 4\ncreate\ninclude ${path.dirname(logrotate)}\n`, 0o644);
    let crontabLegado = "";
    const detectar = deps.detectarBasico;
    deps.detectarBasico = () => ({ ...detectar(), iniciador: "openrc" });
    deps.comandoExiste = (nome) =>
      ["cron", "crontab", "id", "rc-service", "timedatectl"].includes(nome);
    const executar = deps.executar;
    deps.executar = (comando, args, opcoes) => {
      if (comando === "logrotate") {
        assert.deepEqual(args, ["-d", "-s", "/dev/null", principal]);
        return spawnSync(comando, args, { ...opcoes, encoding: "utf8" });
      }
      if (comando === "crontab") return ok(args[1] === "escola" ? crontabLegado : "");
      if (comando === "timedatectl") return ok("Timezone=America/Fortaleza\n");
      if (comando === "rc-service")
        return args.includes("cron") ? ok(" * status: started\n") : falha();
      if (comando === "/usr/bin/setpriv") return ok();
      if (path.basename(comando) === "frequenciapp-manutencao" && args[0] === "situacao") {
        return respostaJson("situacao", { config: args[args.indexOf("--config") + 1] });
      }
      return executar(comando, args, opcoes);
    };
    const publicado = executarCli(argumentosExecutor(["--config", config]), deps);
    assert.equal(publicado.codigo, 0, JSON.stringify(publicado.json?.erros));
    assert.equal(fs.existsSync(cron), false);
    const par = JSON.parse(fs.readFileSync(path.join(rotas.atual, "manutencao.json"), "utf8"));
    escrever(par.caminhoTrava, "");
    const travaLegada = path.join(caminhos.lockDir, `operacoes-${identidade.trava}.lock`);
    escrever(travaLegada, "");
    // Somente a publicação do par usa dublê da trava; o agendador abre os dois inodes.
    delete deps.adquirirTravaManutencao;
    const args = [
      "agendador",
      "--modo-teste",
      "--json",
      "--config",
      config,
      "--estagio-cron",
      "final",
    ];
    return {
      raiz,
      caminhos,
      alvo,
      scripts,
      deps,
      chamadas,
      rotas,
      cron,
      logrotate,
      args,
      par,
      travaLegada,
      definirCrontab: (texto) => {
        crontabLegado = texto;
      },
    };
  }

  const OPCOES_ROTACAO = [
    "weekly",
    "rotate 12",
    "compress",
    "delaycompress",
    "missingok",
    "notifempty",
    "copytruncate",
  ];

  function regraLogrotate(alvos) {
    return `${alvos.join("\n")} {\n${OPCOES_ROTACAO.map((linha) => `    ${linha}`).join("\n")}\n}\n`;
  }

  it("preserva a regra legada compatível e publica apenas os logs do executor", () => {
    const { raiz, caminhos, alvo, deps, cron, logrotate, args } = alvoComAgendador();
    const legado = path.join(raiz, "etc/logrotate.d/frequenciapp");
    const conteudoLegado = regraLogrotate([`${caminhos.logDir}/*.log`]);
    escrever(legado, conteudoLegado, 0o644);
    escrever(path.join(caminhos.logDir, "agenda.log"), "saida sintetica\n", 0o600);

    const previa = executarCli([...args, "--simular"], deps);
    assert.equal(previa.codigo, 0, JSON.stringify(previa.json?.erros));
    assert.equal(fs.existsSync(cron), false);
    assert.equal(fs.existsSync(logrotate), false);
    assert.equal(fs.readFileSync(legado, "utf8"), conteudoLegado);

    const confirmacao = executarCli([...args, "--sim"], deps);
    assert.equal(confirmacao.codigo, 0, JSON.stringify(confirmacao.json?.erros));
    const conteudoNovo = fs.readFileSync(logrotate, "utf8");
    assert.match(conteudoNovo, new RegExp(`frequenciapp-${alvo.projeto}-backup\\.log`));
    assert.match(conteudoNovo, new RegExp(`frequenciapp-${alvo.projeto}-atualizar\\.log`));
    assert.ok(!conteudoNovo.includes(`${caminhos.logDir}/*.log`));
    assert.equal(fs.readFileSync(legado, "utf8"), conteudoLegado);

    const repeticao = executarCli([...args, "--sim"], deps);
    assert.equal(repeticao.codigo, 0, JSON.stringify(repeticao.json?.erros));
    assert.equal(fs.readFileSync(logrotate, "utf8"), conteudoNovo);
    assert.equal(fs.readFileSync(legado, "utf8"), conteudoLegado);

    const binario = ["/usr/sbin/logrotate", "/usr/local/sbin/logrotate", "logrotate"].find(
      (caminho) => {
        const sonda = spawnSync(caminho, ["--version"], { encoding: "utf8" });
        return sonda.status === 0;
      },
    );
    assert.ok(binario, "logrotate não está disponível no ambiente de teste.");
    const configuracao = path.join(raiz, "etc/logrotate.conf");
    const estado = path.join(raiz, "logrotate.status");
    const logs = [
      path.join(caminhos.logDir, "agenda.log"),
      path.join(caminhos.logDir, "backup-planilhas.log"),
      path.join(raiz, "var/log", `frequenciapp-${alvo.projeto}-backup.log`),
      path.join(raiz, "var/log", `frequenciapp-${alvo.projeto}-atualizar.log`),
    ];
    for (const log of logs) escrever(log, "saida sintetica\n");
    const depuracao = spawnSync(binario, ["-d", "-s", estado, configuracao], { encoding: "utf8" });
    assert.equal(depuracao.status, 0, depuracao.stderr || depuracao.stdout);
    assert.doesNotMatch(`${depuracao.stdout}\n${depuracao.stderr}`, /duplicate log entry/i);
    assert.equal(fs.existsSync(estado), false);
    for (const log of logs) assert.equal(fs.existsSync(`${log}.1`), false);

    const rotacao = spawnSync(binario, ["-f", "-s", estado, configuracao], { encoding: "utf8" });
    assert.equal(rotacao.status, 0, rotacao.stderr || rotacao.stdout);
    for (const log of logs) {
      assert.equal(fs.readFileSync(log, "utf8"), "");
      assert.equal(fs.readFileSync(`${log}.1`, "utf8"), "saida sintetica\n");
    }
    assert.equal(fs.readFileSync(legado, "utf8"), conteudoLegado);
    assert.equal(fs.readFileSync(logrotate, "utf8"), conteudoNovo);
  });

  it("retoma a adoção quando a rotação nova fica visível e o cron falha", () => {
    const { raiz, caminhos, deps, cron, logrotate, args } = alvoComAgendador();
    const legado = path.join(raiz, "etc/logrotate.d/frequenciapp");
    const conteudoLegado = regraLogrotate([`${caminhos.logDir}/*.log`]);
    escrever(legado, conteudoLegado, 0o644);
    let falhou = false;
    deps.gravarArquivoAtomico = (caminho, conteudo, opcoes) => {
      if (!falhou && caminho === cron) {
        falhou = true;
        throw new Error("falha sintética na gravação do cron");
      }
      return gravarArquivoAtomico(caminho, conteudo, opcoes);
    };
    const primeira = executarCli([...args, "--sim"], deps);
    assert.equal(primeira.codigo, 7, JSON.stringify(primeira.json?.erros));
    assert.match(primeira.json.erros[0].mensagem, /arquivo pode já ter sido trocado/);
    assert.equal(falhou, true);
    assert.equal(fs.existsSync(cron), false);
    assert.ok(fs.existsSync(logrotate));
    const rotacaoNova = fs.readFileSync(logrotate, "utf8");
    assert.equal(fs.readFileSync(legado, "utf8"), conteudoLegado);

    const retomada = executarCli([...args, "--sim"], deps);
    assert.equal(retomada.codigo, 0, JSON.stringify(retomada.json?.erros));
    assert.ok(fs.existsSync(cron));
    assert.equal(fs.readFileSync(logrotate, "utf8"), rotacaoNova);
    assert.equal(fs.readFileSync(legado, "utf8"), conteudoLegado);
  });

  it("distingue o cron novo visível de uma colisão no destino após publicar a rotação", () => {
    for (const colisao of [false, true]) {
      const { deps, cron, logrotate, args } = alvoComAgendador();
      const alheio = "30 2 * * * root /srv/projeto-vizinho/backup.sh\n";
      let agendaVista;
      deps.gravarArquivoAtomico = (caminho, conteudo, opcoes) => {
        if (caminho !== cron) return gravarArquivoAtomico(caminho, conteudo, opcoes);
        assert.ok(fs.existsSync(logrotate));
        if (colisao) {
          escrever(cron, alheio, 0o644);
          return gravarArquivoAtomico(caminho, conteudo, opcoes);
        }
        agendaVista = conteudo;
        gravarArquivoAtomico(caminho, conteudo, opcoes);
        throw new Error("falha sintética depois de publicar o cron");
      };
      const primeira = executarCli([...args, "--sim"], deps);
      assert.equal(primeira.codigo, 7, JSON.stringify(primeira.json?.erros));
      assert.match(primeira.json.erros[0].mensagem, /arquivo pode já ter sido trocado/);
      assert.equal(fs.readFileSync(cron, "utf8"), colisao ? alheio : agendaVista);
      if (colisao) {
        const recusado = executarCli([...args, "--sim"], deps);
        assert.equal(recusado.codigo, 7, JSON.stringify(recusado.json?.erros));
        assert.match(recusado.json.erros[0].mensagem, /destino do cron já pertence a outra agenda/);
        assert.equal(fs.readFileSync(cron, "utf8"), alheio);
      }
    }
  });

  it("recusa sobreposição de logrotate vizinha ou legada incompatível antes de publicar", () => {
    {
      const { raiz, alvo, deps, cron, logrotate, args } = alvoComAgendador();
      const vizinho = path.join(raiz, "etc/logrotate.d/vizinho");
      const conteudo = regraLogrotate([
        path.join(raiz, "var/log", `frequenciapp-${alvo.projeto}-backup.log`),
      ]);
      escrever(vizinho, conteudo, 0o644);
      for (const modo of ["--simular", "--sim"]) {
        const resultado = executarCli([...args, modo], deps);
        assert.equal(resultado.codigo, 7, JSON.stringify(resultado.json?.erros));
        assert.match(resultado.json.erros[0].mensagem, /rotação existente de logs sobrepõe/i);
      }
      assert.equal(fs.existsSync(cron), false);
      assert.equal(fs.existsSync(logrotate), false);
      assert.equal(fs.readFileSync(vizinho, "utf8"), conteudo);
    }
    {
      const { raiz, caminhos, deps, cron, logrotate, args } = alvoComAgendador();
      const legado = path.join(raiz, "etc/logrotate.d/frequenciapp");
      const conteudo = `${caminhos.logDir}/*.log {\n    weekly\n    rotate 3\n}\n`;
      escrever(legado, conteudo, 0o644);
      escrever(path.join(caminhos.logDir, "agenda.log"), "saida sintetica\n");
      for (const modo of ["--simular", "--sim"]) {
        const resultado = executarCli([...args, modo], deps);
        assert.equal(resultado.codigo, 7, JSON.stringify(resultado.json?.erros));
        assert.match(resultado.json.erros[0].mensagem, /rotação existente de logs sobrepõe/i);
      }
      assert.equal(fs.existsSync(cron), false);
      assert.equal(fs.existsSync(logrotate), false);
      assert.equal(fs.readFileSync(legado, "utf8"), conteudo);
    }
  });

  it("não confunde um único log legado com a cobertura integral do diretório", () => {
    const { raiz, caminhos, deps, cron, logrotate, args } = alvoComAgendador();
    const legado = path.join(raiz, "etc/logrotate.d/frequenciapp");
    const conteudo = regraLogrotate([path.join(caminhos.logDir, "agenda.log")]);
    escrever(legado, conteudo, 0o644);
    for (const modo of ["--simular", "--sim"]) {
      const resultado = executarCli([...args, modo], deps);
      assert.equal(resultado.codigo, 7, JSON.stringify(resultado.json?.erros));
      assert.equal(fs.existsSync(cron), false);
      assert.equal(fs.existsSync(logrotate), false);
      assert.equal(fs.readFileSync(legado, "utf8"), conteudo);
    }
  });

  it("recusa sobreposição ativa na configuração principal e em inclusão não suportada", () => {
    for (const indireta of [false, true]) {
      const { raiz, caminhos, deps, cron, logrotate, args } = alvoComAgendador();
      const principal = path.join(raiz, "etc/logrotate.conf");
      const secundaria = path.join(raiz, "etc/adicional.conf");
      const regra = regraLogrotate([`${caminhos.logDir}/*.log`]);
      escrever(secundaria, regra, 0o644);
      fs.appendFileSync(principal, indireta ? `include ${secundaria}\n` : regra);
      const texto = fs.readFileSync(principal, "utf8");
      for (const modo of ["--simular", "--sim"]) {
        const resultado = executarCli([...args, modo], deps);
        assert.equal(resultado.codigo, 7, JSON.stringify(resultado.json?.erros));
        assert.equal(fs.existsSync(cron), false);
        assert.equal(fs.existsSync(logrotate), false);
      }
      assert.equal(fs.readFileSync(principal, "utf8"), texto);
      assert.equal(fs.readFileSync(secundaria, "utf8"), regra);
    }
  });

  it("recusa classe POSIX em regra ativa e ignora a mesma regra com sufixo .dpkg-dist", () => {
    const { raiz, alvo, deps, cron, logrotate, args } = alvoComAgendador();
    const vizinho = path.join(raiz, "etc/logrotate.d/vizinho");
    const log = path.join(raiz, "var/log", `frequenciapp-${alvo.projeto}-backup.log`);
    const texto = regraLogrotate([
      path.join(raiz, "var/log", `frequenciapp[[:punct:]]${alvo.projeto}-backup.log`),
    ]);
    escrever(vizinho, texto, 0o644);
    for (const modo of ["--simular", "--sim"]) {
      const resultado = executarCli([...args, modo], deps);
      assert.equal(resultado.codigo, 7, JSON.stringify(resultado.json?.erros));
      assert.equal(fs.existsSync(cron), false);
      assert.equal(fs.existsSync(logrotate), false);
    }
    escrever(log, "saida sintetica\n");
    const depurar = () =>
      spawnSync("logrotate", ["-d", "-s", "/dev/null", path.join(raiz, "etc/logrotate.conf")], {
        encoding: "utf8",
        env: { PATH: "/usr/sbin:/usr/bin:/sbin:/bin", LC_ALL: "C" },
      });
    const ativa = depurar();
    assert.ifError(ativa.error);
    assert.equal(ativa.status, 0, ativa.stderr);
    assert.ok(ativa.stderr.includes(`considering log ${log}`));
    const ignorado = `${vizinho}.dpkg-dist`;
    fs.renameSync(vizinho, ignorado);
    const inativa = depurar();
    assert.equal(inativa.status, 0, inativa.stderr);
    assert.match(inativa.stderr, /Ignoring vizinho\.dpkg-dist/);
    assert.ok(!inativa.stderr.includes(`considering log ${log}`));
    const previa = executarCli([...args, "--simular"], deps);
    assert.equal(previa.codigo, 0, JSON.stringify(previa.json?.erros));
    assert.equal(fs.existsSync(cron), false);
    assert.equal(fs.existsSync(logrotate), false);
    const confirmacao = executarCli([...args, "--sim"], deps);
    assert.equal(confirmacao.codigo, 0, JSON.stringify(confirmacao.json?.erros));
    assert.match(fs.readFileSync(logrotate, "utf8"), /\/\*\.log/);
    assert.equal(fs.readFileSync(ignorado, "utf8"), texto);
  });

  it("recusa createolddir antes de chamar a depuração nativa", () => {
    const { raiz, caminhos, deps, cron, logrotate, args } = alvoComAgendador();
    const arquivo = path.join(raiz, "etc/logrotate.d/vizinho");
    const arquivoLog = path.join(caminhos.logDir, "agenda.log");
    const arquivoAntigo = path.join(raiz, "rotacionados");
    escrever(arquivoLog, "saida sintetica\n");
    escrever(
      arquivo,
      `${arquivoLog} {\n    olddir ${arquivoAntigo}\n    createolddir 0700\n}\n`,
      0o644,
    );
    const executar = deps.executar;
    deps.executar = (comando, ...parametros) => {
      assert.notEqual(comando, "logrotate", "-d pode criar o diretório durante o parsing");
      return executar(comando, ...parametros);
    };
    for (const modo of ["--simular", "--sim"]) {
      const resultado = executarCli([...args, modo], deps);
      assert.equal(resultado.codigo, 7, JSON.stringify(resultado.json?.erros));
      assert.match(resultado.json.erros[0].mensagem, /comprovar a configuração efetiva/);
      assert.equal(fs.existsSync(arquivoAntigo), false);
      assert.equal(fs.existsSync(cron), false);
      assert.equal(fs.existsSync(logrotate), false);
    }
  });

  it("recusa um LOG_DIR que o logrotate confundiria com o início do bloco", () => {
    const { raiz, alvo, deps, cron, logrotate, args } = alvoComAgendador();
    const logDir = path.join(raiz, "var/log/agenda{especial}");
    fs.mkdirSync(logDir, { mode: 0o700 });
    fs.appendFileSync(path.join(alvo.diretorioConfig, "ops.env"), `LOG_DIR='${logDir}'\n`);
    for (const modo of ["--simular", "--sim"]) {
      const resultado = executarCli([...args, modo], deps);
      assert.equal(resultado.codigo, 7, JSON.stringify(resultado.json?.erros));
      assert.match(resultado.json.erros[0].mensagem, /não pode ser representado com segurança/);
      assert.equal(fs.existsSync(cron), false);
      assert.equal(fs.existsSync(logrotate), false);
    }
  });

  it("publica um cron final apenas para a adoção sem produtor legado armado", () => {
    const { raiz, alvo, deps, chamadas, rotas, cron, args, definirCrontab } = alvoComAgendador();
    const outroCron = path.join(raiz, "etc/cron.d/frequenciapp");
    const outro = "30 2 * * * outro /srv/vizinho/checkout/scripts/servidor/backup-banco.sh\n";
    escrever(outroCron, outro, 0o644);
    definirCrontab(`30 2 * * * ${alvo.diretorioCompose}/scripts/servidor/backup-banco.sh\n`);
    const recusado = executarCli([...args, "--sim"], deps);
    assert.equal(recusado.codigo, 7);
    assert.match(recusado.json.erros[0].mensagem, /crontab ainda contém um produtor/);
    assert.equal(fs.existsSync(cron), false);
    definirCrontab("");
    const previa = executarCli([...args, "--simular"], deps);
    assert.equal(previa.codigo, 0, JSON.stringify(previa.json?.erros));
    assert.equal(fs.existsSync(cron), false);
    const final = executarCli([...args, "--sim"], deps);
    assert.equal(final.codigo, 0, JSON.stringify(final.json?.erros));
    const publicadoNoCron = fs.readFileSync(cron, "utf8");
    const linhas = publicadoNoCron
      .split("\n")
      .filter((linha) => linha.includes(rotas.atualBinario));
    assert.equal(linhas.filter((linha) => linha.includes(" backup ")).length, 1);
    assert.equal(linhas.filter((linha) => linha.includes(" atualizar automatico ")).length, 1);
    assert.doesNotMatch(publicadoNoCron, /backup-banco\.sh/);
    assert.equal(fs.readFileSync(outroCron, "utf8"), outro);
    assert.equal(
      chamadas.some(({ argumentos }) => argumentos.includes("up") || argumentos.includes("down")),
      false,
    );
  });
  it("publica a rotina Bash com os dois env-files conferidos e a conta do alvo", () => {
    const { caminhos, alvo, scripts, deps, cron, args } = alvoComAgendador({
      agenda: true,
      nomeConfig: "config da escola's",
    });
    escrever(
      path.join(scripts, "agenda.sh"),
      '#!/bin/bash\nprintf "%s\\n" "$APP_ENV_FILE" "$OPS_ENV_FILE"\n',
      0o755,
    );
    const resultado = executarCli([...args, "--sim"], deps);
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
    const linha = fs
      .readFileSync(cron, "utf8")
      .split("\n")
      .find((l) => l.includes("/agenda.sh"));
    assert.ok(linha);
    const [, comando] = /^\S+ \S+ \S+ \S+ \S+ escola (.+)$/.exec(linha) ?? [];
    assert.ok(comando, linha);
    const executado = spawnSync("bash", ["-c", comando], { env: { PATH: process.env.PATH } });
    assert.equal(executado.status, 0, String(executado.stderr));
    assert.equal(
      fs.readFileSync(path.join(caminhos.logDir, "agenda.log"), "utf8"),
      `${alvo.diretorioConfig}/app.env\n${alvo.diretorioConfig}/ops.env\n`,
    );
    assert.equal(fs.existsSync(path.join(alvo.diretorioConfig, "log", "agenda.log")), false);
  });

  it("publica a agenda adotada com os diretórios padrão quando o ambiente os omite", () => {
    const { raiz, deps, cron, logrotate, args, par } = alvoComAgendador({
      semDiretoriosLegados: true,
    });
    assert.equal(par.diretorioBackup, path.join(raiz, "var/backups/frequenciapp/banco"));
    const resultado = executarCli([...args, "--sim"], deps);
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
    assert.ok(fs.existsSync(cron));
    const rotacao = fs.readFileSync(logrotate, "utf8");
    assert.match(
      rotacao,
      new RegExp(`^${path.join(raiz, "var/log/frequenciapp")}/\\*\\.log$`, "m"),
    );
    assert.doesNotMatch(rotacao, /\/config\/log\//);
  });

  it("não confunde cron vizinho cujo caminho e projeto têm o mesmo prefixo", () => {
    const { raiz, alvo, deps, cron, args, rotas } = alvoComAgendador();
    const vizinho = path.join(raiz, "etc/cron.d", `frequenciapp-${alvo.projeto}-vizinha`);
    escrever(vizinho, `30 4 * * * root "${rotas.atualBinario}" atualizar automatico\n`, 0o644);
    const duplicado = executarCli([...args, "--sim"], deps);
    assert.equal(duplicado.codigo, 7, JSON.stringify(duplicado.json?.erros));
    assert.match(duplicado.json.erros[0].mensagem, /Outro cron ainda contém um produtor/);
    assert.equal(fs.existsSync(cron), false);
    const texto = `30 2 * * * vizinho COMPOSE_PROJECT_NAME=${alvo.projeto}-vizinha "${alvo.diretorioCompose}-vizinha/scripts/servidor/backup-banco.sh"\n`;
    escrever(vizinho, texto, 0o644);
    const resultado = executarCli([...args, "--sim"], deps);
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
    assert.ok(fs.existsSync(cron));
    assert.equal(fs.readFileSync(vizinho, "utf8"), texto);
  });

  function travaOcupada(arquivo) {
    return spawnSync("flock", ["-n", arquivo, "true"]).status === 1;
  }

  it("recusa pendência legada constatada sob as duas travas sem publicar", () => {
    const { alvo, deps, cron, logrotate, args, par, travaLegada } = alvoComAgendador();
    const pendencia = path.join(alvo.diretorioEstado, "atualizacao-manual-pendente.json");
    const executar = deps.executar;
    let asDuasTravadas = false;
    deps.executar = (comando, argumentos, opcoes) => {
      if (
        path.basename(comando) === "frequenciapp-manutencao" &&
        argumentos[0] === "situacao" &&
        travaOcupada(travaLegada) &&
        travaOcupada(par.caminhoTrava)
      ) {
        asDuasTravadas = true;
        escrever(pendencia, "{}\n");
      }
      return executar(comando, argumentos, opcoes);
    };
    const resultado = executarCli([...args, "--sim"], deps);
    assert.equal(asDuasTravadas, true);
    assert.equal(resultado.codigo, 7, JSON.stringify(resultado.json?.erros));
    assert.match(resultado.json.erros[0].mensagem, /atualização em curso ou pendente/);
    assert.equal(fs.readFileSync(pendencia, "utf8"), "{}\n");
    assert.equal(fs.existsSync(cron), false);
    assert.equal(fs.existsSync(logrotate), false);
  });

  it("preserva uma rotina alheia mesmo quando o arquivo também agenda o executor adotado", () => {
    const { deps, cron, args } = alvoComAgendador();
    const instalado = executarCli([...args, "--sim"], deps);
    assert.equal(instalado.codigo, 0, JSON.stringify(instalado.json?.erros));
    const alheio = "30 2 * * * vizinho /srv/vizinho/scripts/servidor/backup-banco.sh\n";
    fs.appendFileSync(cron, alheio);
    const anterior = fs.readFileSync(cron);
    const recusado = executarCli([...args, "--sim"], deps);
    assert.equal(recusado.codigo, 7, JSON.stringify(recusado.json?.erros));
    assert.match(recusado.json.erros[0].mensagem, /outra agenda/);
    assert.deepEqual(fs.readFileSync(cron), anterior);
  });

  it("preserva logrotate alheio no nome reservado ao alvo adotado", () => {
    const { deps, cron, logrotate, args } = alvoComAgendador();
    const outro = "/var/log/vizinho/*.log {\n    weekly\n}\n";
    escrever(logrotate, outro, 0o644);
    const resultado = executarCli([...args, "--sim"], deps);
    assert.equal(resultado.codigo, 7, JSON.stringify(resultado.json?.erros));
    assert.match(resultado.json.erros[0].mensagem, /logrotate.*outra/i);
    assert.equal(fs.readFileSync(logrotate, "utf8"), outro);
    assert.equal(fs.existsSync(cron), false);
  });
});

describe("contrato JSON e ajuda do executor", () => {
  it("inclui executor no esquema e na ajuda", () => {
    const { raiz } = prepararRaiz();
    const deps = criarDeps({ raiz }).deps;
    const esquema = executarCli(["esquema"], deps);
    assert.equal(esquema.codigo, 0);
    assert.ok(JSON.parse(esquema.stdout).properties.comando.enum.includes("executor"));
    assert.ok(JSON.parse(esquema.stdout).properties.comando.enum.includes("agendador"));
    const ajuda = executarCli(["--ajuda"], deps);
    assert.equal(ajuda.codigo, 0);
    assert.match(ajuda.stdout, /executor/);
    assert.match(ajuda.stdout, /^  agendador +Confere ou publica o cron final/m);
    assert.match(ajuda.stdout, /--somente-config/);
    assert.match(ajuda.stdout, /--migrar-configuracao/);
    assert.match(ajuda.stdout, /--estagio-cron/);
  });

  it("executa o handler direto e devolve detalhes do par", () => {
    const { raiz, caminhos } = prepararRaiz();
    const chamadas = [];
    const cenario = cenarios();
    const deps = criarDeps({ raiz, cenario, chamadas }).deps;
    const ativo = criarParAtivoSintetico(raiz);
    const configCaminho = path.join(ativo.diretorio, "manutencao.json");
    const config = JSON.parse(fs.readFileSync(configCaminho, "utf8"));
    const ctx = opcoesContextoConfiguracao(raiz, caminhos);
    ctx.estado = { canal: "release", tag: "", commit: COMMIT };
    ctx.configuracao = { canalAtualizacao: "release", refAtualizacao: "origin/main" };
    ctx.definidos = new Set();
    ctx.deps = deps;
    ctx.executar = deps.executar;
    ctx.opcoes = {
      booleanos: new Map(),
      booleanas: new Set(["--somente-config"]),
      valores: new Map(),
    };
    const resultado = executarParExecutor(ctx, { somenteConfig: true });
    assert.equal(resultado.detalhes.somenteConfig, true);
    assert.equal(resultado.detalhes.cronIntacto, true);
    assert.equal(config.esquema, 1);
  });
});

describe("política de automação no par do executor", () => {
  it("lê ATUALIZAR_AUTOMACAO, aplica precedência e valida valores", () => {
    const { raiz, caminhos } = prepararRaiz({
      ops: ["ATUALIZAR_AUTOMACAO=preparo"],
    });
    const baseCtx = () => opcoesContextoConfiguracao(raiz, caminhos);
    const doAmbiente = montarConfiguracaoManutencao(baseCtx(), { base: null });
    assert.equal(doAmbiente.atualizacao.automacao, "preparo");

    const base = { atualizacao: { ...doAmbiente.atualizacao, automacao: "completa" } };
    const doPar = montarConfiguracaoManutencao(baseCtx(), { base });
    assert.equal(doPar.atualizacao.automacao, "completa");

    const ctx = baseCtx();
    ctx.configuracao = { ...ctx.configuracao, automacao: "manual" };
    ctx.definidos = new Set(["automacao"]);
    const explicito = montarConfiguracaoManutencao(ctx, { base });
    assert.equal(explicito.atualizacao.automacao, "manual");

    const invalido = prepararRaiz({ ops: ["ATUALIZAR_AUTOMACAO=automatica"] });
    assert.throws(
      () =>
        montarConfiguracaoManutencao(opcoesContextoConfiguracao(invalido.raiz, invalido.caminhos), {
          base: null,
        }),
      /ATUALIZAR_AUTOMACAO em ops\.env precisa ser manual, preparo ou completa/,
    );
    assert.throws(
      () =>
        montarConfiguracaoManutencao(baseCtx(), {
          base: { atualizacao: { ...base.atualizacao, automacao: "outro" } },
        }),
      /atualizacao\.automacao do par ativo precisa ser manual, preparo ou completa/,
    );
  });

  it("mantém par legado sem automacao válido como manual", () => {
    const { raiz, caminhos } = prepararRaiz({ ops: [] });
    const ctx = opcoesContextoConfiguracao(raiz, caminhos);
    const config = montarConfiguracaoManutencao(ctx, { base: null });
    assert.equal(config.atualizacao.automacao, "manual");
    const legado = structuredClone(config);
    delete legado.atualizacao.automacao;
    assert.doesNotThrow(() => validarConfiguracaoManutencao(legado));
    const invalido = structuredClone(config);
    invalido.atualizacao.automacao = "invalida";
    assert.throws(() => validarConfiguracaoManutencao(invalido), /manual, preparo ou completa/);

    const baseLegado = { atualizacao: structuredClone(legado.atualizacao) };
    const repositorio = opcoesContextoConfiguracao(raiz, caminhos);
    const semChave = montarConfiguracaoManutencao(repositorio, { base: baseLegado });
    assert.equal(Object.hasOwn(semChave.atualizacao, "automacao"), false);
    assert.doesNotThrow(() => validarConfiguracaoManutencao(semChave));

    const explicito = opcoesContextoConfiguracao(raiz, caminhos, {}, new Set(["automacao"]));
    explicito.configuracao = { ...explicito.configuracao, automacao: "preparo" };
    const comChave = montarConfiguracaoManutencao(explicito, { base: baseLegado });
    assert.equal(comChave.atualizacao.automacao, "preparo");
  });
});
