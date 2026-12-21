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
import { gravarArquivoAtomico, gravarEstado, lerEstado } from "../../scripts/instalador/estado.mjs";
import { ErroInstalador } from "../../scripts/instalador/json.mjs";
import { criarDaemonCron } from "./fixtures/daemon-cron.mjs";

const RAIZ = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const FIXTURE = path.join(RAIZ, "tests", "instalador", "fixtures", "aplicar", "repo");
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const RECIBO = "frequenciapp-20261111T120000Z-abcdef12.confirmado.json";
const DUMP = "frequenciapp-20261111T120000Z-abcdef12.dump.gpg";
const DIRETORIOS = [];

function temporario() {
  const diretorio = fs.mkdtempSync(path.join(os.tmpdir(), "frequenciapp-aplicar-"));
  DIRETORIOS.push(diretorio);
  return diretorio;
}

function prepararRaiz() {
  const raiz = temporario();
  criarDaemonCron(raiz);
  const appDir = path.join(raiz, "opt", "frequenciapp");
  fs.cpSync(FIXTURE, appDir, { recursive: true });
  // A guarda de contratos lê a fonte instalada; a execução é dublê nos testes.
  fs.mkdirSync(path.join(appDir, "scripts", "servidor"), { recursive: true });
  fs.writeFileSync(
    path.join(appDir, "scripts", "servidor", "backup-banco.sh"),
    "#!/usr/bin/env bash\n# BACKUP_PRODUZIDO_JSON --recibo-sha256\n",
    { mode: 0o755 },
  );
  for (const script of ["agenda.sh", "backup-planilhas.sh", "renovar-certificado.sh"]) {
    fs.writeFileSync(
      path.join(appDir, "scripts", "servidor", script),
      "#!/usr/bin/env bash\nexit 0\n",
      {
        mode: 0o755,
      },
    );
  }
  fs.mkdirSync(path.join(raiz, "proc", "1"), { recursive: true });
  fs.writeFileSync(path.join(raiz, "proc", "1", "comm"), "init\n");
  const senhaAdmin = path.join(raiz, "senha-admin");
  fs.writeFileSync(senhaAdmin, "SenhaAdmin123\n", { mode: 0o600 });
  fs.chmodSync(senhaAdmin, 0o600);
  return { raiz, appDir, senhaAdmin };
}

function prepararDropbox(raiz) {
  const diretorio = path.join(raiz, "etc", "frequenciapp", "dropbox");
  fs.mkdirSync(diretorio, { recursive: true });
  fs.chmodSync(diretorio, 0o700);
  const token = path.join(diretorio, "token.json");
  const rclone = path.join(diretorio, "rclone.conf");
  const adocao = path.join(diretorio, "adocao.json");
  fs.writeFileSync(token, "{}\n", { mode: 0o600 });
  fs.chmodSync(token, 0o600);
  const rcloneTexto = "[dropbox]\ntype = dropbox\nroot_namespace = 123\n";
  fs.writeFileSync(rclone, rcloneTexto, { mode: 0o600 });
  fs.chmodSync(rclone, 0o600);
  const destino = "dropbox:frequenciapp/banco";
  fs.writeFileSync(
    adocao,
    `${JSON.stringify({
      versao: 1,
      adocao: "pasta-exclusiva-frequenciapp-v1",
      accountId: "dbid:conta",
      namespaceId: "123",
      folderId: "id:pasta",
      folderPath: "/frequenciapp/banco",
      destino,
      alvo: "alvo",
      banco: "frequencia",
      schema: "public",
      limiteBytes: 1024 * 1024,
      timeoutMs: 30000,
      tokenFile: token,
      rcloneConfig: rclone,
      rcloneConfigSha256: crypto.createHash("sha256").update(rcloneTexto).digest("hex"),
    })}\n`,
    { mode: 0o600 },
  );
  fs.chmodSync(adocao, 0o600);
  return { adocao, token, rclone, destino };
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
  if (nome === "rc-service") {
    if (argumentos[0] === "--exists") return argumentos[1] === "cron" ? ok() : falha();
    return argumentos[0] === "cron" ? ok(" * status: started\n") : falha();
  }
  if (nome === "setpriv") return cenario.semNodeCron ? falha("Node ausente no PATH do cron") : ok();
  if (nome === "timedatectl") {
    return ok("Timezone=America/Fortaleza\n");
  }
  if (nome === "date") {
    return ok("America/Fortaleza\n");
  }
  if (nome === "go") {
    if (argumentos[0] === "version") {
      if (cenario.semGo) return { ...falha(), erro: { code: "ENOENT" } };
      return ok(`go version go${cenario.versaoGo ?? "1.26.11"} linux/amd64\n`);
    }
    if (cenario.falhaBuildGo) return falha("falha sintética na compilação");
    fs.writeFileSync(argumentos[argumentos.indexOf("-o") + 1], "binário sintético", {
      mode: 0o755,
    });
    return ok("");
  }
  if (nome === "id") {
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
    if (argumentos[0] === "info") return ok("29.8.2");
    if (argumentos[0] === "compose" && argumentos[1] === "version") return ok("2.39.1");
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
  if (nome === "bash") {
    const script = String(argumentos[0] ?? "");
    const resto = argumentos.slice(1);
    if (script.endsWith("compose.sh")) return simularCompose(contexto, resto);
    if (script.endsWith("identidade.sh")) {
      if (resto.includes("--adotar")) {
        const identidade = path.join(raiz, "etc/frequenciapp/identidade.json");
        fs.mkdirSync(path.dirname(identidade), { recursive: true });
        fs.writeFileSync(identidade, "{}\n", { mode: 0o600 });
        cenario.identidade = true;
      }
      return ok("");
    }
    if (script.endsWith("instalar-controlador.sh")) {
      if (resto.includes("--confirmar")) {
        const prefixo = resto[resto.indexOf("--prefixo") + 1];
        fs.mkdirSync(prefixo, { recursive: true });
        fs.writeFileSync(path.join(prefixo, "perfil.json"), JSON.stringify({ versao: 1 }), {
          mode: 0o600,
        });
        cenario.controlador = true;
      }
      return ok("");
    }
    if (script.endsWith("instalar-rotinas.sh")) return ok("");
    if (script.endsWith("backup-banco.sh")) {
      if (argumentos.includes("--verificar")) {
        cenario.verificacoesBackup = (cenario.verificacoesBackup ?? 0) + 1;
        return cenario.verificacaoBackupFalha
          ? falha("falha simulada na conferência do backup")
          : ok("Backup confirmado.\n");
      }
      return simularBackup(contexto, opcoes);
    }
    return ok("");
  }
  if (nome === "node" && argumentos.some((item) => String(item).endsWith("backup-compat.mjs"))) {
    if (cenario.verificacaoBackupFalha) {
      return falha("[backup-compat] Checksum associado divergente.");
    }
    if (!cenario.backupAtual) {
      return falha("[backup-compat] Formato de backup ausente.");
    }
    return ok(JSON.stringify(cenario.backupAtual));
  }
  if (nome === "node" && argumentos.some((item) => String(item).endsWith("recibos.mjs"))) {
    return ok("");
  }
  if (nome === "git") {
    if (argumentos.includes("--is-inside-work-tree")) return ok("true");
    if (argumentos.includes("HEAD")) return ok(`${COMMIT}\n`);
    return ok("");
  }
  if (nome === "useradd" || nome === "usermod" || nome === "chown" || nome === "chmod") {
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
  if (nome === "sleep") return ok("");
  return ok("");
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
      return ok(JSON.stringify({ ok: true, versao: "1.0.0", commit: COMMIT }));
    }
    return ok("");
  }
  return ok("");
}

function simularBackup(contexto, opcoes) {
  const { raiz, cenario } = contexto;
  if (cenario.backupFalha) return falha("falha simulada no backup");
  const estadoDir = opcoes.env?.ESTADO_DIR ?? path.join(raiz, "var/lib/frequenciapp");
  const backupDir =
    opcoes.env?.BACKUP_BANCO_DIR ?? path.join(raiz, "var/backups/frequenciapp/banco");
  const conteudo = `dump sintetico ${(cenario.backups ?? 0) + 1}`;
  const sha256 = crypto.createHash("sha256").update(conteudo).digest("hex");
  fs.mkdirSync(backupDir, { recursive: true });
  fs.writeFileSync(path.join(backupDir, DUMP), conteudo);
  const recibos = path.join(estadoDir, "recibos");
  fs.mkdirSync(recibos, { recursive: true });
  fs.writeFileSync(path.join(recibos, RECIBO), "{}\n", { mode: 0o600 });
  fs.writeFileSync(path.join(backupDir, RECIBO), "{}\n", { mode: 0o600 });
  cenario.backupAtual = {
    versao: 1,
    formato: "legado",
    conjunto: RECIBO.replace(/\.confirmado\.json$/, ""),
    recibo: RECIBO,
    reciboSha256: crypto.createHash("sha256").update("{}\n").digest("hex"),
    arquivo: DUMP,
    sha256,
    captura: "2026-11-11T12:00:00Z",
    em: "2026-11-11T12:00:00Z",
    modo: "compose",
    criptografia: "gpg",
    local: "confirmado",
    remoto: cenario.verificadoRemoto === true,
    verificadoRemoto: cenario.verificadoRemoto === true,
    escopo: { tipo: "schema", alvo: "alvo", banco: "frequencia", schema: "public" },
  };
  fs.writeFileSync(
    path.join(estadoDir, "ultimo-backup.json"),
    `${JSON.stringify({
      em: "2026-11-11T12:00:00Z",
      modo: "compose",
      criptografia: "gpg",
      arquivo: DUMP,
      sha256,
      recibo: RECIBO,
      verificadoRemoto: cenario.verificadoRemoto === true,
    })}\n`,
    { mode: 0o600 },
  );
  cenario.backups = (cenario.backups ?? 0) + 1;
  return ok(
    `Backup concluído.\nBACKUP_PRODUZIDO_JSON ${JSON.stringify({
      recibo: RECIBO,
      reciboSha256: crypto.createHash("sha256").update("{}\n").digest("hex"),
      arquivo: DUMP,
      sha256,
    })}\n`,
  );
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
    assert.equal(executar(args, criarDeps({ raiz, cenario, chamadas: [] })).codigo, 0);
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
      [["config", "--quiet"]],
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
    const { raiz, senhaAdmin } = prepararRaiz();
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
    // A fixture é uma distribuição sem Git; a suíte administrativa comprova revisões reais.
    assert.equal(estadoLido.estado.commit, "");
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
    assert.equal(
      chamadas.filter(
        (item) =>
          item.comando === "node" && String(item.argumentos[0]).endsWith("backup-compat.mjs"),
      ).length,
      1,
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
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "app.env"), "POSTGRES_DB=frequencia\n");
    fs.writeFileSync(
      path.join(dir, "ops.env"),
      [
        "AGENDA_HORARIO='15 1 * * *'",
        "BACKUP_HORARIO='5 4 * * *'",
        "BACKUP_PLANILHAS_HORARIO='45 3 * * *'",
        "CERTBOT_RENOVAR_HORARIO='20 2 * * *'",
        "BACKUP_PLANILHAS_HABILITADO=true",
        "",
      ].join("\n"),
    );
    const args = argumentos(raiz, senhaAdmin);
    args[args.indexOf("caddy")] = "nginx";
    const resultado = executar(args, criarDeps({ raiz, cenario: cenarioPadrao(), chamadas: [] }));
    assert.equal(resultado.codigo, 0, resultado.stderr || JSON.stringify(resultado.json?.erros));
    const ops = fs.readFileSync(path.join(dir, "ops.env"), "utf8");
    assert.equal(valorEnv(ops, "AGENDA_HORARIO"), '"15 1 * * *"');
    assert.equal(valorEnv(ops, "BACKUP_HORARIO"), '"5 4 * * *"');
    assert.equal(valorEnv(ops, "BACKUP_PLANILHAS_HORARIO"), '"45 3 * * *"');
    assert.equal(valorEnv(ops, "CERTBOT_RENOVAR_HORARIO"), '"20 2 * * *"');
    const cron = fs.readFileSync(path.join(raiz, "etc/cron.d/frequenciapp"), "utf8");
    assert.match(cron, /^15 1 \* \* \* frequenciapp .*agenda\.sh/m);
    assert.match(cron, /^5 4 \* \* \* frequenciapp .*backup-banco\.sh/m);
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

  it("reconfigura rotinas com o JSON padrão persistido sem reaplicar os demais campos", () => {
    const { raiz, appDir } = prepararRaiz();
    const prefixo = path.join(raiz, "opt/frequenciapp-controlador");
    const configDir = path.join(raiz, "etc/frequenciapp");
    fs.mkdirSync(prefixo);
    fs.mkdirSync(configDir, { recursive: true });
    const perfil = path.join(prefixo, "perfil.json");
    const configPadrao = path.join(configDir, "instalador.json");
    fs.writeFileSync(
      perfil,
      JSON.stringify({ app: appDir, config: configDir, prefixo, operador: "operadorqa" }),
      { mode: 0o600 },
    );
    const persistido = {
      perfil: "controlador",
      canal: "release",
      tag: "v1.0.0",
      dominio: "frequencia.teste",
      emailAcme: "admin@escola.teste",
      emailAdmin: "direcao@escola.teste",
      destinatarioGpg: "A".repeat(40),
      agendaPlanilhas: true,
    };
    fs.writeFileSync(configPadrao, `${JSON.stringify(persistido, null, 2)}\n`, { mode: 0o600 });
    const antesConfig = fs.readFileSync(configPadrao, "utf8");
    const antesPerfil = fs.readFileSync(perfil, "utf8");
    const chamadas = [];
    const deps = criarDeps({ raiz, cenario: cenarioPadrao(), chamadas: [] });
    deps.executar = (comando, args, opcoes) => {
      assert.equal(comando, process.execPath);
      assert.equal(args[1], "reconfigurar-rotinas");
      const pedido = JSON.parse(opcoes.input);
      chamadas.push({ fase: args.at(-1), seletores: pedido.seletores });
      return ok(JSON.stringify({ seletores: pedido.seletores, semMudancas: true }));
    };
    const args = [
      "aplicar",
      "--json",
      "--modo-teste",
      "--sim",
      "--perfil",
      "controlador",
      "--agenda-planilhas",
      "false",
    ];
    const previa = executar([...args.filter((arg) => arg !== "--sim"), "--simular"], deps);
    assert.equal(previa.codigo, 0, previa.stdout + previa.stderr);
    assert.deepEqual(
      chamadas.splice(0).map(({ fase }) => fase),
      ["--plano"],
    );
    assert.equal(fs.readFileSync(configPadrao, "utf8"), antesConfig);
    assert.equal(fs.readFileSync(perfil, "utf8"), antesPerfil);
    assert.equal(fs.existsSync(estadoDaRaiz(raiz)), false);

    const confirmado = executar(args, deps);
    assert.equal(confirmado.codigo, 0, confirmado.stdout + confirmado.stderr);
    assert.deepEqual(
      chamadas.map(({ fase }) => fase),
      ["--plano", "--confirmar", "--plano"],
    );
    for (const { seletores } of chamadas) {
      assert.equal(seletores.AGENDA_PLANILHAS, "false");
    }
    assert.equal(fs.readFileSync(configPadrao, "utf8"), antesConfig);
    assert.equal(fs.readFileSync(perfil, "utf8"), antesPerfil);

    const alterado = executar([...args, "--dominio", "outro.teste"], deps);
    assert.notEqual(alterado.codigo, 0);
    assert.equal(alterado.json.codigo, "E_CONTROLADOR");
    assert.match(JSON.stringify(alterado.json.erros), /não permite alterar --dominio/);

    const arquivoAlterado = path.join(raiz, "config-alterada.json");
    fs.writeFileSync(
      arquivoAlterado,
      `${JSON.stringify({ ...persistido, dominio: "outro.teste" }, null, 2)}\n`,
      { mode: 0o600 },
    );
    const outroArquivo = executar(
      [
        "aplicar",
        "--json",
        "--modo-teste",
        "--sim",
        "--perfil",
        "controlador",
        "--config",
        arquivoAlterado,
      ],
      deps,
    );
    assert.notEqual(outroArquivo.codigo, 0);
    assert.equal(outroArquivo.json.codigo, "E_CONTROLADOR");
    assert.match(JSON.stringify(outroArquivo.json.erros), /não permite alterar --dominio/);

    let travou = false;
    const adquirirOriginal = deps.adquirirTrava;
    deps.adquirirTrava = (...parametros) => {
      travou = true;
      return adquirirOriginal(...parametros);
    };
    const semConfirmacao = executar(
      args.filter((arg) => arg !== "--sim"),
      deps,
    );
    assert.equal(semConfirmacao.json.codigo, "E_CONTROLADOR");
    assert.equal(travou, false);
    const negativa = executar([...args, "--nao-permitir-migracoes"], deps);
    assert.equal(negativa.json.codigo, "E_CONTROLADOR");
    assert.equal(travou, false);
    assert.equal(fs.readFileSync(configPadrao, "utf8"), antesConfig);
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

  it("recusa trava legada em árvore protegida antes de reconfigurar a instalação", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const config = path.join(raiz, "etc/frequenciapp");
    const protegido = path.join(raiz, "var/lib/frequenciapp-manutencao");
    fs.mkdirSync(config, { recursive: true });
    fs.mkdirSync(protegido, { recursive: true, mode: 0o700 });
    const pendencia = path.join(protegido, "tentativa-pendente.json");
    fs.writeFileSync(pendencia, '{"sintetico":true}\n', { mode: 0o600 });
    fs.writeFileSync(path.join(config, "ops.env"), `SERVIDOR_LOCK_DIR=${protegido}\n`, {
      mode: 0o600,
    });
    const inode = fs.statSync(pendencia).ino;
    const chamadas = [];
    const resultado = executar(
      argumentos(raiz, senhaAdmin),
      criarDeps({ raiz, cenario: cenarioPadrao(), chamadas }),
    );
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /trava.*outra custódia/);
    assert.deepEqual(
      resultado.json.etapas.map(({ id }) => id),
      ["preflight"],
    );
    assert.equal(fs.statSync(pendencia).ino, inode);
    assert.equal(fs.readFileSync(pendencia, "utf8"), '{"sintetico":true}\n');
    assert.equal(fs.existsSync(path.join(raiz, "var/log/frequenciapp")), false);
  });

  it("recusa cron de atualização armado antes de Compose e preserva a agenda", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const cron = path.join(raiz, "etc/cron.d/frequenciapp");
    const antigo =
      '30 4 * * * frequenciapp "/opt/frequenciapp/scripts/servidor/atualizar.sh" --agendado\n';
    fs.mkdirSync(path.dirname(cron), { recursive: true });
    fs.writeFileSync(cron, antigo, { mode: 0o644 });
    const chamadas = [];
    const resultado = executar(
      argumentos(raiz, senhaAdmin),
      criarDeps({ raiz, cenario: cenarioPadrao(), chamadas }),
    );
    assert.equal(resultado.codigo, 7);
    assert.match(JSON.stringify(resultado.json.erros), /gatilho legado de atualização.*armado/);
    assert.ok(
      !chamadas.some(({ argumentos: args }) =>
        args.some((arg) => String(arg).endsWith("compose.sh")),
      ),
    );
    assert.equal(fs.readFileSync(cron, "utf8"), antigo);
  });

  it("retoma apenas o firewall sem exigir runtime ou serviço de cron", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const args = argumentos(raiz, senhaAdmin, ["--nao-iniciar"]);
    assert.equal(
      executar(args, criarDeps({ raiz, cenario: cenarioPadrao(), chamadas: [] })).codigo,
      0,
    );
    const chamadas = [];
    const cenario = { ...cenarioPadrao(), semNodeCron: true, cronSemPid: true };
    const resultado = executar(
      [...args, "--desde-etapa", "firewall"],
      criarDeps({ raiz, cenario, chamadas }),
    );
    assert.equal(resultado.codigo, 0, JSON.stringify(resultado.json.erros));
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

  it("aplica o perfil completo com Dropbox e controlador", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const dropbox = prepararDropbox(raiz);
    const cenario = cenarioPadrao();
    cenario.verificadoRemoto = true;
    const resultado = executar(
      argumentos(
        raiz,
        senhaAdmin,
        [
          "--operador-controlador",
          "operador",
          "--config-dropbox",
          dropbox.adocao,
          "--arquivo-token-dropbox",
          dropbox.token,
          "--config-rclone",
          dropbox.rclone,
          "--destino",
          dropbox.destino,
        ],
        "completo",
      ),
      criarDeps({ raiz, cenario, chamadas: [] }),
    );
    assert.equal(resultado.codigo, 0, resultado.stderr || JSON.stringify(resultado.json?.erros));
    const estado = JSON.parse(fs.readFileSync(estadoDaRaiz(raiz), "utf8"));
    assert.equal(estado.perfil, "completo");
    assert.equal(estado.controlador.adotado, true);
    const ids = estado.etapas.map((etapa) => etapa.id);
    assert.equal(ids.length, 18);
    assert.equal(ids.indexOf("dropbox"), ids.indexOf("backup-inicial") - 1);
    assert.equal(ids.at(-1), "controlador");
    assert.equal(estado.etapas.find((etapa) => etapa.id === "agendador").estado, "pulada");
    assert.equal(estado.etapas.find((etapa) => etapa.id === "dropbox").detalhes.adotado, true);
    const ops = fs.readFileSync(path.join(raiz, "etc/frequenciapp/ops.env"), "utf8");
    assert.match(ops, /^BACKUP_DROPBOX_CONFIG=/m);
    assert.equal(fs.statSync(path.join(raiz, "etc/frequenciapp/ops.env")).mode & 0o777, 0o600);
    assert.equal(cenario.controlador, true);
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
    assert.equal(
      chamadas.filter(
        (item) =>
          item.comando === "bash" &&
          String(item.argumentos[0]).endsWith("backup-banco.sh") &&
          !item.argumentos.includes("--verificar"),
      ).length,
      0,
    );
    assert.equal(cenario.backups, 1);
    assert.equal(cenario.verificacoesBackup, 2);
    assert.ok(
      chamadas.some((item) => item.comando === "bash" && item.argumentos.includes("--verificar")),
    );
    assert.equal(
      chamadas.filter(
        (item) =>
          item.comando === "node" && String(item.argumentos[0]).endsWith("backup-compat.mjs"),
      ).length,
      1,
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
    assert.equal(pulado.codigo, 0, pulado.stderr);
    assert.equal(pulado.json.ok, true);
    assert.equal(pulado.json.etapas.find((item) => item.id === "saude").estado, "pulada");
    assert.equal(cenarioPulado.backups, 1);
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

  it("instala o cron de transição sem consultar Go nem o systemd", () => {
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
    assert.equal(agendadorEtapa.detalhes.estagio, "transicao");
    const cron = fs.readFileSync(path.join(raiz, "etc/cron.d/frequenciapp"), "utf8");
    assert.match(cron, /agenda\.sh/);
    assert.match(cron, /backup-banco\.sh/);
    assert.doesNotMatch(cron, /atualizar\.sh|systemctl/);
    assert.equal(
      chamadas.some(({ comando }) => comando === "go"),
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
    const anterior = "PROXY_TIPO=nginx\nPROXY_MODO=sistema\nPROXY_HOST_PORTA=31847\n";
    fs.writeFileSync(ops, anterior, { mode: 0o600 });
    fs.writeFileSync(path.join(configuracao, "identidade.json"), '{"fase":"adotada"}\n', {
      mode: 0o600,
    });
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

  it("com --nao-iniciar valida a configuração e não sobe a pilha", () => {
    const { raiz, senhaAdmin } = prepararRaiz();
    const cenario = cenarioPadrao();
    const chamadas = [];
    const resultado = executar(
      argumentos(raiz, senhaAdmin, ["--nao-iniciar"]),
      criarDeps({ raiz, cenario, chamadas }),
    );
    assert.equal(resultado.codigo, 0, resultado.stderr);
    assert.equal(resultado.json.ok, true);
    for (const id of ["banco", "migracoes", "contas", "saude", "backup-inicial"]) {
      assert.equal(resultado.json.etapas.find((item) => item.id === id).estado, "pulada", id);
    }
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
      chamadas.filter(
        (item) => item.comando === "bash" && String(item.argumentos[0]).endsWith("backup-banco.sh"),
      ).length,
      0,
    );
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
    assert.equal(cenario.backups, 2);
    assert.ok(
      chamadas.some(
        (item) => item.comando === "bash" && String(item.argumentos[0]).endsWith("backup-banco.sh"),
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
