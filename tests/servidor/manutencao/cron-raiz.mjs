// Gera a agenda final na raiz "/" de um namespace descartável, com custódia real de arquivos.
import fs from "node:fs";
import path from "node:path";
import { identidadeCompose } from "../../../scripts/servidor/identidade.mjs";
import { gravarArquivoAtomico } from "../../../scripts/instalador/estado.mjs";
import {
  executar as executarAgendador,
  validarPreflightAgendador,
} from "../../../scripts/instalador/passos/agendador.mjs";
import { caminhosOperacao } from "../../../scripts/instalador/passos/contexto.mjs";

function recusar(mensagem) {
  process.stderr.write(`${mensagem}\n`);
  process.exit(2);
}

const mapa = fs.readFileSync("/proc/self/uid_map", "utf8").trim().split(/\s+/).map(Number);
if (
  process.env.FREQUENCIAPP_ENSAIO_RAIZ !== "1" ||
  process.geteuid() !== 0 ||
  mapa[0] !== 0 ||
  mapa[1] === 0 ||
  mapa[2] !== 1
) {
  recusar("O ensaio da raiz exige namespace de usuário descartável com root interno.");
}

const parDir = "/opt/frequenciapp-executor/atual";
const configuracaoPar = JSON.parse(fs.readFileSync(path.join(parDir, "manutencao.json"), "utf8"));
const manifesto = JSON.parse(fs.readFileSync(path.join(parDir, "manifesto.json"), "utf8"));
const modelo = {
  name: configuracaoPar.projeto,
  services: {
    app: { environment: { MIGRAR_NA_PARTIDA: "false" } },
    [configuracaoPar.servicoBanco]: {
      environment: {
        POSTGRES_DB: configuracaoPar.nomeBanco,
        POSTGRES_USER: configuracaoPar.usuarioBanco,
      },
      volumes: [{ type: "volume", source: "dados", target: "/var/lib/postgresql/data" }],
    },
  },
  volumes: { dados: { name: "volume-ensaio-raiz" } },
};
const containers = [
  {
    Id: "container-app",
    Config: {
      Labels: {
        "com.docker.compose.project": configuracaoPar.projeto,
        "com.docker.compose.service": "app",
      },
    },
    Mounts: [],
  },
  {
    Id: "container-db",
    Config: {
      Labels: {
        "com.docker.compose.project": configuracaoPar.projeto,
        "com.docker.compose.service": configuracaoPar.servicoBanco,
      },
    },
    Mounts: [
      {
        Type: "volume",
        Name: "volume-ensaio-raiz",
        Source: "/var/lib/docker/volumes/volume-ensaio-raiz/_data",
        Destination: "/var/lib/postgresql/data",
      },
    ],
  },
];
const daemon = { ID: "daemon-ensaio-raiz" };
const identidade = identidadeCompose(
  modelo,
  daemon,
  containers,
  {
    projeto: configuracaoPar.projeto,
    app: "app",
    db: configuracaoPar.servicoBanco,
  },
  "conferir",
);
fs.writeFileSync("/etc/frequenciapp/identidade.json", `${JSON.stringify(identidade)}\n`, {
  mode: 0o600,
});
fs.writeFileSync(`/var/lock/frequenciapp/operacoes-${identidade.trava}.lock`, "", { mode: 0o600 });

function resultado(status, stdout = "", stderr = "") {
  return { status, stdout: String(stdout), stderr: String(stderr), erro: null };
}

const ok = (stdout = "") => resultado(0, stdout);
const falhar = (stderr = "comando sintético recusado") => resultado(1, "", stderr);

function executar(comando, argumentos = []) {
  const nome = path.basename(String(comando));
  if (nome === "rc-service") {
    if (argumentos[0] === "--exists") {
      return argumentos[1] === "cron" ? ok() : resultado(1);
    }
    return argumentos[0] === "cron" ? ok(" * status: started\n") : resultado(1);
  }
  if (nome === "id") {
    if (argumentos[0] === "-nG") return ok("root\n");
    return ok("0\n");
  }
  if (nome === "crontab") {
    if (argumentos[0] === "-u" && argumentos[2] === "-l") {
      return resultado(1, "", `no crontab for ${argumentos[1]}`);
    }
    return falhar();
  }
  if (nome === "date") return ok("UTC\n");
  if (nome === "setpriv") return ok();
  if (nome === "rclone" && argumentos.includes("listremotes")) {
    return ok(argumentos.includes("--long") ? "destino: local\n" : "destino:\n");
  }
  if (nome === "docker") {
    if (argumentos[0] === "info") return ok(`${daemon.ID}\n`);
    if (argumentos[0] === "inspect") return ok(JSON.stringify(containers));
    if (argumentos[0] === "compose") {
      if (argumentos.includes("config")) return ok(`${JSON.stringify(modelo)}\n`);
      if (argumentos.includes("ps")) return ok("container-db\n");
      if (argumentos.includes("exec")) return ok();
    }
    return falhar();
  }
  if (nome === "frequenciapp-manutencao") {
    const subcomando = argumentos[0];
    const dados =
      subcomando === "versao"
        ? {
            revisao: manifesto.revisao,
            comandos: ["versao", "backup", "validar-config", "situacao"],
            subcomandos: ["atualizar automatico"],
          }
        : subcomando === "backup"
          ? { simulado: argumentos.includes("--simular") }
          : {};
    return ok(
      `${JSON.stringify({
        esquema: 1,
        ok: true,
        comando: subcomando,
        codigo: 0,
        motivo: "ok",
        mensagem: "ok",
        dados,
      })}\n`,
    );
  }
  return falhar();
}

const comandoExiste = (nome) => ["rc-service", "cron", "crontab", "id", "date"].includes(nome);
const caminhos = caminhosOperacao("/", { diretorioFonte: "/opt/frequenciapp" }, false);
const ctx = {
  raiz: "/",
  modoTeste: false,
  sim: true,
  uid: 0,
  usuarioServico: "root",
  configuracao: {
    perfil: "simples",
    fuso: "UTC",
    proxy: "nginx",
    tls: "acme",
    canalAtualizacao: "release",
    refAtualizacao: "",
    habilitarAtualizacoes: false,
    estagioCron: "final",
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
    HOME: "/tmp",
    TMPDIR: "/tmp",
  },
  opcoes: { valores: new Map(), booleanas: new Set(), booleanos: new Map() },
};

try {
  validarPreflightAgendador(ctx);
  const resultadoAgendador = executarAgendador(ctx);
  process.stdout.write(`${JSON.stringify({ preflight: "ok", resultado: resultadoAgendador })}\n`);
} catch (erro) {
  process.stderr.write(`${erro?.message ?? String(erro)}\n`);
  process.exitCode = 1;
}
