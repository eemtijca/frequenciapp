// Testa os comandos de operação do instalador com dublês de execução e raízes temporárias.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { principal } from "../../scripts/instalador/cli.mjs";
import {
  caminhoEstado,
  caminhoEstadoAtualizador,
  gravarEstado,
  lerEstado,
} from "../../scripts/instalador/estado.mjs";

const AGORA = "2026-11-12T12:00:00Z";
const RECIBO = "frequenciapp-20261112T120000Z-abcdef12.confirmado.json";
const DUMP = "frequenciapp-20261112T120000Z-abcdef12.dump.gpg";
const CONTEUDO_DUMP = "dump sintetico da operacao";
const SHA256_DUMP = crypto.createHash("sha256").update(CONTEUDO_DUMP).digest("hex");
const DIRETORIOS = [];

function temporario() {
  const diretorio = fs.mkdtempSync(path.join(os.tmpdir(), "frequenciapp-operacao-"));
  DIRETORIOS.push(diretorio);
  return diretorio;
}

function prepararRaiz() {
  const raiz = temporario();
  for (const relativo of [
    "etc/frequenciapp",
    "etc/cron.d",
    "etc/logrotate.d",
    "etc/systemd/system",
    "opt/frequenciapp/scripts/servidor",
    "opt/frequenciapp-controlador",
    "var/backups/frequenciapp/banco",
    "var/lib/frequenciapp",
    "var/log/frequenciapp",
  ]) {
    fs.mkdirSync(path.join(raiz, relativo), { recursive: true });
  }
  escrever(path.join(raiz, "etc/frequenciapp/app.env"), "", 0o600);
  escrever(path.join(raiz, "etc/frequenciapp/ops.env"), "", 0o600);
  // A guarda de contratos lê a fonte instalada; o dublê de execução não a abre.
  escrever(
    path.join(raiz, "opt/frequenciapp/scripts/servidor/backup-banco.sh"),
    "#!/usr/bin/env bash\n# BACKUP_PRODUZIDO_JSON --recibo-sha256\n",
    0o755,
  );
  return raiz;
}

function escrever(caminho, conteudo, modo = 0o644) {
  fs.mkdirSync(path.dirname(caminho), { recursive: true });
  fs.writeFileSync(caminho, conteudo, { mode: modo });
  fs.chmodSync(caminho, modo);
}

function prepararRecibo(raiz, extra = {}) {
  const backupDir = path.join(raiz, "var", "backups", "frequenciapp", "banco");
  escrever(path.join(backupDir, DUMP), CONTEUDO_DUMP);
  escrever(path.join(backupDir, RECIBO), "{}\n", 0o600);
  escrever(
    path.join(raiz, "var", "lib", "frequenciapp", "ultimo-backup.json"),
    `${JSON.stringify({
      em: AGORA,
      modo: "compose",
      criptografia: "gpg",
      arquivo: DUMP,
      sha256: SHA256_DUMP,
      recibo: RECIBO,
      verificadoRemoto: true,
      ...extra,
    })}\n`,
    0o600,
  );
}

function prepararInstalacao(raiz) {
  for (const relativo of [
    "etc/systemd/system/frequenciapp-agenda.timer",
    "etc/systemd/system/frequenciapp-agenda.service",
    "etc/systemd/system/frequenciapp-falha@.service",
    "etc/cron.d/frequenciapp",
    "etc/logrotate.d/frequenciapp",
    "etc/frequenciapp/app.env",
    "opt/frequenciapp/compose.yml",
    "opt/frequenciapp-controlador/perfil.json",
    "var/backups/frequenciapp/banco/dump.gpg",
    "var/lib/frequenciapp/instalacao.json",
  ]) {
    escrever(path.join(raiz, relativo), "conteudo sintetico\n");
  }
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
    instalacao: { existente: true },
    avisos: [],
  };
}

function cenarioPadrao() {
  return {
    backupFalha: false,
    verificacaoFalha: false,
    atualizarFalha: "",
    restaurarFalha: false,
    dockerStatus: 0,
    systemctlStatus: 0,
  };
}

function ok(stdout = "") {
  return { status: 0, stdout, stderr: "", erro: null };
}

function falha(stderr = "") {
  return { status: 1, stdout: "", stderr, erro: null };
}

function responder(cenario, comando, argumentos) {
  const nome = path.basename(String(comando));
  if (nome === "bash") {
    const script = path.basename(String(argumentos[0] ?? ""));
    if (script === "backup-banco.sh") {
      if (cenario.backupFalha) return falha("falha simulada no backup");
      if (argumentos.includes("--verificar") && cenario.verificacaoFalha)
        return falha("falha simulada na conferência");
      if (argumentos.includes("--verificar")) return ok("Backup confirmado.\n");
      return ok(
        `backup concluido\nBACKUP_PRODUZIDO_JSON ${JSON.stringify({
          recibo: RECIBO,
          reciboSha256: crypto.createHash("sha256").update("{}\n").digest("hex"),
          arquivo: DUMP,
          sha256: SHA256_DUMP,
          alvo: cenario.produzidoAlvo ?? "",
          banco: cenario.produzidoBanco ?? "",
        })}\n`,
      );
    }
    if (script === "atualizar.sh") {
      if (cenario.atualizarFalha === "saude") return falha("health check falhou");
      if (cenario.atualizarFalha === "canal") return falha("tag de release ausente");
      return ok("atualizacao simulada\n");
    }
    if (script === "restaurar.sh" || script === "baixar-backup.sh") {
      return cenario.restaurarFalha ? falha("checksum divergente") : ok("restauracao concluida\n");
    }
    return ok();
  }
  if (nome === "node" && argumentos.some((item) => String(item).endsWith("backup-compat.mjs"))) {
    if (cenario.verificacaoFalha) {
      return falha("[backup-compat] Checksum associado divergente.");
    }
    return ok(
      JSON.stringify({
        versao: 1,
        formato: "legado",
        conjunto: RECIBO.replace(/\.confirmado\.json$/, ""),
        recibo: RECIBO,
        reciboSha256: crypto.createHash("sha256").update("{}\n").digest("hex"),
        arquivo: DUMP,
        sha256: cenario.provaDiferente ? "0".repeat(64) : SHA256_DUMP,
        captura: AGORA,
        em: AGORA,
        modo: "compose",
        criptografia: "gpg",
        local: "confirmado",
        remoto: true,
        verificadoRemoto: true,
        escopo: { tipo: "schema", alvo: "alvo", banco: "frequencia", schema: "public" },
      }),
    );
  }
  if (nome === "docker")
    return { status: cenario.dockerStatus, stdout: "", stderr: "", erro: null };
  if (nome === "systemctl") {
    return { status: cenario.systemctlStatus, stdout: "", stderr: "", erro: null };
  }
  if (nome === "busctl") {
    const metodo = argumentos?.[7];
    if (metodo === "ListUnitsByPatterns") return ok('{"type":"a(ssssssouso)","data":[[]]}');
    if (metodo === "ListUnitFilesByPatterns") return ok('{"type":"a(ss)","data":[[]]}');
    return ok();
  }
  return ok();
}

function criarDeps({ raiz, cenario = cenarioPadrao(), uid = 0, ambiente = null }) {
  const chamadas = [];
  return {
    chamadas,
    deps: {
      raiz,
      uid: () => uid,
      agora: () => AGORA,
      usuarioServico: "frequenciapp",
      detectar: deteccaoFalsa,
      detectarBasico: deteccaoFalsa,
      lerEstado,
      ambiente,
      executar: (comando, argumentos = [], opcoes = {}) => {
        chamadas.push({ comando, argumentos, opcoes });
        const resultado = responder(cenario, comando, argumentos);
        if (
          cenario.avancarPonteiro &&
          resultado.status === 0 &&
          path.basename(String(comando)) === "bash" &&
          path.basename(String(argumentos[0] ?? "")) === "backup-banco.sh" &&
          !argumentos.includes("--verificar")
        ) {
          escrever(
            path.join(raiz, "var/lib/frequenciapp/ultimo-backup.json"),
            `${JSON.stringify({
              em: AGORA,
              modo: "compose",
              criptografia: "gpg",
              arquivo: "frequenciapp-20261112T120000Z-abcdef99.dump.gpg",
              sha256: "9".repeat(64),
              recibo: "frequenciapp-20261112T120000Z-abcdef99.confirmado.json",
              verificadoRemoto: true,
            })}\n`,
            0o600,
          );
        }
        return resultado;
      },
    },
  };
}

function executar(argumentos, deps) {
  let stdout = "";
  let stderr = "";
  const codigo = principal(
    argumentos,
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

function chamadaPorScript(chamadas, nome) {
  return chamadas.find(
    (chamada) =>
      path.basename(String(chamada.comando)) === "bash" &&
      path.basename(String(chamada.argumentos[0] ?? "")) === nome,
  );
}

after(() => {
  for (const diretorio of DIRETORIOS) fs.rmSync(diretorio, { recursive: true, force: true });
});

describe("backup", () => {
  it("executa a rotina, lê o recibo e devolve os caminhos operacionais esperados", () => {
    const raiz = prepararRaiz();
    prepararRecibo(raiz);
    const { deps, chamadas } = criarDeps({
      raiz,
      uid: 1000,
      ambiente: { BACKUP_REMOTO: "falso:copias" },
    });
    const resultado = executar(["backup", "--json", "--modo-teste", "--sim"], deps);
    assert.equal(resultado.codigo, 0, resultado.stderr);
    assert.equal(resultado.json.comando, "backup");
    assert.equal(resultado.json.ok, true);
    assert.equal(resultado.json.codigo, null);
    assert.equal(resultado.json.dry_run, false);
    const etapa = resultado.json.etapas[0];
    assert.equal(etapa.id, "backup");
    assert.equal(etapa.estado, "concluida");
    assert.equal(etapa.detalhes.recibo, RECIBO);
    assert.equal(etapa.detalhes.arquivo, DUMP);
    assert.equal(etapa.detalhes.sha256, SHA256_DUMP);
    assert.equal(etapa.detalhes.verificadoRemoto, true);
    assert.doesNotMatch(resultado.stdout, /etc\/frequenciapp|app\.env|ops\.env/);
    const chamada = chamadaPorScript(chamadas, "backup-banco.sh");
    assert.ok(chamada, "backup-banco.sh não foi chamado");
    assert.equal(
      chamada.opcoes.env.APP_ENV_FILE,
      path.join(raiz, "etc", "frequenciapp", "app.env"),
    );
    assert.equal(
      chamada.opcoes.env.OPS_ENV_FILE,
      path.join(raiz, "etc", "frequenciapp", "ops.env"),
    );
    assert.equal(chamada.opcoes.env.APP_DIR, path.join(raiz, "opt", "frequenciapp"));
    assert.equal(chamada.opcoes.env.ESTADO_DIR, path.join(raiz, "var", "lib", "frequenciapp"));
    assert.equal(
      chamada.opcoes.env.BACKUP_BANCO_DIR,
      path.join(raiz, "var", "backups", "frequenciapp", "banco"),
    );
    assert.equal(chamada.opcoes.env.SERVIDOR_CONFIG_DIR, path.join(raiz, "etc", "frequenciapp"));
    const conferencias = chamadas.filter(
      (item) =>
        item.comando === "bash" &&
        path.basename(String(item.argumentos[0] ?? "")) === "backup-banco.sh" &&
        item.argumentos.includes("--verificar"),
    );
    assert.equal(conferencias.length, 1, "a conferência oficial não foi executada");
    for (const chave of ["SERVIDOR_ALVO_CHAVE", "BACKUP_BANCO_VERIFICADO"]) {
      assert.equal(Object.hasOwn(conferencias[0].opcoes.env, chave), false, chave);
    }
  });

  it("recusa fonte anterior ao contrato antes de gerar o backup", () => {
    const raiz = prepararRaiz();
    prepararRecibo(raiz);
    escrever(
      path.join(raiz, "opt/frequenciapp/scripts/servidor/backup-banco.sh"),
      "#!/usr/bin/env bash\ntrue\n",
      0o755,
    );
    const ponteiro = path.join(raiz, "var/lib/frequenciapp/ultimo-backup.json");
    const ponteiroAntes = fs.readFileSync(ponteiro);
    const { deps, chamadas } = criarDeps({
      raiz,
      uid: 1000,
      ambiente: { BACKUP_REMOTO: "falso:copias" },
    });
    const resultado = executar(["backup", "--json", "--modo-teste", "--sim"], deps);
    assert.equal(resultado.codigo, 10);
    assert.equal(resultado.json.codigo, "E_BACKUP");
    assert.match(resultado.stdout + resultado.stderr, /anterior ao contrato/);
    assert.equal(chamadaPorScript(chamadas, "backup-banco.sh"), undefined);
    assert.deepEqual(fs.readFileSync(ponteiro), ponteiroAntes);
  });

  it("recusa fonte ilegível com diagnóstico distinto do predecessor", () => {
    const raiz = prepararRaiz();
    prepararRecibo(raiz);
    const script = path.join(raiz, "opt/frequenciapp/scripts/servidor/backup-banco.sh");
    fs.rmSync(script);
    fs.mkdirSync(script);
    const { deps, chamadas } = criarDeps({
      raiz,
      uid: 1000,
      ambiente: { BACKUP_REMOTO: "falso:copias" },
    });
    const resultado = executar(["backup", "--json", "--modo-teste", "--sim"], deps);
    assert.equal(resultado.codigo, 10);
    assert.equal(resultado.json.codigo, "E_BACKUP");
    assert.match(resultado.stdout + resultado.stderr, /ilegível/);
    assert.doesNotMatch(resultado.stdout + resultado.stderr, /anterior ao contrato/);
    assert.equal(chamadaPorScript(chamadas, "backup-banco.sh"), undefined);
  });

  it("recusa prova de conjunto diferente do produzido", () => {
    const raiz = prepararRaiz();
    prepararRecibo(raiz);
    const { deps, chamadas } = criarDeps({
      raiz,
      cenario: { ...cenarioPadrao(), provaDiferente: true },
      ambiente: { BACKUP_REMOTO: "falso:copias" },
    });
    const resultado = executar(["backup", "--json", "--modo-teste", "--sim"], deps);
    assert.equal(resultado.codigo, 10);
    assert.equal(resultado.json.codigo, "E_BACKUP");
    const conferencias = chamadas.filter(
      (item) =>
        item.comando === "bash" &&
        path.basename(String(item.argumentos[0] ?? "")) === "backup-banco.sh" &&
        item.argumentos.includes("--verificar"),
    );
    assert.equal(conferencias.length, 1);
    assert.ok(conferencias[0].argumentos.includes("--recibo-sha256"));
  });

  it("usa o conjunto devolvido pelo produtor mesmo com o ponteiro já avançado", () => {
    const raiz = prepararRaiz();
    prepararRecibo(raiz);
    const { deps, chamadas } = criarDeps({
      raiz,
      cenario: { ...cenarioPadrao(), avancarPonteiro: true },
      ambiente: { BACKUP_REMOTO: "falso:copias" },
    });
    const resultado = executar(["backup", "--json", "--modo-teste", "--sim"], deps);
    assert.equal(resultado.codigo, 0, resultado.stderr);
    assert.equal(resultado.json.etapas[0].detalhes.recibo, RECIBO);
    const prova = chamadas.find(
      (item) =>
        item.comando === "node" && String(item.argumentos[0] ?? "").endsWith("backup-compat.mjs"),
    );
    assert.ok(prova.argumentos.includes(RECIBO.replace(/\.confirmado\.json$/, "")));
  });

  it("usa a identidade observada pelo produtor no modo URL", () => {
    const raiz = prepararRaiz();
    prepararRecibo(raiz, { alvo: "url-cluster-101", banco: "qa" });
    const { deps, chamadas } = criarDeps({
      raiz,
      cenario: { ...cenarioPadrao(), produzidoAlvo: "url-cluster-101", produzidoBanco: "qa" },
      ambiente: { BACKUP_MODO: "url" },
    });
    const resultado = executar(["backup", "--json", "--modo-teste", "--sim"], deps);
    assert.equal(resultado.codigo, 0, resultado.stderr);
    const prova = chamadas.find(
      (item) =>
        item.comando === "node" && String(item.argumentos[0] ?? "").endsWith("backup-compat.mjs"),
    );
    assert.ok(prova);
    assert.equal(prova.opcoes.env.SERVIDOR_ALVO_CHAVE, "url-cluster-101");
    assert.equal(prova.opcoes.env.BACKUP_BANCO_VERIFICADO, "qa");
  });

  it("não herda escopo nem segredos do processo pai na conferência adicional", () => {
    const raiz = prepararRaiz();
    prepararRecibo(raiz);
    const sentinela = "sentinela-fora-do-contrato";
    const { deps, chamadas } = criarDeps({
      raiz,
      uid: 1000,
      ambiente: {
        SERVIDOR_ALVO_CHAVE: "alvo-forjado",
        BACKUP_BANCO_VERIFICADO: "banco-forjado",
        DATABASE_SCHEMA: "schema-forjado",
        BACKUP_REMOTO: "remoto-forjado",
        SEGREDO_FORA_DO_CONTRATO: sentinela,
      },
    });
    const resultado = executar(["backup", "--json", "--modo-teste", "--sim"], deps);
    assert.equal(resultado.codigo, 0, resultado.stderr);
    const conferencias = chamadas.filter(
      (item) =>
        item.comando === "bash" &&
        path.basename(String(item.argumentos[0] ?? "")) === "backup-banco.sh" &&
        item.argumentos.includes("--verificar"),
    );
    assert.equal(conferencias.length, 1);
    for (const chave of [
      "SERVIDOR_ALVO_CHAVE",
      "BACKUP_BANCO_VERIFICADO",
      "DATABASE_SCHEMA",
      "BACKUP_REMOTO",
      "SEGREDO_FORA_DO_CONTRATO",
    ]) {
      assert.equal(Object.hasOwn(conferencias[0].opcoes.env, chave), false, chave);
    }
    assert.equal(typeof conferencias[0].opcoes.env.PATH, "string");
    assert.equal(typeof conferencias[0].opcoes.env.HOME, "string");
    assert.equal(typeof conferencias[0].opcoes.env.TMPDIR, "string");
  });

  it("recusa formato Go antes de executar produtor ou verificador legado", () => {
    const raiz = prepararRaiz();
    prepararRecibo(raiz);
    fs.writeFileSync(
      path.join(raiz, "var/lib/frequenciapp/formato-backup.json"),
      JSON.stringify({ versao: 1, formato: "go", binario: "/bin/true" }) + "\n",
      { mode: 0o600 },
    );
    const { deps, chamadas } = criarDeps({ raiz });
    const resultado = executar(["backup", "--json", "--modo-teste"], deps);
    assert.equal(resultado.codigo, 10);
    assert.equal(resultado.json.codigo, "E_BACKUP");
    assert.equal(
      chamadas.some(
        (chamada) =>
          chamada.comando === "bash" &&
          String(chamada.argumentos[0] ?? "").endsWith("backup-banco.sh"),
      ),
      false,
    );
  });

  it("devolve E_BACKUP quando a rotina falha", () => {
    const raiz = prepararRaiz();
    const cenario = cenarioPadrao();
    cenario.backupFalha = true;
    const { deps } = criarDeps({ raiz, cenario });
    const resultado = executar(["backup", "--json", "--modo-teste"], deps);
    assert.equal(resultado.codigo, 10);
    assert.equal(resultado.json.comando, "backup");
    assert.equal(resultado.json.codigo, "E_BACKUP");
    assert.equal(resultado.json.ok, false);
    assert.equal(resultado.json.etapas[0].estado, "falhou");
    assert.doesNotMatch(resultado.stdout, /Error|at .*\.mjs/);
  });

  it("devolve E_BACKUP quando a conferência oficial falha", () => {
    const raiz = prepararRaiz();
    prepararRecibo(raiz);
    const cenario = cenarioPadrao();
    cenario.verificacaoFalha = true;
    const { deps } = criarDeps({ raiz, cenario });
    const resultado = executar(["backup", "--json", "--modo-teste", "--sim"], deps);
    assert.equal(resultado.codigo, 10);
    assert.equal(resultado.json.comando, "backup");
    assert.equal(resultado.json.codigo, "E_BACKUP");
    assert.equal(resultado.json.ok, false);
    assert.equal(resultado.json.etapas[0].estado, "falhou");
    assert.doesNotMatch(resultado.stdout, /Error|at .*\.mjs/);
  });

  it("exige --sim em instalação real e root fora do modo de teste", () => {
    const raiz = prepararRaiz();
    const semSim = criarDeps({ raiz, uid: 1000 });
    const resultadoSemSim = executar(["backup", "--json"], semSim.deps);
    assert.equal(resultadoSemSim.codigo, 2);
    assert.equal(resultadoSemSim.json.codigo, "E_USO");

    const semRoot = criarDeps({ raiz, uid: 1000 });
    const resultadoSemRoot = executar(["backup", "--json", "--sim"], semRoot.deps);
    assert.equal(resultadoSemRoot.codigo, 7);
    assert.equal(resultadoSemRoot.json.codigo, "E_VALIDACAO");
  });
});

describe("atualizar", () => {
  const comandoUpgrade = [
    "atualizar",
    "--json",
    "--modo-teste",
    "--sim",
    "--canal",
    "release",
    "--tag",
    "v1.2.3",
  ];

  function instalacaoLegada({
    compilarFalha = false,
    recargaFalha = false,
    alterarObservacao = (campos) => campos,
    alterarComando = (comando) => [comando],
    barramentoIndisponivel = false,
    estadoObjeto = "residente",
    personalizarFragmento = (texto) => texto,
    identidadeIndisponivel = false,
    uidObservado = 1201,
    gidObservado = 1202,
    usuario = "frequenciapp",
    grupo = usuario,
    unidadesCarregadas = [],
    arquivosUnidade = [],
  } = {}) {
    const raiz = prepararRaiz();
    const lockDir = process.env.INSTALADOR_LOCK_DIR
      ? path.resolve(process.env.INSTALADOR_LOCK_DIR)
      : path.join(raiz, "var", "lock", "frequenciapp");
    const unidade = path.join(raiz, "etc/systemd/system/frequenciapp-falha@.service");
    const app = path.join(raiz, "opt/frequenciapp");
    const config = path.join(raiz, "etc/frequenciapp");
    const estado = path.join(raiz, "var/lib/frequenciapp");
    const log = path.join(raiz, "var/log/frequenciapp");
    const script = path.join(app, "scripts/servidor/notificar-falha.sh");
    const legado = personalizarFragmento(`[Unit]
Description=Notifica a falha da unidade %i do FrequenciApp

[Service]
Type=oneshot
User=${usuario}
Group=${grupo}
WorkingDirectory=${app}
Environment=APP_DIR=${app}
Environment=APP_ENV_FILE=${config}/app.env
Environment=OPS_ENV_FILE=${config}/ops.env
EnvironmentFile=-${config}/ops.env
Environment=ESTADO_DIR=${estado}
Environment=LOG_DIR=${log}
Environment=SERVIDOR_LOCK_DIR=${lockDir}
ExecStart=/bin/bash ${script} %i
TimeoutStartSec=2min
UMask=0077
ProtectSystem=strict
ProtectHome=read-only
PrivateTmp=true
NoNewPrivileges=true
ReadWritePaths=${estado} ${log}
`);
    const timer = path.join(raiz, "etc/systemd/system/frequenciapp-atualizar.timer");
    const binario = path.join(raiz, "usr/local/libexec/frequenciapp/notificar-falha");
    const bytes = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 1]);
    escrever(unidade, legado);
    escrever(script, "# Notificador legado sintético.\n");
    escrever(timer, "# Timer instalado; não deve ser reconfigurado.\n");
    let carregado = legado;
    let recarregado = false;
    let travado = false;
    let descarregada = false;
    const { deps, chamadas } = criarDeps({ raiz });
    deps.adquirirTrava = () => {
      assert.equal(travado, false);
      travado = true;
      return {
        liberar() {
          assert.equal(travado, true);
          travado = false;
        },
      };
    };
    const executarBase = deps.executar;
    deps.executar = (comando, argumentos, opcoes) => {
      const resultado = executarBase(comando, argumentos, opcoes);
      const nomeComando = path.basename(String(comando));
      if (["go", "systemctl", "busctl", "getent"].includes(nomeComando)) {
        assert.equal(travado, true, comando);
      }
      if (comando === "busctl") {
        if (barramentoIndisponivel) return falha("barramento indisponível");
        assert.deepEqual(argumentos.slice(0, 3), ["--system", "--auto-start=no", "--json=short"]);
        const metodo = argumentos[3];
        const acao = argumentos[7];
        const prefixo = "/org/freedesktop/systemd1/unit/";
        if (metodo === "call") {
          if (acao === "ListUnitsByPatterns")
            return ok(JSON.stringify({ type: "a(ssssssouso)", data: [unidadesCarregadas] }));
          if (acao === "ListUnitFilesByPatterns")
            return ok(JSON.stringify({ type: "a(ss)", data: [arquivosUnidade] }));
          assert.ok(["GetUnit", "LoadUnit"].includes(acao));
          if (descarregada) {
            if (acao === "GetUnit" || estadoObjeto === "ausente") {
              return falha("org.freedesktop.systemd1.NoSuchUnit");
            }
            descarregada = estadoObjeto === "descartado após carregar";
          }
          const instancia = argumentos[9].slice("frequenciapp-falha@".length, -".service".length);
          return ok(
            JSON.stringify({ type: "o", data: [prefixo + instancia.replaceAll("-", "_")] }),
          );
        }
        assert.equal(metodo, "get-property");
        assert.equal(argumentos.at(-1), "ExecStartEx");
        if (descarregada) return falha("org.freedesktop.DBus.Error.UnknownObject");
        const instancia = argumentos[5].slice(prefixo.length).replaceAll("_", "-");
        const argv = recarregado ? [binario, instancia] : ["/bin/bash", script, instancia];
        const data = alterarComando([argv[0], argv, [], 0, 0, 0, 0, 0, 0, 0], {
          recarregado,
          instancia,
        });
        return ok(JSON.stringify({ type: "a(sasasttttuii)", data }));
      }
      if (comando === "getent") {
        if (identidadeIndisponivel) return falha("identidade ausente");
        const [base, nome] = argumentos;
        if (base === "passwd")
          return ok(`${nome}:x:${uidObservado}:${gidObservado}::/:/bin/false\n`);
        assert.equal(base, "group");
        return ok(`${nome}:x:${gidObservado}:\n`);
      }
      if (comando === "go") {
        if (argumentos[0] === "version") return ok("go version go1.26.11 linux/amd64\n");
        if (compilarFalha) return falha("compilação simulada falhou");
        assert.ok(argumentos[1].endsWith("infra/servidor/manutencao"));
        assert.ok(!argumentos[1].startsWith(path.join(raiz, "opt")));
        escrever(argumentos[argumentos.indexOf("-o") + 1], bytes, 0o755);
      }
      if (nomeComando === "systemctl" && argumentos[0] === "daemon-reload") {
        assert.deepEqual(fs.readFileSync(binario), bytes);
        assert.equal(fs.statSync(binario).mode & 0o777, 0o755);
        if (recargaFalha) return falha("recarga simulada falhou");
        carregado = fs.readFileSync(unidade, "utf8");
        recarregado = true;
      }
      if (nomeComando === "systemctl" && argumentos[0] === "show") {
        if (argumentos.includes("--property=UnitPath")) return ok(`${path.dirname(unidade)}\n`);
        const nome = argumentos.at(-1);
        const instancia = nome.slice("frequenciapp-falha@".length, -".service".length);
        descarregada = estadoObjeto !== "residente" && instancia === "frequenciapp-atualizar";
        const campos = alterarObservacao(
          {
            User: /^User=(.*)$/m.exec(carregado)[1],
            Group: /^Group=(.*)$/m.exec(carregado)[1],
            DynamicUser: "no",
            Id: nome,
            LoadState: "loaded",
            FragmentPath: unidade,
            DropInPaths: "",
            NeedDaemonReload: fs.readFileSync(unidade, "utf8") === carregado ? "no" : "yes",
          },
          { recarregado, instancia },
        );
        const filtro = argumentos.find((arg) => arg.startsWith("--property="));
        const propriedades = filtro.split("=")[1].split(",");
        return ok(
          Object.entries(campos)
            .filter(([chave]) => propriedades.includes(chave))
            .map(([chave, valor]) => `${chave}=${valor}\n`)
            .join(""),
        );
      }
      return resultado;
    };
    return {
      deps,
      chamadas,
      unidade,
      legado,
      script,
      timer,
      binario,
      travado: () => travado,
      carregado: () => carregado,
      restaurarRecarga: () => {
        recargaFalha = false;
      },
    };
  }

  it("delega a atualização sem consultar unidades legadas do systemd", () => {
    const cenario = instalacaoLegada();
    const antes = fs.readFileSync(cenario.unidade);
    const resultado = executar(comandoUpgrade, cenario.deps);
    assert.equal(resultado.codigo, 0, resultado.stdout);
    assert.ok(chamadaPorScript(cenario.chamadas, "atualizar.sh"));
    assert.ok(
      !cenario.chamadas.some(({ comando }) =>
        ["go", "systemctl", "busctl", "getent"].includes(String(comando)),
      ),
    );
    assert.deepEqual(fs.readFileSync(cenario.unidade), antes);
    assert.equal(fs.existsSync(cenario.binario), false);
    assert.equal(cenario.travado(), false);
  });

  it("ignora fragmento alternativo e barramento indisponível na delegação", () => {
    const cenario = instalacaoLegada({ barramentoIndisponivel: true });
    fs.unlinkSync(cenario.unidade);
    escrever(
      path.join(cenario.deps.raiz, "usr/lib/systemd/system/frequenciapp-falha@.service"),
      "# Fragmento alternativo sintético.\n",
    );
    const resultado = executar(comandoUpgrade, cenario.deps);
    assert.equal(resultado.codigo, 0, resultado.stdout);
    assert.ok(chamadaPorScript(cenario.chamadas, "atualizar.sh"));
    assert.ok(
      !cenario.chamadas.some(({ comando }) =>
        ["go", "systemctl", "busctl", "getent"].includes(String(comando)),
      ),
    );
    assert.equal(cenario.travado(), false);
  });

  describe("notificador na troca de canal", () => {
    const comandoCanal = ["canal", "definir", "release", "--tag", "v1.2.3", "--json"];
    const base = "a".repeat(40);
    const alvo = "b".repeat(40);

    function prepararTroca(opcoes) {
      const cenario = instalacaoLegada(opcoes);
      const { deps } = cenario;
      const { raiz } = deps;
      const imagem = "ghcr.io/eemtijca/frequenciapp";
      gravarEstado(
        {
          schema: "frequenciapp.instalacao/1",
          instaladoEm: AGORA,
          atualizadoEm: AGORA,
          perfil: "simples",
          canal: "main",
          tag: "",
          commit: base,
          imagem,
          digest: `sha256:${"a".repeat(64)}`,
          etapas: [],
        },
        { caminho: caminhoEstado(raiz) },
      );
      escrever(path.join(raiz, "etc/frequenciapp/app.env"), "TZ_APP=America/Fortaleza\n", 0o600);
      const ops = path.join(raiz, "etc/frequenciapp/ops.env");
      escrever(ops, "ATUALIZAR_MODO=main\n", 0o600);
      deps.consultarDigest = () => `sha256:${"b".repeat(64)}`;
      deps.lerBlob = () => Buffer.from("// Migrador sintético.\n");
      const executarLegado = deps.executar;
      deps.executar = (comando, argumentos, opcoes) => {
        const resultado = executarLegado(comando, argumentos, opcoes);
        if (comando === "git") {
          const [acao, ...parametros] = argumentos.slice(2);
          if (acao === "rev-parse" && parametros[1] === "refs/tags/v1.2.3^{commit}")
            return ok(alvo);
          if (acao === "rev-parse" && parametros[1] === `${base}^{commit}`) return ok(base);
          if (acao === "merge-base") return parametros[1] === base ? ok() : falha();
          if (acao === "ls-tree")
            return ok("prisma/migrations/20260101000000_inicial/migration.sql\n");
          assert.fail(`Consulta Git inesperada: ${acao}`);
        }
        if (comando === "bash" && argumentos[0].endsWith("/backup-banco.sh")) {
          assert.ok(cenario.travado());
          prepararRecibo(raiz);
          escrever(path.join(raiz, "var/lib/frequenciapp/recibos", RECIBO), "{}\n");
        }
        if (comando === "bash" && argumentos[0].endsWith("/atualizar.sh")) {
          assert.ok(cenario.travado());
          escrever(
            caminhoEstadoAtualizador(raiz),
            JSON.stringify({ modo: "release", commit: alvo }),
          );
        }
        return resultado;
      };
      return { ...cenario, ops };
    }

    it("troca de canal não consulta nem migra unidades legadas do systemd", () => {
      const cenario = prepararTroca({ usuario: "conta-antiga", grupo: "grupo-antigo" });
      const antes = fs.readFileSync(cenario.unidade);
      const resultado = executar([...comandoCanal, "--aplicar", "--sim"], cenario.deps);
      assert.equal(resultado.codigo, 0, resultado.stdout);
      assert.ok(chamadaPorScript(cenario.chamadas, "backup-banco.sh"));
      assert.ok(chamadaPorScript(cenario.chamadas, "atualizar.sh"));
      assert.ok(
        !cenario.chamadas.some(({ comando }) =>
          ["go", "systemctl", "busctl", "getent"].includes(String(comando)),
        ),
      );
      assert.deepEqual(fs.readFileSync(cenario.unidade), antes);
      assert.equal(fs.existsSync(cenario.binario), false);
      assert.equal(lerEstado({ raiz: cenario.deps.raiz }).estado.commit, alvo);
      assert.equal(cenario.travado(), false);
    });
  });

  it("atualizar preserva a unidade legada instalada sem compilar notificador", () => {
    const cenario = instalacaoLegada({ usuario: "conta-antiga", grupo: "grupo-antigo" });
    const antes = fs.readFileSync(cenario.unidade);
    const resultado = executar(comandoUpgrade, cenario.deps);
    assert.equal(resultado.codigo, 0, resultado.stdout);
    assert.ok(chamadaPorScript(cenario.chamadas, "atualizar.sh"));
    assert.deepEqual(fs.readFileSync(cenario.unidade), antes);
    assert.equal(fs.existsSync(cenario.binario), false);
    assert.ok(
      !cenario.chamadas.some(({ comando }) =>
        ["go", "systemctl", "busctl", "getent"].includes(String(comando)),
      ),
    );
    assert.equal(cenario.travado(), false);
  });

  it("delega o canal release com a tag e as variáveis de atualização", () => {
    const raiz = prepararRaiz();
    const { deps, chamadas } = criarDeps({ raiz });
    const resultado = executar(
      [
        "atualizar",
        "--json",
        "--modo-teste",
        "--sim",
        "--canal",
        "release",
        "--tag",
        "v1.2.3",
        "--permitir-migracoes",
      ],
      deps,
    );
    assert.equal(resultado.codigo, 0, resultado.stderr);
    assert.equal(resultado.json.comando, "atualizar");
    assert.equal(resultado.json.dry_run, false);
    assert.equal(resultado.json.etapas[0].id, "atualizar");
    assert.equal(resultado.json.etapas[0].detalhes.modo, "release");
    assert.equal(resultado.json.etapas[0].detalhes.ref, "v1.2.3");
    assert.equal(resultado.json.etapas[0].detalhes.permitirMigracoes, true);
    const chamada = chamadaPorScript(chamadas, "atualizar.sh");
    assert.ok(chamada, "atualizar.sh não foi chamado");
    assert.deepEqual(chamada.argumentos.slice(1), [
      "--modo",
      "release",
      "--tag",
      "v1.2.3",
      "--permitir-migracoes",
    ]);
    assert.equal(chamada.opcoes.env.ATUALIZAR_MODO, "release");
    assert.equal(chamada.opcoes.env.ATUALIZAR_REF, "v1.2.3");
    assert.equal(chamada.opcoes.env.ATUALIZAR_BACKUP_ANTES, "true");
    assert.equal(chamada.opcoes.env.ATUALIZAR_PERMITIR_MIGRACOES, "true");
  });

  it("delega o canal main com a referência e avisa sobre a instabilidade", () => {
    const raiz = prepararRaiz();
    const { deps, chamadas } = criarDeps({ raiz });
    const resultado = executar(
      [
        "atualizar",
        "--json",
        "--modo-teste",
        "--sim",
        "--canal",
        "main",
        "--permitir-instavel",
        "--ref",
        "0123456789abcdef0123456789abcdef01234567",
      ],
      deps,
    );
    assert.equal(resultado.codigo, 0, resultado.stderr);
    assert.equal(resultado.json.etapas[0].detalhes.modo, "main");
    assert.equal(resultado.json.etapas[0].detalhes.ref, "0123456789abcdef0123456789abcdef01234567");
    assert.ok(resultado.json.avisos.some((item) => item.codigo === "A_CANAL_MAIN"));
    const chamada = chamadaPorScript(chamadas, "atualizar.sh");
    assert.equal(chamada.opcoes.env.ATUALIZAR_MODO, "main");
    assert.equal(chamada.opcoes.env.ATUALIZAR_REF, "0123456789abcdef0123456789abcdef01234567");
    assert.deepEqual(chamada.argumentos.slice(1), [
      "--modo",
      "main",
      "--ref",
      "0123456789abcdef0123456789abcdef01234567",
    ]);
  });

  it("recusa release sem tag e main sem confirmação de instabilidade", () => {
    const raiz = prepararRaiz();
    const { deps } = criarDeps({ raiz });
    const semTag = executar(
      ["atualizar", "--json", "--modo-teste", "--sim", "--canal", "release"],
      deps,
    );
    assert.equal(semTag.codigo, 2);
    assert.equal(semTag.json.codigo, "E_USO");
    const mainSemFlag = executar(
      ["atualizar", "--json", "--modo-teste", "--sim", "--canal", "main"],
      deps,
    );
    assert.equal(mainSemFlag.codigo, 78);
    assert.equal(mainSemFlag.json.codigo, "E_CANAL");
  });

  it("exige --sim em instalação real antes de qualquer outro requisito", () => {
    const raiz = prepararRaiz();
    const { deps } = criarDeps({ raiz, uid: 1000 });
    const resultado = executar(["atualizar", "--json"], deps);
    assert.equal(resultado.codigo, 2);
    assert.equal(resultado.json.codigo, "E_USO");
    assert.notEqual(resultado.json.codigo, "E_VALIDACAO");
  });

  it("executa a simulação com --simular e devolve dry_run verdadeiro", () => {
    const raiz = prepararRaiz();
    const { deps, chamadas } = criarDeps({ raiz });
    const resultado = executar(
      ["atualizar", "--json", "--modo-teste", "--canal", "release", "--tag", "v1.2.3", "--simular"],
      deps,
    );
    assert.equal(resultado.codigo, 0, resultado.stderr);
    assert.equal(resultado.json.dry_run, true);
    assert.equal(resultado.json.etapas[0].detalhes.simulado, true);
    const chamada = chamadaPorScript(chamadas, "atualizar.sh");
    assert.deepEqual(chamada.argumentos.slice(1), [
      "--modo",
      "release",
      "--tag",
      "v1.2.3",
      "--simular",
    ]);
  });

  it("classifica a falha de saúde e a falha de canal sem expor a saída bruta", () => {
    const raizSaude = prepararRaiz();
    const cenarioSaude = cenarioPadrao();
    cenarioSaude.atualizarFalha = "saude";
    const saude = executar(
      ["atualizar", "--json", "--modo-teste", "--sim", "--canal", "release", "--tag", "v1.2.3"],
      criarDeps({ raiz: raizSaude, cenario: cenarioSaude }).deps,
    );
    assert.equal(saude.codigo, 9);
    assert.equal(saude.json.codigo, "E_SAUDE");
    assert.doesNotMatch(saude.stdout, /health check falhou/);

    const raizCanal = prepararRaiz();
    const cenarioCanal = cenarioPadrao();
    cenarioCanal.atualizarFalha = "canal";
    const canal = executar(
      ["atualizar", "--json", "--modo-teste", "--sim", "--canal", "release", "--tag", "v1.2.3"],
      criarDeps({ raiz: raizCanal, cenario: cenarioCanal }).deps,
    );
    assert.equal(canal.codigo, 78);
    assert.equal(canal.json.codigo, "E_CANAL");
    assert.doesNotMatch(canal.stdout, /tag de release ausente/);
  });
});

describe("restaurar", () => {
  it("restaura um arquivo local com confirmação e sem revelar o caminho completo", () => {
    const raiz = prepararRaiz();
    const arquivo = path.join(raiz, "backups", "dump.gpg");
    escrever(arquivo, CONTEUDO_DUMP);
    const { deps, chamadas } = criarDeps({ raiz });
    const resultado = executar(
      ["restaurar", "--json", "--modo-teste", "--sim", "--arquivo", arquivo],
      deps,
    );
    assert.equal(resultado.codigo, 0, resultado.stderr);
    assert.equal(resultado.json.comando, "restaurar");
    assert.equal(resultado.json.etapas[0].id, "restaurar");
    assert.equal(resultado.json.etapas[0].detalhes.origem, "arquivo");
    assert.equal(resultado.json.etapas[0].detalhes.arquivo, "dump.gpg");
    assert.equal(resultado.stdout.includes(arquivo), false);
    const chamada = chamadaPorScript(chamadas, "restaurar.sh");
    assert.ok(chamada, "restaurar.sh não foi chamado");
    assert.deepEqual(chamada.argumentos.slice(1), ["--arquivo", arquivo, "--confirmar"]);
  });

  it("baixa do remoto e encaminha a confirmação para a restauração", () => {
    const raiz = prepararRaiz();
    const { deps, chamadas } = criarDeps({ raiz });
    const resultado = executar(
      ["restaurar", "--json", "--modo-teste", "--sim", "--do-remoto"],
      deps,
    );
    assert.equal(resultado.codigo, 0, resultado.stderr);
    assert.equal(resultado.json.etapas[0].detalhes.origem, "remoto");
    const chamada = chamadaPorScript(chamadas, "baixar-backup.sh");
    assert.ok(chamada, "baixar-backup.sh não foi chamado");
    assert.deepEqual(chamada.argumentos.slice(1), ["--restaurar", "--", "--confirmar"]);
    assert.ok(chamada.opcoes.env.PATH);
    assert.equal(
      chamada.opcoes.env.APP_ENV_FILE,
      path.join(raiz, "etc", "frequenciapp", "app.env"),
    );
  });

  it("recusa origem ausente, origem dupla e falta de --sim", () => {
    const raiz = prepararRaiz();
    const arquivo = path.join(raiz, "dump.gpg");
    escrever(arquivo, CONTEUDO_DUMP);
    const semOrigem = executar(
      ["restaurar", "--json", "--modo-teste", "--sim"],
      criarDeps({ raiz }).deps,
    );
    assert.equal(semOrigem.codigo, 2);
    assert.equal(semOrigem.json.codigo, "E_USO");

    const origemDupla = executar(
      ["restaurar", "--json", "--modo-teste", "--sim", "--arquivo", arquivo, "--do-remoto"],
      criarDeps({ raiz }).deps,
    );
    assert.equal(origemDupla.codigo, 2);
    assert.equal(origemDupla.json.codigo, "E_USO");

    const semSim = executar(
      ["restaurar", "--json", "--arquivo", arquivo],
      criarDeps({ raiz }).deps,
    );
    assert.equal(semSim.codigo, 2);
    assert.equal(semSim.json.codigo, "E_USO");
  });

  it("devolve E_RESTAURACAO quando o script falha", () => {
    const raiz = prepararRaiz();
    const cenario = cenarioPadrao();
    cenario.restaurarFalha = true;
    const resultado = executar(
      ["restaurar", "--json", "--modo-teste", "--sim", "--do-remoto"],
      criarDeps({ raiz, cenario }).deps,
    );
    assert.equal(resultado.codigo, 10);
    assert.equal(resultado.json.codigo, "E_RESTAURACAO");
    assert.equal(resultado.json.etapas[0].estado, "falhou");
    assert.doesNotMatch(resultado.stdout, /checksum divergente/);
  });
});

describe("desinstalar", () => {
  it("remove serviços e preserva os dados por padrão", () => {
    const raiz = prepararRaiz();
    prepararInstalacao(raiz);
    const { deps, chamadas } = criarDeps({ raiz });
    const resultado = executar(["desinstalar", "--json", "--modo-teste"], deps);
    assert.equal(resultado.codigo, 0, resultado.stderr);
    assert.equal(resultado.json.comando, "desinstalar");
    assert.equal(resultado.json.etapas[0].id, "desinstalar");
    assert.equal(resultado.json.etapas[0].detalhes.removerDados, false);
    assert.ok(resultado.json.avisos.some((item) => item.codigo === "A_DADOS_PRESERVADOS"));
    for (const relativo of [
      "etc/systemd/system/frequenciapp-agenda.timer",
      "etc/systemd/system/frequenciapp-agenda.service",
      "etc/systemd/system/frequenciapp-falha@.service",
      "etc/cron.d/frequenciapp",
      "etc/logrotate.d/frequenciapp",
    ]) {
      assert.equal(fs.existsSync(path.join(raiz, relativo)), false, relativo);
    }
    for (const relativo of [
      "etc/frequenciapp/app.env",
      "opt/frequenciapp/compose.yml",
      "opt/frequenciapp-controlador/perfil.json",
      "var/backups/frequenciapp/banco/dump.gpg",
      "var/lib/frequenciapp/instalacao.json",
    ]) {
      assert.equal(fs.existsSync(path.join(raiz, relativo)), true, relativo);
    }
    const paradas = chamadas.filter(
      (chamada) =>
        path.basename(String(chamada.comando)) === "systemctl" &&
        ["stop", "disable"].includes(chamada.argumentos[0]),
    );
    assert.equal(paradas.length, 6);
    const recarga = chamadas.find(
      (chamada) =>
        path.basename(String(chamada.comando)) === "systemctl" &&
        chamada.argumentos[0] === "daemon-reload",
    );
    assert.ok(recarga, "daemon-reload não foi chamado");
    const docker = chamadas.find((chamada) => path.basename(String(chamada.comando)) === "docker");
    assert.ok(docker, "docker compose down não foi chamado");
    assert.deepEqual(docker.argumentos, [
      "compose",
      "-p",
      process.env.COMPOSE_PROJECT_NAME || "frequenciapp-teste",
      "down",
      "--remove-orphans",
    ]);
  });

  it("remove volumes e diretórios com --remover-dados e --sim", () => {
    const raiz = prepararRaiz();
    prepararInstalacao(raiz);
    const { deps, chamadas } = criarDeps({ raiz });
    const resultado = executar(
      ["desinstalar", "--json", "--modo-teste", "--sim", "--remover-dados"],
      deps,
    );
    assert.equal(resultado.codigo, 0, resultado.stderr);
    assert.equal(resultado.json.etapas[0].detalhes.removerDados, true);
    assert.ok(resultado.json.avisos.some((item) => item.codigo === "A_DADOS_REMOVIDOS"));
    for (const relativo of [
      "etc/frequenciapp",
      "opt/frequenciapp",
      "opt/frequenciapp-controlador",
      "var/backups/frequenciapp",
      "var/lib/frequenciapp",
    ]) {
      assert.equal(fs.existsSync(path.join(raiz, relativo)), false, relativo);
    }
    assert.equal(fs.existsSync(raiz), true);
    const docker = chamadas.find((chamada) => path.basename(String(chamada.comando)) === "docker");
    assert.deepEqual(docker.argumentos, [
      "compose",
      "-p",
      process.env.COMPOSE_PROJECT_NAME || "frequenciapp-teste",
      "down",
      "--remove-orphans",
      "-v",
    ]);
  });

  it("exige --sim com --remover-dados mesmo no modo de teste", () => {
    const raiz = prepararRaiz();
    prepararInstalacao(raiz);
    const { deps } = criarDeps({ raiz });
    const resultado = executar(["desinstalar", "--json", "--modo-teste", "--remover-dados"], deps);
    assert.equal(resultado.codigo, 2);
    assert.equal(resultado.json.codigo, "E_USO");
    assert.equal(fs.existsSync(path.join(raiz, "etc", "frequenciapp")), true);
  });

  it("é idempotente na segunda execução", () => {
    const raiz = prepararRaiz();
    prepararInstalacao(raiz);
    const primeira = executar(["desinstalar", "--json", "--modo-teste"], criarDeps({ raiz }).deps);
    assert.equal(primeira.codigo, 0, primeira.stderr);
    const segunda = executar(["desinstalar", "--json", "--modo-teste"], criarDeps({ raiz }).deps);
    assert.equal(segunda.codigo, 0, segunda.stderr);
    assert.equal(segunda.json.ok, true);
    assert.equal(segunda.json.etapas[0].estado, "concluida");
  });

  it("recusa caminho inválido antes de remover qualquer recurso", () => {
    const raiz = prepararRaiz();
    prepararInstalacao(raiz);
    const unidade = path.join(raiz, "etc", "systemd", "system", "frequenciapp-agenda.timer");
    const { deps } = criarDeps({ raiz });
    const resultado = executar(
      [
        "desinstalar",
        "--json",
        "--modo-teste",
        "--sim",
        "--remover-dados",
        "--diretorio-fonte",
        "/",
      ],
      deps,
    );
    assert.equal(resultado.codigo, 7);
    assert.equal(resultado.json.codigo, "E_VALIDACAO");
    assert.equal(fs.existsSync(raiz), true);
    assert.equal(fs.existsSync(unidade), true);
    assert.equal(fs.existsSync(path.join(raiz, "etc", "frequenciapp")), true);
  });

  it("não expõe segredo de ambiente no JSON nem no log", () => {
    const raiz = prepararRaiz();
    prepararRecibo(raiz);
    const segredo = "sentinela-secreta-da-operacao";
    const { deps } = criarDeps({
      raiz,
      ambiente: { AUTH_SECRET: segredo, POSTGRES_PASSWORD: segredo },
    });
    const resultado = executar(["backup", "--json", "--modo-teste", "--sim"], deps);
    assert.equal(resultado.codigo, 0, resultado.stderr);
    assert.equal(resultado.stdout.includes(segredo), false);
    assert.equal(resultado.stderr.includes(segredo), false);
  });
});
