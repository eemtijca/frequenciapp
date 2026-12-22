// Testa o aplicar do perfil simples com dublês de Docker, systemd, banco, rede, backup e saúde.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, it } from "node:test";
import { principal } from "../../scripts/instalador/cli.mjs";
import { executarPadrao } from "../../scripts/instalador/detectar.mjs";
import { gravarArquivoAtomico, gravarEstado, lerEstado } from "../../scripts/instalador/estado.mjs";
import { ErroInstalador } from "../../scripts/instalador/json.mjs";
import { lerEnv } from "../../scripts/instalador/passos/contexto.mjs";
import { identidadeCompose } from "../../scripts/servidor/identidade.mjs";
import { criarDaemonCron } from "./fixtures/daemon-cron.mjs";

const RAIZ = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const FIXTURE = path.join(RAIZ, "tests", "instalador", "fixtures", "aplicar", "repo");
const DAEMON = "daemon-qa";
const DIRETORIOS = [];

function temporario() {
  const diretorio = fs.mkdtempSync(path.join(os.tmpdir(), "frequenciapp-aplicar-"));
  DIRETORIOS.push(diretorio);
  return diretorio;
}

function prepararRaiz() {
  const raiz = temporario();
  criarDaemonCron(raiz);
  fs.mkdirSync(path.join(raiz, "var/log/frequenciapp"), { recursive: true, mode: 0o755 });
  try {
    fs.chmodSync(path.join(raiz, "var/log"), 0o755);
    fs.chmodSync(path.join(raiz, "var/log/frequenciapp"), 0o755);
  } catch {}
  const appDir = path.join(raiz, "opt", "frequenciapp");
  fs.cpSync(FIXTURE, appDir, { recursive: true });
  const normalizarLeitura = (diretorio) => {
    fs.chmodSync(diretorio, 0o755);
    for (const entrada of fs.readdirSync(diretorio, { withFileTypes: true })) {
      const caminho = path.join(diretorio, entrada.name);
      if (entrada.isDirectory()) normalizarLeitura(caminho);
      else if (entrada.isFile()) fs.chmodSync(caminho, 0o644);
    }
  };
  normalizarLeitura(appDir);
  fs.mkdirSync(path.join(appDir, "scripts", "servidor"), { recursive: true });
  for (const script of ["agenda.sh", "backup-planilhas.sh", "renovar-certificado.sh"]) {
    fs.writeFileSync(
      path.join(appDir, "scripts", "servidor", script),
      "#!/usr/bin/env bash\nexit 0\n",
      {
        mode: 0o755,
      },
    );
    fs.chmodSync(path.join(appDir, "scripts", "servidor", script), 0o755);
  }
  fs.mkdirSync(path.join(appDir, "manutencao"), { recursive: true });
  fs.writeFileSync(path.join(appDir, "manutencao", "go.mod"), "module exemplo/frequenciapp\n", {
    mode: 0o644,
  });
  const git = (...argumentos) => {
    const resultado = executarPadrao("git", ["-C", appDir, ...argumentos], {
      env: {
        ...process.env,
        HOME: raiz,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
      },
    });
    assert.equal(resultado.status, 0, resultado.stderr);
    return String(resultado.stdout ?? "").trim();
  };
  git("-c", "init.templateDir=", "init", "-q");
  git("config", "user.name", "Ensaio");
  git("config", "user.email", "ensaio@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("add", "manutencao");
  git("commit", "-qm", "test: grava módulo sintético");
  fs.mkdirSync(path.join(raiz, "proc", "1"), { recursive: true });
  fs.writeFileSync(path.join(raiz, "proc", "1", "comm"), "init\n");
  const senhaAdmin = path.join(raiz, "senha-admin");
  fs.writeFileSync(senhaAdmin, "SenhaAdmin123\n", { mode: 0o600 });
  fs.chmodSync(senhaAdmin, 0o600);
  return { raiz, appDir, senhaAdmin, commit: git("rev-parse", "HEAD") };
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

function commitDaRaiz(raiz) {
  const resultado = executarPadrao("git", [
    "-C",
    path.join(raiz, "opt", "frequenciapp"),
    "rev-parse",
    "HEAD",
  ]);
  return String(resultado.stdout ?? "").trim();
}

function modeloComposeDaRaiz(raiz) {
  const ambiente = lerMapaDaRaiz(raiz);
  const projeto = ambiente.get("COMPOSE_PROJECT_NAME") || "frequenciapp-teste";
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

function prepararInsumosEIdentidade(raiz) {
  const ambiente = lerMapaDaRaiz(raiz);
  const chave = ambiente.get("BACKUP_GPG_CHAVE_PUBLICA");
  if (chave && !fs.existsSync(chave)) {
    fs.mkdirSync(path.dirname(chave), { recursive: true, mode: 0o700 });
    fs.writeFileSync(chave, "-----BEGIN PGP PUBLIC KEY BLOCK-----\nsintetica\n", {
      mode: 0o600,
    });
  }
  if (ambiente.get("BACKUP_REMOTO")) {
    const rclone = ambiente.get("BACKUP_RCLONE_CONFIG");
    if (rclone && !fs.existsSync(rclone)) {
      fs.mkdirSync(path.dirname(rclone), { recursive: true, mode: 0o700 });
      fs.writeFileSync(rclone, "[destino]\ntype = local\n", { mode: 0o600 });
    }
  }
  const identidade = path.join(raiz, "etc", "frequenciapp", "identidade.json");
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
    fs.chmodSync(identidade, 0o600);
  }
  return identidade;
}

function publicarParExistente(raiz, { remoto = "", atualizacao } = {}) {
  const configDir = path.join(raiz, "etc", "frequenciapp");
  const appDir = path.join(raiz, "opt", "frequenciapp");
  fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const appEnv = path.join(configDir, "app.env");
  const opsEnv = path.join(configDir, "ops.env");
  for (const arquivo of [appEnv, opsEnv]) {
    if (!fs.existsSync(arquivo)) fs.writeFileSync(arquivo, "", { mode: 0o600 });
    fs.chmodSync(arquivo, 0o600);
  }
  const ambiente = lerMapaDaRaiz(raiz);
  const project = ambiente.get("COMPOSE_PROJECT_NAME") || "frequenciapp-teste";
  const proxyModo = ambiente.get("PROXY_MODO") || "container";
  const proxyTipo = ambiente.get("PROXY_TIPO") || "caddy";
  const layers = ambiente.get("COMPOSE_ARQUIVOS")
    ? ambiente.get("COMPOSE_ARQUIVOS").split(":")
    : [
        "compose.yml",
        "compose.servidor.yml",
        proxyModo === "sistema"
          ? "compose.servidor-proxy-host.yml"
          : `compose.servidor-${proxyTipo}.yml`,
      ];
  if (
    ambiente.get("OBSERVABILIDADE_HABILITADA") === "true" &&
    !layers.includes("compose.observabilidade.yml")
  ) {
    layers.push("compose.observabilidade.yml");
  }
  for (const layer of layers) {
    const arquivo = path.join(appDir, layer);
    if (!fs.existsSync(arquivo)) {
      fs.mkdirSync(path.dirname(arquivo), { recursive: true });
      fs.writeFileSync(arquivo, "services: {}\n", { mode: 0o644 });
      fs.chmodSync(arquivo, 0o644);
    }
  }
  const backupDir = ambiente.get("BACKUP_DIR") || path.join(raiz, "var/backups/frequenciapp");
  const backupBancoDir = ambiente.get("BACKUP_BANCO_DIR") || path.join(backupDir, "banco");
  const estadoExecutor = path.join(raiz, "var/lib/frequenciapp-manutencao");
  for (const diretorio of [
    backupDir,
    backupBancoDir,
    path.join(raiz, "var", "lib"),
    estadoExecutor,
  ]) {
    fs.mkdirSync(diretorio, { recursive: true, mode: 0o700 });
    if (diretorio !== path.join(raiz, "var", "lib")) fs.chmodSync(diretorio, 0o700);
  }
  const trava = path.join(estadoExecutor, "manutencao.lock");
  if (!fs.existsSync(trava)) fs.writeFileSync(trava, "", { mode: 0o600 });
  fs.chmodSync(trava, 0o600);
  const destinoRemoto = remoto || ambiente.get("BACKUP_REMOTO") || "";
  const linhasExtras = [];
  if (!ambiente.get("BACKUP_CRIPTOGRAFIA")) linhasExtras.push("BACKUP_CRIPTOGRAFIA=gpg");
  if (!ambiente.get("BACKUP_GPG_DESTINATARIO")) {
    linhasExtras.push(`BACKUP_GPG_DESTINATARIO=${"A".repeat(40)}`);
  }
  if (!ambiente.get("BACKUP_GPG_FINGERPRINT")) {
    linhasExtras.push(`BACKUP_GPG_FINGERPRINT=${"A".repeat(40)}`);
  }
  let arquivoRclone = ambiente.get("BACKUP_RCLONE_CONFIG") || "";
  if (destinoRemoto) {
    if (!arquivoRclone) arquivoRclone = path.join(configDir, "rclone.conf");
    if (!ambiente.get("BACKUP_REMOTO")) linhasExtras.push(`BACKUP_REMOTO=${destinoRemoto}`);
    if (!ambiente.get("BACKUP_RCLONE_CONFIG")) {
      linhasExtras.push(`BACKUP_RCLONE_CONFIG=${arquivoRclone}`);
    }
    if (!fs.existsSync(arquivoRclone)) {
      fs.mkdirSync(path.dirname(arquivoRclone), { recursive: true, mode: 0o700 });
      fs.writeFileSync(arquivoRclone, "[destino]\ntype = local\n", { mode: 0o600 });
    }
    fs.chmodSync(arquivoRclone, 0o600);
  }
  let arquivoChavePublica = ambiente.get("BACKUP_GPG_CHAVE_PUBLICA") || "";
  if (!arquivoChavePublica) {
    arquivoChavePublica = path.join(configDir, "backup-publica.asc");
    linhasExtras.push(`BACKUP_GPG_CHAVE_PUBLICA=${arquivoChavePublica}`);
  }
  if (!fs.existsSync(arquivoChavePublica)) {
    fs.mkdirSync(path.dirname(arquivoChavePublica), { recursive: true, mode: 0o700 });
    fs.writeFileSync(arquivoChavePublica, "-----BEGIN PGP PUBLIC KEY BLOCK-----\n", {
      mode: 0o600,
    });
  }
  fs.chmodSync(arquivoChavePublica, 0o600);
  if (linhasExtras.length) {
    fs.appendFileSync(opsEnv, `${linhasExtras.join("\n")}\n`);
    fs.chmodSync(opsEnv, 0o600);
  }
  const mapaFinal = lerMapaDaRaiz(raiz);
  const commit = commitDaRaiz(raiz);
  const revisao = commit;
  const binario = elfSintetico();
  const config = {
    esquema: 1,
    diretorioCompose: appDir,
    arquivosCompose: layers,
    arquivoEnvCompose: appEnv,
    arquivoEnvOperacao: opsEnv,
    projeto: project,
    servicoBanco: "db",
    nomeBanco: mapaFinal.get("POSTGRES_DB") || "frequencia",
    usuarioBanco: mapaFinal.get("POSTGRES_USER") || "frequencia",
    usuarioRestauracao: `${mapaFinal.get("POSTGRES_USER") || "frequencia"}_restauracao`,
    diretorioBackup: backupBancoDir,
    diretorioEstado: estadoExecutor,
    remoto: destinoRemoto,
    arquivoRclone: destinoRemoto ? arquivoRclone : "",
    caminhoTrava: trava,
    cifra: {
      tipo: "gpg",
      destinatario: `${"B".repeat(40)}!`,
      arquivoChavePublica,
    },
    atualizacao: atualizacao ?? {
      habilitada: false,
      canal: "release",
      release: "v1.0.0",
      referenciaMain: "origin/main",
      permitirMigracoes: false,
      imagem: "ghcr.io/eemtijca/frequenciapp",
    },
  };
  const configBytes = Buffer.from(`${JSON.stringify(config, null, 2)}\n`);
  const hash = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
  const versaoId = `${revisao}-${hash(`${hash(binario)}:${hash(configBytes)}`).slice(0, 16)}`;
  const base = path.join(raiz, "opt", "frequenciapp-executor");
  const diretorio = path.join(base, "versoes", versaoId);
  fs.mkdirSync(diretorio, { recursive: true, mode: 0o755 });
  fs.chmodSync(diretorio, 0o755);
  const binarioCaminho = path.join(diretorio, "frequenciapp-manutencao");
  fs.writeFileSync(binarioCaminho, binario, { mode: 0o755 });
  fs.chmodSync(binarioCaminho, 0o555);
  const configCaminho = path.join(diretorio, "manutencao.json");
  fs.writeFileSync(configCaminho, configBytes, { mode: 0o600 });
  fs.chmodSync(configCaminho, 0o600);
  const manifesto = {
    esquema: 1,
    revisao,
    binario: { arquivo: "frequenciapp-manutencao", sha256: hash(binario) },
    config: { arquivo: "manutencao.json", sha256: hash(configBytes) },
  };
  fs.writeFileSync(
    path.join(diretorio, "manifesto.json"),
    `${JSON.stringify(manifesto, null, 2)}\n`,
    {
      mode: 0o600,
    },
  );
  fs.chmodSync(path.join(diretorio, "manifesto.json"), 0o600);
  fs.mkdirSync(base, { recursive: true, mode: 0o711 });
  try {
    fs.chmodSync(base, 0o711);
  } catch {}
  const atual = path.join(base, "atual");
  try {
    fs.unlinkSync(atual);
  } catch {}
  fs.symlinkSync(path.join("versoes", versaoId), atual);
  fs.rmSync(path.join(configDir, "identidade.json"), { force: true });
  prepararInsumosEIdentidade(raiz);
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

function deteccaoFalsa() {
  return {
    distro: "ubuntu",
    versaoDistro: "26.04",
    codename: "resolute",
    idLike: ["debian"],
    familia: "debian",
    tier: 1,
    motivoTier: "",
    arquitetura: "amd64",
    gerenciador: "apt",
    iniciador: "systemd",
    iniciadorOrigem: "sistema",
    container: false,
    firewall: "ufw",
    selinux: "ausente",
    apparmor: "enforcing",
    docker: {
      presente: true,
      versao: "29.8.2",
      daemon: "ativo",
      composePresente: true,
      composeVersao: "2.39.1",
      composeSuficiente: true,
      usuarioNoGrupo: true,
    },
    instalacao: { existente: false },
    avisos: [],
  };
}

function pacote(idNome, nome, extra = {}) {
  return {
    pacote: idNome,
    nome,
    presente: true,
    comandoPresente: true,
    versao: "1.0.0",
    versaoMinima: "",
    acao: "nenhuma",
    grupo: "base",
    origem: "distro",
    ...extra,
  };
}

function auditoriaFalsa(cenario) {
  const pacotes = [
    pacote("bash", "bash"),
    pacote("curl", "curl"),
    pacote("ca-certificates", "ca-certificates"),
    pacote("git", "git"),
    pacote("jq", "jq", cenario.instalouPacotes ? {} : { presente: false, acao: "instalar" }),
    pacote("openssl", "openssl"),
    pacote("gpg", "gnupg"),
    pacote("tar", "tar"),
    pacote("gzip", "gzip"),
    pacote("flock", "util-linux"),
    pacote("sha256sum", "coreutils"),
    pacote("docker", "docker-ce", { grupo: "docker" }),
    pacote("compose", "docker-compose-plugin", { grupo: "docker", versao: "2.39.1" }),
  ];
  return {
    gerenciador: "apt",
    familia: "debian",
    pacotes,
    resumo: {
      total: pacotes.length,
      presentes: pacotes.filter((item) => item.presente).length,
      faltantes: pacotes.filter((item) => item.acao === "instalar").length,
      desatualizados: 0,
    },
    avisos: [],
  };
}

function ok(stdout = "") {
  return { status: 0, stdout, stderr: "", erro: null };
}

function falha(stderr = "") {
  return { status: 1, stdout: "", stderr, erro: null };
}

function criarDeps({ raiz, cenario, chamadas }) {
  const deps = {
    raiz,
    uid: () => 0,
    usuarioServico: "frequenciapp",
    agora: () => "2026-11-11T12:00:00Z",
    esperar: () => {},
    lerDisco: () => ({ livreBytes: 50 * 1024 ** 3, livreGiB: 50, totalGiB: 100 }),
    memoriaTotal: () => 8 * 1024 ** 3,
    raizRepositorio: FIXTURE,
    detectar: () => ({
      ...deteccaoFalsa(),
      iniciador: cenario.semSystemctl ? "openrc" : "systemd",
    }),
    detectarBasico: () => ({
      ...deteccaoFalsa(),
      iniciador: cenario.semSystemctl ? "openrc" : "systemd",
    }),
    auditarPacotes: () => auditoriaFalsa(cenario),
    lerEstado,
    gravarEstado,
    gravarArquivoAtomico,
    comandoExiste: (nome) =>
      nome === "systemctl"
        ? !cenario.semSystemctl
        : nome === "rc-service"
          ? Boolean(cenario.semSystemctl)
          : nome === "crond"
            ? Boolean(cenario.cronieAtivo)
            : ["ss", "ufw", "timedatectl", "crontab", "cron", "id"].includes(nome),
    adquirirTrava: () => {
      if (cenario.travaOcupada) {
        throw new ErroInstalador("E_VALIDACAO", "A trava do instalador está ocupada.", {
          documentacao: "docs/instalador.md#trava",
        });
      }
      return { liberar() {} };
    },
    executar: (comando, argumentos = [], opcoes = {}) =>
      simular({ raiz, cenario, chamadas }, comando, argumentos, opcoes),
  };
  return deps;
}

function simular(contexto, comando, argumentos, opcoes) {
  const { raiz, cenario, chamadas } = contexto;
  chamadas.push({ comando, argumentos, opcoes });
  const nome = path.basename(String(comando));
  if (nome === "git" || nome === "tar") return executarPadrao(comando, argumentos, opcoes);
  if (nome === "rc-service") {
    if (argumentos[0] === "--exists") return argumentos[1] === "cron" ? ok() : falha();
    return argumentos[0] === "cron" ? ok(" * status: started\n") : falha();
  }
  if (nome === "setpriv") return cenario.semNodeCron ? falha("Node ausente no PATH do cron") : ok();
  if (nome === "timedatectl") return ok("Timezone=America/Fortaleza\n");
  if (nome === "date") return ok("America/Fortaleza\n");
  if (nome === "gpg") {
    if (argumentos.includes("--show-keys")) {
      return ok(gpgColunas("A".repeat(40), "B".repeat(40)));
    }
    return ok("");
  }
  if (nome === "rclone") {
    const ambiente = lerMapaDaRaiz(raiz);
    const perfil = (ambiente.get("BACKUP_REMOTO") || "destino:remoto").split(":")[0];
    return ok(argumentos.includes("--long") ? `${perfil}: remote\n` : `${perfil}:\n`);
  }
  if (nome === "go") {
    if (argumentos[0] === "version") return ok(`go version go1.26.11 linux/amd64\n`);
    return falha("go não é usado pelo instalador atual");
  }
  if (nome === "id") {
    if (argumentos[0] === "-u" && argumentos[1] === "--") return ok(`${process.geteuid()}\n`);
    if (["-u", "-g"].includes(argumentos[0])) return ok("1000");
    if (argumentos[0] === "-G") return ok("1000");
    if (argumentos[0] === "-nG") return ok("frequenciapp docker");
    return ok("");
  }
  if (nome === "apt-get") {
    if (argumentos[0] === "install") cenario.instalouPacotes = true;
    return ok("");
  }
  if (nome === "docker") {
    if (argumentos[0] === "--version") return ok("Docker version 29.8.2, build teste");
    if (argumentos[0] === "info") {
      if (argumentos.includes("--format") && argumentos.includes("{{.ID}}")) {
        return ok(`${DAEMON}\n`);
      }
      return ok("29.8.2");
    }
    if (argumentos[0] === "compose" && argumentos[1] === "version") return ok("2.39.1");
    if (argumentos[0] === "image" && argumentos[1] === "inspect") return ok("[]\n");
    if (argumentos[0] === "pull") return ok("pulled\n");
    if (argumentos[0] === "run") {
      if (cenario.falhaBuildGo) return falha("falha sintética de compilação");
      const volumes = [];
      for (let i = 0; i < argumentos.length; i += 1) {
        if (argumentos[i] === "-v") volumes.push(String(argumentos[i + 1] ?? ""));
      }
      const saida = volumes.find((valor) => valor.endsWith(":/saida:rw"));
      assert.ok(saida, "montagem de saída ausente");
      const destino = path.join(saida.slice(0, -":/saida:rw".length), "frequenciapp-manutencao");
      fs.writeFileSync(destino, elfSintetico(), { mode: 0o755 });
      fs.chmodSync(destino, 0o755);
      return ok("");
    }
    if (argumentos[0] === "ps") return ok("");
    if (argumentos[0] === "volume") return ok("");
    if (argumentos[0] === "inspect") {
      const modelo = modeloComposeDaRaiz(raiz);
      return ok(JSON.stringify(containersDaRaiz(raiz, modelo)));
    }
    if (argumentos[0] === "compose") return simularDockerCompose(contexto, argumentos);
    if (argumentos[0] === "exec" && argumentos[2] === "pg_isready") return ok("accepting");
    if (argumentos[0] === "exec" && argumentos[2] === "postgres") {
      return ok("postgres (PostgreSQL) 17.4");
    }
    return ok("");
  }
  if (nome === "ss") {
    return ok(
      cenario.portaOcupada
        ? "State Recv-Q Send-Q Local Address:Port\nLISTEN 0 4096 0.0.0.0:80 0.0.0.0:*\n"
        : "State Recv-Q Send-Q Local Address:Port\n",
    );
  }
  if (nome === "frequenciapp-manutencao") return simularExecutor(contexto, argumentos);
  if (nome === "bash") {
    const script = String(argumentos[0] ?? "");
    const resto = argumentos.slice(1);
    if (script.endsWith("compose.sh")) return simularCompose(contexto, resto);
    if (script.endsWith("identidade.sh")) {
      const arquivo = prepararInsumosEIdentidade(raiz);
      cenario.identidade = fs.existsSync(arquivo);
      return ok("");
    }
    return ok("");
  }
  if (nome === "systemctl") {
    if (argumentos.includes("--property=MainPID")) return ok(cenario.cronSemPid ? "0\n" : "707\n");
    if (argumentos[0] === "is-active" && cenario.daemonCronParado) {
      return { status: 3, stdout: "inactive\n", stderr: "", erro: null };
    }
    if (argumentos[0] === "is-active" && cenario.cronieAtivo) {
      return argumentos[1] === "cronie"
        ? ok("active\n")
        : { status: 3, stdout: "inactive\n", stderr: "", erro: null };
    }
    if (argumentos[0] === "is-active" && ["cronie", "crond"].includes(argumentos[1])) {
      return { status: 3, stdout: "inactive\n", stderr: "", erro: null };
    }
    if (argumentos[0] === "show" && argumentos.includes("--property=LoadState,FragmentPath")) {
      return ok(`loaded\n${path.join(raiz, "etc/systemd/system/frequenciapp-falha@.service")}\n`);
    }
    if (argumentos[0] === "show" && argumentos.includes("--property=LoadState")) {
      return ok("loaded\n");
    }
    if (argumentos[0] === "list-jobs") return ok("");
    if (argumentos[0] === "daemon-reload" && cenario.recargaSystemd) {
      if (cenario.recargaSystemd.falha) return falha("recarga simulada indisponível");
      cenario.recargaSystemd.unidadeCarregada = fs.readFileSync(
        path.join(raiz, "etc/systemd/system/frequenciapp-falha@.service"),
        "utf8",
      );
    }
    return ok("active");
  }
  if (nome === "ufw") {
    if (argumentos[0] === "status") return ok("Status: active\n22/tcp ALLOW Anywhere\n");
    return ok("");
  }
  if (nome === "useradd" || nome === "usermod" || nome === "chown" || nome === "chmod") {
    return ok("");
  }
  if (nome === "sleep") return ok("");
  return ok("");
}

function simularDockerCompose(contexto, argumentos) {
  const { raiz } = contexto;
  if (argumentos.includes("config")) {
    if (argumentos.includes("--hash")) return ok(`db ${"d".repeat(64)}\n`);
    if (argumentos.includes("--services")) return ok("db\napp\n");
    if (argumentos.includes("--format")) {
      return ok(JSON.stringify(modeloComposeDaRaiz(raiz)));
    }
    return ok("");
  }
  if (argumentos.includes("ps")) {
    if (argumentos.includes("--quiet") || argumentos.includes("-aq")) {
      const modelo = modeloComposeDaRaiz(raiz);
      return ok(
        `${containersDaRaiz(raiz, modelo)
          .map(({ Id }) => Id)
          .join("\n")}\n`,
      );
    }
    return ok("");
  }
  if (argumentos.includes("exec")) {
    if (argumentos.includes("psql")) {
      return ok(
        JSON.stringify({
          cluster: "42",
          oid: "1024",
          diretorioDados: "/var/lib/postgresql/data",
          incompletas: 0,
          ledger: "f".repeat(64),
        }),
      );
    }
    return ok("");
  }
  if (argumentos.includes("inspect")) return ok("");
  return ok("");
}

function simularExecutor(contexto, argumentos) {
  const { raiz, cenario } = contexto;
  const comando = argumentos[0];
  const config = argumentos.includes("--config")
    ? argumentos[argumentos.indexOf("--config") + 1]
    : path.join(raiz, "opt", "frequenciapp-executor", "atual", "manutencao.json");
  const ambiente = lerMapaDaRaiz(raiz);
  const remoto = ambiente.get("BACKUP_REMOTO") || "";
  if (comando === "versao") {
    return envelopeExecutor("versao", {
      revisao: commitDaRaiz(raiz),
      comandos: ["versao", "validar-config", "situacao", "backup", "verificar", "restaurar"],
      subcomandos: ["atualizar automatico"],
    });
  }
  if (comando === "validar-config") return envelopeExecutor("validar-config");
  if (comando === "backup") {
    if (argumentos.includes("--simular")) return envelopeExecutor("backup", { simulado: true });
    if (cenario.backupFalha) {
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
    cenario.backups = (cenario.backups ?? 0) + 1;
    const conjunto = `frequenciapp-20261111T120000Z-${cenario.backups.toString(16).padStart(8, "0")}`;
    const manifestoSha256 = "b".repeat(64);
    const membroSha256 = "c".repeat(64);
    cenario.backupAtual = { conjunto, manifestoSha256, membroSha256 };
    return envelopeExecutor("backup", {
      conjunto,
      manifestoSha256,
      membros: [{ nome: `${conjunto}.dump.gpg`, sha256: membroSha256, bytes: 13 }],
      remotoConfirmado: true,
    });
  }
  if (comando === "verificar") {
    if (cenario.verificacaoBackupFalha) return falha("falha simulada na verificação");
    if (!cenario.backupAtual) return falha("formato de backup ausente");
    const remotoVerificado = argumentos.includes("--remoto");
    return envelopeExecutor("verificar", {
      conjunto: cenario.backupAtual.conjunto,
      manifestoSha256: cenario.backupAtual.manifestoSha256,
      membros: [
        {
          nome: `${cenario.backupAtual.conjunto}.dump.gpg`,
          sha256: cenario.backupAtual.membroSha256,
          bytes: 13,
        },
      ],
      origem: remotoVerificado ? "remoto" : "local",
      ...(remotoVerificado ? { destino: remoto } : {}),
    });
  }
  if (comando === "situacao") {
    if (cenario.situacaoFalha) return falha("falha simulada na situação");
    const confirmacoes = cenario.backupAtual
      ? [
          {
            nome: cenario.backupAtual.conjunto,
            destino: remoto,
            evidenciaOrigem: "manifesto-local",
            espelhoLocal: "corresponde",
            manifestoSha256: cenario.backupAtual.manifestoSha256,
            membroSha256: cenario.backupAtual.membroSha256,
          },
        ]
      : [];
    return envelopeExecutor("situacao", {
      config,
      confirmacoes,
      conjuntos: cenario.backupAtual ? [{ nome: cenario.backupAtual.conjunto }] : [],
      quantidade: cenario.backupAtual ? 1 : 0,
    });
  }
  if (comando === "restaurar") return envelopeExecutor("restaurar");
  return falha("subcomando não previsto");
}

// Projeta apenas os campos do serviço Caddy afetados por esta seam; o hash é sintético.
function proxyDesejado(raiz) {
  const ops = fs.readFileSync(path.join(raiz, "etc/frequenciapp/ops.env"), "utf8");
  return Object.fromEntries(
    ["CADDYFILE", "DOMINIO", "ACME_EMAIL", "ACME_CA"].map((chave) => [chave, valorEnv(ops, chave)]),
  );
}

function simularCompose(contexto, argumentos) {
  const { raiz, cenario } = contexto;
  const desejado = proxyDesejado(raiz);
  const hash = crypto.createHash("sha256").update(JSON.stringify(desejado)).digest("hex");
  if (argumentos[0] === "config") {
    if (argumentos[1] === "--hash") return ok(`caddy ${hash}\n`);
    if (argumentos.includes("--format") && argumentos.includes("json")) {
      return ok(JSON.stringify(modeloComposeDaRaiz(raiz)));
    }
    return ok("");
  }
  if (argumentos[0] === "ps") {
    if (argumentos.includes("-q")) return ok("dbid\n");
    if (argumentos.includes("json")) {
      if (!cenario.pilhaSaudavel) return ok("[]");
      // Compose 2.39.1 emite JSON por linha e Labels como texto separado por vírgulas.
      return ok(
        [
          { Service: "app", State: "running", Health: "healthy" },
          { Service: "db", State: "running", Health: "healthy" },
          {
            Service: "caddy",
            Project: "frequenciapp-teste",
            State: "running",
            Health: "",
            Labels: `com.docker.compose.service=caddy,com.docker.compose.config-hash=${cenario.proxyHash},com.docker.compose.project=frequenciapp-teste`,
          },
        ]
          .map((servico) => JSON.stringify(servico))
          .join("\n"),
      );
    }
    return ok("");
  }
  if (argumentos[0] === "up") {
    cenario.up = (cenario.up ?? 0) + 1;
    if (cenario.proxyUpFalha) return falha("falha antes da aplicação do proxy");
    if (cenario.proxyUpIgnorado) return ok("");
    cenario.recriacoes ??= { app: 0, db: 0, caddy: 0 };
    if (!cenario.pilhaSaudavel) {
      cenario.recriacoes.app += 1;
      cenario.recriacoes.db += 1;
    }
    if (cenario.proxyHash !== hash || argumentos.includes("--force-recreate")) {
      cenario.proxyEfetivo = { ...desejado };
      cenario.proxyHash = hash;
      cenario.recriacoes.caddy += 1;
    }
    cenario.pilhaSaudavel = true;
    return ok("");
  }
  if (argumentos[0] === "exec") {
    if (argumentos.includes("./docker/app/migrar.mjs")) {
      if (cenario.migracaoFalha) return falha("falha simulada na migração");
      cenario.migracoes = (cenario.migracoes ?? 0) + 1;
      return ok("[migrar] Banco já está na última revisão.\n");
    }
    if (argumentos.includes("psql")) {
      if (argumentos.some((item) => String(item).includes("select 1 from usuarios"))) {
        return ok(cenario.contaExistente ? "1\n" : "\n");
      }
      return ok("");
    }
    if (
      argumentos.some(
        (item) =>
          String(item).endsWith("criar-admin.mjs") ||
          String(item).endsWith("criar-coordenacao.mjs"),
      )
    ) {
      cenario.contaExistente = true;
      cenario.contas = (cenario.contas ?? 0) + 1;
      return ok("");
    }
    if (argumentos.includes("-e") && argumentos.includes("app")) {
      if (cenario.saudeFalha) return falha("health check falhou");
      return ok(JSON.stringify({ ok: true, versao: "1.0.0", commit: commitDaRaiz(raiz) }));
    }
    return ok("");
  }
  return ok("");
}

function argumentos(_raiz, senhaAdmin, extras = [], perfil = "simples") {
  return [
    "aplicar",
    "--sim",
    "--modo-teste",
    "--json",
    "--nao-interativo",
    "--perfil",
    perfil,
    "--canal",
    "release",
    "--tag",
    "v1.0.0",
    "--dominio",
    "frequencia.teste",
    "--email-acme",
    "admin@escola.teste",
    "--email-admin",
    "direcao@escola.teste",
    "--arquivo-senha-admin",
    senhaAdmin,
    "--destinatario-gpg",
    "A".repeat(40),
    "--proxy",
    "caddy",
    "--tls",
    "acme",
    "--diretorio-fonte",
    "/opt/frequenciapp",
    ...extras,
  ];
}

function executar(argumentosCli, deps) {
  let stdout = "";
  let stderr = "";
  const codigo = principal(
    argumentosCli,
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

function cenarioPadrao() {
  return {
    portaOcupada: false,
    pilhaSaudavel: false,
    migracaoFalha: false,
    saudeFalha: false,
    backupFalha: false,
    contaExistente: false,
    travaOcupada: false,
    instalouPacotes: false,
  };
}

function estadoDaRaiz(raiz) {
  return path.join(raiz, "var/lib/frequenciapp/instalacao.json");
}

function valorEnv(texto, chave) {
  const combinacao = new RegExp(`^${chave}=(.*)$`, "m").exec(texto);
  return combinacao ? combinacao[1] : "";
}

after(() => {
  for (const diretorio of DIRETORIOS) fs.rmSync(diretorio, { recursive: true, force: true });
});

describe("aplicar do perfil simples", () => {
  it("não chega ao Compose com Node privado ou daemon sem identidade comprovada", () => {
    for (const [ajustes, motivo] of [
      [{ semNodeCron: true }, /Node.js.*PATH do cron/],
      [{ cronSemPid: true }, /daemon de cron.*inconclusivo/],
      [{ cronSemExecutavel: true }, /executável.*daemon de cron/],
    ]) {
      const { raiz, senhaAdmin } = prepararRaiz();
      if (ajustes.cronSemExecutavel) fs.unlinkSync(path.join(raiz, "proc/707/exe"));
      const chamadas = [];
      const resultado = executar(
        argumentos(raiz, senhaAdmin),
        criarDeps({ raiz, cenario: { ...cenarioPadrao(), ...ajustes }, chamadas }),
      );
      assert.equal(resultado.codigo, 7);
      assert.match(JSON.stringify(resultado.json.erros), motivo);
      assert.ok(
        !chamadas.some(({ argumentos: args }) =>
          args.some((arg) => String(arg).endsWith("compose.sh")),
        ),
      );
      assert.equal(fs.existsSync(path.join(raiz, "etc/cron.d/frequenciapp")), false);
    }
  });

  it("reconcilia somente o Caddy legado saudável ao selecionar IPv4 público", (t) => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const cenario = cenarioPadrao();
    const args = argumentos(raiz, senhaAdmin);
    const inicial = executar(args, criarDeps({ raiz, cenario, chamadas: [] }));
    assert.equal(inicial.codigo, 0, JSON.stringify(inicial.json?.erros ?? inicial.stderr));
    assert.equal(cenario.proxyEfetivo.CADDYFILE, "infra/servidor/Caddyfile");
    args[args.indexOf("--dominio") + 1] = "203.0.113.10";
    const chamadas = [];
    const resultado = executar(args, criarDeps({ raiz, cenario, chamadas }));
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
    assert.equal(
      valorEnv(fs.readFileSync(path.join(raiz, "etc/frequenciapp/ops.env"), "utf8"), "CADDYFILE"),
      "infra/servidor/Caddyfile.ipv4",
    );
    t.diagnostic(
      JSON.stringify({
        proxyEfetivo: cenario.proxyEfetivo,
        chamadasCompose: chamadas
          .filter((item) => String(item.argumentos[0]).endsWith("compose.sh"))
          .map((item) => item.argumentos.slice(1)),
        recriacoes: cenario.recriacoes,
      }),
    );
    assert.deepEqual(
      cenario.proxyEfetivo,
      {
        CADDYFILE: "infra/servidor/Caddyfile.ipv4",
        DOMINIO: "203.0.113.10",
        ACME_EMAIL: "admin@escola.teste",
        ACME_CA: "https://acme-v02.api.letsencrypt.org/directory",
      },
      `Proxy efetivo após a CLI; chamadas up: ${cenario.up}`,
    );
    assert.deepEqual(
      chamadas
        .filter(
          (item) =>
            String(item.argumentos[0]).endsWith("compose.sh") && item.argumentos[1] === "up",
        )
        .map((item) => item.argumentos.slice(1)),
      [["up", "-d", "--no-deps", "caddy"]],
    );
    assert.deepEqual(cenario.recriacoes, { app: 1, db: 1, caddy: 2 });
  });
  it("converge de TLS interno para ACME e mantém a repetição saudável idempotente", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const cenario = cenarioPadrao();
    const args = argumentos(raiz, senhaAdmin);
    args[args.indexOf("--dominio") + 1] = "203.0.113.10";
    args[args.indexOf("--tls") + 1] = "interno";
    assert.equal(executar(args, criarDeps({ raiz, cenario, chamadas: [] })).codigo, 0);
    assert.equal(cenario.proxyEfetivo.CADDYFILE, "infra/servidor/Caddyfile.interno");
    args[args.indexOf("--tls") + 1] = "acme";
    args[args.indexOf("--email-acme") + 1] = "tls@escola.teste";
    args.push("--acme-staging");
    const chamadas = [];
    const resultado = executar(
      [...args, "--desde-etapa", "ambiente"],
      criarDeps({ raiz, cenario, chamadas }),
    );
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
    assert.deepEqual(cenario.proxyEfetivo, {
      CADDYFILE: "infra/servidor/Caddyfile.ipv4",
      DOMINIO: "203.0.113.10",
      ACME_EMAIL: "tls@escola.teste",
      ACME_CA: "https://acme-staging-v02.api.letsencrypt.org/directory",
    });
    assert.deepEqual(
      chamadas
        .filter(
          (item) =>
            String(item.argumentos[0]).endsWith("compose.sh") && item.argumentos[1] === "up",
        )
        .map((item) => item.argumentos.slice(1)),
      [["up", "-d", "--no-deps", "caddy"]],
    );
    const ops = path.join(raiz, "etc/frequenciapp/ops.env");
    const persistido = fs.readFileSync(ops, "utf8");
    chamadas.length = 0;
    const repetida = executar(args, criarDeps({ raiz, cenario, chamadas }));
    assert.equal(repetida.codigo, 0, JSON.stringify(repetida.json?.erros));
    assert.equal(
      repetida.json.etapas.find((item) => item.id === "compose").detalhes.semMudancas,
      true,
    );
    assert.equal(
      chamadas.some(
        (item) => String(item.argumentos[0]).endsWith("compose.sh") && item.argumentos[1] === "up",
      ),
      false,
    );
    assert.equal(fs.readFileSync(ops, "utf8"), persistido);
    assert.equal(cenario.up, 2);
    assert.deepEqual(cenario.recriacoes, { app: 1, db: 1, caddy: 2 });
  });
  for (const motivo of ["arquivo ausente", "up falhou", "up não aplicou"]) {
    it(`retoma o proxy com ambiente já persistido após ${motivo}`, () => {
      const { raiz, appDir, senhaAdmin } = prepararRaiz();
      const cenario = cenarioPadrao();
      const args = argumentos(raiz, senhaAdmin);
      assert.equal(executar(args, criarDeps({ raiz, cenario, chamadas: [] })).codigo, 0);
      const arquivo = path.join(appDir, "infra/servidor/Caddyfile.ipv4");
      const conteudo = fs.readFileSync(arquivo);
      if (motivo === "arquivo ausente") fs.unlinkSync(arquivo);
      cenario.proxyUpFalha = motivo === "up falhou";
      cenario.proxyUpIgnorado = motivo === "up não aplicou";
      args[args.indexOf("--dominio") + 1] = "203.0.113.10";
      const falhou = executar(
        [...args, "--desde-etapa", "ambiente"],
        criarDeps({ raiz, cenario, chamadas: [] }),
      );
      assert.equal(
        falhou.codigo,
        motivo === "arquivo ausente" ? 7 : 8,
        JSON.stringify(falhou.json?.erros),
      );
      assert.equal(cenario.proxyEfetivo.CADDYFILE, "infra/servidor/Caddyfile");
      const ops = path.join(raiz, "etc/frequenciapp/ops.env");
      const persistido = fs.readFileSync(ops, "utf8");
      assert.equal(valorEnv(persistido, "CADDYFILE"), "infra/servidor/Caddyfile.ipv4");
      const estado = lerEstado({ caminho: estadoDaRaiz(raiz) }).estado;
      assert.equal(estado.etapas.find((item) => item.id === "ambiente").estado, "concluida");
      assert.equal(
        estado.etapas.find(
          (item) => item.id === (motivo === "arquivo ausente" ? "proxy" : "compose"),
        ).estado,
        "falhou",
      );
      if (motivo === "arquivo ausente") fs.writeFileSync(arquivo, conteudo);
      cenario.proxyUpFalha = false;
      cenario.proxyUpIgnorado = false;
      const chamadas = [];
      const retomada = executar([...args, "--retomar"], criarDeps({ raiz, cenario, chamadas }));
      assert.equal(retomada.codigo, 0, JSON.stringify(retomada.json?.erros));
      assert.deepEqual(cenario.proxyEfetivo, {
        CADDYFILE: "infra/servidor/Caddyfile.ipv4",
        DOMINIO: "203.0.113.10",
        ACME_EMAIL: "admin@escola.teste",
        ACME_CA: "https://acme-v02.api.letsencrypt.org/directory",
      });
      assert.deepEqual(
        chamadas
          .filter(
            (item) =>
              String(item.argumentos[0]).endsWith("compose.sh") && item.argumentos[1] === "up",
          )
          .map((item) => item.argumentos.slice(1)),
        [["up", "-d", "--no-deps", "caddy"]],
      );
      assert.equal(fs.readFileSync(ops, "utf8"), persistido);
      assert.deepEqual(cenario.recriacoes, { app: 1, db: 1, caddy: 2 });
    });
  }
  it("não reconcilia o proxy saudável desatualizado com --nao-iniciar", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const cenario = cenarioPadrao();
    const args = argumentos(raiz, senhaAdmin);
    assert.equal(executar(args, criarDeps({ raiz, cenario, chamadas: [] })).codigo, 0);
    const antes = { ...cenario.proxyEfetivo };
    args[args.indexOf("--dominio") + 1] = "203.0.113.10";
    const chamadas = [];
    const resultado = executar(
      [...args, "--desde-etapa", "ambiente", "--nao-iniciar"],
      criarDeps({ raiz, cenario, chamadas }),
    );
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
    assert.deepEqual(
      chamadas
        .filter((item) => String(item.argumentos[0]).endsWith("compose.sh"))
        .map((item) => item.argumentos.slice(1)),
      [
        ["config", "--format", "json"],
        ["config", "--quiet"],
      ],
    );
    assert.deepEqual(cenario.proxyEfetivo, antes);
    assert.deepEqual(cenario.recriacoes, { app: 1, db: 1, caddy: 1 });
    assert.equal(cenario.up, 1);
  });
  it("não descarta uma troca de TLS quando a retomada pula o ambiente", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const cenario = cenarioPadrao();
    cenario.migracaoFalha = true;
    const args = argumentos(raiz, senhaAdmin);
    args[args.indexOf("--dominio") + 1] = "203.0.113.10";
    assert.equal(executar(args, criarDeps({ raiz, cenario, chamadas: [] })).codigo, 9);
    const opsEnv = path.join(raiz, "etc/frequenciapp/ops.env");
    const antes = fs.readFileSync(opsEnv, "utf8");
    const estadoAntes = fs.readFileSync(estadoDaRaiz(raiz), "utf8");
    args[args.indexOf("--tls") + 1] = "interno";
    cenario.migracaoFalha = false;
    const chamadas = [];
    const deps = criarDeps({ raiz, cenario, chamadas });
    let travou = false;
    deps.adquirirTrava = () => {
      travou = true;
      return { liberar() {} };
    };
    const retomada = executar([...args, "--retomar"], deps);
    assert.equal(retomada.codigo, 7, retomada.stdout);
    assert.equal(retomada.json.codigo, "E_VALIDACAO");
    assert.match(JSON.stringify(retomada.json.erros), /ambiente/);
    assert.equal(travou, false);
    assert.equal(chamadas.length, 0);
    assert.equal(fs.readFileSync(opsEnv, "utf8"), antes);
    assert.equal(fs.readFileSync(estadoDaRaiz(raiz), "utf8"), estadoAntes);
    const reconciliada = executar([...args, "--desde-etapa", "ambiente"], deps);
    assert.equal(reconciliada.codigo, 0, JSON.stringify(reconciliada.json?.erros));
    assert.equal(
      valorEnv(fs.readFileSync(opsEnv, "utf8"), "CADDYFILE"),
      "infra/servidor/Caddyfile.interno",
    );
  });
  it("preserva a seleção de proxy ao planejar, aplicar, retomar e repetir pela configuração gravada", () => {
    for (const [dominio, tls, arquivo] of [
      ["203.0.113.10", "acme", "infra/servidor/Caddyfile.ipv4"],
      ["frequencia.teste", "acme", "infra/servidor/Caddyfile"],
      ["192.168.1.10", "interno", "infra/servidor/Caddyfile.interno"],
      ["frequencia.local", "interno", "infra/servidor/Caddyfile.interno"],
    ]) {
      const { raiz, senhaAdmin } = prepararRaiz();
      const planejada = path.join(raiz, "planejada.json");
      const args = argumentos(raiz, senhaAdmin, ["--acme-staging", "--salvar-config", planejada]);
      args[0] = "planejar";
      args[args.indexOf("--dominio") + 1] = dominio;
      args[args.indexOf("--tls") + 1] = tls;
      const cenario = cenarioPadrao();
      const deps = criarDeps({ raiz, cenario, chamadas: [] });
      deps.caminhoTrava = () => path.join(raiz, "plano.lock");
      const plano = executar(args, deps);
      assert.equal(plano.codigo, 0, JSON.stringify(plano.json?.erros));
      assert.deepEqual(plano.json.etapas[0].detalhes.proxy?.arquivos, [arquivo]);
      const humano = executar(
        args.filter((item) => !["--json", "--salvar-config", planejada].includes(item)),
        deps,
      );
      assert.equal(humano.codigo, 0);
      assert.ok(humano.stdout.includes(arquivo), humano.stdout);
      cenario.migracaoFalha = true;
      const base = ["aplicar", "--json", "--sim", "--modo-teste", "--config", planejada];
      const falhou = executar(base, deps);
      assert.equal(falhou.codigo, 9);
      const dir = path.join(raiz, "etc/frequenciapp");
      const opsAntes = fs.readFileSync(path.join(dir, "ops.env"), "utf8");
      assert.equal(valorEnv(opsAntes, "CADDYFILE"), arquivo);
      assert.equal(valorEnv(opsAntes, "TLS_MODO"), tls);
      assert.equal(valorEnv(opsAntes, "DOMINIO"), dominio);
      assert.equal(
        valorEnv(opsAntes, "ACME_CA"),
        "https://acme-staging-v02.api.letsencrypt.org/directory",
      );
      const config = path.join(dir, "instalador.json");
      const gravada = JSON.parse(fs.readFileSync(config, "utf8"));
      assert.equal(gravada.dominio, dominio);
      assert.equal(gravada.tls, tls);
      assert.equal(gravada.proxy, "caddy");
      assert.equal(gravada.acmeStaging, true);
      base[base.indexOf("--config") + 1] = config;
      cenario.migracaoFalha = false;
      for (const extras of [["--retomar"], []]) {
        const resultado = executar([...base, ...extras], deps);
        assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
        assert.equal(fs.readFileSync(path.join(dir, "ops.env"), "utf8"), opsAntes);
        assert.deepEqual(
          resultado.json.etapas.find((etapa) => etapa.id === "proxy").detalhes.arquivos,
          [arquivo],
        );
      }
    }
  });
  it("recusa endereços inválidos ou não suportados antes dos efeitos", () => {
    for (const dominio of [
      "999.1.1.1",
      "203.0.113.010",
      "https://203.0.113.10",
      "2001:db8::1",
      "escola..teste",
      "localhost",
      "escola.local",
    ]) {
      const { raiz, senhaAdmin } = prepararRaiz();
      const args = argumentos(raiz, senhaAdmin);
      args[args.indexOf("--dominio") + 1] = dominio;
      const chamadas = [];
      const deps = criarDeps({ raiz, cenario: cenarioPadrao(), chamadas });
      let travou = false;
      deps.adquirirTrava = () => {
        travou = true;
        return { liberar() {} };
      };
      for (const comando of ["planejar", "aplicar"]) {
        args[0] = comando;
        const resultado = executar(args, deps);
        assert.equal(resultado.codigo, 7, `${comando}: ${dominio}`);
        assert.equal(resultado.json.codigo, "E_VALIDACAO");
        assert.equal(travou, false);
        assert.equal(chamadas.length, 0);
        assert.equal(fs.existsSync(estadoDaRaiz(raiz)), false);
        assert.equal(fs.existsSync(path.join(raiz, "etc/frequenciapp")), false);
      }
    }
  });
  it("recusa ACME por IPv4 com Nginx no plano e antes de qualquer efeito do aplicar", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const config = path.join(raiz, "nginx-ipv4.json");
    fs.writeFileSync(
      config,
      JSON.stringify({ dominio: "203.0.113.10", proxy: "nginx", tls: "acme" }),
    );
    const args = argumentos(raiz, senhaAdmin).filter(
      (item, indice, lista) =>
        !["--dominio", "--proxy", "--tls"].includes(item) &&
        !["--dominio", "--proxy", "--tls"].includes(lista[indice - 1]),
    );
    args.push("--config", config);
    const chamadas = [];
    const deps = criarDeps({ raiz, cenario: cenarioPadrao(), chamadas });
    let travou = false;
    deps.adquirirTrava = () => {
      travou = true;
      return { liberar() {} };
    };
    for (const comando of ["planejar", "aplicar"]) {
      args[0] = comando;
      const resultado = executar(args, deps);
      assert.equal(resultado.codigo, 7, resultado.stdout);
      assert.equal(resultado.json.codigo, "E_VALIDACAO");
      assert.match(JSON.stringify(resultado.json.erros), /IPv4.*Caddy|Caddy.*IPv4/);
      assert.equal(travou, false);
      assert.equal(chamadas.length, 0);
      assert.equal(fs.existsSync(estadoDaRaiz(raiz)), false);
      assert.equal(fs.existsSync(path.join(raiz, "etc/frequenciapp")), false);
    }
  });
  it("seleciona o Caddyfile versionado de IPv4 público ao aplicar", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const args = argumentos(raiz, senhaAdmin);
    args[args.indexOf("--dominio") + 1] = "203.0.113.10";
    const resultado = executar(args, criarDeps({ raiz, cenario: cenarioPadrao(), chamadas: [] }));
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
    const ops = fs.readFileSync(path.join(raiz, "etc/frequenciapp/ops.env"), "utf8");
    assert.equal(valorEnv(ops, "CADDYFILE"), "infra/servidor/Caddyfile.ipv4");
    assert.equal(valorEnv(ops, "TLS_MODO"), "acme");
    assert.equal(valorEnv(ops, "DOMINIO"), "203.0.113.10");
    assert.equal(valorEnv(ops, "ACME_EMAIL"), "admin@escola.teste");
    assert.equal(valorEnv(ops, "ACME_CA"), "https://acme-v02.api.letsencrypt.org/directory");
    const proxy = resultado.json.etapas.find((etapa) => etapa.id === "proxy");
    assert.deepEqual(proxy.detalhes.arquivos, ["infra/servidor/Caddyfile.ipv4"]);
  });
  it("propaga os seletores gerados ao Compose real sem iniciar serviços", (t) => {
    const env = { PATH: process.env.PATH, HOME: os.tmpdir() };
    const versao = spawnSync("docker", ["compose", "version"], { env, encoding: "utf8" });
    if (versao.error?.code === "ENOENT" || versao.status !== 0) {
      t.skip("Docker Compose não disponível para validar a configuração.");
      return;
    }
    assert.equal(versao.error, undefined);
    assert.equal(versao.signal, null);
    const { raiz, senhaAdmin } = prepararRaiz();
    const resultado = executar(
      argumentos(raiz, senhaAdmin, [
        "--agenda-notificacoes",
        "false",
        "--agenda-planilhas",
        "false",
        "--agenda-indicadores",
        "false",
        "--backup-planilhas-habilitado",
        "false",
      ]),
      criarDeps({ raiz, cenario: cenarioPadrao(), chamadas: [] }),
    );
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
    const dir = path.join(raiz, "etc/frequenciapp");
    const resolvido = spawnSync(
      "docker",
      [
        "compose",
        "--project-directory",
        RAIZ,
        "--env-file",
        path.join(dir, "app.env"),
        "--env-file",
        path.join(dir, "ops.env"),
        "-f",
        path.join(RAIZ, "compose.yml"),
        "-f",
        path.join(RAIZ, "compose.servidor.yml"),
        "-f",
        path.join(RAIZ, "compose.servidor-caddy.yml"),
        "config",
        "--format",
        "json",
      ],
      { env, encoding: "utf8", timeout: 30000 },
    );
    assert.equal(resolvido.error, undefined);
    assert.equal(resolvido.signal, null);
    assert.equal(resolvido.status, 0, "O Compose recusou os ambientes sintéticos gerados.");
    const configuracao = JSON.parse(resolvido.stdout);
    for (const chave of ["AGENDA_NOTIFICACOES", "AGENDA_PLANILHAS", "AGENDA_INDICADORES"]) {
      assert.equal(configuracao.services.app.environment[chave], "false", chave);
    }
  });
  it("recusa aspas aninhadas que não representam um booleano literal", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const dir = path.join(raiz, "etc/frequenciapp");
    fs.mkdirSync(dir, { recursive: true });
    const texto = `AGENDA_PLANILHAS="'false'"\n`;
    const arquivo = path.join(dir, "app.env");
    fs.writeFileSync(arquivo, texto);
    const chamadas = [];
    const resultado = executar(
      argumentos(raiz, senhaAdmin),
      criarDeps({ raiz, cenario: cenarioPadrao(), chamadas }),
    );
    assert.equal(resultado.json.codigo, "E_VALIDACAO");
    assert.equal(fs.readFileSync(arquivo, "utf8"), texto);
    assert.equal(chamadas.length, 0);
  });
  for (const [chave, campo, script] of [
    ["AGENDA_HABILITADA", "agenda", "agenda.sh"],
    ["BACKUP_PLANILHAS_HABILITADO", "backupPlanilhas", "backup-planilhas.sh"],
  ]) {
    it(`preserva ${chave} desativada em app.env apesar de ops.env ativo`, () => {
      const { raiz, senhaAdmin } = prepararRaiz();
      const dir = path.join(raiz, "etc/frequenciapp");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "app.env"), `${chave}=false\n`);
      fs.writeFileSync(path.join(dir, "ops.env"), `${chave}=true\n`);
      const deps = criarDeps({ raiz, cenario: cenarioPadrao(), chamadas: [] });
      const plano = argumentos(raiz, senhaAdmin);
      plano[0] = "planejar";
      const previsto = executar(plano, deps);
      assert.equal(previsto.codigo, 0);
      assert.equal(previsto.json.etapas[0].detalhes.rotinas[campo], false);
      publicarParExistente(raiz);
      const resultado = executar(argumentos(raiz, senhaAdmin), deps);
      assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
      assert.equal(valorEnv(fs.readFileSync(path.join(dir, "ops.env"), "utf8"), chave), "false");
      const cron = fs.readFileSync(path.join(raiz, "etc/cron.d/frequenciapp"), "utf8");
      assert.equal(cron.includes(script), false);
    });
  }
  it("mostra os cinco seletores no plano e na simulação legíveis", () => {
    for (const comando of ["planejar", "aplicar"]) {
      for (const habilitar of [true, false]) {
        const { raiz, senhaAdmin } = prepararRaiz();
        const args = argumentos(raiz, senhaAdmin, [
          "--simular",
          "--agenda-habilitada",
          String(habilitar),
          "--agenda-notificacoes",
          String(!habilitar),
          "--agenda-planilhas",
          String(habilitar),
          "--agenda-indicadores",
          String(!habilitar),
          "--backup-planilhas-habilitado",
          String(!habilitar),
        ]).filter((arg) => arg !== "--json");
        args[0] = comando;
        const resultado = executar(
          args,
          criarDeps({ raiz, cenario: cenarioPadrao(), chamadas: [] }),
        );
        assert.equal(resultado.codigo, 0, resultado.stdout + resultado.stderr);
        for (const [rotulo, ligado] of [
          ["Agenda geral", habilitar],
          ["Notificações", !habilitar],
          ["Planilhas", habilitar],
          ["Indicadores", !habilitar],
          ["Backup de planilhas", !habilitar],
        ]) {
          assert.ok(
            resultado.stdout.includes(`- ${rotulo}: ${ligado ? "habilitada" : "desabilitada"}`),
            resultado.stdout,
          );
        }
      }
    }
  });

  it("preserva valores citados não gerenciados ao alterar um seletor", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const dir = path.join(raiz, "etc/frequenciapp");
    fs.mkdirSync(dir, { recursive: true });
    const ops = path.join(dir, "ops.env");
    const preservado =
      "BACKUP_ORIGEM='drive:pasta com espaço'\nOUTRA_CONFIGURACAO=\"literal com espaço\"\n";
    fs.writeFileSync(ops, "AGENDA_PLANILHAS=true\n" + preservado, { mode: 0o600 });
    publicarParExistente(raiz);
    const cenario = cenarioPadrao();
    for (const extras of [
      ["--agenda-planilhas", "false"],
      ["--retomar", "--agenda-planilhas", "false"],
    ]) {
      const resultado = executar(
        argumentos(raiz, senhaAdmin, extras),
        criarDeps({ raiz, cenario, chamadas: [] }),
      );
      assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
      assert.ok(fs.readFileSync(ops, "utf8").includes(preservado));
      const validado = spawnSync(
        process.execPath,
        [path.join(RAIZ, "scripts/servidor/ambiente-seguro.mjs"), ops],
        { encoding: "utf8" },
      );
      assert.equal(validado.error, undefined);
      assert.equal(validado.signal, null);
      assert.equal(validado.status, 0, validado.stderr);
      const consumido = spawnSync(
        "/bin/bash",
        [
          "--noprofile",
          "--norc",
          "-c",
          '. "$1"; printf "%s\\n" "$BACKUP_ORIGEM" "$OUTRA_CONFIGURACAO"',
          "consumo",
          ops,
        ],
        { encoding: "utf8", env: { PATH: process.env.PATH } },
      );
      assert.equal(consumido.error, undefined);
      assert.equal(consumido.signal, null);
      assert.equal(consumido.status, 0, consumido.stderr);
      assert.equal(consumido.stdout, "drive:pasta com espaço\nliteral com espaço\n");
    }
  });

  it("preserva seletores literais exportados pelo shell", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const dir = path.join(raiz, "etc/frequenciapp");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "app.env"), "export AGENDA_PLANILHAS='false'\n");
    fs.writeFileSync(
      path.join(dir, "ops.env"),
      "export AGENDA_HABILITADA=false\nexport BACKUP_PLANILHAS_HABILITADO='false'\n",
    );
    publicarParExistente(raiz);
    const resultado = executar(
      argumentos(raiz, senhaAdmin),
      criarDeps({ raiz, cenario: cenarioPadrao(), chamadas: [] }),
    );
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
    for (const nome of ["app.env", "ops.env"]) {
      assert.equal(
        valorEnv(fs.readFileSync(path.join(dir, nome), "utf8"), "AGENDA_PLANILHAS"),
        "false",
      );
    }
    const ops = fs.readFileSync(path.join(dir, "ops.env"), "utf8");
    assert.equal(valorEnv(ops, "AGENDA_HABILITADA"), "false");
    assert.equal(valorEnv(ops, "BACKUP_PLANILHAS_HABILITADO"), "false");
    const cron = fs.readFileSync(path.join(raiz, "etc/cron.d/frequenciapp"), "utf8");
    assert.equal(cron.includes("agenda.sh"), false);
    assert.equal(cron.includes("backup-planilhas.sh"), false);
  });
  for (const [flag, chave] of [
    ["--agenda-notificacoes", "AGENDA_NOTIFICACOES"],
    ["--agenda-planilhas", "AGENDA_PLANILHAS"],
    ["--agenda-indicadores", "AGENDA_INDICADORES"],
  ]) {
    it(`propaga a escolha ${flag} aos dois arquivos`, () => {
      const { raiz, senhaAdmin } = prepararRaiz();
      const resultado = executar(
        argumentos(raiz, senhaAdmin, [flag, "false"]),
        criarDeps({ raiz, cenario: cenarioPadrao(), chamadas: [] }),
      );
      assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
      for (const nome of ["app.env", "ops.env"]) {
        assert.equal(
          valorEnv(fs.readFileSync(path.join(raiz, "etc/frequenciapp", nome), "utf8"), chave),
          "false",
        );
      }
    });
  }
  it("recusa seletor duplicado antes de adquirir a trava", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const dir = path.join(raiz, "etc/frequenciapp");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "app.env"), "AGENDA_PLANILHAS=false\nAGENDA_PLANILHAS=true\n");
    let travou = false;
    const deps = criarDeps({ raiz, cenario: cenarioPadrao(), chamadas: [] });
    deps.adquirirTrava = () => {
      travou = true;
      return { liberar() {} };
    };
    const resultado = executar(argumentos(raiz, senhaAdmin), deps);
    assert.equal(resultado.json.codigo, "E_VALIDACAO");
    assert.equal(travou, false);
  });
  it("arquivo Google não injeta controles operacionais adicionais", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const google = path.join(raiz, "google.env");
    fs.writeFileSync(google, "AGENDA_HABILITADA=true\nBACKUP_PLANILHAS_HABILITADO=true\n", {
      mode: 0o600,
    });
    const resultado = executar(
      argumentos(raiz, senhaAdmin, ["--arquivo-google", google, "--agenda-habilitada", "false"]),
      criarDeps({ raiz, cenario: cenarioPadrao(), chamadas: [] }),
    );
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
    const app = fs.readFileSync(path.join(raiz, "etc/frequenciapp/app.env"), "utf8");
    assert.doesNotMatch(app, /^AGENDA_HABILITADA=/m);
    assert.doesNotMatch(app, /^BACKUP_PLANILHAS_HABILITADO=/m);
  });
  it("simulação de retomada concluída não anuncia agendador pendente", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const cenario = cenarioPadrao();
    assert.equal(
      executar(argumentos(raiz, senhaAdmin), criarDeps({ raiz, cenario, chamadas: [] })).codigo,
      0,
    );
    const resultado = executar(
      argumentos(raiz, senhaAdmin, ["--retomar", "--simular"]),
      criarDeps({ raiz, cenario, chamadas: [] }),
    );
    assert.equal(resultado.codigo, 0);
    const agendador = resultado.json.etapas.find((etapa) => etapa.id === "agendador");
    assert.equal(agendador.estado, "pulada");
    assert.equal(agendador.detalhes.rotinas, undefined);
  });
  it("recusa retomada que deixaria ambientes conflitantes sem reconciliar", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const cenario = cenarioPadrao();
    assert.equal(
      executar(argumentos(raiz, senhaAdmin), criarDeps({ raiz, cenario, chamadas: [] })).codigo,
      0,
    );
    const dir = path.join(raiz, "etc/frequenciapp");
    const app = path.join(dir, "app.env");
    fs.writeFileSync(
      app,
      fs.readFileSync(app, "utf8").replace(/^AGENDA_PLANILHAS=true$/m, "AGENDA_PLANILHAS=false"),
    );
    let travou = false;
    const deps = criarDeps({ raiz, cenario, chamadas: [] });
    deps.adquirirTrava = () => {
      travou = true;
      return { liberar() {} };
    };
    const resultado = executar(argumentos(raiz, senhaAdmin, ["--desde-etapa", "agendador"]), deps);
    assert.notEqual(resultado.codigo, 0);
    assert.equal(resultado.json.codigo, "E_VALIDACAO");
    assert.equal(travou, false);
  });
  it("recusa valor inválido no arquivo mesmo quando uma flag o sobrepõe", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const config = path.join(raiz, "invalido.json");
    fs.writeFileSync(config, JSON.stringify({ agendaPlanilhas: "talvez" }));
    const chamadas = [];
    const resultado = executar(
      argumentos(raiz, senhaAdmin, ["--config", config, "--agenda-planilhas", "false"]),
      criarDeps({ raiz, cenario: cenarioPadrao(), chamadas }),
    );
    assert.notEqual(resultado.codigo, 0);
    assert.equal(resultado.json.codigo, "E_USO");
    assert.equal(chamadas.length, 0);
    assert.equal(fs.existsSync(estadoDaRaiz(raiz)), false);
  });
  it("persiste as escolhas explícitas na configuração da instalação", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const resultado = executar(
      argumentos(raiz, senhaAdmin, [
        "--agenda-planilhas",
        "false",
        "--backup-planilhas-habilitado",
        "true",
      ]),
      criarDeps({ raiz, cenario: cenarioPadrao(), chamadas: [] }),
    );
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
    const config = JSON.parse(
      fs.readFileSync(path.join(raiz, "etc/frequenciapp/instalador.json"), "utf8"),
    );
    assert.equal(config.agendaPlanilhas, "false");
    assert.equal(config.backupPlanilhasHabilitado, "true");
    assert.equal(Object.hasOwn(config, "agendaIndicadores"), false);
  });
  it("preserva a escolha explícita ao salvar configuração planejada", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const config = path.join(raiz, "escolhas.json");
    const args = argumentos(raiz, senhaAdmin, [
      "--agenda-planilhas",
      "false",
      "--salvar-config",
      config,
    ]);
    args[0] = "planejar";
    const deps = criarDeps({ raiz, cenario: cenarioPadrao(), chamadas: [] });
    deps.caminhoTrava = () => path.join(raiz, "plano.lock");
    const resultado = executar(args, deps);
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
    assert.equal(JSON.parse(fs.readFileSync(config, "utf8")).agendaPlanilhas, "false");
  });
  it("recusa escolhas quando a retomada exclui a etapa de ambiente", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const cenario = cenarioPadrao();
    const primeiro = executar(
      argumentos(raiz, senhaAdmin),
      criarDeps({ raiz, cenario, chamadas: [] }),
    );
    assert.equal(primeiro.codigo, 0);
    let trava = false;
    const deps = criarDeps({ raiz, cenario, chamadas: [] });
    deps.adquirirTrava = () => {
      trava = true;
      return { liberar() {} };
    };
    const resultado = executar(
      argumentos(raiz, senhaAdmin, ["--desde-etapa", "agendador", "--agenda-planilhas", "false"]),
      deps,
    );
    assert.notEqual(resultado.codigo, 0);
    assert.equal(trava, false);
  });
  it("retoma a partir do ambiente quando recebe uma nova escolha", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const cenario = cenarioPadrao();
    let resultado = executar(
      argumentos(raiz, senhaAdmin, ["--agenda-planilhas", "false"]),
      criarDeps({ raiz, cenario, chamadas: [] }),
    );
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
    resultado = executar(
      argumentos(raiz, senhaAdmin, ["--retomar", "--agenda-planilhas", "true"]),
      criarDeps({ raiz, cenario, chamadas: [] }),
    );
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
    assert.equal(
      valorEnv(
        fs.readFileSync(path.join(raiz, "etc/frequenciapp/app.env"), "utf8"),
        "AGENDA_PLANILHAS",
      ),
      "true",
    );
  });
  it("planejar mostra os seletores que serão aplicados", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const args = argumentos(raiz, senhaAdmin, ["--agenda-planilhas", "false"]);
    args[0] = "planejar";
    const resultado = executar(args, criarDeps({ raiz, cenario: cenarioPadrao(), chamadas: [] }));
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
    const rotinas = resultado.json.etapas.flatMap((etapa) =>
      etapa.detalhes?.rotinas ? [etapa.detalhes.rotinas] : [],
    );
    assert.equal(rotinas.length, 1);
    assert.equal(rotinas[0].planilhas, false);
    assert.equal(rotinas[0].backupPlanilhas, false);
  });
  it("recusa seletor inválido antes da trava e de qualquer mutação", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const configDir = path.join(raiz, "etc/frequenciapp");
    fs.mkdirSync(configDir, { recursive: true });
    const appEnv = path.join(configDir, "app.env");
    fs.writeFileSync(appEnv, "AGENDA_PLANILHAS=talvez\n");
    const deps = criarDeps({ raiz, cenario: cenarioPadrao(), chamadas: [] });
    let trava = false;
    deps.adquirirTrava = () => {
      trava = true;
      return { liberar() {} };
    };
    const resultado = executar(argumentos(raiz, senhaAdmin), deps);
    assert.notEqual(resultado.codigo, 0);
    assert.equal(trava, false);
    assert.equal(fs.readFileSync(appEnv, "utf8"), "AGENDA_PLANILHAS=talvez\n");
    assert.deepEqual(fs.readdirSync(configDir), ["app.env"]);
  });
  it("aceita escolha explícita para alterar seletor preservado", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const configDir = path.join(raiz, "etc/frequenciapp");
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, "app.env"), "AGENDA_PLANILHAS=false\n");
    publicarParExistente(raiz);
    const resultado = executar(
      argumentos(raiz, senhaAdmin, ["--agenda-planilhas", "true"]),
      criarDeps({ raiz, cenario: cenarioPadrao(), chamadas: [] }),
    );
    assert.equal(resultado.codigo, 0, resultado.stderr || JSON.stringify(resultado.json?.erros));
    assert.equal(
      valorEnv(fs.readFileSync(path.join(configDir, "app.env"), "utf8"), "AGENDA_PLANILHAS"),
      "true",
    );
  });
  it("não deixa credencial Google reativar seletor de agenda", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const configDir = path.join(raiz, "etc/frequenciapp");
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, "app.env"), "AGENDA_PLANILHAS=false\n");
    publicarParExistente(raiz);
    const google = path.join(raiz, "google.env");
    fs.writeFileSync(google, "AGENDA_PLANILHAS=true\n", { mode: 0o600 });
    const resultado = executar(
      argumentos(raiz, senhaAdmin, ["--arquivo-google", google]),
      criarDeps({ raiz, cenario: cenarioPadrao(), chamadas: [] }),
    );
    assert.equal(resultado.codigo, 0, resultado.stderr || JSON.stringify(resultado.json?.erros));
    assert.equal(
      valorEnv(fs.readFileSync(path.join(configDir, "app.env"), "utf8"), "AGENDA_PLANILHAS"),
      "false",
    );
  });
  it("preserva controles desativados ao aplicar e repetir com destino do banco", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const configDir = path.join(raiz, "etc/frequenciapp");
    fs.mkdirSync(configDir, { recursive: true });
    const appEnv = path.join(configDir, "app.env");
    const opsEnv = path.join(configDir, "ops.env");
    const seletores = ["AGENDA_NOTIFICACOES", "AGENDA_PLANILHAS", "AGENDA_INDICADORES"];
    fs.writeFileSync(appEnv, seletores.map((chave) => `${chave}=false\n`).join(""));
    fs.writeFileSync(
      opsEnv,
      ["AGENDA_HABILITADA", ...seletores, "BACKUP_PLANILHAS_HABILITADO"]
        .map((chave) => `${chave}=false\n`)
        .join(""),
    );
    publicarParExistente(raiz, { remoto: "remoto:backup-banco" });
    const cenario = cenarioPadrao();
    cenario.verificadoRemoto = true;
    for (let rodada = 0; rodada < 2; rodada += 1) {
      const chamadas = [];
      const resultado = executar(
        argumentos(raiz, senhaAdmin, ["--destino", "remoto:backup-banco"]),
        criarDeps({ raiz, cenario, chamadas }),
      );
      assert.equal(resultado.codigo, 0, resultado.stderr || JSON.stringify(resultado.json?.erros));
      const app = fs.readFileSync(appEnv, "utf8");
      const ops = fs.readFileSync(opsEnv, "utf8");
      for (const chave of seletores) {
        assert.equal(valorEnv(app, chave), "false", `app ${chave} rodada ${rodada}`);
        assert.equal(valorEnv(ops, chave), "false", `ops ${chave} rodada ${rodada}`);
      }
      for (const chave of ["AGENDA_HABILITADA", "BACKUP_PLANILHAS_HABILITADO"]) {
        assert.equal(valorEnv(ops, chave), "false", `ops ${chave} rodada ${rodada}`);
      }
      assert.equal(valorEnv(ops, "BACKUP_REMOTO"), "remoto:backup-banco");
      const cron = fs.readFileSync(path.join(raiz, "etc/cron.d/frequenciapp"), "utf8");
      assert.equal(cron.includes("agenda.sh"), false);
      assert.equal(cron.includes("backup-planilhas.sh"), false);
    }
  });

  it("não agenda backup de planilhas em instalação nova só por destino remoto do banco", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const cenario = cenarioPadrao();
    cenario.verificadoRemoto = true;
    const resultado = executar(
      argumentos(raiz, senhaAdmin, ["--destino", "remoto:backup-banco"]),
      criarDeps({ raiz, cenario, chamadas: [] }),
    );
    assert.equal(resultado.codigo, 0, resultado.stderr || JSON.stringify(resultado.json?.erros));
    const ops = fs.readFileSync(path.join(raiz, "etc/frequenciapp/ops.env"), "utf8");
    assert.equal(valorEnv(ops, "BACKUP_REMOTO"), "remoto:backup-banco");
    assert.equal(valorEnv(ops, "BACKUP_PLANILHAS_HABILITADO"), "false");
    const cron = fs.readFileSync(path.join(raiz, "etc/cron.d/frequenciapp"), "utf8");
    assert.equal(cron.includes("backup-planilhas.sh"), false);
  });

  it("propaga seletor desativado mesmo quando só existe em um arquivo de ambiente", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const configDir = path.join(raiz, "etc/frequenciapp");
    fs.mkdirSync(configDir, { recursive: true });
    const appEnv = path.join(configDir, "app.env");
    const opsEnv = path.join(configDir, "ops.env");
    fs.writeFileSync(appEnv, "AGENDA_PLANILHAS=false\n");
    fs.writeFileSync(opsEnv, "AGENDA_NOTIFICACOES=false\n");
    publicarParExistente(raiz);
    const resultado = executar(
      argumentos(raiz, senhaAdmin),
      criarDeps({ raiz, cenario: cenarioPadrao(), chamadas: [] }),
    );
    assert.equal(resultado.codigo, 0, resultado.stderr || JSON.stringify(resultado.json?.erros));
    for (const caminho of [appEnv, opsEnv]) {
      const texto = fs.readFileSync(caminho, "utf8");
      assert.equal(valorEnv(texto, "AGENDA_PLANILHAS"), "false", caminho);
      assert.equal(valorEnv(texto, "AGENDA_NOTIFICACOES"), "false", caminho);
    }
  });

  it("mostra no plano de aplicar os efeitos ativos e desativados da instalação existente", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const configDir = path.join(raiz, "etc/frequenciapp");
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, "app.env"), "AGENDA_PLANILHAS=false\n");
    fs.writeFileSync(
      path.join(configDir, "ops.env"),
      "AGENDA_HABILITADA=true\nAGENDA_NOTIFICACOES=true\nAGENDA_INDICADORES=false\nBACKUP_PLANILHAS_HABILITADO=false\n",
    );
    const resultado = executar(
      argumentos(raiz, senhaAdmin, ["--simular"]),
      criarDeps({ raiz, cenario: cenarioPadrao(), chamadas: [] }),
    );
    assert.equal(resultado.codigo, 0, resultado.stderr || JSON.stringify(resultado.json?.erros));
    const agendador = resultado.json.etapas.find((etapa) => etapa.id === "agendador");
    assert.deepEqual(agendador.detalhes.rotinas, {
      agenda: true,
      notificacoes: true,
      planilhas: false,
      indicadores: false,
      backupPlanilhas: false,
    });
  });

  it("percorre as etapas, grava estado, ambiente e primeiro backup sem vazar segredo", () => {
    const { raiz, senhaAdmin, commit } = prepararRaiz();
    const cenario = cenarioPadrao();
    const chamadas = [];
    const resultado = executar(
      argumentos(raiz, senhaAdmin),
      criarDeps({ raiz, cenario, chamadas }),
    );
    assert.equal(resultado.codigo, 0, resultado.stderr);
    assert.equal(resultado.json.ok, true);
    assert.equal(resultado.json.codigo, null);
    assert.deepEqual(
      resultado.json.etapas.map((etapa) => etapa.id),
      [
        "preflight",
        "pacotes",
        "docker",
        "usuario",
        "diretorios",
        "fonte",
        "ambiente",
        "proxy",
        "compose",
        "banco",
        "migracoes",
        "contas",
        "saude",
        "backup-inicial",
        "agendador",
        "firewall",
      ],
    );
    const estadoCaminho = estadoDaRaiz(raiz);
    const estadoLido = lerEstado({ caminho: estadoCaminho });
    assert.equal(estadoLido.estado.perfil, "simples");
    assert.equal(estadoLido.estado.canal, "release");
    assert.equal(estadoLido.estado.tag, "v1.0.0");
    assert.equal(estadoLido.estado.commit, commit);
    assert.equal(estadoLido.estado.migradorSha256.length, 64);
    assert.ok(estadoLido.estado.backup.ultimoRecibo);
    assert.equal(fs.statSync(estadoCaminho).mode & 0o777, 0o600);

    const appEnv = path.join(raiz, "etc/frequenciapp/app.env");
    const opsEnv = path.join(raiz, "etc/frequenciapp/ops.env");
    const configEfetiva = path.join(raiz, "etc/frequenciapp/instalador.json");
    assert.equal(fs.statSync(appEnv).mode & 0o777, 0o600);
    assert.equal(fs.statSync(opsEnv).mode & 0o777, 0o600);
    assert.equal(fs.statSync(configEfetiva).mode & 0o777, 0o600);
    assert.equal(JSON.parse(fs.readFileSync(configEfetiva, "utf8")).perfil, "simples");
    const appTexto = fs.readFileSync(appEnv, "utf8");
    const auth = valorEnv(appTexto, "AUTH_SECRET");
    const senhaBanco = valorEnv(appTexto, "POSTGRES_PASSWORD");
    const cron = valorEnv(appTexto, "CRON_SECRET");
    const metricas = valorEnv(appTexto, "METRICAS_TOKEN");
    const senhaAdminTexto = fs.readFileSync(senhaAdmin, "utf8").trim();
    assert.match(metricas, /^[A-Za-z0-9_-]{32,200}$/);
    for (const segredo of [auth, senhaBanco, cron, metricas, senhaAdminTexto]) {
      assert.ok(segredo.length >= 8);
      assert.equal(resultado.stdout.includes(segredo), false, "segredo no stdout");
      assert.equal(
        fs.readFileSync(estadoCaminho, "utf8").includes(segredo),
        false,
        "segredo no estado",
      );
    }
    const log = path.join(raiz, "var/log/frequenciapp/instalador.log");
    if (fs.existsSync(log)) {
      const logTexto = fs.readFileSync(log, "utf8");
      assert.equal(logTexto.includes(auth), false, "segredo no log");
      assert.equal(logTexto.includes(senhaBanco), false, "segredo no log");
      assert.equal(logTexto.includes(metricas), false, "token no log");
      assert.equal(logTexto.includes(senhaAdminTexto), false, "senha inicial no log");
    }
    assert.ok(
      resultado.json.etapas
        .find((etapa) => etapa.id === "ambiente")
        .avisos.some(
          (item) => item.codigo === "A_SEGREDO_GERADO" && item.mensagem.includes("METRICAS_TOKEN"),
        ),
    );
    assert.equal(resultado.stdout.includes(metricas), false, "token no JSON");
    assert.equal(cenario.up, 1);
    assert.equal(cenario.backups, 1);
    assert.ok(
      chamadas.some(
        (item) =>
          path.basename(String(item.comando)) === "frequenciapp-manutencao" &&
          item.argumentos[0] === "backup" &&
          !item.argumentos.includes("--simular"),
      ),
    );
  });

  it("preserva os quatro horários personalizados do ops.env até o cron gerado", () => {
    const { raiz, senhaAdmin, appDir } = prepararRaiz();
    fs.copyFileSync(
      path.join(RAIZ, "compose.servidor-nginx.yml"),
      path.join(appDir, "compose.servidor-nginx.yml"),
    );
    fs.cpSync(path.join(RAIZ, "infra/servidor/nginx"), path.join(appDir, "infra/servidor/nginx"), {
      recursive: true,
    });
    const dir = path.join(raiz, "etc/frequenciapp");
    const args = argumentos(raiz, senhaAdmin, ["--backup-planilhas-habilitado", "true"]);
    args[args.indexOf("caddy")] = "nginx";
    const cenario = cenarioPadrao();
    const inicial = executar(args, criarDeps({ raiz, cenario, chamadas: [] }));
    assert.equal(inicial.codigo, 0, inicial.stderr || JSON.stringify(inicial.json?.erros));
    const opsOrigem = path.join(dir, "ops.env");
    const linhas = fs.readFileSync(opsOrigem, "utf8").split("\n");
    const horarios = new Map([
      ["AGENDA_HORARIO", '"15 1 * * *"'],
      ["BACKUP_HORARIO", '"5 4 * * *"'],
      ["BACKUP_PLANILHAS_HORARIO", '"45 3 * * *"'],
      ["CERTBOT_RENOVAR_HORARIO", '"20 2 * * *"'],
    ]);
    for (const [chave, valor] of horarios) {
      const indice = linhas.findIndex((linha) => linha.startsWith(`${chave}=`));
      if (indice >= 0) linhas[indice] = `${chave}=${valor}`;
      else linhas.push(`${chave}=${valor}`);
    }
    fs.writeFileSync(opsOrigem, linhas.join("\n"), { mode: 0o600 });
    const resultado = executar(args, criarDeps({ raiz, cenario, chamadas: [] }));
    assert.equal(resultado.codigo, 0, resultado.stderr || JSON.stringify(resultado.json?.erros));
    const ops = fs.readFileSync(opsOrigem, "utf8");
    assert.equal(valorEnv(ops, "AGENDA_HORARIO"), '"15 1 * * *"');
    assert.equal(valorEnv(ops, "BACKUP_HORARIO"), '"5 4 * * *"');
    assert.equal(valorEnv(ops, "BACKUP_PLANILHAS_HORARIO"), '"45 3 * * *"');
    assert.equal(valorEnv(ops, "CERTBOT_RENOVAR_HORARIO"), '"20 2 * * *"');
    const cron = fs.readFileSync(path.join(raiz, "etc/cron.d/frequenciapp"), "utf8");
    assert.match(cron, /^15 1 \* \* \* frequenciapp .*agenda\.sh/m);
    assert.match(
      cron,
      /^5 4 \* \* \* root umask 077 && ".*\/atual\/frequenciapp-manutencao" backup /m,
    );
    assert.match(cron, /^45 3 \* \* \* frequenciapp .*backup-planilhas\.sh/m);
    assert.match(cron, /^20 2 \* \* \* frequenciapp .*renovar-certificado\.sh/m);
    void appDir;
  });

  it("reaplicação migra o instalador.json anterior com agendador auto e não persiste a chave", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const dir = path.join(raiz, "etc/frequenciapp");
    fs.mkdirSync(dir, { recursive: true });
    const config = path.join(dir, "instalador.json");
    fs.writeFileSync(
      config,
      JSON.stringify({
        perfil: "simples",
        canal: "release",
        tag: "v1.0.0",
        agendador: "auto",
        dominio: "frequencia.teste",
        emailAcme: "admin@escola.teste",
        emailAdmin: "direcao@escola.teste",
        destinatarioGpg: "A".repeat(40),
      }),
      "utf8",
    );
    const args = argumentos(raiz, senhaAdmin);
    args.push("--config", config);
    const resultado = executar(args, criarDeps({ raiz, cenario: cenarioPadrao(), chamadas: [] }));
    assert.equal(resultado.codigo, 0, resultado.stderr || JSON.stringify(resultado.json?.erros));
    const regravada = JSON.parse(fs.readFileSync(config, "utf8"));
    assert.equal("agendador" in regravada, false);
  });

  it("usa fsync estrito somente ao salvar configuração e não retorna sucesso na falha", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const planejada = path.join(raiz, "planejada-fsync.json");
    const args = argumentos(raiz, senhaAdmin, ["--salvar-config", planejada]);
    args[0] = "planejar";
    const deps = criarDeps({ raiz, cenario: cenarioPadrao(), chamadas: [] });
    let opcoesVistas;
    deps.gravarArquivoAtomico = (arquivo, conteudo, opcoes) => {
      opcoesVistas = opcoes;
      fs.writeFileSync(arquivo, conteudo, { mode: 0o600 });
      return arquivo;
    };
    const salvo = executar(args, deps);
    assert.equal(salvo.codigo, 0, salvo.stdout + salvo.stderr);
    assert.equal(opcoesVistas.sincronizacaoEstrita, true);
    assert.equal(fs.existsSync(planejada), true);

    const falha = path.join(raiz, "planejada-falha.json");
    deps.gravarArquivoAtomico = () => {
      throw Object.assign(new Error("falha sintética de fsync"), { code: "EINVAL" });
    };
    const argsFalha = [...args];
    argsFalha[argsFalha.indexOf("--salvar-config") + 1] = falha;
    const resultado = executar(argsFalha, deps);
    assert.notEqual(resultado.codigo, 0);
    assert.equal(resultado.json.codigo, "E_VALIDACAO");
    assert.equal(fs.existsSync(falha), false);
  });

  it("mantém a trava do instalador até gravar relatório e log depois da configuração", (t) => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const saida = path.join(raiz, "saida-plano");
    fs.mkdirSync(saida, { recursive: true, mode: 0o700 });
    const planejada = path.join(saida, "planejada.json");
    const relatorio = path.join(saida, "relatorio.json");
    const log = path.join(saida, "instalador.log");
    const args = argumentos(raiz, senhaAdmin, [
      "--salvar-config",
      planejada,
      "--relatorio",
      relatorio,
      "--arquivo-log",
      log,
    ]);
    args[0] = "planejar";
    const deps = criarDeps({ raiz, cenario: cenarioPadrao(), chamadas: [] });
    let liberado = false;
    deps.adquirirTrava = () => {
      assert.equal(liberado, false);
      return {
        liberar() {
          liberado = true;
        },
      };
    };
    deps.gravarArquivoAtomico = (arquivo, conteudo) => {
      fs.writeFileSync(arquivo, conteudo, { mode: 0o600 });
      return arquivo;
    };
    const observacoes = [];
    const originalOpen = fs.openSync;
    t.mock.method(fs, "openSync", (caminho, ...resto) => {
      if (typeof caminho === "string" && caminho.startsWith("/proc/self/fd/")) {
        observacoes.push({ basename: path.basename(caminho), liberado });
      }
      return originalOpen(caminho, ...resto);
    });
    const resultado = executar(args, deps);
    assert.equal(resultado.codigo, 0, resultado.stdout + resultado.stderr);
    assert.equal(liberado, true);
    assert.deepEqual(
      observacoes.map(({ basename }) => basename),
      ["planejada.json", "relatorio.json", "instalador.log"],
    );
    assert.ok(observacoes.every(({ liberado: estado }) => estado === false));
    assert.equal(fs.existsSync(planejada), true);
    assert.equal(fs.existsSync(relatorio), true);
    assert.equal(fs.existsSync(log), true);
  });

  it("revalida saídas depois da trava e antes do primeiro efeito", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const saida = path.join(raiz, "saida");
    fs.mkdirSync(saida, { recursive: true });
    const relatorio = path.join(saida, "relatorio.json");
    fs.writeFileSync(relatorio, "relatório anterior\n", { mode: 0o600 });
    const chamadas = [];
    const deps = criarDeps({ raiz, cenario: cenarioPadrao(), chamadas });
    let liberado = false;
    deps.adquirirTrava = () => {
      chamadas.push({ comando: "trava" });
      fs.mkdirSync(path.join(raiz, "etc", "frequenciapp"), { recursive: true });
      fs.writeFileSync(
        path.join(raiz, "etc", "frequenciapp", "ops.env"),
        `BACKUP_BANCO_DIR=${saida}\n`,
        { mode: 0o600 },
      );
      return {
        liberar() {
          liberado = true;
        },
      };
    };
    const resultado = executar([...argumentos(raiz, senhaAdmin), "--relatorio", relatorio], deps);
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json?.erros), /coincide com um recurso gerenciado/);
    assert.equal(liberado, true);
    assert.equal(fs.readFileSync(relatorio, "utf8"), "relatório anterior\n");
    assert.equal(
      chamadas.some(({ comando }) => comando !== "trava"),
      false,
    );
  });

  it("retoma apenas o firewall sem exigir runtime ou serviço de cron", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const cenario = cenarioPadrao();
    const args = argumentos(raiz, senhaAdmin);
    assert.equal(executar(args, criarDeps({ raiz, cenario, chamadas: [] })).codigo, 0);
    const caminho = estadoDaRaiz(raiz);
    const estado = lerEstado({ caminho }).estado;
    estado.etapas = estado.etapas.filter(({ id }) => id !== "firewall");
    gravarEstado(estado, { caminho });
    const chamadas = [];
    const resultado = executar(
      [...args, "--retomar"],
      criarDeps({ raiz, cenario: { ...cenario, semNodeCron: true, cronSemPid: true }, chamadas }),
    );
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
    assert.equal(resultado.json.etapas.find(({ id }) => id === "firewall").estado, "pulada");
    assert.ok(
      !chamadas.some(
        ({ argumentos: args }) =>
          args.includes("--property=MainPID") || args.includes("--clear-groups"),
      ),
    );
  });

  it("retomada na etapa agendador recusa script ausente e preserva o cron", () => {
    const { raiz, senhaAdmin, appDir } = prepararRaiz();
    const cenario = cenarioPadrao();
    const args = argumentos(raiz, senhaAdmin);
    assert.equal(executar(args, criarDeps({ raiz, cenario, chamadas: [] })).codigo, 0);
    const caminhoCron = path.join(raiz, "etc/cron.d/frequenciapp");
    const antes = fs.readFileSync(caminhoCron, "utf8");
    fs.unlinkSync(path.join(appDir, "scripts/servidor/agenda.sh"));
    const resultado = executar(
      [...args, "--desde-etapa", "agendador"],
      criarDeps({ raiz, cenario, chamadas: [] }),
    );
    assert.notEqual(resultado.codigo, 0);
    assert.equal(fs.readFileSync(caminhoCron, "utf8"), antes);
  });

  it("gera o token de métricas na primeira execução e o preserva depois", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const cenario = cenarioPadrao();
    const primeiro = executar(
      argumentos(raiz, senhaAdmin),
      criarDeps({ raiz, cenario, chamadas: [] }),
    );
    assert.equal(primeiro.codigo, 0, primeiro.stderr || JSON.stringify(primeiro.json?.erros));
    const appEnv = path.join(raiz, "etc/frequenciapp/app.env");
    const token = valorEnv(fs.readFileSync(appEnv, "utf8"), "METRICAS_TOKEN");
    assert.match(token, /^[A-Za-z0-9_-]{32,200}$/);
    const segundo = executar(
      argumentos(raiz, senhaAdmin),
      criarDeps({ raiz, cenario, chamadas: [] }),
    );
    assert.equal(segundo.codigo, 0, segundo.stderr || JSON.stringify(segundo.json?.erros));
    assert.equal(valorEnv(fs.readFileSync(appEnv, "utf8"), "METRICAS_TOKEN"), token);
  });

  it("preserva o token de métricas válido e substitui o inválido", () => {
    const valido = "t".repeat(43);
    const casos = [
      ["válido", valido, valido],
      ["inválido", "curto", null],
    ];
    for (const [rotulo, anterior, esperado] of casos) {
      const { raiz, senhaAdmin } = prepararRaiz();
      const configDir = path.join(raiz, "etc/frequenciapp");
      fs.mkdirSync(configDir, { recursive: true });
      const appEnv = path.join(configDir, "app.env");
      fs.writeFileSync(appEnv, `METRICAS_TOKEN=${anterior}\n`);
      publicarParExistente(raiz);
      const resultado = executar(
        argumentos(raiz, senhaAdmin),
        criarDeps({ raiz, cenario: cenarioPadrao(), chamadas: [] }),
      );
      assert.equal(
        resultado.codigo,
        0,
        `${rotulo}: ${resultado.stderr || JSON.stringify(resultado.json?.erros)}`,
      );
      const token = valorEnv(fs.readFileSync(appEnv, "utf8"), "METRICAS_TOKEN");
      assert.match(token, /^[A-Za-z0-9_-]{32,200}$/, rotulo);
      if (esperado) assert.equal(token, esperado, rotulo);
      else assert.notEqual(token, anterior, rotulo);
    }
  });

  it("habilita a observabilidade e a porta do painel na instalação nova", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const resultado = executar(
      argumentos(raiz, senhaAdmin),
      criarDeps({ raiz, cenario: cenarioPadrao(), chamadas: [] }),
    );
    assert.equal(resultado.codigo, 0, resultado.stderr || JSON.stringify(resultado.json?.erros));
    const ops = fs.readFileSync(path.join(raiz, "etc/frequenciapp/ops.env"), "utf8");
    assert.equal(valorEnv(ops, "OBSERVABILIDADE_HABILITADA"), "true");
    assert.equal(valorEnv(ops, "PROMETHEUS_PORTA"), "9090");
  });

  it("mantém a observabilidade desligada em instalação existente sem a variável", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const configDir = path.join(raiz, "etc/frequenciapp");
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, "app.env"), "POSTGRES_DB=frequencia\n");
    publicarParExistente(raiz);
    const resultado = executar(
      argumentos(raiz, senhaAdmin),
      criarDeps({ raiz, cenario: cenarioPadrao(), chamadas: [] }),
    );
    assert.equal(resultado.codigo, 0, resultado.stderr || JSON.stringify(resultado.json?.erros));
    const ops = fs.readFileSync(path.join(configDir, "ops.env"), "utf8");
    assert.equal(valorEnv(ops, "OBSERVABILIDADE_HABILITADA"), "false");
    assert.equal(valorEnv(ops, "PROMETHEUS_PORTA"), "9090");
  });

  it("preserva a escolha existente de observabilidade e a porta do painel", () => {
    for (const [habilitada, porta] of [
      ["false", "9191"],
      ["true", "9091"],
    ]) {
      const { raiz, senhaAdmin } = prepararRaiz();
      const configDir = path.join(raiz, "etc/frequenciapp");
      fs.mkdirSync(configDir, { recursive: true });
      fs.writeFileSync(path.join(configDir, "app.env"), "POSTGRES_DB=frequencia\n");
      fs.writeFileSync(
        path.join(configDir, "ops.env"),
        `OBSERVABILIDADE_HABILITADA=${habilitada}\nPROMETHEUS_PORTA=${porta}\n`,
      );
      publicarParExistente(raiz);
      const resultado = executar(
        argumentos(raiz, senhaAdmin),
        criarDeps({ raiz, cenario: cenarioPadrao(), chamadas: [] }),
      );
      assert.equal(resultado.codigo, 0, resultado.stderr || JSON.stringify(resultado.json?.erros));
      const ops = fs.readFileSync(path.join(configDir, "ops.env"), "utf8");
      assert.equal(valorEnv(ops, "OBSERVABILIDADE_HABILITADA"), habilitada);
      assert.equal(valorEnv(ops, "PROMETHEUS_PORTA"), porta);
    }
  });

  it("na segunda execução não reinstala, não recria container, não reescreve ambiente e não refaz backup", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const cenario = cenarioPadrao();
    const primeira = executar(
      argumentos(raiz, senhaAdmin),
      criarDeps({ raiz, cenario, chamadas: [] }),
    );
    assert.equal(primeira.codigo, 0, primeira.stderr);
    const appEnv = path.join(raiz, "etc/frequenciapp/app.env");
    const opsEnv = path.join(raiz, "etc/frequenciapp/ops.env");
    const appAntes = fs.readFileSync(appEnv, "utf8");
    const opsAntes = fs.readFileSync(opsEnv, "utf8");
    const chamadas = [];
    const segunda = executar(argumentos(raiz, senhaAdmin), criarDeps({ raiz, cenario, chamadas }));
    assert.equal(segunda.codigo, 0, segunda.stderr);
    assert.equal(segunda.json.ok, true);
    assert.ok(segunda.json.avisos.some((item) => item.codigo === "A_SEM_MUDANCAS"));
    assert.equal(fs.readFileSync(appEnv, "utf8"), appAntes);
    assert.equal(fs.readFileSync(opsEnv, "utf8"), opsAntes);
    assert.equal(
      chamadas.filter((item) => item.comando === "apt-get" && item.argumentos.includes("install"))
        .length,
      0,
    );
    assert.equal(
      chamadas.filter(
        (item) =>
          item.comando === "bash" &&
          String(item.argumentos[0]).endsWith("compose.sh") &&
          item.argumentos.includes("up"),
      ).length,
      0,
    );
    assert.equal(cenario.backups, 1);
    assert.ok(
      chamadas.some(
        (item) =>
          path.basename(String(item.comando)) === "frequenciapp-manutencao" &&
          item.argumentos[0] === "verificar",
      ),
    );
    const etapaCompose = segunda.json.etapas.find((item) => item.id === "compose");
    assert.equal(etapaCompose.detalhes.semMudancas, true);
    const etapaMigracoes = segunda.json.etapas.find((item) => item.id === "migracoes");
    assert.equal(etapaMigracoes.detalhes.semMudancas, true);
  });

  it("falha na migração, preserva o estado e retoma da etapa exata", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const cenario = cenarioPadrao();
    cenario.migracaoFalha = true;
    const primeira = executar(
      argumentos(raiz, senhaAdmin),
      criarDeps({ raiz, cenario, chamadas: [] }),
    );
    assert.equal(primeira.codigo, 9);
    assert.equal(primeira.json.codigo, "E_SAUDE");
    const estadoCaminho = estadoDaRaiz(raiz);
    const estadoFalha = lerEstado({ caminho: estadoCaminho }).estado;
    const etapaFalha = estadoFalha.etapas.find((item) => item.id === "migracoes");
    assert.equal(etapaFalha.estado, "falhou");
    assert.equal(etapaFalha.codigo, "E_SAUDE");
    assert.ok(fs.existsSync(estadoCaminho));
    cenario.migracaoFalha = false;
    const chamadas = [];
    const segunda = executar(
      argumentos(raiz, senhaAdmin, ["--retomar"]),
      criarDeps({ raiz, cenario, chamadas }),
    );
    assert.equal(segunda.codigo, 0, segunda.stderr);
    assert.equal(segunda.json.ok, true);
    const etapaMigracoes = segunda.json.etapas.find((item) => item.id === "migracoes");
    assert.equal(etapaMigracoes.estado, "concluida");
    assert.equal(new Set(segunda.json.etapas.map((item) => item.id)).size, 16);
    assert.equal(
      chamadas.filter((item) => item.comando === "apt-get" && item.argumentos.includes("install"))
        .length,
      0,
    );
    assert.equal(
      chamadas.filter(
        (item) =>
          item.comando === "bash" &&
          String(item.argumentos[0]).endsWith("compose.sh") &&
          item.argumentos.includes("up"),
      ).length,
      0,
    );
  });

  it("falha de backup impede declarar sucesso e preserva o estado", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const cenario = cenarioPadrao();
    cenario.backupFalha = true;
    const resultado = executar(
      argumentos(raiz, senhaAdmin),
      criarDeps({ raiz, cenario, chamadas: [] }),
    );
    assert.equal(resultado.codigo, 10);
    assert.equal(resultado.json.codigo, "E_BACKUP");
    assert.equal(resultado.json.ok, false);
    const estado = lerEstado({ caminho: estadoDaRaiz(raiz) }).estado;
    assert.equal(estado.etapas.find((item) => item.id === "backup-inicial").estado, "falhou");
    assert.equal(estado.backup.ultimoRecibo, null);
  });

  it("falha de saúde interrompe antes do backup e --pular-saude permite seguir com aviso", () => {
    const primeiro = prepararRaiz();
    const cenario = cenarioPadrao();
    cenario.saudeFalha = true;
    const falhou = executar(
      argumentos(primeiro.raiz, primeiro.senhaAdmin),
      criarDeps({ raiz: primeiro.raiz, cenario, chamadas: [] }),
    );
    assert.equal(falhou.codigo, 9, JSON.stringify(falhou.json?.erros ?? falhou.stderr));
    assert.equal(falhou.json.codigo, "E_SAUDE");
    assert.equal(cenario.backups, undefined);

    const segundo = prepararRaiz();
    const cenarioPulado = cenarioPadrao();
    cenarioPulado.saudeFalha = true;
    const pulado = executar(
      argumentos(segundo.raiz, segundo.senhaAdmin, ["--pular-saude"]),
      criarDeps({ raiz: segundo.raiz, cenario: cenarioPulado, chamadas: [] }),
    );
    assert.equal(pulado.codigo, 7);
    assert.match(
      JSON.stringify(pulado.json?.erros ?? pulado.stdout),
      /cron final exige iniciar e verificar a saúde/,
    );
    assert.equal(cenarioPulado.backups, undefined);
  });

  it("recusa --agendador removido com instrução em português e sem efeitos", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const antes = fs.readdirSync(raiz, { recursive: true }).sort();
    const chamadas = [];
    const resultado = executar(
      argumentos(raiz, senhaAdmin, ["--agendador", "systemd"]),
      criarDeps({ raiz, cenario: cenarioPadrao(), chamadas }),
    );
    assert.notEqual(resultado.codigo, 0);
    const texto = `${resultado.stdout}\n${resultado.stderr}\n${JSON.stringify(resultado.json?.erros ?? "")}`;
    assert.match(texto, /--agendador foi removida/);
    assert.deepEqual(fs.readdirSync(raiz, { recursive: true }).sort(), antes);
    assert.equal(
      chamadas.some(({ comando }) => comando === "go"),
      false,
    );
  });

  it("recusa daemon de cron parado no preflight, antes de gravar estado", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const cenario = { ...cenarioPadrao(), daemonCronParado: true };
    const resultado = executar(
      argumentos(raiz, senhaAdmin),
      criarDeps({ raiz, cenario, chamadas: [] }),
    );
    assert.equal(resultado.codigo, 7);
    assert.match(
      JSON.stringify(resultado.json?.erros ?? resultado.stdout),
      /nenhum serviço correspondente está ativo/,
    );
    assert.equal(fs.existsSync(estadoDaRaiz(raiz)), false);
  });

  it("aceita o Cronie ativo pelo serviço cronie no preflight", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const cenario = { ...cenarioPadrao(), cronieAtivo: true };
    const resultado = executar(
      argumentos(raiz, senhaAdmin),
      criarDeps({ raiz, cenario, chamadas: [] }),
    );
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
  });

  it("instala o cron final sem consultar Go do host nem o systemd", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const cenario = { ...cenarioPadrao(), semGo: true, semSystemctl: true };
    const chamadas = [];
    const resultado = executar(
      argumentos(raiz, senhaAdmin),
      criarDeps({ raiz, cenario, chamadas }),
    );
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
    const agendadorEtapa = resultado.json.etapas.find(({ id }) => id === "agendador");
    assert.equal(agendadorEtapa.detalhes.agendador, "cron");
    assert.equal(agendadorEtapa.detalhes.estagio, "final");
    const cron = fs.readFileSync(path.join(raiz, "etc/cron.d/frequenciapp"), "utf8");
    assert.match(cron, /agenda\.sh/);
    assert.match(cron, /frequenciapp-manutencao" backup /);
    assert.match(cron, /frequenciapp-manutencao" atualizar automatico /);
    assert.doesNotMatch(cron, /backup-banco\.sh|atualizar\.sh|systemctl/);
    assert.equal(
      chamadas.some(({ comando }) => path.basename(String(comando)) === "go"),
      false,
    );
    assert.equal(
      chamadas.some(({ comando }) => String(comando).endsWith("systemctl")),
      false,
    );
  });

  it("retoma com agendador pendente sem revalidar etapas anteriores nem consultar Go", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const caminho = estadoDaRaiz(raiz);
    const cenario = cenarioPadrao();
    const args = argumentos(raiz, senhaAdmin);
    assert.equal(executar(args, criarDeps({ raiz, cenario, chamadas: [] })).codigo, 0);
    const estado = lerEstado({ caminho }).estado;
    estado.etapas = estado.etapas.filter(({ id }) => !["agendador", "firewall"].includes(id));
    gravarEstado(estado, { caminho });
    const chamadas = [];
    const resultado = executar(
      [...args, "--retomar"],
      criarDeps({ raiz, cenario: { ...cenario, semGo: true }, chamadas }),
    );
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
    assert.equal(
      chamadas.some(({ comando }) => comando === "go"),
      false,
    );
    assert.equal(resultado.json.etapas.find(({ id }) => id === "agendador").estado, "concluida");
  });

  it("não compila notificador nem grava binário do systemd e retoma depois sem Go", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const cenario = cenarioPadrao();
    const chamadas = [];
    const args = argumentos(raiz, senhaAdmin);
    const resultado = executar(args, criarDeps({ raiz, cenario, chamadas }));
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json?.erros));
    assert.equal(
      chamadas.some(({ comando }) => comando === "go"),
      false,
    );
    const binario = path.join(raiz, "usr/local/libexec/frequenciapp/notificar-falha");
    assert.equal(fs.existsSync(binario), false);

    chamadas.length = 0;
    const retomada = executar(
      [...args, "--desde-etapa", "firewall"],
      criarDeps({ raiz, cenario: { ...cenario, semGo: true }, chamadas }),
    );
    assert.equal(retomada.codigo, 0, JSON.stringify(retomada.json?.erros));
    assert.equal(
      chamadas.some(({ comando }) => comando === "go"),
      false,
    );
  });

  it("recusa migração de unidades legadas antes de tocar a pilha e preserva a agenda", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const diretorioUnidades = path.join(raiz, "etc/systemd/system");
    fs.mkdirSync(diretorioUnidades, { recursive: true });
    for (const nome of [
      "frequenciapp-falha@.service",
      "frequenciapp-agenda.timer",
      "frequenciapp-agenda.service",
    ]) {
      fs.writeFileSync(path.join(diretorioUnidades, nome), "# Legado sintético.\n");
    }
    const cron = path.join(raiz, "etc/cron.d/frequenciapp");
    fs.mkdirSync(path.dirname(cron), { recursive: true });
    fs.writeFileSync(cron, "# Agenda anterior.\n");
    const chamadas = [];
    const resultado = executar(
      argumentos(raiz, senhaAdmin),
      criarDeps({ raiz, cenario: cenarioPadrao(), chamadas }),
    );
    assert.equal(resultado.codigo, 7, JSON.stringify(resultado.json?.erros));
    assert.match(JSON.stringify(resultado.json?.erros), /migração.*fora do instalador/);
    for (const nome of [
      "frequenciapp-falha@.service",
      "frequenciapp-agenda.timer",
      "frequenciapp-agenda.service",
    ]) {
      assert.equal(
        fs.readFileSync(path.join(diretorioUnidades, nome), "utf8"),
        "# Legado sintético.\n",
      );
    }
    assert.ok(
      !chamadas.some(
        ({ argumentos: args }) =>
          ["daemon-reload", "disable", "stop", "cancel"].includes(args[0]) ||
          args.some((arg) => String(arg).endsWith("compose.sh")),
      ),
    );
    assert.equal(fs.readFileSync(cron, "utf8"), "# Agenda anterior.\n");
  });

  it("recusa porta ocupada antes de criar estado", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const cenario = cenarioPadrao();
    cenario.portaOcupada = true;
    const resultado = executar(
      argumentos(raiz, senhaAdmin),
      criarDeps({ raiz, cenario, chamadas: [] }),
    );
    assert.equal(resultado.codigo, 6);
    assert.equal(resultado.json.codigo, "E_REDE");
    assert.equal(fs.existsSync(estadoDaRaiz(raiz)), false);
  });

  it("persiste o proxy do host e recusa o hash divergente antes de subir a pilha", () => {
    const { raiz, senhaAdmin, appDir } = prepararRaiz();
    fs.writeFileSync(
      path.join(appDir, "compose.servidor-proxy-host.yml"),
      "# Camada sintética para a etapa de fonte.\nservices: {}\n",
    );
    const cenario = cenarioPadrao();
    const chamadas = [];
    const deps = criarDeps({ raiz, cenario, chamadas });
    const original = deps.executar;
    deps.executar = (programa, args, opcoes) => {
      if (programa === "bash" && String(args[0]).endsWith("compose.sh")) {
        if (args[1] === "ps" && args.includes("--no-trunc")) return ok(`${"a".repeat(64)}\n`);
        if (args[1] === "config" && args[2] === "--hash" && args[3] === "db") {
          return ok(`db ${"b".repeat(64)}\n`);
        }
      }
      if (programa === "docker" && args[0] === "inspect")
        return ok(`true running healthy ${"c".repeat(64)}\n`);
      return original(programa, args, opcoes);
    };
    const resultado = executar(
      argumentos(raiz, senhaAdmin, ["--proxy-modo", "sistema", "--proxy-host-porta", "31847"]),
      deps,
    );
    assert.equal(resultado.json.codigo, "E_COMPOSE", JSON.stringify(resultado.json.erros));
    assert.match(resultado.json.erros[0].mensagem, /banco existente não confere/);
    const op = fs.readFileSync(path.join(raiz, "etc", "frequenciapp", "ops.env"), "utf8");
    assert.equal(valorEnv(op, "PROXY_MODO"), "sistema");
    assert.equal(valorEnv(op, "PROXY_HOST_PORTA"), "31847");
    assert.equal(cenario.up, undefined);
    assert.equal(cenario.migracoes, undefined);
  });

  it("recusa trocar o proxy já registrado, mesmo sem estado do instalador", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const configuracao = path.join(raiz, "etc", "frequenciapp");
    fs.mkdirSync(configuracao, { recursive: true });
    const ops = path.join(configuracao, "ops.env");
    fs.writeFileSync(ops, "PROXY_TIPO=nginx\nPROXY_MODO=sistema\nPROXY_HOST_PORTA=31847\n", {
      mode: 0o600,
    });
    fs.writeFileSync(path.join(configuracao, "identidade.json"), '{"fase":"adotada"}\n', {
      mode: 0o600,
    });
    publicarParExistente(raiz);
    const anterior = fs.readFileSync(ops, "utf8");
    const cenario = cenarioPadrao();
    const resultado = executar(
      argumentos(raiz, senhaAdmin, ["--proxy-modo", "container"]),
      criarDeps({ raiz, cenario, chamadas: [] }),
    );
    assert.equal(resultado.json.codigo, "E_VALIDACAO");
    assert.match(resultado.json.erros[0].mensagem, /diverge do proxy registrado/);
    assert.equal(fs.readFileSync(ops, "utf8"), anterior);
    assert.equal(cenario.up, undefined);
  });

  it("recusa estado corrompido sem sobrescrever o arquivo", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const estadoCaminho = estadoDaRaiz(raiz);
    fs.mkdirSync(path.dirname(estadoCaminho), { recursive: true });
    fs.writeFileSync(estadoCaminho, "{ estado invalido", { mode: 0o600 });
    const cenario = cenarioPadrao();
    const resultado = executar(
      argumentos(raiz, senhaAdmin),
      criarDeps({ raiz, cenario, chamadas: [] }),
    );
    assert.equal(resultado.codigo, 7);
    assert.equal(resultado.json.codigo, "E_VALIDACAO");
    assert.equal(fs.readFileSync(estadoCaminho, "utf8"), "{ estado invalido");
  });

  it("com --nao-iniciar recusa a instalação limpa final sem subir a pilha", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const cenario = cenarioPadrao();
    const chamadas = [];
    const resultado = executar(
      argumentos(raiz, senhaAdmin, ["--nao-iniciar"]),
      criarDeps({ raiz, cenario, chamadas }),
    );
    assert.equal(resultado.codigo, 7, resultado.stdout + resultado.stderr);
    assert.match(
      JSON.stringify(resultado.json?.erros ?? resultado.stdout),
      /cron final exige iniciar e verificar a saúde/,
    );
    assert.equal(fs.existsSync(estadoDaRaiz(raiz)), false);
    assert.equal(cenario.up, undefined);
    assert.equal(chamadas.length, 0);
  });

  it("recusa a trava ocupada antes de qualquer mutação", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const cenario = cenarioPadrao();
    cenario.travaOcupada = true;
    const resultado = executar(
      argumentos(raiz, senhaAdmin),
      criarDeps({ raiz, cenario, chamadas: [] }),
    );
    assert.equal(resultado.codigo, 7);
    assert.equal(resultado.json.codigo, "E_VALIDACAO");
    assert.equal(fs.existsSync(estadoDaRaiz(raiz)), false);
  });

  it("retoma com --desde-etapa sem reexecutar as etapas anteriores", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const cenario = cenarioPadrao();
    const primeira = executar(
      argumentos(raiz, senhaAdmin),
      criarDeps({ raiz, cenario, chamadas: [] }),
    );
    assert.equal(primeira.codigo, 0, primeira.stderr);
    const chamadas = [];
    const segunda = executar(
      argumentos(raiz, senhaAdmin, ["--desde-etapa", "saude"]),
      criarDeps({ raiz, cenario, chamadas }),
    );
    assert.equal(segunda.codigo, 0, segunda.stderr);
    assert.equal(
      chamadas.filter(
        (item) =>
          item.comando === "bash" &&
          String(item.argumentos[0]).endsWith("compose.sh") &&
          item.argumentos.includes("up"),
      ).length,
      0,
    );
    assert.equal(
      chamadas.filter((item) => item.comando === "apt-get" && item.argumentos.includes("install"))
        .length,
      0,
    );
    assert.ok(
      chamadas.some(
        (item) =>
          item.comando === "bash" &&
          String(item.argumentos[0]).endsWith("compose.sh") &&
          item.argumentos.includes("-e") &&
          item.argumentos.includes("app"),
      ),
    );
  });

  it("--forcar repete a etapa selecionada", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const cenario = cenarioPadrao();
    const primeira = executar(
      argumentos(raiz, senhaAdmin),
      criarDeps({ raiz, cenario, chamadas: [] }),
    );
    assert.equal(primeira.codigo, 0, primeira.stderr);
    const chamadas = [];
    const segunda = executar(
      argumentos(raiz, senhaAdmin, ["--forcar", "--desde-etapa", "backup-inicial"]),
      criarDeps({ raiz, cenario, chamadas }),
    );
    assert.equal(segunda.codigo, 0, segunda.stderr);
    assert.equal(cenario.backups, 1);
    const etapaBackup = segunda.json.etapas.find((item) => item.id === "backup-inicial");
    assert.equal(etapaBackup.detalhes.semMudancas, true);
    assert.ok(
      chamadas.some(
        (item) =>
          path.basename(String(item.comando)) === "frequenciapp-manutencao" &&
          item.argumentos[0] === "verificar",
      ),
    );
  });

  it("--autoteste valida o contrato sem criar estado", () => {
    const { raiz } = prepararRaiz();
    const cenario = cenarioPadrao();
    const resultado = executar(
      ["aplicar", "--autoteste", "--modo-teste", "--json", "--nao-interativo"],
      criarDeps({ raiz, cenario, chamadas: [] }),
    );
    assert.equal(resultado.codigo, 0, resultado.stderr);
    assert.equal(resultado.json.ok, true);
    assert.equal(resultado.json.etapas[0].id, "autoteste");
    assert.equal(fs.existsSync(estadoDaRaiz(raiz)), false);
    assert.equal(fs.existsSync(path.join(raiz, "var/log/frequenciapp/instalador.log")), false);
  });
});
