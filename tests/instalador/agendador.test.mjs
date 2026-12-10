// Testa a etapa agendador com dublês de systemd, timedatectl, cron e instalar-rotinas.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { after, describe, it } from "node:test";
import * as agendador from "../../scripts/instalador/passos/agendador.mjs";
import { ORDEM_ETAPAS } from "../../scripts/instalador/executor.mjs";
import { caminhosOperacao } from "../../scripts/instalador/passos/contexto.mjs";
import { ErroInstalador } from "../../scripts/instalador/json.mjs";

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
  escrever(caminhos.appEnv, "# Ambiente sintético do teste.\nTZ_APP=America/Fortaleza\n");
  escrever(caminhos.opsEnv, fs.readFileSync(path.join(FIXTURE, "ops.env"), "utf8"));
  escrever(
    path.join(caminhos.appDir, "scripts", "servidor", "instalar-rotinas.sh"),
    "#!/usr/bin/env bash\nexit 0\n",
    0o755,
  );
  return { raiz, caminhos };
}

function ok(stdout = "") {
  return { status: 0, stdout, stderr: "", erro: null };
}

function falha(stderr = "") {
  return { status: 1, stdout: "", stderr, erro: null };
}

function criarCenario(extras = {}) {
  return {
    fusoHost: "America/Fortaleza",
    iniciador: "systemd",
    temSystemctl: true,
    temAnalyze: true,
    temTimedatectl: true,
    temCron: true,
    calendarioInvalido: false,
    falhaTimer: false,
    habilitados: new Set(),
    ativos: new Set(),
    ...extras,
  };
}

function criarCtx(raiz, cenario) {
  const caminhos = caminhosOperacao(raiz, { diretorioFonte: "/opt/frequenciapp" }, true);
  const configuracao = {
    perfil: "simples",
    agendador: "systemd",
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
    deteccao: { iniciador: cenario.iniciador },
    permitirInstavel: Boolean(cenario.permitirInstavel),
    permitirFusoDivergente: Boolean(cenario.permitirFusoDivergente),
    raizRepositorio: RAIZ,
    gravarArquivoAtomico: (caminho, conteudo, opcoes = {}) => {
      escrever(caminho, conteudo, opcoes.modo ?? 0o600);
      return caminho;
    },
    comandoExiste: (nome) => {
      if (nome === "systemctl") return cenario.temSystemctl;
      if (nome === "systemd-analyze") return cenario.temAnalyze;
      if (nome === "timedatectl") return cenario.temTimedatectl;
      if (nome === "crontab" || nome === "cron" || nome === "crond") return cenario.temCron;
      return false;
    },
    executar: (comando, argumentos = [], opcoes = {}) =>
      simular({ raiz, cenario, chamadas }, comando, argumentos, opcoes),
    ambienteBase: {
      PATH: process.env.PATH ?? "",
      HOME: os.tmpdir(),
      TMPDIR: os.tmpdir(),
    },
  };
  return { ctx, chamadas };
}

function simular(contexto, comando, argumentos, opcoes) {
  const { raiz, cenario, chamadas } = contexto;
  chamadas.push({ comando, argumentos, opcoes });
  const nome = path.basename(String(comando));
  if (nome === "go") {
    if (cenario.goReal) return spawnSync(comando, argumentos, { ...opcoes, encoding: "utf8" });
    if (cenario.goIndisponivel) return falha("Go indisponível");
    if (argumentos[0] === "version") return ok("go version go1.26.11 linux/amd64\n");
    if (cenario.falhaBuild) return falha("Falha na compilação");
    fs.writeFileSync(argumentos[argumentos.indexOf("-o") + 1], "binário sintético", {
      mode: 0o755,
    });
    return ok("");
  }
  if (nome === "timedatectl") {
    if (!cenario.temTimedatectl) return falha("timedatectl ausente");
    return ok(`Timezone=${cenario.fusoHost}\n`);
  }
  if (nome === "systemd-analyze") {
    if (cenario.calendarioInvalido) return falha("expressao invalida");
    return ok("Next elapse: 2026-11-11 12:00:00 -03\n");
  }
  if (nome === "systemctl") {
    const acao = argumentos[0];
    const unidade = argumentos[1];
    if (
      acao === "show" &&
      argumentos.some((item) => String(item).includes("--property=LoadState"))
    ) {
      if (cenario.systemdInacessivel) return falha("Failed to connect to bus: Host is down");
      if (unidade === "frequenciapp-falha@.service") {
        return falha("Unit frequenciapp-falha@.service is not supposed to be instantiated");
      }
      if (argumentos.includes("--property=LoadState,FragmentPath")) {
        if (cenario.unidadesNaoCarregadas?.has(unidade))
          return ok("not-found\n/etc/systemd/system/x\n");
        const fragmento = unidade.startsWith("frequenciapp-falha@")
          ? path.join(raiz, "etc/systemd/system/frequenciapp-falha@.service")
          : `/etc/systemd/system/${unidade}`;
        return ok(`loaded\n${fragmento}\n`);
      }
      if (argumentos.includes("--property=LoadState,ActiveState")) {
        if (cenario.falhaConsultaTimer) return falha("Failed to connect to bus: Host is down");
        if (
          unidade.endsWith(".timer") &&
          !cenario.ativos.has(unidade) &&
          !cenario.habilitados.has(unidade) &&
          !fs.existsSync(path.join(raiz, "etc/systemd/system", unidade))
        ) {
          return ok("not-found\ninactive\n");
        }
        return ok(cenario.ativos.has(unidade) ? "loaded\nactive\n" : "loaded\ninactive\n");
      }
      if (cenario.unidadesNaoCarregadas?.has(unidade)) return ok("not-found\n");
      return ok("loaded\n");
    }
    if (acao === "show-environment") {
      return cenario.systemdInacessivel ? falha("Failed to connect to bus: Host is down") : ok("");
    }
    if (acao === "daemon-reload") {
      return cenario.falhaRecarga ? falha("falha simulada no recarregamento") : ok("");
    }
    if (acao === "is-enabled") {
      if (cenario.estaticos?.has(unidade)) return ok("static\n");
      return cenario.habilitados.has(unidade)
        ? ok("enabled\n")
        : { status: 1, stdout: "disabled\n", stderr: "", erro: null };
    }
    if (acao === "enable") {
      if (cenario.falhaTimer) return falha("falha simulada ao habilitar");
      cenario.habilitados.add(unidade);
      return ok("");
    }
    if (acao === "is-active") {
      if (cenario.falhaConsultaTimer) return falha("Failed to connect to bus: Host is down");
      return cenario.ativos.has(unidade)
        ? ok("active\n")
        : { status: 3, stdout: "inactive\n", stderr: "", erro: null };
    }
    if (acao === "start" || acao === "restart") {
      if (cenario.falhaTimer) return falha("falha simulada ao iniciar");
      cenario.ativos.add(unidade);
      cenario.habilitados.add(unidade);
      return ok("");
    }
    if (acao === "disable") {
      if (cenario.falhaDesativarTimer) return falha("falha simulada ao desativar o timer");
      cenario.ativos.delete(argumentos.at(-1));
      cenario.habilitados.delete(argumentos.at(-1));
      return ok("");
    }
    return ok("");
  }
  if (nome === "bash") {
    const script = String(argumentos[0] ?? "");
    if (script.endsWith("instalar-rotinas.sh")) {
      const appDir = opcoes.env?.APP_DIR ?? path.join(raiz, "opt/frequenciapp");
      const logDir = opcoes.env?.LOG_DIR ?? path.join(raiz, "var/log/frequenciapp");
      const linhas = [
        "SHELL=/bin/bash",
        `*/5 * * * * frequenciapp "${appDir}/scripts/servidor/agenda.sh" >>"${logDir}/agenda.log" 2>&1`,
        `0 3 * * * frequenciapp "${appDir}/scripts/servidor/backup-planilhas.sh" >>"${logDir}/backup-planilhas.log" 2>&1`,
      ];
      if (opcoes.env?.BACKUP_HABILITADO !== "false") {
        let formatoGo = false;
        try {
          formatoGo =
            JSON.parse(
              fs.readFileSync(
                path.join(opcoes.env?.ESTADO_DIR ?? "", "formato-backup.json"),
                "utf8",
              ),
            ).formato === "go";
        } catch {}
        linhas.splice(
          2,
          0,
          formatoGo
            ? `30 2 * * * root /usr/bin/systemctl start --wait frequenciapp-manutencao-backup-entrada.service >>"${logDir}/backup.log" 2>&1`
            : `30 2 * * * frequenciapp "${appDir}/scripts/servidor/backup-banco.sh" >>"${logDir}/backup.log" 2>&1`,
        );
      }
      if (opcoes.env?.ATUALIZAR_HABILITADO === "true") {
        linhas.push(
          `30 4 * * * frequenciapp "${appDir}/scripts/servidor/atualizar.sh" >>"${logDir}/atualizacao.log" 2>&1`,
        );
      }
      escrever(path.join(raiz, "etc/cron.d/frequenciapp"), `${linhas.join("\n")}\n`, 0o644);
      return ok("Cron instalado.\n");
    }
    return ok("");
  }
  return ok("");
}

function ler(caminho) {
  return fs.readFileSync(caminho, "utf8");
}

function unidade(raiz, nome) {
  return path.join(raiz, "etc/systemd/system", nome);
}

function contemSegredo(valor) {
  return JSON.stringify(valor).includes(SEGREDO);
}

after(() => {
  for (const diretorio of DIRETORIOS) fs.rmSync(diretorio, { recursive: true, force: true });
});

function executarAgendador(ctx) {
  return agendador.executar({ ...ctx, agendamentoPreparado: agendador.preparar(ctx) });
}

describe("agendador systemd", () => {
  it("grava units e timers com persistência, notificação e caminhos restritos", () => {
    const { raiz } = prepararRaiz();
    const cenario = criarCenario();
    const { ctx, chamadas } = criarCtx(raiz, cenario);
    const resultado = executarAgendador(ctx);
    assert.equal(resultado.estado, "concluida");
    assert.equal(resultado.detalhes.agendador, "systemd");
    assert.equal(resultado.detalhes.semMudancas, false);
    assert.equal(resultado.detalhes.atualizacoes, false);
    assert.equal(resultado.detalhes.certificado, false);
    assert.deepEqual(resultado.detalhes.timers.sort(), [
      "frequenciapp-agenda.timer",
      "frequenciapp-backup-banco.timer",
      "frequenciapp-backup-planilhas.timer",
    ]);
    for (const nome of [
      "frequenciapp-agenda.service",
      "frequenciapp-agenda.timer",
      "frequenciapp-backup-banco.service",
      "frequenciapp-backup-banco.timer",
      "frequenciapp-backup-planilhas.service",
      "frequenciapp-backup-planilhas.timer",
      "frequenciapp-falha@.service",
    ]) {
      assert.ok(fs.existsSync(unidade(raiz, nome)), nome);
    }
    const notificacao = ler(unidade(raiz, "frequenciapp-falha@.service"));
    const binario = path.join(raiz, "usr/local/libexec/frequenciapp/notificar-falha");
    assert.ok(notificacao.includes(`ExecStart="${binario}" %i\n`), notificacao);
    assert.equal(fs.statSync(binario).mode & 0o777, 0o755);
    assert.match(notificacao, /^EnvironmentFile=-.*\/etc\/frequenciapp\/ops\.env$/m);
    assert.doesNotMatch(notificacao, /bash|curl|notificar-falha\.sh/);
    assert.equal(fs.existsSync(unidade(raiz, "frequenciapp-atualizar.timer")), false);
    assert.equal(fs.existsSync(unidade(raiz, "frequenciapp-certificado.timer")), false);

    const timer = ler(unidade(raiz, "frequenciapp-agenda.timer"));
    assert.match(timer, /^Persistent=true$/m);
    assert.match(timer, /^AccuracySec=1min$/m);
    assert.match(timer, /^RandomizedDelaySec=30s$/m);
    assert.match(timer, /^OnCalendar=\*-\*-\* \*:0\/5:00$/m);

    const servico = ler(unidade(raiz, "frequenciapp-agenda.service"));
    assert.match(servico, /^OnFailure=frequenciapp-falha@%n$/m);
    assert.match(servico, /^User=frequenciapp$/m);
    assert.match(servico, /^WorkingDirectory=.*[\\/]opt[\\/]frequenciapp$/m);
    assert.match(servico, /^ReadWritePaths=.*var[\\/]lib[\\/]frequenciapp.*$/m);

    assert.equal(
      chamadas.filter(
        (item) => item.comando === "systemd-analyze" && item.argumentos[0] === "calendar",
      ).length,
      agendador.CALENDARIOS.size,
    );
    assert.ok(
      chamadas.some(
        (item) => String(item.comando).endsWith("systemctl") && item.argumentos[0] === "enable",
      ),
    );
    assert.ok(
      chamadas.some(
        (item) => String(item.comando).endsWith("systemctl") && item.argumentos[0] === "start",
      ),
    );
    assert.equal(contemSegredo(resultado), false);
  });

  it("instala o par candidato e remove o legado quando o formato é Go", () => {
    const { raiz, caminhos } = prepararRaiz();
    escrever(
      path.join(caminhos.estadoDir, "formato-backup.json"),
      JSON.stringify({ versao: 1, formato: "go", binario: "/bin/true" }) + "\n",
    );
    escrever(unidade(raiz, "frequenciapp-backup-banco.timer"), "timer legado\n", 0o644);
    escrever(unidade(raiz, "frequenciapp-backup-banco.service"), "servico legado\n", 0o644);
    const cenario = criarCenario();
    const { ctx, chamadas } = criarCtx(raiz, cenario);
    const resultado = executarAgendador(ctx);
    assert.equal(resultado.estado, "concluida");
    assert.equal(resultado.detalhes.timers.includes("frequenciapp-backup-banco.timer"), false);
    assert.equal(resultado.detalhes.timers.includes("frequenciapp-manutencao-backup.timer"), true);
    assert.equal(fs.existsSync(unidade(raiz, "frequenciapp-backup-banco.timer")), false);
    assert.equal(fs.existsSync(unidade(raiz, "frequenciapp-backup-banco.service")), false);
    assert.ok(fs.existsSync(unidade(raiz, "frequenciapp-manutencao-backup.timer")));
    assert.ok(fs.existsSync(unidade(raiz, "frequenciapp-manutencao-backup.service")));
    assert.equal(
      fs.existsSync(unidade(raiz, "frequenciapp-manutencao-backup-entrada.service")),
      false,
    );
    const servicoCandidato = ler(unidade(raiz, "frequenciapp-manutencao-backup.service"));
    assert.match(
      servicoCandidato,
      /^ExecStart=\/usr\/local\/libexec\/frequenciapp\/frequenciapp-lancador-backup backup agendado$/m,
    );
    const timerCandidato = ler(unidade(raiz, "frequenciapp-manutencao-backup.timer"));
    assert.match(timerCandidato, /^Unit=frequenciapp-manutencao-backup\.service$/m);
    assert.equal(
      chamadas.some(
        (item) =>
          String(item.comando).endsWith("systemctl") &&
          ["enable", "start", "restart"].includes(item.argumentos[0]) &&
          item.argumentos[1] === "frequenciapp-manutencao-backup.timer",
      ),
      false,
    );

    const segundo = criarCtx(raiz, cenario);
    const repetido = executarAgendador(segundo.ctx);
    assert.equal(repetido.detalhes.semMudancas, true);
    assert.equal(
      segundo.chamadas.some(
        (item) =>
          String(item.comando).endsWith("systemctl") && item.argumentos[0] === "daemon-reload",
      ),
      false,
    );
  });

  it("não remove o timer legado no systemd Go quando a parada falha", () => {
    const { raiz, caminhos } = prepararRaiz();
    escrever(
      path.join(caminhos.estadoDir, "formato-backup.json"),
      JSON.stringify({ versao: 1, formato: "go", binario: "/bin/true" }) + "\n",
    );
    escrever(unidade(raiz, "frequenciapp-backup-banco.timer"), "timer legado\n", 0o644);
    escrever(unidade(raiz, "frequenciapp-backup-banco.service"), "servico legado\n", 0o644);
    const cenario = criarCenario({
      falhaDesativarTimer: true,
      ativos: new Set(["frequenciapp-backup-banco.timer"]),
    });
    const { ctx } = criarCtx(raiz, cenario);
    assert.throws(
      () => executarAgendador(ctx),
      (erro) => erro.codigo === "E_VALIDACAO",
    );
    assert.ok(fs.existsSync(unidade(raiz, "frequenciapp-backup-banco.timer")));
    assert.ok(fs.existsSync(unidade(raiz, "frequenciapp-backup-banco.service")));
  });

  it("para timer carregado sem fragmento local na troca para Go via systemd", () => {
    const { raiz, caminhos } = prepararRaiz();
    escrever(
      path.join(caminhos.estadoDir, "formato-backup.json"),
      JSON.stringify({ versao: 1, formato: "go", binario: "/bin/true" }) + "\n",
    );
    const cenario = criarCenario({
      ativos: new Set(["frequenciapp-backup-banco.timer"]),
      habilitados: new Set(["frequenciapp-backup-banco.timer"]),
    });
    const { ctx, chamadas } = criarCtx(raiz, cenario);
    const resultado = executarAgendador(ctx);
    assert.equal(resultado.estado, "concluida");
    assert.ok(
      chamadas.some(
        (item) =>
          item.comando === "/usr/bin/systemctl" &&
          item.argumentos[0] === "disable" &&
          item.argumentos.includes("frequenciapp-backup-banco.timer"),
      ),
    );
    assert.equal(fs.existsSync(unidade(raiz, "frequenciapp-backup-banco.timer")), false);
    assert.ok(fs.existsSync(unidade(raiz, "frequenciapp-manutencao-backup.service")));
  });

  it("mantém o par legado e remove o candidato quando o formato é legado", () => {
    const { raiz, caminhos } = prepararRaiz();
    escrever(
      path.join(caminhos.estadoDir, "formato-backup.json"),
      JSON.stringify({ versao: 1, formato: "legado" }) + "\n",
    );
    escrever(unidade(raiz, "frequenciapp-manutencao-backup.timer"), "timer candidato\n", 0o644);
    escrever(unidade(raiz, "frequenciapp-manutencao-backup.service"), "servico candidato\n", 0o644);
    const cenario = criarCenario({
      estaticos: new Set(["frequenciapp-manutencao-backup.timer"]),
    });
    const { ctx } = criarCtx(raiz, cenario);
    const resultado = executarAgendador(ctx);
    assert.equal(resultado.estado, "concluida");
    assert.equal(resultado.detalhes.timers.includes("frequenciapp-backup-banco.timer"), true);
    assert.equal(resultado.detalhes.timers.includes("frequenciapp-manutencao-backup.timer"), false);
    assert.ok(fs.existsSync(unidade(raiz, "frequenciapp-backup-banco.timer")));
    assert.ok(fs.existsSync(unidade(raiz, "frequenciapp-backup-banco.service")));
    assert.equal(fs.existsSync(unidade(raiz, "frequenciapp-manutencao-backup.timer")), false);
    assert.equal(fs.existsSync(unidade(raiz, "frequenciapp-manutencao-backup.service")), false);
    assert.match(ler(unidade(raiz, "frequenciapp-backup-banco.service")), /backup-banco\.sh/);
  });

  it("retoma recarregando o systemd após falha de daemon-reload com arquivos em disco", () => {
    const { raiz } = prepararRaiz();
    const cenario = criarCenario({ falhaRecarga: true });
    const primeiro = criarCtx(raiz, cenario);
    assert.throws(
      () => executarAgendador(primeiro.ctx),
      (erro) => erro.codigo === "E_VALIDACAO",
    );
    assert.ok(fs.existsSync(unidade(raiz, "frequenciapp-backup-banco.service")));
    cenario.falhaRecarga = false;
    const segundo = criarCtx(raiz, cenario);
    segundo.ctx.estado = { etapas: [{ id: "agendador", estado: "falhou" }] };
    const resultado = executarAgendador(segundo.ctx);
    assert.equal(resultado.estado, "concluida");
    assert.ok(
      segundo.chamadas.some(
        (item) =>
          String(item.comando).endsWith("systemctl") && item.argumentos[0] === "daemon-reload",
      ),
    );
  });

  it("troca o ExecStart do template instalado sem reiniciar os timers existentes", () => {
    const { raiz } = prepararRaiz();
    const cenario = criarCenario();
    const { ctx, chamadas } = criarCtx(raiz, cenario);
    executarAgendador(ctx);
    const caminho = unidade(raiz, "frequenciapp-falha@.service");
    escrever(
      caminho,
      "[Service]\nExecStart=/bin/bash /opt/frequenciapp/scripts/servidor/notificar-falha.sh %i\n",
      0o644,
    );
    chamadas.length = 0;
    executarAgendador(ctx);
    assert.match(ler(caminho), /^ExecStart="[^"\n]+\/libexec\/frequenciapp\/notificar-falha" %i$/m);
    assert.deepEqual(
      chamadas
        .filter((item) => String(item.comando).endsWith("systemctl"))
        .map((item) => item.argumentos[0])
        .filter((acao) => !acao.startsWith("is-") && acao !== "show"),
      ["daemon-reload"],
    );
  });

  for (const extras of [{ goIndisponivel: true }, { falhaBuild: true }]) {
    it(`recusa ${Object.keys(extras)[0]} antes de escrever ou acionar um agendador`, () => {
      const { raiz } = prepararRaiz();
      const { ctx, chamadas } = criarCtx(raiz, criarCenario(extras));
      const caminho = unidade(raiz, "frequenciapp-falha@.service");
      escrever(caminho, "template anterior\n", 0o644);
      assert.throws(
        () => executarAgendador(ctx),
        (erro) => erro.codigo === "E_VALIDACAO",
      );
      assert.deepEqual(fs.readdirSync(path.dirname(caminho)), [path.basename(caminho)]);
      assert.equal(ler(caminho), "template anterior\n");
      assert.equal(
        fs.existsSync(path.join(raiz, "usr/local/libexec/frequenciapp/notificar-falha")),
        false,
      );
      assert.equal(
        chamadas.some(({ comando }) => ["systemctl", "bash"].includes(comando)),
        false,
      );
    });
  }

  it(
    "instala e executa o binário real sem chamar systemd ou webhook",
    {
      skip: process.env.FA_TESTE_NOTIFICADOR_GO_REAL !== "1",
    },
    () => {
      const { raiz, caminhos } = prepararRaiz();
      escrever(caminhos.opsEnv, "# Sem webhook neste ensaio.\n");
      const { ctx } = criarCtx(raiz, criarCenario({ goReal: true }));
      executarAgendador(ctx);
      const modelo = ler(unidade(raiz, "frequenciapp-falha@.service"));
      const binario = /^ExecStart="([^"\n]+)" %i$/m.exec(modelo)[1];
      const retorno = spawnSync(binario, ["frequenciapp-agenda.service"], {
        encoding: "utf8",
        env: { OPS_ENV_FILE: caminhos.opsEnv },
        timeout: 15000,
      });
      assert.equal(retorno.status, 0, retorno.error?.message);
      assert.equal(retorno.stderr, "<3>Falha em frequenciapp-agenda.service: falha na execucao.\n");
    },
  );

  it("não reinstala nem reinicia um timer saudável na segunda execução", () => {
    const { raiz } = prepararRaiz();
    const cenario = criarCenario();
    const primeiro = criarCtx(raiz, cenario);
    executarAgendador(primeiro.ctx);
    const antes = ler(unidade(raiz, "frequenciapp-agenda.timer"));
    const segundo = criarCtx(raiz, cenario);
    const resultado = executarAgendador(segundo.ctx);
    assert.equal(resultado.detalhes.semMudancas, true);
    assert.equal(ler(unidade(raiz, "frequenciapp-agenda.timer")), antes);
    for (const acao of ["daemon-reload", "enable", "start", "restart"]) {
      assert.equal(
        segundo.chamadas.filter(
          (item) => String(item.comando).endsWith("systemctl") && item.argumentos[0] === acao,
        ).length,
        0,
        acao,
      );
    }
  });

  it("recusa fuso divergente não confirmado e aceita a confirmação explícita", () => {
    const { raiz } = prepararRaiz();
    const cenario = criarCenario({ fusoHost: "UTC" });
    const { ctx } = criarCtx(raiz, cenario);
    assert.throws(
      () => executarAgendador(ctx),
      (erro) => erro instanceof ErroInstalador && erro.codigo === "E_VALIDACAO",
    );
    assert.equal(fs.existsSync(unidade(raiz, "frequenciapp-agenda.timer")), false);

    const confirmado = criarCtx(raiz, { ...cenario, permitirFusoDivergente: true });
    const resultado = executarAgendador(confirmado.ctx);
    assert.equal(resultado.estado, "concluida");
    assert.ok(resultado.avisos.some((item) => item.codigo === "A_FUSO_DIVERGENTE_CONFIRMADO"));
  });

  it("recusa uma expressão OnCalendar inválida antes de gravar unidades", () => {
    const { raiz } = prepararRaiz();
    const cenario = criarCenario({ calendarioInvalido: true });
    const { ctx } = criarCtx(raiz, cenario);
    assert.throws(
      () => executarAgendador(ctx),
      (erro) => erro instanceof ErroInstalador && erro.codigo === "E_VALIDACAO",
    );
    assert.equal(fs.existsSync(unidade(raiz, "frequenciapp-agenda.timer")), false);
  });

  it("mantém a atualização desabilitada por padrão", () => {
    const { raiz } = prepararRaiz();
    const { ctx } = criarCtx(raiz, criarCenario());
    const resultado = executarAgendador(ctx);
    assert.equal(resultado.detalhes.atualizacoes, false);
    assert.equal(fs.existsSync(unidade(raiz, "frequenciapp-atualizar.service")), false);
    assert.equal(fs.existsSync(unidade(raiz, "frequenciapp-atualizar.timer")), false);
  });

  it("instala o timer de atualização quando habilitado", () => {
    const { raiz } = prepararRaiz();
    const cenario = criarCenario({
      configuracao: { habilitarAtualizacoes: true },
    });
    const { ctx } = criarCtx(raiz, cenario);
    const resultado = executarAgendador(ctx);
    assert.equal(resultado.detalhes.atualizacoes, true);
    assert.ok(fs.existsSync(unidade(raiz, "frequenciapp-atualizar.timer")));
    const servico = ler(unidade(raiz, "frequenciapp-atualizar.service"));
    assert.match(servico, /^ExecStart=.*atualizar\.sh --modo release$/m);
  });

  it("exige --permitir-instavel para atualizar pelo canal main", () => {
    const { raiz } = prepararRaiz();
    const cenario = criarCenario({
      configuracao: { habilitarAtualizacoes: true, canalAtualizacao: "main" },
    });
    const { ctx } = criarCtx(raiz, cenario);
    assert.throws(
      () => executarAgendador(ctx),
      (erro) => erro instanceof ErroInstalador && erro.codigo === "E_CANAL",
    );
    const permitido = criarCtx(raiz, {
      ...cenario,
      permitirInstavel: true,
    });
    const resultado = executarAgendador(permitido.ctx);
    assert.equal(resultado.estado, "concluida");
    const servico = ler(unidade(raiz, "frequenciapp-atualizar.service"));
    assert.match(servico, /^ExecStart=.*atualizar\.sh --modo main$/m);
    assert.match(servico, /^Environment=ATUALIZAR_REF=origin\/main$/m);
  });

  it("falha ao habilitar ou iniciar um timer não é silenciosa", () => {
    const { raiz } = prepararRaiz();
    const cenario = criarCenario({ falhaTimer: true });
    const { ctx } = criarCtx(raiz, cenario);
    assert.throws(
      () => executarAgendador(ctx),
      (erro) => erro instanceof ErroInstalador && erro.codigo === "E_VALIDACAO",
    );
  });

  it("não expõe o endereço de notificação nos detalhes, nas units ou nas chamadas", () => {
    const { raiz } = prepararRaiz();
    const { ctx, chamadas } = criarCtx(raiz, criarCenario());
    const resultado = executarAgendador(ctx);
    assert.equal(contemSegredo(resultado), false);
    assert.equal(contemSegredo(chamadas), false);
    for (const nome of resultado.detalhes.arquivos) {
      assert.equal(ler(unidade(raiz, nome)).includes(SEGREDO), false, nome);
    }
  });
});

describe("agendador cron", () => {
  it("usa instalar-rotinas.sh, ajusta o modo e não duplica a linha de atualização", () => {
    const { raiz } = prepararRaiz();
    const cenario = criarCenario({
      iniciador: "openrc",
      temSystemctl: false,
      fusoHost: "America/Fortaleza",
      permitirInstavel: true,
      configuracao: {
        agendador: "cron",
        habilitarAtualizacoes: true,
        canalAtualizacao: "main",
      },
    });
    const primeiro = criarCtx(raiz, cenario);
    const template = unidade(raiz, "frequenciapp-falha@.service");
    escrever(template, "template anterior\n", 0o644);
    const resultado = executarAgendador(primeiro.ctx);
    assert.equal(fs.existsSync(template), false);
    assert.equal(
      primeiro.chamadas.some(({ comando }) => comando === "go"),
      false,
    );
    assert.equal(resultado.detalhes.agendador, "cron");
    assert.equal(resultado.detalhes.atualizacoes, true);
    const chamada = primeiro.chamadas.find(
      (item) =>
        item.comando === "bash" && String(item.argumentos[0]).endsWith("instalar-rotinas.sh"),
    );
    assert.ok(chamada);
    assert.equal(chamada.opcoes.env.SERVIDOR_AMBIENTE_INJETADO, "true");
    assert.equal(chamada.opcoes.env.ATUALIZAR_HABILITADO, "true");
    const caminhoCron = path.join(raiz, "etc/cron.d/frequenciapp");
    const texto = ler(caminhoCron);
    assert.equal(texto.split("\n").filter((linha) => linha.includes("atualizar.sh")).length, 1);
    assert.match(texto, /atualizar\.sh" --modo main/);

    const segundo = criarCtx(raiz, cenario);
    const repetido = executarAgendador(segundo.ctx);
    assert.equal(repetido.detalhes.semMudancas, true);
    const textoFinal = ler(caminhoCron);
    assert.equal(
      textoFinal.split("\n").filter((linha) => linha.includes("atualizar.sh")).length,
      1,
    );
    assert.match(textoFinal, /atualizar\.sh" --modo main/);
  });

  it("instala uma única entrada candidata no cron quando o formato é Go", () => {
    const { raiz, caminhos } = prepararRaiz();
    escrever(
      path.join(caminhos.estadoDir, "formato-backup.json"),
      JSON.stringify({ versao: 1, formato: "go", binario: "/bin/true" }) + "\n",
    );
    const cenario = criarCenario({
      iniciador: "openrc",
      temSystemctl: true,
      fusoHost: "America/Fortaleza",
      permitirInstavel: true,
      configuracao: { agendador: "cron" },
    });
    const { ctx, chamadas } = criarCtx(raiz, cenario);
    const resultado = executarAgendador(ctx);
    assert.equal(resultado.detalhes.agendador, "cron");
    const chamada = chamadas.find(
      (item) =>
        item.comando === "bash" && String(item.argumentos[0]).endsWith("instalar-rotinas.sh"),
    );
    // O Bash é a única fonte da linha: o Node não força BACKUP_HABILITADO=false.
    assert.equal(chamada.opcoes.env.BACKUP_HABILITADO, undefined);
    assert.ok(fs.existsSync(unidade(raiz, "frequenciapp-manutencao-backup.service")));
    assert.ok(fs.existsSync(unidade(raiz, "frequenciapp-manutencao-backup-entrada.service")));
    // Sem notificador prévio, o caminho Go provisiona unidade e executável.
    assert.ok(fs.existsSync(unidade(raiz, "frequenciapp-falha@.service")));
    assert.ok(fs.existsSync(path.join(raiz, "usr/local/libexec/frequenciapp/notificar-falha")));
    const caminhoCron = path.join(raiz, "etc/cron.d/frequenciapp");
    const texto = ler(caminhoCron);
    assert.equal(texto.includes("backup-banco.sh"), false);
    const entradas = texto
      .split("\n")
      .filter((linha) => linha.includes("frequenciapp-manutencao-backup-entrada.service"));
    assert.equal(entradas.length, 1);
    assert.match(
      entradas[0],
      /^30 2 \* \* \* root \/usr\/bin\/systemctl start --wait frequenciapp-manutencao-backup-entrada\.service /,
    );

    const segundo = criarCtx(raiz, cenario);
    const repetido = executarAgendador(segundo.ctx);
    assert.equal(repetido.detalhes.semMudancas, true);
    const textoFinal = ler(caminhoCron);
    assert.equal(
      textoFinal
        .split("\n")
        .filter((linha) => linha.includes("frequenciapp-manutencao-backup-entrada.service")).length,
      1,
    );
    assert.equal(textoFinal.includes("backup-banco.sh"), false);
  });

  it("recusa cron Go com systemd inacessível antes de mutar cron e unidades", () => {
    const { raiz, caminhos } = prepararRaiz();
    escrever(
      path.join(caminhos.estadoDir, "formato-backup.json"),
      JSON.stringify({ versao: 1, formato: "go", binario: "/bin/true" }) + "\n",
    );
    escrever(path.join(raiz, "etc/cron.d/frequenciapp"), "cron anterior\n", 0o644);
    escrever(unidade(raiz, "frequenciapp-manutencao-backup.service"), "servico anterior\n", 0o644);
    const cenario = criarCenario({
      iniciador: "openrc",
      temSystemctl: true,
      systemdInacessivel: true,
      permitirInstavel: true,
      configuracao: { agendador: "cron" },
    });
    const { ctx, chamadas } = criarCtx(raiz, cenario);
    assert.throws(
      () => executarAgendador(ctx),
      (erro) => erro.codigo === "E_VALIDACAO",
    );
    assert.equal(ler(path.join(raiz, "etc/cron.d/frequenciapp")), "cron anterior\n");
    assert.equal(
      ler(unidade(raiz, "frequenciapp-manutencao-backup.service")),
      "servico anterior\n",
    );
    assert.equal(
      chamadas.some(
        (item) =>
          item.comando === "bash" && String(item.argumentos[0]).endsWith("instalar-rotinas.sh"),
      ),
      false,
    );
  });

  it("não publica cron Go quando o timer concorrente não para", () => {
    const { raiz, caminhos } = prepararRaiz();
    escrever(
      path.join(caminhos.estadoDir, "formato-backup.json"),
      JSON.stringify({ versao: 1, formato: "go", binario: "/bin/true" }) + "\n",
    );
    escrever(path.join(raiz, "etc/cron.d/frequenciapp"), "cron anterior\n", 0o644);
    escrever(unidade(raiz, "frequenciapp-backup-banco.timer"), "timer legado\n", 0o644);
    const cenario = criarCenario({
      iniciador: "openrc",
      temSystemctl: true,
      falhaDesativarTimer: true,
      ativos: new Set(["frequenciapp-backup-banco.timer"]),
      permitirInstavel: true,
      configuracao: { agendador: "cron" },
    });
    const { ctx, chamadas } = criarCtx(raiz, cenario);
    assert.throws(
      () => executarAgendador(ctx),
      (erro) => erro.codigo === "E_VALIDACAO",
    );
    assert.equal(ler(path.join(raiz, "etc/cron.d/frequenciapp")), "cron anterior\n");
    assert.ok(fs.existsSync(unidade(raiz, "frequenciapp-backup-banco.timer")));
    assert.equal(
      chamadas.some(
        (item) =>
          item.comando === "bash" && String(item.argumentos[0]).endsWith("instalar-rotinas.sh"),
      ),
      false,
    );
  });

  it("recusa cron Go quando a consulta ao timer é inconclusiva", () => {
    const { raiz, caminhos } = prepararRaiz();
    escrever(
      path.join(caminhos.estadoDir, "formato-backup.json"),
      JSON.stringify({ versao: 1, formato: "go", binario: "/bin/true" }) + "\n",
    );
    escrever(path.join(raiz, "etc/cron.d/frequenciapp"), "cron anterior\n", 0o644);
    escrever(unidade(raiz, "frequenciapp-backup-banco.timer"), "timer legado\n", 0o644);
    const cenario = criarCenario({
      iniciador: "openrc",
      temSystemctl: true,
      falhaConsultaTimer: true,
      ativos: new Set(["frequenciapp-backup-banco.timer"]),
      permitirInstavel: true,
      configuracao: { agendador: "cron" },
    });
    const { ctx, chamadas } = criarCtx(raiz, cenario);
    assert.throws(
      () => executarAgendador(ctx),
      (erro) => erro.codigo === "E_VALIDACAO",
    );
    assert.equal(ler(path.join(raiz, "etc/cron.d/frequenciapp")), "cron anterior\n");
    assert.ok(fs.existsSync(unidade(raiz, "frequenciapp-backup-banco.timer")));
    assert.equal(
      chamadas.some(
        (item) =>
          item.comando === "bash" && String(item.argumentos[0]).endsWith("instalar-rotinas.sh"),
      ),
      false,
    );
  });

  it("recusa cron Go quando a unidade candidata não está carregada", () => {
    const { raiz, caminhos } = prepararRaiz();
    escrever(
      path.join(caminhos.estadoDir, "formato-backup.json"),
      JSON.stringify({ versao: 1, formato: "go", binario: "/bin/true" }) + "\n",
    );
    escrever(path.join(raiz, "etc/cron.d/frequenciapp"), "cron anterior\n", 0o644);
    const cenario = criarCenario({
      iniciador: "openrc",
      temSystemctl: true,
      unidadesNaoCarregadas: new Set(["frequenciapp-manutencao-backup-entrada.service"]),
      permitirInstavel: true,
      configuracao: { agendador: "cron" },
    });
    const { ctx, chamadas } = criarCtx(raiz, cenario);
    assert.throws(
      () => executarAgendador(ctx),
      (erro) => erro.codigo === "E_VALIDACAO",
    );
    assert.equal(ler(path.join(raiz, "etc/cron.d/frequenciapp")), "cron anterior\n");
    assert.equal(
      chamadas.some(
        (item) =>
          item.comando === "bash" && String(item.argumentos[0]).endsWith("instalar-rotinas.sh"),
      ),
      false,
    );
  });

  it("retoma a recarga no cron Go após daemon-reload falhar", () => {
    const { raiz, caminhos } = prepararRaiz();
    escrever(
      path.join(caminhos.estadoDir, "formato-backup.json"),
      JSON.stringify({ versao: 1, formato: "go", binario: "/bin/true" }) + "\n",
    );
    escrever(path.join(raiz, "etc/cron.d/frequenciapp"), "cron anterior\n", 0o644);
    const cenario = criarCenario({
      iniciador: "openrc",
      temSystemctl: true,
      falhaRecarga: true,
      permitirInstavel: true,
      configuracao: { agendador: "cron" },
    });
    const primeiro = criarCtx(raiz, cenario);
    assert.throws(
      () => executarAgendador(primeiro.ctx),
      (erro) => erro.codigo === "E_VALIDACAO",
    );
    assert.equal(ler(path.join(raiz, "etc/cron.d/frequenciapp")), "cron anterior\n");
    assert.ok(fs.existsSync(unidade(raiz, "frequenciapp-manutencao-backup-entrada.service")));
    cenario.falhaRecarga = false;
    const segundo = criarCtx(raiz, cenario);
    segundo.ctx.estado = { etapas: [{ id: "agendador", estado: "falhou" }] };
    const resultado = executarAgendador(segundo.ctx);
    assert.equal(resultado.estado, "concluida");
    assert.ok(
      segundo.chamadas.some(
        (item) =>
          String(item.comando).endsWith("systemctl") && item.argumentos[0] === "daemon-reload",
      ),
    );
    const texto = ler(path.join(raiz, "etc/cron.d/frequenciapp"));
    assert.equal(
      texto
        .split("\n")
        .filter((linha) => linha.includes("frequenciapp-manutencao-backup-entrada.service")).length,
      1,
    );
  });

  it("provisiona o notificador na instalação Go em cron e mantém a repetição", () => {
    const { raiz, caminhos } = prepararRaiz();
    escrever(
      path.join(caminhos.estadoDir, "formato-backup.json"),
      JSON.stringify({ versao: 1, formato: "go", binario: "/bin/true" }) + "\n",
    );
    escrever(unidade(raiz, "frequenciapp-falha@.service"), "notificador anterior\n", 0o644);
    const cenario = criarCenario({
      iniciador: "openrc",
      temSystemctl: true,
      permitirInstavel: true,
      configuracao: { agendador: "cron" },
    });
    const { ctx } = criarCtx(raiz, cenario);
    executarAgendador(ctx);
    const falhaInstalada = ler(unidade(raiz, "frequenciapp-falha@.service"));
    assert.notEqual(falhaInstalada, "notificador anterior\n");
    assert.match(falhaInstalada, /notificar-falha/);
    assert.ok(fs.existsSync(unidade(raiz, "frequenciapp-manutencao-backup-entrada.service")));

    const segundo = criarCtx(raiz, cenario);
    const repetido = executarAgendador(segundo.ctx);
    assert.equal(repetido.detalhes.semMudancas, true);
    assert.equal(ler(unidade(raiz, "frequenciapp-falha@.service")), falhaInstalada);
  });

  it("migra timer candidato estático e inativo ao publicar o cron Go", () => {
    const { raiz, caminhos } = prepararRaiz();
    escrever(
      path.join(caminhos.estadoDir, "formato-backup.json"),
      JSON.stringify({ versao: 1, formato: "go", binario: "/bin/true" }) + "\n",
    );
    escrever(unidade(raiz, "frequenciapp-manutencao-backup.timer"), "timer candidato\n", 0o644);
    const cenario = criarCenario({
      iniciador: "openrc",
      temSystemctl: true,
      estaticos: new Set(["frequenciapp-manutencao-backup.timer"]),
      permitirInstavel: true,
      configuracao: { agendador: "cron" },
    });
    const { ctx } = criarCtx(raiz, cenario);
    const resultado = executarAgendador(ctx);
    assert.equal(resultado.detalhes.agendador, "cron");
    assert.equal(fs.existsSync(unidade(raiz, "frequenciapp-manutencao-backup.timer")), false);
    const texto = ler(path.join(raiz, "etc/cron.d/frequenciapp"));
    assert.equal(
      texto
        .split("\n")
        .filter((linha) => linha.includes("frequenciapp-manutencao-backup-entrada.service")).length,
      1,
    );
  });

  it("mantém a linha legada no cron quando o formato é legado", () => {
    const { raiz, caminhos } = prepararRaiz();
    escrever(
      path.join(caminhos.estadoDir, "formato-backup.json"),
      JSON.stringify({ versao: 1, formato: "legado" }) + "\n",
    );
    const cenario = criarCenario({
      iniciador: "openrc",
      temSystemctl: false,
      fusoHost: "America/Fortaleza",
      permitirInstavel: true,
      configuracao: { agendador: "cron" },
    });
    const { ctx } = criarCtx(raiz, cenario);
    const resultado = executarAgendador(ctx);
    assert.equal(resultado.detalhes.agendador, "cron");
    const texto = ler(path.join(raiz, "etc/cron.d/frequenciapp"));
    assert.equal(texto.split("\n").filter((linha) => linha.includes("backup-banco.sh")).length, 1);
    assert.equal(texto.includes("frequenciapp-manutencao-backup-entrada.service"), false);
  });
});

describe("ordem do executor", () => {
  it("mantém o agendador entre o backup inicial e o firewall", () => {
    assert.equal(agendador.id, "agendador");
    assert.equal(ORDEM_ETAPAS.indexOf("agendador"), ORDEM_ETAPAS.indexOf("backup-inicial") + 1);
    assert.equal(ORDEM_ETAPAS.indexOf("agendador"), ORDEM_ETAPAS.indexOf("firewall") - 1);
  });
});
