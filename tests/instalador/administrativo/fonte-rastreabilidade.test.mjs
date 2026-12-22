// Exercita a CLI administrativa com Git e proprietários reais, sem daemon Docker ou rede.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { it } from "node:test";
import { principal } from "../../../scripts/instalador/cli.mjs";
import { lerEnv } from "../../../scripts/instalador/passos/contexto.mjs";
import { identidadeCompose } from "../../../scripts/servidor/identidade.mjs";
import { criarDaemonCron } from "../fixtures/daemon-cron.mjs";

const REPO = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const FIXTURE = path.join(REPO, "tests/instalador/fixtures/aplicar/repo");
const OPERADOR = { uid: 1000, gid: 1000 };
const SERVICO = { uid: 1, gid: 1 };
const DAEMON = "daemon-local-qa";
const ENV = {
  PATH: process.env.PATH,
  HOME: "/scratch",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
};

function real(comando, argumentos, opcoes = {}) {
  const resultado = spawnSync(comando, argumentos, {
    encoding: "utf8",
    env: ENV,
    timeout: 30000,
    ...opcoes,
    shell: false,
  });
  return { ...resultado, erro: resultado.error ?? null };
}

function exigir(comando, argumentos, opcoes = {}) {
  const resultado = real(comando, argumentos, opcoes);
  assert.equal(resultado.error, undefined);
  assert.equal(resultado.signal, null);
  assert.equal(resultado.status, 0, resultado.stderr);
  return resultado.stdout.trim();
}

function arvore(diretorio, uid, gid) {
  for (const entrada of fs.readdirSync(diretorio, { withFileTypes: true })) {
    const arquivo = path.join(diretorio, entrada.name);
    if (entrada.isDirectory()) arvore(arquivo, uid, gid);
    fs.chmodSync(arquivo, entrada.isDirectory() ? 0o755 : arquivo.endsWith(".sh") ? 0o755 : 0o644);
    fs.chownSync(arquivo, uid, gid);
  }
  fs.chmodSync(diretorio, 0o755);
  fs.chownSync(diretorio, uid, gid);
}

function metadados(diretorio) {
  const resultado = [];
  function visitar(atual) {
    for (const nome of fs.readdirSync(atual).sort()) {
      const arquivo = path.join(atual, nome);
      const info = fs.lstatSync(arquivo);
      resultado.push({
        caminho: path.relative(diretorio, arquivo),
        uid: info.uid,
        gid: info.gid,
        modo: info.mode,
        conteudo: info.isFile()
          ? crypto.createHash("sha256").update(fs.readFileSync(arquivo)).digest("hex")
          : null,
      });
      if (info.isDirectory()) visitar(arquivo);
    }
  }
  visitar(diretorio);
  return resultado;
}

function preparar() {
  assert.equal(process.getuid(), 0, "Esta suíte exige root interno ao contêiner administrativo.");
  assert.equal(process.geteuid(), 0);
  assert.match(fs.readFileSync("/proc/self/status", "utf8"), /NoNewPrivs:\s+1/);
  assert.equal(exigir("id", ["-u", "daemon"]), String(SERVICO.uid));
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "fonte-cli-"));
  fs.chmodSync(raiz, 0o755);
  criarDaemonCron(raiz);
  const varLog = path.join(raiz, "var/log");
  const configDir = path.join(raiz, "etc/frequenciapp");
  fs.mkdirSync(varLog, { recursive: true, mode: 0o755 });
  fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(path.join(raiz, "var"), 0o755);
  fs.chmodSync(varLog, 0o755);
  fs.chmodSync(path.join(raiz, "etc"), 0o755);
  fs.chmodSync(configDir, 0o700);
  const chavePublica = path.join(configDir, "backup-publica.asc");
  fs.writeFileSync(chavePublica, "-----BEGIN PGP PUBLIC KEY BLOCK-----\nsintetica\n", {
    mode: 0o644,
  });
  fs.chmodSync(chavePublica, 0o644);
  // O chown simulado das etapas seguintes não altera o sistema; a trava já nasce
  // com a custódia da conta de serviço, como depois de um aplicar real.
  const travaRotinas = path.join(raiz, "var/lock/frequenciapp");
  fs.mkdirSync(travaRotinas, { recursive: true, mode: 0o700 });
  fs.chmodSync(travaRotinas, 0o700);
  fs.chownSync(travaRotinas, SERVICO.uid, SERVICO.gid);
  const origem = path.join(raiz, "operador");
  fs.cpSync(FIXTURE, origem, { recursive: true });
  arvore(origem, OPERADOR.uid, OPERADOR.gid);
  const git = (...args) => exigir("git", ["-C", origem, ...args], OPERADOR);
  git("init", "--initial-branch=main");
  git("config", "user.name", "Operador sintético");
  git("config", "user.email", "operador@example.invalid");
  git("add", ".");
  git(
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    "test: cria fonte pública",
  );
  const commit = git("rev-parse", "HEAD");
  const appDir = path.join(raiz, "opt/frequenciapp");
  return { raiz, origem, appDir, git, commit, chamadas: [] };
}

function ok(stdout = "") {
  return { status: 0, stdout, stderr: "", erro: null };
}

function elfSintetico(machine = 62) {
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

function envelopeExecutor(comando, dados = {}, codigo = 0, motivo = "ok") {
  return ok(
    `${JSON.stringify({
      esquema: 1,
      ok: codigo === 0,
      comando,
      codigo,
      motivo,
      mensagem: motivo,
      dados,
    })}\n`,
  );
}

function gpgColunas(primaria, subchave) {
  const linha = (tipo, capacidade) =>
    [tipo, "-", "2048", "1", "id", "100", "0", "", "", "", "", capacidade].join(":") + ":";
  const fpr = (valor) => ["fpr", "", "", "", "", "", "", "", "", valor].join(":") + ":";
  return [linha("pub", "scESC"), fpr(primaria), linha("sub", "e"), fpr(subchave)].join("\n") + "\n";
}

function lerMapaDaRaiz(raiz) {
  const mapa = new Map();
  for (const arquivo of ["app.env", "ops.env"]) {
    try {
      const { mapa: lido } = lerEnv(
        fs.readFileSync(path.join(raiz, "etc", "frequenciapp", arquivo), "utf8"),
      );
      for (const [chave, valor] of lido) mapa.set(chave, valor);
    } catch {}
  }
  return mapa;
}

function modeloComposeDaRaiz(raiz) {
  const ambiente = lerMapaDaRaiz(raiz);
  const projeto = ambiente.get("COMPOSE_PROJECT_NAME") || "frequenciapp";
  const modoProxy = ambiente.get("PROXY_MODO") || "container";
  const app = {
    environment: {
      MIGRAR_NA_PARTIDA: ambiente.get("MIGRAR_NA_PARTIDA") || "false",
      ...(ambiente.get("DATABASE_URL") ? { DATABASE_URL: ambiente.get("DATABASE_URL") } : {}),
    },
  };
  if (modoProxy === "sistema") {
    app.ports = [
      {
        host_ip: "127.0.0.1",
        published: Number(ambiente.get("PROXY_HOST_PORTA") || 31847),
        target: 3000,
        protocol: "tcp",
      },
    ];
  }
  return {
    name: projeto,
    services: {
      app,
      db: {
        environment: {
          POSTGRES_DB: ambiente.get("POSTGRES_DB") || "frequencia",
          POSTGRES_USER: ambiente.get("POSTGRES_USER") || "frequencia",
        },
        volumes: [{ type: "volume", source: "dados", target: "/var/lib/postgresql/data" }],
      },
    },
    volumes: { dados: { name: `${projeto}_dados` } },
  };
}

function containersDaRaiz(raiz, modelo) {
  const projeto = modelo.name;
  return [
    {
      Id: "a".repeat(64),
      Config: {
        Labels: {
          "com.docker.compose.service": "app",
          "com.docker.compose.project": projeto,
        },
        Env: Object.entries(modelo.services.app.environment ?? {}).map(
          ([chave, valor]) => `${chave}=${valor}`,
        ),
      },
      Mounts: [],
    },
    {
      Id: "b".repeat(64),
      Config: {
        Labels: {
          "com.docker.compose.service": "db",
          "com.docker.compose.project": projeto,
        },
        Env: ["PGDATA=/var/lib/postgresql/data"],
      },
      Mounts: [
        {
          Type: "volume",
          Name: modelo.volumes.dados.name,
          Source: `/var/lib/docker/volumes/${modelo.volumes.dados.name}/_data`,
          Destination: "/var/lib/postgresql/data",
        },
      ],
    },
  ];
}

function prepararInsumosEIdentidade(caso) {
  const raiz = caso.raiz;
  const ambiente = lerMapaDaRaiz(raiz);
  const chave = ambiente.get("BACKUP_GPG_CHAVE_PUBLICA");
  if (chave && !fs.existsSync(chave)) {
    fs.mkdirSync(path.dirname(chave), { recursive: true, mode: 0o700 });
    fs.writeFileSync(chave, "-----BEGIN PGP PUBLIC KEY BLOCK-----\nsintetica\n", {
      mode: 0o644,
    });
    fs.chmodSync(chave, 0o644);
  }
  const identidade = path.join(raiz, "etc/frequenciapp/identidade.json");
  if (!fs.existsSync(identidade)) {
    const modelo = modeloComposeDaRaiz(raiz);
    const registro = identidadeCompose(
      modelo,
      { ID: DAEMON },
      containersDaRaiz(raiz, modelo),
      { projeto: modelo.name, app: "app", db: "db" },
      "conferir",
    );
    fs.mkdirSync(path.dirname(identidade), { recursive: true, mode: 0o700 });
    fs.writeFileSync(identidade, `${JSON.stringify(registro)}\n`, { mode: 0o600 });
    // A conta de serviço é dona do registro; o grupo root mantém a leitura do
    // contêiner sem DAC_OVERRIDE, como o root real do host.
    fs.chownSync(identidade, SERVICO.uid, 0);
    fs.chmodSync(identidade, 0o640);
  }
  return identidade;
}

function simularDockerCompose(caso, argumentos) {
  if (argumentos.includes("config")) {
    if (argumentos.includes("--hash")) return ok(`db ${"d".repeat(64)}\n`);
    if (argumentos.includes("--services")) return ok("db\napp\n");
    if (argumentos.includes("--format")) {
      return ok(JSON.stringify(modeloComposeDaRaiz(caso.raiz)));
    }
    return ok("");
  }
  if (argumentos.includes("ps")) {
    if (argumentos.includes("-aq") || argumentos.includes("-q")) {
      const modelo = modeloComposeDaRaiz(caso.raiz);
      return ok(
        `${containersDaRaiz(caso.raiz, modelo)
          .map(({ Id }) => Id)
          .join("\n")}\n`,
      );
    }
    return ok("");
  }
  if (argumentos.includes("exec")) return ok("");
  return ok("");
}

function simularExecutor(caso, argumentos) {
  const comando = argumentos[0];
  const config = argumentos.includes("--config")
    ? argumentos[argumentos.indexOf("--config") + 1]
    : path.join(caso.raiz, "opt/frequenciapp-executor/atual/manutencao.json");
  const ambiente = lerMapaDaRaiz(caso.raiz);
  const remoto = ambiente.get("BACKUP_REMOTO") || "";
  if (comando === "versao") {
    return envelopeExecutor("versao", {
      revisao: caso.commit,
      comandos: ["versao", "validar-config", "situacao", "backup", "verificar", "restaurar"],
      subcomandos: ["atualizar automatico"],
    });
  }
  if (comando === "validar-config") return envelopeExecutor("validar-config");
  if (comando === "backup") {
    if (argumentos.includes("--simular")) return envelopeExecutor("backup", { simulado: true });
    if (caso.backupFalha) {
      return {
        status: 1,
        stdout: `${JSON.stringify({
          esquema: 1,
          ok: false,
          comando: "backup",
          codigo: 1,
          motivo: "falha_backup",
          mensagem: "falha simulada no backup",
          dados: {},
        })}\n`,
        stderr: "",
        erro: null,
      };
    }
    caso.backups = (caso.backups ?? 0) + 1;
    const conjunto = `frequenciapp-20261111T120000Z-${caso.backups.toString(16).padStart(8, "0")}`;
    const manifestoSha256 = "b".repeat(64);
    const membroSha256 = "c".repeat(64);
    caso.backupAtual = { conjunto, manifestoSha256, membroSha256 };
    return envelopeExecutor("backup", {
      conjunto,
      manifestoSha256,
      membros: [{ nome: `${conjunto}.dump.gpg`, sha256: membroSha256, bytes: 13 }],
      remotoConfirmado: true,
      copiaLocal: true,
    });
  }
  if (comando === "verificar") {
    const pedido = argumentos.includes("--conjunto")
      ? argumentos[argumentos.indexOf("--conjunto") + 1]
      : "";
    const alvo =
      caso.backupAtual ??
      (pedido
        ? { conjunto: pedido, manifestoSha256: "b".repeat(64), membroSha256: "c".repeat(64) }
        : null);
    if (!alvo) return { status: 1, stdout: "", stderr: "conjunto ausente", erro: null };
    const remotoVerificado = argumentos.includes("--remoto");
    return envelopeExecutor("verificar", {
      conjunto: alvo.conjunto,
      manifestoSha256: alvo.manifestoSha256,
      membros: [
        {
          nome: `${alvo.conjunto}.dump.gpg`,
          sha256: alvo.membroSha256,
          bytes: 13,
        },
      ],
      origem: remotoVerificado ? "remoto" : "local",
      ...(remotoVerificado ? { destino: remoto } : {}),
    });
  }
  if (comando === "situacao") {
    const confirmacoes = caso.backupAtual
      ? [
          {
            nome: caso.backupAtual.conjunto,
            destino: remoto,
            evidenciaOrigem: "manifesto-local",
            espelhoLocal: "corresponde",
            manifestoSha256: caso.backupAtual.manifestoSha256,
            membroSha256: caso.backupAtual.membroSha256,
          },
        ]
      : [];
    return envelopeExecutor("situacao", {
      config,
      confirmacoes,
      conjuntos: caso.backupAtual ? [{ nome: caso.backupAtual.conjunto }] : [],
      quantidade: caso.backupAtual ? 1 : 0,
    });
  }
  return { status: 1, stdout: "", stderr: `subcomando não previsto: ${comando}`, erro: null };
}

function deps(caso) {
  const detectar = () => ({
    distro: "ubuntu",
    versaoDistro: "26.04",
    familia: "debian",
    tier: 1,
    arquitetura: "amd64",
    gerenciador: "apt",
    iniciador: "systemd",
    firewall: "ausente",
    avisos: [],
    docker: {
      presente: true,
      daemon: "ativo",
      composePresente: true,
      composeSuficiente: true,
      usuarioNoGrupo: true,
    },
    instalacao: { existente: false },
  });
  return {
    raiz: caso.raiz,
    raizRepositorio: caso.origem,
    usuarioServico: "daemon",
    detectar,
    detectarBasico: detectar,
    auditarPacotes: () => ({
      pacotes: [],
      avisos: [],
      gerenciador: "apt",
      resumo: { total: 0, faltantes: 0 },
    }),
    lerDisco: () => ({ livreBytes: 10 * 1024 ** 3, livreGiB: 10 }),
    memoriaTotal: () => 4 * 1024 ** 3,
    esperar: () => {},
    comandoExiste: (nome) => ["systemctl", "timedatectl", "crontab", "cron", "id"].includes(nome),
    executar(comando, argumentos = [], opcoes = {}) {
      caso.chamadas.push({ comando, argumentos, opcoes });
      // Sem DAC_OVERRIDE, a posse dos diretórios privados de outras etapas é simulada.
      // O chown do checkout operacional permanece real e é verificado no teste.
      if (comando === "chown" && !argumentos.includes(caso.appDir)) return ok();
      if (["git", "cp", "chown", "chmod", "openssl", "tar"].includes(comando)) {
        const opcoesReais =
          comando === "git" && caso.gitAusente
            ? { ...opcoes, env: { ...opcoes.env, PATH: path.join(caso.raiz, "ausente") } }
            : opcoes;
        const resultado = real(comando, argumentos, opcoesReais);
        caso.chamadas.at(-1).resultado = resultado;
        return resultado;
      }
      if (comando === "id") {
        if (argumentos[0] === "-nG") return ok("daemon docker");
        return real(comando, argumentos, opcoes);
      }
      if (comando === "gpg") {
        if (argumentos.includes("--show-keys")) {
          return ok(gpgColunas("A".repeat(40), "B".repeat(40)));
        }
        return ok("");
      }
      if (comando === "docker") {
        if (argumentos[0] === "--version") return ok("Docker version 29.0.0, build teste\n");
        if (argumentos[0] === "info") {
          if (
            argumentos.includes("--format") &&
            argumentos.some((item) => String(item).includes("{{.ID}}"))
          ) {
            return ok(`${DAEMON}\n`);
          }
          return ok("29.0.0");
        }
        if (argumentos[0] === "compose" && argumentos[1] === "version") {
          return ok("2.39.1\n");
        }
        if (argumentos[0] === "compose") return simularDockerCompose(caso, argumentos);
        if (argumentos[0] === "image" && argumentos[1] === "inspect") return ok("[]\n");
        if (argumentos[0] === "pull") return ok("pulled\n");
        if (argumentos[0] === "run") {
          const volumes = [];
          for (let i = 0; i < argumentos.length; i += 1) {
            if (argumentos[i] === "-v") volumes.push(String(argumentos[i + 1] ?? ""));
          }
          const saida = volumes.find((valor) => valor.endsWith(":/saida:rw"));
          assert.ok(saida, "montagem de saída ausente");
          const destino = path.join(
            saida.slice(0, -":/saida:rw".length),
            "frequenciapp-manutencao",
          );
          fs.writeFileSync(destino, elfSintetico(), { mode: 0o755 });
          fs.chmodSync(destino, 0o755);
          return ok("");
        }
        if (argumentos[0] === "ps") return ok("");
        if (argumentos[0] === "volume") return ok("");
        if (argumentos[0] === "inspect") {
          const modelo = modeloComposeDaRaiz(caso.raiz);
          return ok(JSON.stringify(containersDaRaiz(caso.raiz, modelo)));
        }
        if (argumentos.includes("postgres")) return ok("postgres (PostgreSQL) 17.4");
        return ok("");
      }
      if (path.basename(comando) === "frequenciapp-manutencao") {
        return simularExecutor(caso, argumentos);
      }
      if (comando === "/usr/bin/setpriv") return ok();
      if (path.basename(comando) === "systemctl") {
        if (argumentos[0] === "is-active") {
          return argumentos[1] === "cron"
            ? ok("active")
            : { status: 3, stdout: "inactive", stderr: "" };
        }
        if (argumentos.includes("--property=MainPID")) return ok("707\n");
        if (argumentos[0] === "list-jobs") return ok();
        if (argumentos[0] === "show" && argumentos.includes("--property=LoadState,ActiveState"))
          return ok("not-found\ninactive\n");
        if (argumentos[0] === "show" && argumentos.includes("--property=LoadState,FragmentPath"))
          return ok(
            `loaded\n${path.join(caso.raiz, "etc/systemd/system/frequenciapp-falha@.service")}\n`,
          );
        if (argumentos[0] === "show" && argumentos.includes("--property=LoadState"))
          return ok("loaded\n");
        return ok("active");
      }
      if (comando === "timedatectl") return ok("Timezone=America/Fortaleza\n");
      if (comando === "bash" && argumentos[0]?.endsWith("compose.sh")) {
        if (caso.falhaCompose) return { status: 1, stdout: "", stderr: "compose sintético falhou" };
        if (argumentos[1] === "config") {
          if (argumentos.includes("--format") && argumentos.includes("json")) {
            return ok(JSON.stringify(modeloComposeDaRaiz(caso.raiz)));
          }
          return ok();
        }
        if (argumentos[1] === "ps" && argumentos.includes("-q")) return ok("db-sintetico");
        if (argumentos[1] === "ps") return ok("[]");
        if (argumentos[1] === "up") {
          caso.argumentoBuild = /^COMMIT_SHA=(.*)$/m.exec(
            fs.readFileSync(path.join(caso.raiz, "etc/frequenciapp/app.env"), "utf8"),
          )?.[1];
          return ok();
        }
        if (argumentos.includes("migrar.mjs")) {
          return ok("[migrar] Banco já está na última revisão.\n");
        }
        if (argumentos.includes("-e") && argumentos.includes("app")) {
          return ok(
            JSON.stringify(
              caso.saude ?? { ok: true, versao: "1.0.0", commit: caso.argumentoBuild },
            ),
          );
        }
        return ok();
      }
      if (comando === "bash" && argumentos[0]?.endsWith("identidade.sh")) {
        prepararInsumosEIdentidade(caso);
        return ok();
      }
      if (comando === "bash" && argumentos[0]?.endsWith("backup-banco.sh")) {
        return { status: 1, stdout: "", stderr: "Backup não exercitado nesta fatia." };
      }
      if (comando === "go") {
        if (argumentos[0] === "version") return ok("go version go1.26.11 linux/amd64\n");
        const saida = argumentos.indexOf("-o");
        if (saida >= 0 && argumentos.includes("build")) {
          fs.writeFileSync(argumentos[saida + 1], Buffer.from([0x7f, 0x45, 0x4c, 0x46]), {
            mode: 0o755,
          });
          return ok();
        }
      }
      assert.fail(`Transporte não previsto: ${comando} ${argumentos.join(" ")}`);
    },
  };
}

function aplicar(caso, extras = []) {
  let stdout = "";
  let stderr = "";
  const anterior = process.env.SUDO_UID;
  process.env.SUDO_UID = String(OPERADOR.uid);
  let codigo;
  try {
    codigo = principal(
      [
        "aplicar",
        "--sim",
        "--json",
        "--nao-interativo",
        "--pular-contas",
        "--canal",
        caso.canal ?? "main",
        ...(caso.canal === "release" ? ["--tag", "v1.2.3"] : ["--permitir-instavel"]),
        "--dominio",
        "frequencia.teste",
        "--email-acme",
        "tls@example.invalid",
        "--destinatario-gpg",
        "A".repeat(40),
        "--diretorio-fonte",
        "/opt/frequenciapp",
        ...extras,
      ],
      {
        stdout: {
          write: (texto) => {
            stdout += texto;
          },
        },
        stderr: {
          write: (texto) => {
            stderr += texto;
          },
        },
      },
      deps(caso),
    );
  } finally {
    if (anterior === undefined) delete process.env.SUDO_UID;
    else process.env.SUDO_UID = anterior;
  }
  return { codigo, json: JSON.parse(stdout), stderr };
}

function estado(caso) {
  return JSON.parse(
    fs.readFileSync(path.join(caso.raiz, "var/lib/frequenciapp/instalacao.json"), "utf8"),
  );
}
function commitAmbiente(caso) {
  const arquivo = path.join(caso.raiz, "etc/frequenciapp/app.env");
  fs.chmodSync(path.join(caso.raiz, "etc"), 0o755);
  fs.chmodSync(path.dirname(arquivo), 0o755);
  fs.chmodSync(arquivo, 0o644);
  const texto = fs.readFileSync(arquivo, "utf8");
  return /^COMMIT_SHA=(.*)$/m.exec(texto)?.[1];
}

it("mantém nomes literais mesmo quando o chamador solicita shell", () => {
  const caso = preparar();
  const vizinho = path.join(caso.raiz, "preservado");
  fs.writeFileSync(vizinho, "preservar\n");
  const nomes = [
    "obj;touch marcador;#",
    "nome com espaços",
    'nome"com"aspas',
    "nome'com'aspas",
    "obj$(touch marcador)",
    "obj`touch marcador`",
    "--preserve-root",
  ];
  for (const [indice, nome] of nomes.entries()) {
    const diretorio = path.join(caso.raiz, `argumentos-${indice}`);
    const marcador = path.join(diretorio, "marcador");
    const arquivo = path.join(diretorio, nome);
    fs.mkdirSync(diretorio, { mode: 0o755 });
    fs.writeFileSync(arquivo, "arquivo sintético\n");
    fs.chownSync(arquivo, SERVICO.uid, SERVICO.gid);
    fs.chownSync(diretorio, SERVICO.uid, SERVICO.gid);
    for (const entrada of fs.readdirSync(diretorio)) {
      exigir("rm", ["-r", path.join(diretorio, entrada)], {
        ...SERVICO,
        cwd: diretorio,
        shell: true,
      });
    }
    assert.equal(fs.existsSync(marcador), false, "O nome não pode executar comandos.");
    assert.deepEqual(fs.readdirSync(diretorio), []);
    assert.equal(fs.readFileSync(vizinho, "utf8"), "preservar\n");
  }
});

it("recusa SHA de referência sem objeto de commit no checkout", () => {
  const caso = preparar();
  assert.equal(aplicar(caso).codigo, 0);
  const objetos = path.join(caso.appDir, ".git/objects");
  for (const nome of fs.readdirSync(objetos))
    exigir("rm", ["-r", path.join(objetos, nome)], SERVICO);
  const resultado = aplicar(caso);
  assert.equal(resultado.json.codigo, "E_VALIDACAO", JSON.stringify(resultado.json.erros));
  assert.notEqual(resultado.codigo, 0);
  assert.equal(estado(caso).commit, caso.commit);
});

it("não aceita SHA autodeclarado em distribuição sem metadados Git", () => {
  const caso = preparar();
  const distribuicao = path.join(caso.raiz, "distribuicao");
  fs.cpSync(FIXTURE, distribuicao, { recursive: true });
  caso.origem = distribuicao;
  const resultado = aplicar(caso, ["--ref", "a".repeat(40)]);
  assert.notEqual(resultado.codigo, 0);
  assert.match(resultado.json.erros[0].mensagem, /commit|revisão/i);
  assert.equal(estado(caso).commit, "");
});

it("propaga SHA ao ambiente lido pelo transporte Compose e à saúde simulada", () => {
  const caso = preparar();
  const resultado = aplicar(caso);
  assert.equal(
    resultado.codigo,
    0,
    JSON.stringify({
      erros: resultado.json.erros,
      etapas: resultado.json.etapas.map((x) => [x.id, x.estado]),
      chamadas: caso.chamadas.map((x) => [x.comando, x.argumentos]),
    }),
  );
  assert.equal(caso.argumentoBuild, caso.commit);
  assert.equal(estado(caso).commit, caso.commit);
  const saude = resultado.json.etapas.find((etapa) => etapa.id === "saude");
  assert.equal(saude.estado, "concluida");
  assert.equal(saude.detalhes.commit, caso.commit);
});

it("retoma a fonte após Git ausente e destino vazio", () => {
  const caso = preparar();
  caso.gitAusente = true;
  assert.notEqual(aplicar(caso).codigo, 0);
  assert.deepEqual(fs.readdirSync(caso.appDir), []);
  caso.gitAusente = false;
  const retomada = aplicar(caso, ["--retomar"]);
  assert.equal(retomada.codigo, 0, JSON.stringify(retomada.json.erros));
  assert.equal(estado(caso).commit, caso.commit);
});

it("recusa metadados Git sem permissão de leitura", () => {
  const caso = preparar();
  const gitDir = path.join(caso.origem, ".git");
  fs.chmodSync(gitDir, 0o000);
  try {
    const resultado = aplicar(caso);
    assert.notEqual(resultado.codigo, 0);
    assert.equal(resultado.json.codigo, "E_VALIDACAO");
    assert.match(resultado.json.erros[0].mensagem, /metadados Git/);
    assert.equal(
      caso.chamadas.some((item) => item.comando === "cp"),
      false,
    );
  } finally {
    fs.chmodSync(gitDir, 0o755);
  }
});

it("retoma depois de falha do Compose sem perder o SHA verificado", () => {
  const caso = preparar();
  caso.falhaCompose = true;
  const primeira = aplicar(caso);
  assert.notEqual(primeira.codigo, 0);
  assert.equal(
    primeira.json.etapas.find((etapa) => etapa.id === "fonte").detalhes.commit,
    caso.commit,
  );
  assert.equal(estado(caso).commit, caso.commit);
  caso.falhaCompose = false;
  const segunda = aplicar(caso, ["--retomar"]);
  assert.equal(segunda.codigo, 0, JSON.stringify(segunda.json.erros));
  assert.equal(estado(caso).commit, caso.commit);
  assert.equal(commitAmbiente(caso), caso.commit);
});

it("não executa hook nem filtro configurados fora do checkout isolado", () => {
  const caso = preparar();
  const marcador = path.join(caso.raiz, "executou");
  const casa = path.join(caso.raiz, "casa");
  const template = path.join(casa, "modelo");
  fs.mkdirSync(path.join(template, "hooks"), { recursive: true, mode: 0o755 });
  fs.writeFileSync(
    path.join(template, "hooks/post-checkout"),
    `#!/bin/sh\nprintf executou > '${marcador}'\n`,
    { mode: 0o755 },
  );
  fs.chmodSync(path.join(template, "hooks/post-checkout"), 0o755);
  fs.writeFileSync(
    path.join(casa, ".gitconfig"),
    `[init]\n  templateDir = ${template}\n[filter "malicioso"]\n  smudge = touch ${marcador}\n`,
  );
  exigir("sh", ["-c", "printf 'package.json filter=malicioso\\n' > .gitattributes"], {
    ...OPERADOR,
    cwd: caso.origem,
  });
  caso.git("add", ".gitattributes");
  caso.git("-c", "core.hooksPath=/dev/null", "commit", "-m", "test: adiciona atributos");
  caso.commit = caso.git("rev-parse", "HEAD");
  caso.git("config", "core.fsmonitor", `touch ${marcador}`);
  caso.git("config", "filter.malicioso.smudge", `touch ${marcador}`);
  const home = process.env.HOME;
  process.env.HOME = casa;
  try {
    const resultado = aplicar(caso);
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json.erros));
    assert.equal(
      resultado.json.etapas.find((etapa) => etapa.id === "fonte").detalhes.commit,
      caso.commit,
    );
    assert.equal(fs.existsSync(marcador), false);
  } finally {
    process.env.HOME = home;
  }
});

it("informa Git indisponível sem copiar a origem versionada", () => {
  const caso = preparar();
  caso.gitAusente = true;
  const resultado = aplicar(caso);
  assert.notEqual(resultado.codigo, 0);
  assert.match(resultado.json.erros[0].mensagem, /Git.*não.*encontrado/i);
  assert.equal(
    caso.chamadas.some((item) => item.comando === "cp"),
    false,
  );
});

it("recusa divergência real do HEAD operacional em relação ao estado", () => {
  const caso = preparar();
  assert.equal(aplicar(caso).codigo, 0);
  exigir(
    "git",
    [
      "-C",
      caso.appDir,
      "-c",
      "user.name=Teste",
      "-c",
      "user.email=teste@example.invalid",
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "--allow-empty",
      "-m",
      "test: diverge",
    ],
    SERVICO,
  );
  const diferente = exigir("git", ["-C", caso.appDir, "rev-parse", "HEAD"], SERVICO);
  assert.notEqual(diferente, caso.commit);
  const resultado = aplicar(caso);
  assert.equal(resultado.json.codigo, "E_CANAL", JSON.stringify(resultado.json.erros));
  assert.notEqual(resultado.codigo, 0);
  assert.equal(
    estado(caso).commit,
    caso.commit,
    "O erro não pode promover o HEAD divergente ao estado.",
  );
});

it("seleciona a tag estável pelo Git real", () => {
  const caso = preparar();
  caso.git("tag", "v1.2.3");
  caso.canal = "release";
  const resultado = aplicar(caso);
  assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json.erros));
  assert.equal(
    resultado.json.etapas.find((etapa) => etapa.id === "fonte").detalhes.commit,
    caso.commit,
  );
  assert.equal(estado(caso).commit, caso.commit);
  assert.equal(commitAmbiente(caso), caso.commit);
});

it("clona worktree do operador com Git real", () => {
  const caso = preparar();
  const worktree = path.join(caso.raiz, "worktree");
  fs.mkdirSync(worktree, { mode: 0o755 });
  fs.chownSync(worktree, OPERADOR.uid, OPERADOR.gid);
  caso.git("worktree", "add", "-b", "auxiliar", worktree, "main");
  caso.origem = worktree;
  const resultado = aplicar(caso);
  assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json.erros));
  assert.equal(
    resultado.json.etapas.find((etapa) => etapa.id === "fonte").detalhes.commit,
    caso.commit,
  );
});

it("recusa checkout operacional Git cuja revisão não pode ser lida", () => {
  const caso = preparar();
  assert.equal(aplicar(caso).codigo, 0);
  const gitDir = path.join(caso.appDir, ".git");
  fs.chmodSync(gitDir, 0o777);
  fs.unlinkSync(path.join(gitDir, "HEAD"));
  const resultado = aplicar(caso);
  assert.notEqual(resultado.codigo, 0);
  assert.equal(resultado.json.codigo, "E_VALIDACAO");
});

it("copia origem sem Git aninhada sem adotar o repositório ancestral", () => {
  const caso = preparar();
  const distribuicao = path.join(caso.origem, "distribuicao");
  fs.chmodSync(caso.origem, 0o777);
  fs.cpSync(FIXTURE, distribuicao, { recursive: true });
  fs.chmodSync(caso.origem, 0o755);
  caso.origem = distribuicao;
  const resultado = aplicar(caso);
  assert.notEqual(resultado.codigo, 0);
  assert.equal(resultado.json.codigo, "E_VALIDACAO", JSON.stringify(resultado.json.erros));
  const fonte = resultado.json.etapas.find((etapa) => etapa.id === "fonte");
  assert.equal(fonte.estado, "concluida");
  assert.ok(fonte.acoes.some((acao) => acao.comando?.startsWith("cp ")));
  assert.equal(fonte.detalhes.commit, "");
  assert.equal(fs.existsSync(path.join(caso.appDir, ".git")), false);
  const backup = resultado.json.etapas.find((etapa) => etapa.id === "backup-inicial");
  assert.equal(backup.estado, "falhou");
});

it("recusa origem Git de terceiro sem copiá-la como distribuição local", () => {
  const caso = preparar();
  arvore(caso.origem, 2, 2);
  const antes = metadados(caso.origem);
  const resultado = aplicar(caso);
  assert.notEqual(resultado.codigo, 0);
  assert.equal(resultado.json.codigo, "E_VALIDACAO");
  assert.equal(
    caso.chamadas.some((item) => item.comando === "cp"),
    false,
  );
  assert.deepEqual(metadados(caso.origem), antes);
});

it("repete a instalação com checkout pertencente ao serviço e preserva o SHA", () => {
  const caso = preparar();
  const primeira = aplicar(caso);
  assert.equal(primeira.codigo, 0, JSON.stringify(primeira.json.erros));
  assert.equal(fs.statSync(caso.appDir).uid, SERVICO.uid);
  const segunda = aplicar(caso);
  assert.equal(segunda.codigo, 0, JSON.stringify(segunda.json.erros));
  assert.equal(
    segunda.json.etapas.find((etapa) => etapa.id === "fonte").detalhes.commit,
    caso.commit,
  );
  assert.equal(estado(caso).commit, caso.commit);
});

it("instala main do operador com SHA comprovado e entrega o checkout ao serviço", () => {
  const caso = preparar();
  const antes = metadados(caso.origem);
  const resultado = aplicar(caso);
  assert.equal(
    resultado.codigo,
    0,
    JSON.stringify({
      erros: resultado.json.erros,
      chamadas: caso.chamadas.filter((item) => ["git", "cp"].includes(item.comando)),
    }),
  );
  const fonte = resultado.json.etapas.find((etapa) => etapa.id === "fonte");
  assert.equal(
    fonte.detalhes.commit,
    caso.commit,
    "Git rejeitado não pode se tornar commit local.",
  );
  assert.ok(fonte.acoes.some((acao) => acao.comando?.includes("git clone")));
  assert.equal(estado(caso).commit, caso.commit);
  assert.equal(commitAmbiente(caso), caso.commit);
  assert.equal(fs.statSync(caso.appDir).uid, SERVICO.uid);
  assert.equal(exigir("git", ["-C", caso.appDir, "rev-parse", "HEAD"], SERVICO), caso.commit);
  assert.deepEqual(
    metadados(caso.origem),
    antes,
    "A origem do operador precisa permanecer intacta.",
  );
});

it("exige SHA Git exato na saúde e retoma somente com a revisão comprovada", () => {
  for (const resposta of [{ commit: "local" }, { commit: "" }, {}, { commit: "a".repeat(40) }]) {
    const caso = preparar();
    const antes = metadados(caso.origem);
    caso.iniciar = true;
    caso.saude = { ok: true, versao: "1.0.0", ...resposta };
    assert.notEqual(resposta.commit, caso.commit);
    const resultado = aplicar(caso);
    assert.equal(resultado.json.codigo, "E_SAUDE", JSON.stringify(resultado.json.erros));
    assert.notEqual(resultado.codigo, 0);
    assert.equal(caso.argumentoBuild, caso.commit);
    const persistido = estado(caso);
    assert.equal(persistido.commit, caso.commit);
    const saude = persistido.etapas.find((etapa) => etapa.id === "saude");
    assert.equal(saude.estado, "falhou");
    assert.notEqual(saude.detalhes.verificado, true);
    assert.equal(
      caso.chamadas.some((item) => item.argumentos[0]?.endsWith("backup-banco.sh")),
      false,
    );
    // A autoridade vem do Git da fixture, nunca do ambiente observado pelo dublê de Compose.
    caso.saude = { ok: true, versao: "1.0.0", commit: caso.git("rev-parse", "HEAD^{commit}") };
    const retomada = aplicar(caso, ["--retomar"]);
    assert.equal(retomada.codigo, 0, JSON.stringify(retomada.json.erros));
    const verificada = estado(caso).etapas.find((etapa) => etapa.id === "saude");
    assert.equal(verificada.estado, "concluida");
    assert.equal(verificada.detalhes.verificado, true);
    assert.equal(verificada.detalhes.commit, caso.commit);
    assert.equal(estado(caso).commit, caso.commit);
    assert.deepEqual(metadados(caso.origem), antes);
  }
});

it("preserva a saúde verificada da distribuição sem Git antes da recusa do executor", () => {
  for (const resposta of [{ commit: "local" }, { commit: "" }, {}]) {
    const caso = preparar();
    const distribuicao = path.join(caso.raiz, "distribuicao");
    fs.cpSync(FIXTURE, distribuicao, { recursive: true });
    caso.origem = distribuicao;
    caso.iniciar = true;
    caso.saude = { ok: true, versao: "1.0.0", ...resposta };
    const resultado = aplicar(caso);
    assert.equal(resultado.json.codigo, "E_VALIDACAO", JSON.stringify(resultado.json.erros));
    assert.equal(caso.argumentoBuild, "local");
    assert.equal(estado(caso).commit, "");
    assert.equal(fs.existsSync(path.join(caso.appDir, ".git")), false);
    const saude = estado(caso).etapas.find((etapa) => etapa.id === "saude");
    assert.equal(saude.estado, "concluida");
    assert.equal(saude.detalhes.verificado, true);
    assert.equal(saude.detalhes.commit, resposta.commit ?? "");
  }
});

it("seleciona --ref SHA real anterior ao HEAD e retoma sem mudar a origem", () => {
  const caso = preparar();
  exigir("sh", ["-c", "printf exclusivo > somente-no-head.txt"], { ...OPERADOR, cwd: caso.origem });
  caso.git("add", "somente-no-head.txt");
  caso.git("-c", "core.hooksPath=/dev/null", "commit", "-m", "test: avança main");
  const head = caso.git("rev-parse", "HEAD^{commit}");
  assert.notEqual(head, caso.commit);
  const antes = metadados(caso.origem);
  caso.falhaCompose = true;
  const primeira = aplicar(caso, ["--ref", caso.commit]);
  assert.equal(primeira.json.codigo, "E_COMPOSE", JSON.stringify(primeira.json.erros));
  const fonte = primeira.json.etapas.find((etapa) => etapa.id === "fonte");
  assert.equal(fonte.estado, "concluida");
  assert.equal(fonte.detalhes.commit, caso.commit);
  assert.equal(estado(caso).commit, caso.commit);
  assert.equal(
    exigir("git", ["-C", caso.appDir, "rev-parse", "HEAD^{commit}"], SERVICO),
    caso.commit,
  );
  assert.equal(fs.existsSync(path.join(caso.appDir, "somente-no-head.txt")), false);
  caso.falhaCompose = false;
  const retomada = aplicar(caso, ["--retomar", "--ref", caso.commit]);
  assert.equal(retomada.codigo, 0, JSON.stringify(retomada.json.erros));
  assert.equal(estado(caso).commit, caso.commit);
  assert.equal(commitAmbiente(caso), caso.commit);
  assert.equal(caso.git("rev-parse", "HEAD^{commit}"), head);
  assert.deepEqual(metadados(caso.origem), antes);
});

it("recusa --ref SHA divergente do checkout também na retomada e preserva o estado", () => {
  const caso = preparar();
  const antes = metadados(caso.origem);
  assert.equal(aplicar(caso, ["--ref", caso.commit]).codigo, 0);
  exigir(
    "git",
    [
      "-C",
      caso.appDir,
      "-c",
      "user.name=Teste",
      "-c",
      "user.email=teste@example.invalid",
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "--allow-empty",
      "-m",
      "test: diverge do ref",
    ],
    SERVICO,
  );
  const divergente = exigir("git", ["-C", caso.appDir, "rev-parse", "HEAD^{commit}"], SERVICO);
  assert.notEqual(divergente, caso.commit);
  for (const extras of [
    ["--ref", caso.commit],
    ["--retomar", "--ref", caso.commit],
  ]) {
    const resultado = aplicar(caso, extras);
    assert.equal(resultado.json.codigo, "E_CANAL", JSON.stringify(resultado.json.erros));
    assert.notEqual(resultado.codigo, 0);
    assert.equal(estado(caso).commit, caso.commit);
    assert.equal(estado(caso).etapas.find((etapa) => etapa.id === "fonte").estado, "falhou");
    assert.equal(
      exigir("git", ["-C", caso.appDir, "rev-parse", "HEAD^{commit}"], SERVICO),
      divergente,
    );
  }
  assert.deepEqual(metadados(caso.origem), antes);
});

it("recusa --ref SHA sem objeto na origem Git sem promover a declaração ao estado", () => {
  const caso = preparar();
  const antes = metadados(caso.origem);
  const inexistente = "b".repeat(40);
  assert.notEqual(inexistente, caso.commit);
  const resultado = aplicar(caso, ["--ref", inexistente]);
  assert.equal(resultado.json.codigo, "E_CANAL", JSON.stringify(resultado.json.erros));
  assert.notEqual(resultado.codigo, 0);
  assert.equal(estado(caso).commit, "");
  assert.equal(estado(caso).etapas.find((etapa) => etapa.id === "fonte").estado, "falhou");
  assert.deepEqual(metadados(caso.origem), antes);
});

it("recusa HEAD divergente na retomada direta posterior à fonte, sem tentativa intermediária", () => {
  for (const falhaCompose of [true, false]) {
    const caso = preparar();
    const origemAntes = metadados(caso.origem);
    caso.falhaCompose = falhaCompose;
    const primeira = aplicar(caso, ["--ref", caso.commit]);
    assert.equal(primeira.json.codigo, falhaCompose ? "E_COMPOSE" : null);
    assert.equal(estado(caso).commit, caso.commit);
    exigir(
      "git",
      [
        "-C",
        caso.appDir,
        "-c",
        "user.name=Teste",
        "-c",
        "user.email=teste@example.invalid",
        "-c",
        "core.hooksPath=/dev/null",
        "commit",
        "--allow-empty",
        "-m",
        "test: diverge antes da retomada",
      ],
      SERVICO,
    );
    const divergente = exigir("git", ["-C", caso.appDir, "rev-parse", "HEAD^{commit}"], SERVICO);
    assert.notEqual(divergente, caso.commit);
    caso.falhaCompose = false;
    const antes = caso.chamadas.length;
    const retomada = aplicar(caso, ["--retomar", "--ref", caso.commit]);
    assert.equal(retomada.json.codigo, "E_CANAL", JSON.stringify(retomada.json.erros));
    assert.notEqual(retomada.codigo, 0);
    assert.equal(estado(caso).commit, caso.commit);
    assert.equal(estado(caso).etapas.find((etapa) => etapa.id === "fonte").estado, "falhou");
    assert.equal(
      caso.chamadas
        .slice(antes)
        .some(
          (item) => item.argumentos[1] === "up" || item.argumentos[0]?.endsWith("backup-banco.sh"),
        ),
      false,
    );
    assert.equal(
      exigir("git", ["-C", caso.appDir, "rev-parse", "HEAD^{commit}"], SERVICO),
      divergente,
    );
    assert.deepEqual(metadados(caso.origem), origemAntes);
    exigir(
      "git",
      ["-C", caso.appDir, "-c", "core.hooksPath=/dev/null", "checkout", "--detach", caso.commit],
      SERVICO,
    );
    const recuperada = aplicar(caso, ["--retomar", "--ref", caso.commit]);
    assert.equal(recuperada.codigo, 0, JSON.stringify(recuperada.json.erros));
    assert.equal(estado(caso).commit, caso.commit);
    assert.equal(commitAmbiente(caso), caso.commit);
  }
});

it("resolve --ref SHA abreviado pelo Git e preserva o SHA completo na repetição e retomada", () => {
  const caso = preparar();
  caso.git(
    "-c",
    "core.hooksPath=/dev/null",
    "commit",
    "--allow-empty",
    "-m",
    "test: avança a referência",
  );
  assert.notEqual(caso.git("rev-parse", "HEAD"), caso.commit);
  const abreviado = caso.commit.slice(0, 12);
  assert.equal(caso.git("rev-parse", "--verify", `${abreviado}^{commit}`), caso.commit);
  const antes = metadados(caso.origem);
  caso.iniciar = true;
  caso.saude = { ok: true, versao: "1.0.0", commit: caso.commit };
  for (const extras of [
    ["--ref", abreviado],
    ["--ref", abreviado],
    ["--retomar", "--ref", abreviado],
  ]) {
    const resultado = aplicar(caso, extras);
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json.erros));
    assert.equal(estado(caso).commit, caso.commit);
    assert.equal(caso.argumentoBuild, caso.commit);
    assert.equal(
      exigir("git", ["-C", caso.appDir, "rev-parse", "HEAD^{commit}"], SERVICO),
      caso.commit,
    );
    const saude = estado(caso).etapas.find((etapa) => etapa.id === "saude");
    assert.equal(saude.estado, "concluida");
    assert.equal(saude.detalhes.commit, caso.commit);
    assert.equal(saude.detalhes.verificado, true);
  }
  assert.deepEqual(metadados(caso.origem), antes);
});
