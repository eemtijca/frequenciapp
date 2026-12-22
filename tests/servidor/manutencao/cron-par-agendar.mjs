// Gera a agenda par-ativo dentro da raiz de laboratório isolada usando o agendador real.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { gravarArquivoAtomico } from "../../../scripts/instalador/estado.mjs";
import { executar as executarAgendador } from "../../../scripts/instalador/passos/agendador.mjs";
import { caminhosOperacao } from "../../../scripts/instalador/passos/contexto.mjs";

const raiz = process.argv[2];
const estagio = process.argv[3] ?? "par-ativo";
if (!raiz || !/^\/lab\/[a-zA-Z0-9_.-]+$/.test(raiz)) {
  process.stderr.write("Uso: cron-par-agendar.mjs /lab/<fixture> par-ativo|final\n");
  process.exit(2);
}
if (!["par-ativo", "final"].includes(estagio)) {
  process.stderr.write("Estágio de cron do laboratório inválido.\n");
  process.exit(2);
}

function resultado(status, stdout = "", stderr = "") {
  return {
    status: status ?? 1,
    stdout: String(stdout ?? ""),
    stderr: String(stderr ?? ""),
    erro: null,
  };
}

function executarReal(comando, argumentos, opcoes = {}) {
  const resultadoExecucao = spawnSync(comando, argumentos, {
    encoding: "utf8",
    timeout: opcoes.timeout ?? 120000,
    maxBuffer: opcoes.maxBuffer ?? 4 * 1024 * 1024,
    input: opcoes.input,
    env: opcoes.env,
    cwd: opcoes.cwd,
  });
  return {
    status: resultadoExecucao.status ?? 1,
    stdout: String(resultadoExecucao.stdout ?? ""),
    stderr: String(resultadoExecucao.stderr ?? ""),
    erro: resultadoExecucao.error ? (resultadoExecucao.error.code ?? "falha") : null,
  };
}

function executar(comando, argumentos = [], opcoes = {}) {
  const nome = path.basename(String(comando));
  if (nome === "rc-service") {
    if (argumentos[0] === "--exists") {
      return argumentos[1] === "cron" ? resultado(0) : resultado(1);
    }
    return argumentos[0] === "cron" ? resultado(0, " * status: started\n") : resultado(1);
  }
  if (nome === "setpriv") {
    const separador = argumentos.indexOf("--");
    if (separador < 0) return resultado(1, "", "setpriv sem --");
    return executarReal(argumentos[separador + 1], argumentos.slice(separador + 2), {
      ...opcoes,
      env: { PATH: opcoes.env?.PATH ?? process.env.PATH },
    });
  }
  return executarReal(comando, argumentos, opcoes);
}

const comandoExiste = (nome) => {
  if (nome === "rc-service") return true;
  if (["cron", "crontab", "id", "date"].includes(nome)) return true;
  if (["timedatectl", "systemctl", "strings"].includes(nome)) return false;
  return (
    spawnSync("sh", ["-c", 'command -v "$1" >/dev/null 2>&1', "sh", nome], {
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    }).status === 0
  );
};

const caminhos = caminhosOperacao(raiz, { diretorioFonte: "/opt/frequenciapp" }, true);
const ctx = {
  raiz,
  modoTeste: true,
  sim: true,
  uid: process.geteuid(),
  usuarioServico: "root",
  configuracao: {
    perfil: "simples",
    fuso: "UTC",
    proxy: "nginx",
    tls: "acme",
    canalAtualizacao: "release",
    refAtualizacao: "",
    habilitarAtualizacoes: false,
    estagioCron: estagio,
  },
  caminhos,
  permitirInstavel: false,
  permitirFusoDivergente: false,
  raizRepositorio: "/src",
  gravarArquivoAtomico,
  comandoExiste,
  executar,
  ambienteBase: {
    PATH: process.env.PATH,
    HOME: raiz,
    TMPDIR: "/tmp",
  },
  opcoes: { valores: new Map(), booleanas: new Set(), booleanos: new Map() },
};

const resultadoAgendador = executarAgendador(ctx);
process.stdout.write(`${JSON.stringify(resultadoAgendador)}\n`);
