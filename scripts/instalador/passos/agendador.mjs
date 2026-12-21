// Gera o cron de transição do FrequenciApp ou a agenda do par em laboratório.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalizarHorarioCron } from "../../servidor/controlador/horario-cron.mjs";
import { lerEstado, sincronizarDiretorio } from "../estado.mjs";
import {
  conferirRotinasLegadas,
  lerIdentidadeDaTravaLegada,
  reconferirAutoridadeAdocao,
  sobTravaLegada,
} from "../adocao-manutencao.mjs";
import {
  acao,
  avisoEtapa,
  executarEtapa,
  falha,
  garantirDiretorio,
  lerEnv,
  PROJETO_PADRAO,
  sobRaiz,
} from "./contexto.mjs";
import { CAMINHO_CRON, iniciadorCron, metadadosCronValidos, observarCron } from "./cron-host.mjs";
import {
  caminhosExecutor,
  lerParAtivo,
  protegerRetiradaDoCronFinal,
  verificarExecutorAtivoBackup,
} from "../manutencao-executor.mjs";
import { erroValidacao } from "../json.mjs";
import { rotinasPrevistas } from "./ambiente.mjs";
import { AMBIENTE_DOCKER_PROXY } from "./docker.mjs";

export const id = "agendador";
export const titulo = "Agenda as rotinas em cron";
export const limiteSegundos = 600;

const PREFIXO = "frequenciapp";
const ATUALIZADOR_LEGADO = `${PREFIXO}-atualizar.service`;
const TIMER_ATUALIZADOR = `${PREFIXO}-atualizar.timer`;
const DIRETORIO_UNIDADES = "/etc/systemd/system";
const DIRETORIO_LOGROTATE = "/etc/logrotate.d/frequenciapp";
const RAIZ_MODELOS = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));

// Reconhece a instalação antiga apenas para recusá-la, sem alterar unidades.
const UNIDADES_LEGADAS = [
  `${PREFIXO}-agenda.service`,
  `${PREFIXO}-agenda.timer`,
  `${PREFIXO}-backup-banco.service`,
  `${PREFIXO}-backup-banco.timer`,
  `${PREFIXO}-backup-planilhas.service`,
  `${PREFIXO}-backup-planilhas.timer`,
  ATUALIZADOR_LEGADO,
  TIMER_ATUALIZADOR,
  `${PREFIXO}-certificado.service`,
  `${PREFIXO}-certificado.timer`,
  `${PREFIXO}-manutencao-backup.service`,
  `${PREFIXO}-manutencao-backup.timer`,
  `${PREFIXO}-manutencao-backup-entrada.service`,
  `${PREFIXO}-falha@.service`,
];

export const HORARIOS_PADRAO = new Map([
  ["agenda", "*/5 * * * *"],
  ["backup-banco", "30 2 * * *"],
  ["backup-planilhas", "0 3 * * *"],
  ["certificado", "15 2 * * *"],
  ["atualizar", "30 4 * * *"],
]);

function erroAgendadorRemovido() {
  return falha("E_USO", "A opção --agendador foi removida; o instalador agenda somente em cron.", {
    dica: "Remova a opção --agendador e repita o comando.",
    documentacao: "docs/instalador.md#agendador",
  });
}

function validarCron(ctx) {
  const temCrontab = typeof ctx.comandoExiste === "function" && ctx.comandoExiste("crontab");
  const temDaemon =
    typeof ctx.comandoExiste === "function" &&
    (ctx.comandoExiste("cron") || ctx.comandoExiste("crond"));
  if (!temCrontab || !temDaemon) {
    throw falha("E_VALIDACAO", "O cron não está instalado neste host.", {
      dica: "Instale o cron da distribuição antes de repetir o comando.",
      documentacao: "docs/instalador.md#agendador",
    });
  }
}

function ambienteDosArquivos(ctx) {
  const ambiente = {};
  const arquivos = { APP_ENV_FILE: ctx.caminhos.appEnv, OPS_ENV_FILE: ctx.caminhos.opsEnv };
  for (const caminho of Object.values(arquivos)) {
    let texto;
    try {
      texto = fs.readFileSync(caminho, "utf8");
    } catch {
      continue;
    }
    const { mapa } = lerEnv(texto);
    // O Bash lê app.env antes de abrir OPS_ENV_FILE. Não aceite nem siga redirecionamentos.
    for (const [chave, esperado] of Object.entries(arquivos)) {
      if (mapa.has(chave) && mapa.get(chave) !== esperado) {
        throw falhaPublicacao(`${chave} não pode trocar o arquivo de ambiente usado pelo cron.`);
      }
    }
    for (const [chave, valor] of mapa) {
      if (chave !== "BACKUP_PLANILHAS_HABILITADO" || ambiente[chave] !== "false")
        ambiente[chave] = valor;
    }
  }
  if (ambiente.SERVIDOR_USUARIO && ambiente.SERVIDOR_USUARIO !== ctx.usuarioServico) {
    throw falhaPublicacao("SERVIDOR_USUARIO precisa corresponder à conta agendada.");
  }
  if (
    Object.hasOwn(ambiente, "BACKUP_HABILITADO") &&
    !["true", "false"].includes(ambiente.BACKUP_HABILITADO)
  ) {
    throw falhaPublicacao("BACKUP_HABILITADO precisa ser true ou false.");
  }
  return ambiente;
}

export function lerFusoHost(ctx) {
  if (typeof ctx.comandoExiste !== "function" || !ctx.comandoExiste("timedatectl")) {
    return { host: "", verificado: false };
  }
  const resultado = executarEtapa(ctx, "timedatectl", ["show", "--property=Timezone"], {
    timeout: 15000,
  });
  if (resultado.status !== 0) return { host: "", verificado: false };
  const host = /Timezone=(.+)/i.exec(String(resultado.stdout ?? ""))?.[1]?.trim() ?? "";
  return { host, verificado: Boolean(host) };
}

// Fallbacks do instalar-rotinas.sh usados somente pela etapa agendador: a
// observação do ambiente (CRON_FUSO_SISTEMA) continua sendo apenas a do
// timedatectl, em lerFusoHost.
function lerFusoAgendador(ctx) {
  const observado = String(process.env.CRON_FUSO_SISTEMA || "").trim();
  if (observado) return { host: observado, verificado: true };
  const lido = lerFusoHost(ctx);
  if (lido.verificado) return lido;
  try {
    const host = fs.readFileSync(sobRaiz(ctx.raiz, "/etc/timezone"), "utf8").trim();
    if (host) return { host, verificado: true };
  } catch {
    // Sem /etc/timezone legível, resta a abreviatura do sistema abaixo.
  }
  if (typeof ctx.comandoExiste === "function" && ctx.comandoExiste("date")) {
    const resultado = executarEtapa(ctx, "date", ["+%Z"], { timeout: 15000 });
    if (resultado.status === 0) {
      const host = String(resultado.stdout ?? "").trim();
      if (host) return { host, verificado: true };
    }
  }
  return lido;
}

function cronTzConfigurado(ambiente) {
  return String(process.env.CRON_TZ || ambiente.CRON_TZ || "");
}

function conferirFuso(ctx, ambiente, temCronTz) {
  const esperado = String(ctx.configuracao.fuso || ambiente.TZ_APP || "");
  const lido = lerFusoAgendador(ctx);
  const avisos = [];
  if (!lido.verificado) {
    if (!temCronTz) {
      throw falha("E_VALIDACAO", "Não foi possível identificar o fuso do daemon do cron.", {
        dica: "Defina o fuso do sistema ou configure CRON_TZ em um cron compatível.",
        documentacao: "docs/instalador.md#agendador",
      });
    }
    avisos.push(
      avisoEtapa(
        "A_FUSO_NAO_VERIFICADO",
        "Não foi possível confirmar o fuso do host; CRON_TZ define o fuso do cron.",
        "docs/instalador.md#agendador",
      ),
    );
    return { host: lido.host, esperado, confirmado: false, avisos };
  }
  if (esperado && lido.host !== esperado) {
    const confirmado = Boolean(ctx.permitirFusoDivergente) || temCronTz;
    if (!confirmado) {
      throw falha("E_VALIDACAO", `O fuso do host é ${lido.host}, diferente de ${esperado}.`, {
        dica: "Ajuste o fuso com timedatectl ou confirme a divergência com INSTALADOR_PERMITIR_FUSO_DIVERGENTE=1.",
        documentacao: "docs/instalador.md#agendador",
      });
    }
    avisos.push(
      avisoEtapa(
        "A_FUSO_DIVERGENTE_CONFIRMADO",
        `O fuso do host é ${lido.host}, diferente de ${esperado}, com divergência confirmada.`,
        "docs/instalador.md#agendador",
      ),
    );
  }
  return { host: lido.host, esperado, confirmado: true, avisos };
}

function verificarCronAtivo(ctx, iniciador) {
  const observacao = observarCron(ctx, iniciador);
  if (observacao.estado === "ativo") return observacao;
  if (observacao.estado === "ambiguo")
    throw falhaPublicacao("Há mais de uma instância de cron ativa.");
  if (observacao.estado === "inconclusivo") {
    if (observacao.motivo === "executavel") {
      throw falhaPublicacao(
        "Não foi possível identificar o executável em uso pelo daemon de cron ativo.",
      );
    }
    throw falhaPublicacao(
      `Estado do daemon de cron inconclusivo${observacao.servico ? ` (${observacao.servico})` : ""}.`,
    );
  }
  throw falhaPublicacao(
    "Não foi possível comprovar um serviço de cron ativo no iniciador do host.",
  );
}

// Herdado do instalar-rotinas.sh: CRON_TZ só entra na linha quando o daemon
// instalado declara suporte ao nome.
function validarZonaCronTz(ctx, zona) {
  try {
    if (zona.split("/").some((parte) => !/^[A-Za-z0-9_+-][A-Za-z0-9_.+-]*$/.test(parte)))
      throw new Error();
    const base = fs.realpathSync(sobRaiz(ctx.raiz, "/usr/share/zoneinfo"));
    const caminho = fs.realpathSync(path.join(base, zona));
    const info = fs.statSync(caminho);
    if (
      caminho.startsWith(`${base}/`) &&
      info.isFile() &&
      info.size >= 44 &&
      info.size <= 1024 * 1024 &&
      fs.readFileSync(caminho).subarray(0, 4).toString() === "TZif"
    )
      return;
  } catch {
    // Uma zona inexistente pode ser interpretada pelo daemon como UTC.
  }
  throw falhaPublicacao(
    "A zona de CRON_TZ não corresponde a um fuso instalado em /usr/share/zoneinfo.",
  );
}

function linhaCronTz(ctx, ambiente, iniciador, observacao) {
  const cronTz = cronTzConfigurado(ambiente);
  if (!cronTz) return "";
  validarZonaCronTz(ctx, cronTz);
  if (iniciador !== "systemd") {
    throw falha(
      "E_VALIDACAO",
      "Não foi possível comprovar a instância de cron para usar CRON_TZ no OpenRC.",
      {
        dica: "Use o fuso do daemon, sem CRON_TZ.",
        documentacao: "docs/instalador.md#agendador",
      },
    );
  }
  const { pid, binario } = observacao;
  if (typeof ctx.comandoExiste !== "function" || !ctx.comandoExiste("strings")) {
    throw falha(
      "E_VALIDACAO",
      "A sondagem de CRON_TZ exige o comando strings, do pacote binutils, que não está instalado.",
      {
        dica: "Instale o pacote binutils pela etapa de pacotes antes de repetir.",
        documentacao: "docs/instalador.md#agendador",
      },
    );
  }
  const resultado = executarEtapa(ctx, "strings", [binario.caminho], { timeout: 15000 });
  const suporta = resultado.status === 0 && /^CRON_TZ$/m.test(resultado.stdout);
  const { pid: pidAtual, binario: atual } = verificarCronAtivo(ctx, iniciador);
  if (pid !== pidAtual || binario.dev !== atual.dev || binario.ino !== atual.ino) {
    throw falhaPublicacao("O daemon de cron mudou durante a sondagem do fuso.");
  }
  if (!suporta) {
    throw falha(
      "E_VALIDACAO",
      "O cron instalado não suporta CRON_TZ. Use o fuso do daemon ou um cron compatível.",
      { documentacao: "docs/instalador.md#agendador" },
    );
  }
  return `CRON_TZ=${cronTz}`;
}

function caminhoModeloCron(ctx) {
  const relativo = path.join("infra", "servidor", "cron", "servidor.template");
  for (const base of [ctx.raizRepositorio, RAIZ_MODELOS]) {
    if (!base) continue;
    const candidato = path.join(base, relativo);
    if (fs.existsSync(candidato)) return candidato;
  }
  return path.join(RAIZ_MODELOS, relativo);
}

export function estagioCronDeclarado(ctx) {
  const candidatos = [
    ctx.configuracao?.estagioCron,
    ctx.configuracao?.estagioAgendador,
    ctx.configuracao?.estagio,
    ctx.estagioCron,
    ctx.estagio,
    ctx.opcoes?.valores?.get?.("--estagio-cron"),
  ];
  const bruto = candidatos.find((valor) => typeof valor === "string" && valor.trim()) ?? "";
  const valor = String(bruto).trim();
  if (!valor || valor === "transicao") return "transicao";
  if (valor === "par-ativo") return "par-ativo";
  if (valor === "final") return "final";
  throw falha("E_VALIDACAO", "O estágio de cron declarado é inválido.", {
    dica: "Use transicao, par-ativo ou final no estágio do cron.",
    documentacao: "docs/instalador.md#agendador",
  });
}

export function estagioCronExplicito(ctx) {
  const origem = ctx.opcoes?.origem;
  if (origem && typeof origem.get === "function") {
    // Um instalador.json lido automaticamente não confirma uma troca de estágio.
    return origem.get("--estagio-cron") === "flag";
  }
  const candidatos = [
    ctx.configuracao?.estagioCron,
    ctx.configuracao?.estagioAgendador,
    ctx.configuracao?.estagio,
    ctx.estagioCron,
    ctx.estagio,
    ctx.opcoes?.valores?.get?.("--estagio-cron"),
  ];
  return candidatos.some((valor) => typeof valor === "string" && valor.trim() !== "");
}

function linhasAtivasCron(texto) {
  return String(texto ?? "")
    .split("\n")
    .map((linha) => linha.trim())
    .filter(
      (linha) => linha && !linha.startsWith("#") && !/^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(linha),
    );
}

function cronPublicaAtualizadorAutomatico(bytes) {
  return linhasAtivasCron(bytes?.toString("utf8")).some(
    (linha) => /frequenciapp-manutencao/.test(linha) && /\batualizar\s+automatico\b/.test(linha),
  );
}

function cronFinalAdotado(ctx, bytes) {
  const binario = caminhosExecutor(ctx.raiz, ctx.adocao).atualBinario;
  const linha = /^(?:\S+ ){5}root umask 077 && "([^"]+)" atualizar automatico >>"[^"]+" 2>&1$/;
  return linhasAtivasCron(bytes?.toString("utf8")).some(
    (item) => linha.exec(item)?.[1] === binario,
  );
}

function comandosDaAgenda(texto) {
  // Reagendar horários é permitido; uma linha não reconhecida não é removida.
  return linhasAtivasCron(texto).map((linha) => linha.replace(/^(?:\S+\s+){5}/, ""));
}

export function estagioCronPublicado(ctx) {
  let bytes;
  try {
    ({ bytes } = lerArquivoGerenciado(caminhoCronGerenciado(ctx)));
  } catch {
    return "";
  }
  if (!bytes) return "";
  const linhas = linhasAtivasCron(bytes.toString("utf8"));
  if (
    linhas.some(
      (linha) => /frequenciapp-manutencao/.test(linha) && /\batualizar\s+automatico\b/.test(linha),
    )
  ) {
    return "final";
  }
  if (
    linhas.some((linha) => /frequenciapp-manutencao/.test(linha) && /\sbackup(?:\s|$)/.test(linha))
  ) {
    return "par-ativo";
  }
  return !ctx.adocao && cronFinalPersistido(ctx) ? "" : "transicao";
}

function cronFinalPersistido(
  ctx,
  caminho = sobRaiz(ctx.raiz, DIRETORIO_LOGROTATE),
  logGo = sobRaiz(ctx.raiz, "/var/log/frequenciapp-atualizar.log"),
) {
  const estado = ctx.estado ?? ctx.estadoResultado?.estado;
  if (
    estado?.etapas?.some(
      ({ id, detalhes }) => id === "agendador" && detalhes?.estagioCron === "final",
    )
  )
    return true;
  // O aplicar regrava a etapa como 'executando' antes da publicação. A rotação
  // custodiada continua identificando o Go mesmo com o cron suspenso ou ausente.
  const { bytes, info } = lerArquivoGerenciado(caminho);
  return Boolean(
    bytes &&
    metadadosCronValidos(info, ctx.raiz) &&
    bytes.toString("utf8").split("\n").includes(`${logGo} {`),
  );
}

export function cronProtegidoParaBash(projeto, opsEnv, estadoDir, cronDestino, logrotateDestino) {
  const ctx = { raiz: "/" };
  const lerAgenda = (caminho) => {
    const { bytes, info } = lerArquivoGerenciado(caminho);
    return metadadosCronValidos(info, ctx.raiz) ? bytes : null;
  };
  const acionaExecutor = (bytes) =>
    cronPublicaAtualizadorAutomatico(bytes) ||
    linhasAtivasCron(bytes?.toString("utf8")).some(
      (linha) => /frequenciapp-manutencao/.test(linha) && /\sbackup(?:\s|$)/.test(linha),
    );
  const padrao = lerAgenda(CAMINHO_CRON);
  const projetoPadrao =
    /^COMPOSE_PROJECT_NAME=([a-z0-9][a-z0-9_-]*)$/m.exec(padrao?.toString("utf8") ?? "")?.[1] ??
    (opsEnv === "/etc/frequenciapp/ops.env" ? projeto : PROJETO_PADRAO);
  const caminhoEstado = path.join(estadoDir, "instalacao.json");
  const infoEstado = fs.lstatSync(caminhoEstado, { throwIfNoEntry: false });
  const estado =
    infoEstado?.isFile() && infoEstado.uid === 0 && (infoEstado.mode & 0o7777) === 0o600
      ? lerEstado({ caminho: caminhoEstado }).estado
      : null;
  if (
    acionaExecutor(lerAgenda(cronDestino)) ||
    cronFinalPersistido({ ...ctx, estado }, logrotateDestino) ||
    (projeto === projetoPadrao && (acionaExecutor(padrao) || cronFinalPersistido(ctx)))
  ) {
    return true;
  }
  if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(projeto)) return false;
  return (
    acionaExecutor(lerAgenda(`${CAMINHO_CRON}-${projeto}`)) ||
    cronFinalPersistido(
      ctx,
      `${DIRETORIO_LOGROTATE}-${projeto}`,
      `/var/log/frequenciapp-${projeto}-atualizar.log`,
    )
  );
}

function retirandoCronFinal(ctx) {
  return ["final", "par-ativo"].includes(estagioCronPublicado(ctx)) || cronFinalPersistido(ctx);
}

function validarPoliticaFinal(ctx, executor) {
  const caminhoCron = caminhoCronGerenciado(ctx);
  const { bytes, info } = lerArquivoGerenciado(caminhoCron);
  if (
    ctx.adocao
      ? metadadosCronValidos(info, ctx.raiz) && cronFinalAdotado(ctx, bytes)
      : cronPublicaAtualizadorAutomatico(bytes)
  )
    return;
  if (executor?.configuracao?.atualizacao?.habilitada !== false) {
    throw falhaPublicacao(
      "A primeira publicação do cron final exige o atualizador automático desligado no par ativo.",
    );
  }
  if (
    (ctx.adocao || ctx.backupInicialExecutor) &&
    executor.configuracao.atualizacao.permitirMigracoes !== false
  ) {
    throw falhaPublicacao(
      "A primeira publicação do cron final exige migrações automáticas desligadas.",
    );
  }
}

function validarLogsPrevistos(ctx, rotinas) {
  for (const rotina of rotinas) {
    if (rotina.tipo === "executor") {
      validarLogExecutor(ctx, rotina.log);
      continue;
    }
    const log = rotina.log;
    const info = fs.lstatSync(log, { throwIfNoEntry: false });
    if (info && (info.isSymbolicLink() || !info.isFile())) {
      throw falhaPublicacao(`O log da rotina ${rotina.nome} precisa ser um arquivo regular.`);
    }
    const pai = path.dirname(log);
    const infoPai = fs.lstatSync(pai, { throwIfNoEntry: false });
    if (infoPai && (infoPai.isSymbolicLink() || !infoPai.isDirectory())) {
      throw falhaPublicacao(
        `O diretório de log da rotina ${rotina.nome} precisa ser um diretório regular.`,
      );
    }
  }
}

function intencaoCronAnterior(etapas) {
  const candidatos = etapas.filter(
    (etapa) =>
      (etapa?.id === "preflight" || etapa?.id === "agendador") &&
      (etapa?.detalhes?.estagioCron === "final" || etapa?.detalhes?.estagioCron === "transicao"),
  );
  if (candidatos.length === 0) return "";
  if (candidatos.length === 1) return candidatos[0].detalhes.estagioCron;
  const instante = (etapa) => {
    const valor = [etapa?.fim, etapa?.inicio].find(
      (item) => typeof item === "string" && item.trim() !== "",
    );
    return valor ?? "";
  };
  const primeiro = candidatos[0];
  const segundo = candidatos[1];
  const tempoPrimeiro = instante(primeiro);
  const tempoSegundo = instante(segundo);
  if (tempoPrimeiro !== tempoSegundo) {
    const milissegundosPrimeiro = Date.parse(tempoPrimeiro);
    const milissegundosSegundo = Date.parse(tempoSegundo);
    if (
      Number.isFinite(milissegundosPrimeiro) &&
      Number.isFinite(milissegundosSegundo) &&
      milissegundosPrimeiro !== milissegundosSegundo
    ) {
      return milissegundosPrimeiro > milissegundosSegundo
        ? primeiro.detalhes.estagioCron
        : segundo.detalhes.estagioCron;
    }
    if (tempoPrimeiro > tempoSegundo) return primeiro.detalhes.estagioCron;
    if (tempoSegundo > tempoPrimeiro) return segundo.detalhes.estagioCron;
  }
  // O preflight grava a escolha antes de o agendador substituir a publicação anterior.
  return primeiro.id === "preflight" ? primeiro.detalhes.estagioCron : segundo.detalhes.estagioCron;
}

export function resolverRetomadaCron(ctx, inicio = 0) {
  const ordem = Array.isArray(ctx.ordemEtapas) ? ctx.ordemEtapas : [];
  const indiceAgendador = ordem.indexOf("agendador");
  if (indiceAgendador < 0 || ["controlador", "completo"].includes(ctx.configuracao?.perfil)) {
    return { inicio, somenteAgendador: false };
  }
  const estado = ctx.estado ?? ctx.estadoResultado?.estado ?? null;
  const etapas = Array.isArray(estado?.etapas) ? estado.etapas : [];
  const solicitado = estagioCronDeclarado(ctx);
  const explicito = estagioCronExplicito(ctx);
  const publicado = estagioCronPublicado(ctx);
  const anterior = intencaoCronAnterior(etapas);
  const trocaPendente =
    (anterior === "final" && publicado !== "final") ||
    (anterior === "transicao" && publicado === "final") ||
    (publicado === "" && !ctx.adocao && cronFinalPersistido(ctx));
  const agendadorEmAlcance = inicio <= indiceAgendador;
  const envolveFinal = agendadorEmAlcance && (publicado === "final" || solicitado === "final");
  const aConfirmar = trocaPendente ? anterior || "transicao" : envolveFinal ? "final" : "";
  if (!explicito && aConfirmar) {
    const acao = trocaPendente || publicado === "final" ? "repetir" : "informar";
    throw erroValidacao(
      `O agendador exige ${acao} --estagio-cron ${aConfirmar} antes de continuar.`,
      {
        dica: `Repita o comando com --estagio-cron ${aConfirmar}.`,
        documentacao: "docs/instalador.md#agendador",
      },
    );
  }
  if (explicito && solicitado !== publicado && inicio > indiceAgendador) {
    return { inicio: indiceAgendador, somenteAgendador: inicio >= ordem.length };
  }
  return { inicio, somenteAgendador: false };
}

function retomandoBackupInicialComExecutor(ctx) {
  const estado = ctx.estado ?? ctx.estadoResultado?.estado;
  const anterior = estado?.etapas?.find(({ id }) => id === "preflight");
  return (
    anterior?.estado === "concluida" &&
    anterior.detalhes?.estagioCron === "final" &&
    anterior.detalhes.backupInicialExecutor === true
  );
}

export function inventarioLimpoParaPrimeiroBackup(ctx, volumes = []) {
  const projeto = ctx.caminhos.projetoCompose;
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(projeto)) return false;
  const listar = (args) => {
    const resultado = executarEtapa(ctx, "docker", args, {
      ambienteExclusivo: true,
      env: { PATH: ctx.ambienteBase?.PATH ?? process.env.PATH, ...AMBIENTE_DOCKER_PROXY },
      timeout: 5000,
    });
    if (resultado.erro || resultado.status !== 0) {
      throw falha("E_DOCKER", "Não foi possível conferir o inventário do Docker local.", {
        dica: "Confirme que o daemon local está disponível antes de instalar com cron final.",
        documentacao: "docs/instalador.md#instalação-limpa-com-cron-final",
      });
    }
    return resultado.stdout.trim();
  };
  const filtro = `label=com.docker.compose.project=${projeto}`;
  if (
    listar(["ps", "-aq", "--filter", filtro]) ||
    listar(["volume", "ls", "-q", "--filter", filtro])
  ) {
    return false;
  }
  const nomes = new Set([`${projeto}_pgdata`, ...volumes]);
  return !listar(["volume", "ls", "-q"])
    .split(/\r?\n/u)
    .some((nome) => nomes.has(nome));
}

function permiteBackupInicialComExecutor(ctx, estagio, inicio) {
  if (estagio !== "final" || ctx.configuracao.perfil !== "simples" || !estagioCronExplicito(ctx)) {
    return false;
  }
  const estado = ctx.estado ?? ctx.estadoResultado?.estado ?? null;
  if (retomandoBackupInicialComExecutor(ctx)) {
    return true;
  }
  const { caminhos } = ctx;
  const checkout = fs.lstatSync(caminhos.appDir, { throwIfNoEntry: false });
  // Um clone regular não é evidência de instalação. Os registros e o Engine são.
  if (
    checkout &&
    (!checkout.isDirectory() || fs.realpathSync(caminhos.appDir) !== caminhos.appDir)
  ) {
    return false;
  }
  if (
    estado ||
    ctx.estadoResultado?.presente ||
    inicio !== 0 ||
    ctx.desdeEtapa ||
    [
      caminhos.appEnv,
      caminhos.opsEnv,
      caminhos.identidade,
      caminhos.estado,
      caminhoCronGerenciado(ctx),
      caminhosExecutor(ctx.raiz).base,
    ].some((p) => p && fs.lstatSync(p, { throwIfNoEntry: false }))
  ) {
    return false;
  }
  if (!ctx.comandoExiste?.("docker")) {
    return !fs.lstatSync(sobRaiz(ctx.raiz, "/var/run/docker.sock"), { throwIfNoEntry: false });
  }
  return inventarioLimpoParaPrimeiroBackup(ctx);
}

export function validarPreflightAgendador(ctx, opcoes = {}) {
  const estagio = estagioCronDeclarado(ctx);
  const ambiente = ambienteDosArquivos(ctx);
  const ordem = Array.isArray(ctx.ordemEtapas) ? ctx.ordemEtapas : [];
  const inicioInformado = opcoes.inicio;
  const inicio =
    typeof inicioInformado === "number"
      ? inicioInformado
      : ctx.desdeEtapa && ordem.includes(ctx.desdeEtapa)
        ? ordem.indexOf(ctx.desdeEtapa)
        : 0;
  const indiceAmbiente = ordem.indexOf("ambiente");
  const ambienteVaiRodar = indiceAmbiente < 0 || inicio <= indiceAmbiente;
  const seletores = ambienteVaiRodar ? rotinasPrevistas(ctx) : null;
  const rotinas = rotinasAtivas(ctx, ambiente, estagio, seletores);
  validarLogsPrevistos(ctx, rotinas);
  ctx.backupInicialExecutor = permiteBackupInicialComExecutor(ctx, estagio, inicio);
  if (ctx.backupInicialExecutor && (ctx.naoIniciar || ctx.pularSaude)) {
    throw falhaPublicacao(
      "O cron final exige iniciar e verificar a saúde da pilha durante a instalação limpa.",
    );
  }
  if (
    estagio === "final" &&
    (!ctx.backupInicialExecutor ||
      fs.lstatSync(caminhosExecutor(ctx.raiz).atual, { throwIfNoEntry: false }))
  ) {
    const executor = verificarExecutorAtivoBackup(ctx, { exigirAutomatico: true });
    validarPoliticaFinal(ctx, executor);
  } else if (estagio === "transicao" && retirandoCronFinal(ctx)) {
    conferirRotinasLegadas(ctx, { volta: true });
    protegerRetiradaDoCronFinal(ctx, (verificarTravaGo) => {
      conferirParDaVolta(ctx, ambiente);
      verificarTravaGo();
    });
    ctx.retirandoCronFinal = true;
  }
}

function ambienteVaiExecutarNoAplicar(ctx, inicio) {
  const ordem = Array.isArray(ctx.ordemEtapas) ? ctx.ordemEtapas : [];
  const indiceAmbiente = ordem.indexOf("ambiente");
  return indiceAmbiente >= 0 && inicio <= indiceAmbiente;
}

export function validarCompatibilidadeEtapas(ctx, inicio = 0) {
  if (
    ctx.backupInicialExecutor ||
    (ctx.configuracao.perfil === "simples" &&
      estagioCronDeclarado(ctx) === "final" &&
      retomandoBackupInicialComExecutor(ctx))
  ) {
    ctx.backupInicialExecutor = true;
    return;
  }
  const ordem = Array.isArray(ctx.ordemEtapas) ? ctx.ordemEtapas : [];
  const indiceBackup = ordem.indexOf("backup-inicial");
  if (indiceBackup < 0) return;
  const estado = ctx.estado ?? ctx.estadoResultado?.estado ?? null;
  const backupAnterior = estado?.etapas?.find((item) => item.id === "backup-inicial");
  const executa = !ctx.naoIniciar && inicio <= indiceBackup;
  const revalida =
    inicio > indiceBackup &&
    backupAnterior?.estado === "concluida" &&
    Boolean(estado?.backup?.verificadoEm || backupAnterior.detalhes?.backup === true);
  if (!executa && !revalida) return;
  const diretorios = new Set([ctx.caminhos.estadoDir]);
  if (!ambienteVaiExecutarNoAplicar(ctx, inicio)) {
    // O produtor/verificador em Bash carrega os env-files e pode usar outro ESTADO_DIR.
    diretorios.add(estadoDirEfetivo(ctx, ambienteDosArquivos(ctx)));
  }
  for (const diretorio of diretorios) {
    if (formatoBackupNoDiretorio(diretorio) !== "go") continue;
    throw falha("E_BACKUP", "O backup inicial legado não aceita o formato Go e não tem fallback.", {
      dica: "Use o executor ativo para o formato Go, sem alterar o marcador.",
      documentacao: "docs/instalador.md#backup",
    });
  }
}

function validarRaizLaboratorio(ctx) {
  const { raiz } = ctx;
  const uid = process.geteuid();
  const recusa = () =>
    falhaPublicacao("O estágio par-ativo exige uma raiz de laboratório canônica e privada (0700).");
  if (ctx.modoTeste !== true || typeof raiz !== "string" || !/^\/[\w./-]+$/.test(raiz)) {
    throw recusa();
  }
  const interfaces = fs.readFileSync("/proc/net/dev", "utf8").trim().split("\n").slice(2);
  if (
    interfaces.length !== 1 ||
    interfaces[0].split(":", 1)[0].trim() !== "lo" ||
    ["/run/docker.sock", "/var/run/docker.sock"].some((socket) =>
      fs.lstatSync(socket, { throwIfNoEntry: false }),
    )
  ) {
    throw falhaPublicacao(
      "O laboratório de cron exige rede isolada e ausência do socket Docker do host.",
    );
  }
  try {
    const info = fs.lstatSync(raiz);
    if (
      !info.isDirectory() ||
      info.uid !== uid ||
      (info.mode & 0o7777) !== 0o700 ||
      fs.realpathSync(raiz) !== raiz
    ) {
      throw recusa();
    }
    // O modo da raiz não protege seu nome em um diretório pai de terceiros.
    let privado = false;
    let atual = "/";
    for (const parte of raiz.slice(1).split("/")) {
      const pai = fs.lstatSync(atual);
      if (
        !pai.isDirectory() ||
        ![0, uid].includes(pai.uid) ||
        (!privado && (pai.mode & 0o022) !== 0 && (pai.mode & 0o1000) === 0)
      ) {
        throw recusa();
      }
      privado ||= (pai.mode & 0o077) === 0;
      atual = path.join(atual, parte);
    }
    // A raiz já aceita só caracteres que o mountinfo não escapa.
    for (const linha of fs.readFileSync("/proc/self/mountinfo", "utf8").trim().split("\n")) {
      const ponto = linha.split(" ")[4];
      if (!ponto || ponto === raiz || ponto.startsWith(`${raiz}/`)) throw recusa();
    }
  } catch {
    throw recusa();
  }
}

function diretorioLaboratorio(ctx, caminho) {
  if (
    typeof caminho !== "string" ||
    !/^[\w./-]+$/.test(caminho) ||
    !caminho.startsWith(`${ctx.raiz}/`) ||
    caminho !== path.resolve(caminho)
  ) {
    throw falhaPublicacao("Um caminho do agendador está fora da raiz de laboratório.");
  }
  let atual = ctx.raiz;
  let info;
  for (const parte of path.relative(ctx.raiz, caminho).split(path.sep)) {
    atual = path.join(atual, parte);
    info = fs.lstatSync(atual, { throwIfNoEntry: false });
    if (!info) return null;
    if (!info.isDirectory() || info.uid !== process.geteuid() || (info.mode & 0o022) !== 0) {
      throw falhaPublicacao("Um diretório do agendador não pertence à autoridade do laboratório.");
    }
  }
  return info;
}

function validarEstagioLaboratorio(ctx) {
  if (
    !["simples", "dropbox"].includes(ctx.configuracao.perfil) ||
    ctx.estado?.controlador?.adotado
  ) {
    throw falhaPublicacao("O estágio par-ativo não é compatível com este perfil ou controlador.");
  }
  validarRaizLaboratorio(ctx);
  const cron = sobRaiz(ctx.raiz, CAMINHO_CRON);
  if (caminhoCronGerenciado(ctx) !== cron) {
    throw falhaPublicacao("O destino do cron não corresponde à raiz de laboratório.");
  }
  for (const caminho of [
    path.dirname(cron),
    path.dirname(sobRaiz(ctx.raiz, DIRETORIO_LOGROTATE)),
    ctx.caminhos.estadoDir,
    ctx.caminhos.appDir,
    ctx.caminhos.logDir,
  ]) {
    diretorioLaboratorio(ctx, caminho);
  }
  for (const arquivo of [ctx.caminhos.appEnv, ctx.caminhos.opsEnv]) {
    diretorioLaboratorio(ctx, path.dirname(arquivo));
    const info = fs.lstatSync(arquivo, { throwIfNoEntry: false });
    if (info && !info.isFile()) {
      throw falhaPublicacao("Um arquivo de ambiente do laboratório não é regular.");
    }
  }
  const controlador = sobRaiz(ctx.raiz, "/opt/frequenciapp-controlador");
  if (
    diretorioLaboratorio(ctx, controlador) &&
    fs.lstatSync(path.join(controlador, "perfil.json"), { throwIfNoEntry: false })
  ) {
    throw falhaPublicacao("O estágio par-ativo não é compatível com um controlador adotado.");
  }
}

function linhaRota(ctx, rotina) {
  const usuario = rotina.usuario ?? ctx.usuarioServico;
  if (!/^\S+$/.test(String(usuario ?? ""))) {
    throw falha("E_VALIDACAO", "A conta de serviço do cron é inválida.", {
      documentacao: "docs/instalador.md#agendador",
    });
  }
  const ambiente =
    ctx.adocao && rotina.tipo !== "executor"
      ? Object.entries({
          APP_ENV_FILE: ctx.caminhos.appEnv,
          OPS_ENV_FILE: ctx.caminhos.opsEnv,
          SERVIDOR_CONFIG_DIR: ctx.caminhos.configDir,
        })
      : [];
  if (
    [rotina.script, rotina.log, ...ambiente.map(([, valor]) => valor)].some((caminho) =>
      /[%"$`\\\r\n]/.test(caminho),
    )
  ) {
    throw falhaPublicacao("O caminho de uma rotina ou log tem caractere incompatível com o cron.");
  }
  const umask = rotina.tipo === "executor" ? "umask 077 && " : "";
  const variaveis = ambiente.map(([chave, valor]) => `${chave}="${valor}" `).join("");
  return `${rotina.horario} ${usuario} ${umask}${variaveis}"${rotina.script}"${rotina.argumentos ?? ""} >>"${rotina.log}" 2>&1`;
}

function validarHorario(rotulo, valor) {
  const normalizado = normalizarHorarioCron(valor);
  if (normalizado === null) {
    throw falha("E_VALIDACAO", `O horário de ${rotulo} no cron é inválido.`, {
      dica: "Use cinco campos nas faixas do cron: minuto 0-59, hora 0-23, dia do mês 1-31, mês 1-12 e dia da semana 0-7.",
      documentacao: "docs/instalador.md#agendador",
    });
  }
  return normalizado;
}

function ambienteOpsDosArquivos(ctx) {
  const caminho = ctx.caminhos.opsEnv;
  let texto;
  try {
    texto = fs.readFileSync(caminho, "utf8");
  } catch {
    return new Map();
  }
  const { mapa } = lerEnv(texto);
  for (const [chave, esperado] of Object.entries({
    APP_ENV_FILE: ctx.caminhos.appEnv,
    OPS_ENV_FILE: ctx.caminhos.opsEnv,
  })) {
    if (mapa.has(chave) && mapa.get(chave) !== esperado) {
      throw falhaPublicacao(`${chave} não pode trocar o arquivo de ambiente usado pelo cron.`);
    }
  }
  return mapa;
}

function horarioOps(ctx, nome, chave, ops = null) {
  const mapa = ops ?? ambienteOpsDosArquivos(ctx);
  const bruto = mapa.get(chave);
  const valor = bruto === undefined || bruto === "" ? HORARIOS_PADRAO.get(nome) : bruto;
  return validarHorario(nome, valor);
}

function rotinasAtivas(ctx, ambiente, estagio, seletores = null) {
  const ativas = [];
  const prefixoLogExecutor = ctx.adocao ? `frequenciapp-${ctx.adocao.projeto}` : "frequenciapp";
  const ops = ambienteOpsDosArquivos(ctx);
  const agendaAtiva = seletores ? seletores.agenda : ambiente.AGENDA_HABILITADA !== "false";
  const backupPlanilhasAtivo = seletores
    ? seletores.backupPlanilhas
    : ambiente.BACKUP_PLANILHAS_HABILITADO === "true";
  const incluir = (marcador, nome, chaveHorario, script, log, extras = {}) => {
    const rotina = {
      marcador,
      nome,
      horario: horarioOps(ctx, nome, chaveHorario, ops),
      script:
        extras.scriptAbsoluto ?? path.join(ctx.caminhos.appDir, "scripts", "servidor", script),
      log: extras.logAbsoluto ?? path.join(ctx.caminhos.logDir, log),
      usuario: extras.usuario ?? ctx.usuarioServico,
      argumentos: extras.argumentos ?? "",
      tipo: extras.tipo ?? "servico",
    };
    ativas.push(rotina);
  };
  if (agendaAtiva) {
    incluir("@LINHA_AGENDA@", "agenda", "AGENDA_HORARIO", "agenda.sh", "agenda.log");
  }
  if ((ambiente.BACKUP_HABILITADO ?? "true") === "true") {
    if (estagio === "par-ativo" || estagio === "final") {
      const executor = caminhosExecutor(ctx.raiz, ctx.adocao);
      incluir("@LINHA_BACKUP@", "backup-banco", "BACKUP_HORARIO", null, null, {
        tipo: "executor",
        scriptAbsoluto: executor.atualBinario,
        logAbsoluto: sobRaiz(ctx.raiz, `/var/log/${prefixoLogExecutor}-backup.log`),
        usuario: "root",
        argumentos: " backup",
      });
    } else {
      // Na transição o produtor do banco ainda é o script já existente.
      incluir("@LINHA_BACKUP@", "backup-banco", "BACKUP_HORARIO", "backup-banco.sh", "backup.log");
    }
  }
  if (estagio === "final") {
    const executor = caminhosExecutor(ctx.raiz, ctx.adocao);
    incluir("@LINHA_ATUALIZAR@", "atualizar", "ATUALIZAR_HORARIO", null, null, {
      tipo: "executor",
      scriptAbsoluto: executor.atualBinario,
      logAbsoluto: sobRaiz(ctx.raiz, `/var/log/${prefixoLogExecutor}-atualizar.log`),
      usuario: "root",
      argumentos: " atualizar automatico",
    });
  }
  if (backupPlanilhasAtivo) {
    incluir(
      "@LINHA_BACKUP_PLANILHAS@",
      "backup-planilhas",
      "BACKUP_PLANILHAS_HORARIO",
      "backup-planilhas.sh",
      "backup-planilhas.log",
    );
  }
  if (
    ctx.configuracao.proxyModo !== "sistema" &&
    ctx.configuracao.proxy === "nginx" &&
    ctx.configuracao.tls === "acme"
  ) {
    incluir(
      "@LINHA_CERTBOT@",
      "certificado",
      "CERTBOT_RENOVAR_HORARIO",
      "renovar-certificado.sh",
      "certificado.log",
    );
  }
  return ativas;
}

function lerModeloCron(ctx) {
  try {
    return fs.readFileSync(caminhoModeloCron(ctx), "utf8");
  } catch {
    throw falha("E_VALIDACAO", "O modelo de cron não foi encontrado.", {
      dica: "Confira o checkout em infra/servidor/cron/servidor.template.",
      documentacao: "docs/instalador.md#agendador",
    });
  }
}

function renderizarCron(ctx, ambiente, linhaTz, rotinas) {
  const valores = {
    "@MAILTO@": String(process.env.MAILTO || ambiente.MAILTO || ""),
    "@CRON_TZ_LINHA@": linhaTz,
    "@LINHA_AGENDA@": "",
    "@LINHA_BACKUP@": "",
    "@LINHA_BACKUP_PLANILHAS@": "",
    "@LINHA_ATUALIZAR@": "",
    "@LINHA_CERTBOT@": "",
  };
  for (const rotina of rotinas) {
    valores[rotina.marcador] = linhaRota(ctx, rotina);
  }
  let saida = lerModeloCron(ctx);
  for (const [marcador, valor] of Object.entries(valores)) {
    if (/[\r\n]/.test(valor)) {
      throw falha("E_VALIDACAO", "Um valor do cron tem quebra de linha.", {
        documentacao: "docs/instalador.md#agendador",
      });
    }
    saida = saida.split(marcador).join(valor);
  }
  const restante = /@[A-Z0-9_]+@/.exec(saida);
  if (restante) {
    throw falha("E_VALIDACAO", `O modelo de cron tem o marcador ${restante[0]} sem valor.`, {
      documentacao: "docs/instalador.md#agendador",
    });
  }
  if (
    !ctx.adocao &&
    rotinas.some(({ nome, tipo }) => nome === "atualizar" && tipo === "executor")
  ) {
    const projeto = ctx.caminhos.projetoCompose;
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(projeto)) {
      throw falhaPublicacao("Projeto Compose inválido para a agenda final.");
    }
    // A conta legada pode identificar o alvo sem acesso à configuração privada do Go.
    saida = `COMPOSE_PROJECT_NAME=${projeto}\n${saida}`;
  }
  return `${saida.split("\n").filter(Boolean).join("\n")}\n`;
}

function estadoDirEfetivo(ctx, ambiente) {
  if (!Object.hasOwn(ambiente, "ESTADO_DIR")) return ctx.caminhos.estadoDir;
  const valor = ambiente.ESTADO_DIR;
  if (!valor?.trim()) {
    throw falhaPublicacao("O ESTADO_DIR configurado está vazio.");
  }
  if (!path.isAbsolute(valor)) {
    throw falha(
      "E_VALIDACAO",
      "O ESTADO_DIR configurado é relativo e seria interpretado de forma diferente pelo instalador e pelo cron.",
      {
        dica: "Configure um caminho absoluto de estado antes de repetir; a agenda anterior foi preservada.",
        documentacao: "docs/instalador.md#agendador",
      },
    );
  }
  if (valor.split("/").includes("..")) {
    // O Bash abre o caminho literal, enquanto o Node pode suprimir o componente.
    throw falhaPublicacao("O ESTADO_DIR configurado não pode conter o componente '..'.");
  }
  if (valor.startsWith(`${ctx.raiz}/`)) return valor;
  return sobRaiz(ctx.raiz, valor);
}

function formatoBackupNoDiretorio(estadoDir) {
  const arquivo = path.join(estadoDir, "formato-backup.json");
  const info = fs.lstatSync(arquivo, { throwIfNoEntry: false });
  if (!info) return "";
  if (!info.isFile() || info.isSymbolicLink()) {
    throw falha("E_VALIDACAO", "O formato de backup precisa ser um arquivo regular.", {
      documentacao: "docs/instalador.md#agendador",
    });
  }
  let dados;
  try {
    dados = JSON.parse(fs.readFileSync(arquivo, "utf8"));
  } catch {
    throw falha("E_VALIDACAO", "O formato de backup configurado é ilegível.", {
      dica: "Preserve o estado e revise o arquivo antes de repetir.",
      documentacao: "docs/instalador.md#agendador",
    });
  }
  if (dados?.versao === 1 && dados.formato === "legado") return "legado";
  if (dados?.versao === 1 && dados.formato === "go") return "go";
  throw falha("E_VALIDACAO", "O formato de backup configurado é desconhecido.", {
    dica: "Preserve o estado e revise o arquivo antes de repetir.",
    documentacao: "docs/instalador.md#agendador",
  });
}

function identidadeServico(ctx) {
  const erro = () =>
    falha(
      "E_VALIDACAO",
      "Não foi possível comprovar a identidade da conta agendada; a agenda anterior foi preservada.",
      { documentacao: "docs/instalador.md#agendador" },
    );
  if (typeof ctx.comandoExiste !== "function" || !ctx.comandoExiste("id")) throw erro();
  const uidRes = executarEtapa(ctx, "id", ["-u", String(ctx.usuarioServico)], { timeout: 15000 });
  const gidRes = executarEtapa(ctx, "id", ["-g", String(ctx.usuarioServico)], { timeout: 15000 });
  const grupos = executarEtapa(ctx, "id", ["-G", String(ctx.usuarioServico)], { timeout: 15000 });
  const uidTexto = uidRes.stdout.trim();
  const gidTexto = gidRes.stdout.trim();
  const uid = Number(uidTexto);
  const gid = Number(gidTexto);
  const gids = grupos.stdout.trim().split(/\s+/).map(Number).filter(Number.isInteger);
  if (
    uidRes.status !== 0 ||
    gidRes.status !== 0 ||
    grupos.status !== 0 ||
    !/^\d+$/.test(uidTexto) ||
    !/^\d+$/.test(gidTexto) ||
    !gids.includes(gid)
  ) {
    throw erro();
  }
  return { uid, gid, gids: new Set(gids) };
}

function executavelPelaConta(info, identidade) {
  const modo = info.mode & 0o777;
  if (info.uid === identidade.uid) return Boolean(modo & 0o100);
  if (identidade.gids.has(info.gid)) return Boolean(modo & 0o010);
  return Boolean(modo & 0o001);
}

// A primeira sonda roda antes da criação da conta, sem privilégios e sem
// grupos suplementares. A publicação repete a prova com a identidade final.
function validarNodeCron(ctx, cron, identidade, rotinas = [], envFiles = []) {
  const caminhos = [...cron.matchAll(/^PATH=([^\n]+)$/gm)].map((resultado) => resultado[1]);
  if (caminhos.length !== 1 || caminhos[0].split(":").some((p) => !path.isAbsolute(p))) {
    throw falhaPublicacao("O modelo precisa declarar um PATH do cron com diretórios absolutos.");
  }
  const fonte = `const fs = require("node:fs");
const path = require("node:path");
const [maior, menor] = process.versions.node.split(".").map(Number);
if (maior < 22 || (maior === 22 && menor < 12)) process.exit(42);
const [quantidadeEnv, validador, ...caminhos] = process.argv.slice(1);
const arquivos = caminhos.splice(0, Number(quantidadeEnv));
try {
  for (const caminho of arquivos) {
    const info = fs.lstatSync(caminho);
    if (!info.isFile() || (info.mode & 0o037) !== 0) process.exit(43);
    fs.accessSync(caminho, fs.constants.R_OK);
  }
} catch { process.exit(43); }
for (let i = 0; i < caminhos.length; i += 2) {
  const [script, log] = [caminhos[i], caminhos[i + 1]];
  try { fs.accessSync(script, fs.constants.X_OK); } catch { process.exit(44); }
  try {
    const info = fs.lstatSync(log, { throwIfNoEntry: false });
    if (info && !info.isFile()) process.exit(46);
    fs.accessSync(info ? log : path.dirname(log), fs.constants.W_OK | (info ? 0 : fs.constants.X_OK));
  } catch { process.exit(46); }
}
if (arquivos.length) {
  import(require("node:url").pathToFileURL(validador).href).then(({ validarArquivoAmbiente }) => {
    for (const caminho of arquivos) validarArquivoAmbiente(caminho);
  }).catch(() => { process.exitCode = 45; });
}`;
  const resultado = executarEtapa(
    ctx,
    "/usr/bin/setpriv",
    [
      "--reuid",
      String(identidade?.uid ?? 65534),
      "--regid",
      String(identidade?.gid ?? 65534),
      identidade ? "--init-groups" : "--clear-groups",
      "--no-new-privs",
      "--",
      "node",
      "-e",
      fonte,
      "--",
      String(envFiles.length),
      envFiles.length ? path.join(ctx.caminhos.appDir, "scripts/servidor/ambiente-seguro.mjs") : "",
      ...envFiles,
      ...rotinas.flatMap(({ script, log }) => [script, log]),
    ],
    { ambienteExclusivo: true, env: { PATH: caminhos[0] }, timeout: 15000 },
  );
  if (resultado.status === 0) return;
  if (resultado.status === 43) {
    throw falha(
      "E_VALIDACAO",
      "A conta agendada não consegue ler os arquivos de ambiente, ou suas permissões são inseguras.",
      {
        dica: "Confira a posse e use modo 0600 ou 0640, com leitura pela conta de serviço. Nenhum conteúdo desses arquivos foi exibido.",
        documentacao: "docs/instalador.md#agendador",
      },
    );
  }
  if (resultado.status === 44)
    throw falhaPublicacao("A conta agendada não consegue acessar os scripts do cron.");
  if (resultado.status === 46)
    throw falhaPublicacao("A conta agendada não consegue escrever nos logs do cron.");
  if (resultado.status === 45) {
    throw falha(
      "E_VALIDACAO",
      "O validador das rotinas não pôde aceitar os arquivos de ambiente.",
      {
        dica: "Confira o validador no checkout operacional e a sintaxe literal de app.env e ops.env; nenhum conteúdo foi exibido.",
        documentacao: "docs/instalador.md#agendador",
      },
    );
  }
  throw falha(
    "E_VALIDACAO",
    "Não foi possível comprovar Node.js 22.12 ou superior no PATH do cron com setpriv.",
    {
      dica: "Instale Node.js no PATH do cron e setpriv (util-linux). O Node privado do bootstrap não basta.",
      documentacao: "docs/instalador.md#agendador",
    },
  );
}

export function verificarRuntimeCron(ctx) {
  validarNodeCron(ctx, lerModeloCron(ctx));
}

function autoridadeDosLogs(ctx) {
  if (ctx.raiz === "/" && ctx.modoTeste !== true) {
    return typeof ctx.uid === "number" ? ctx.uid : 0;
  }
  return process.geteuid();
}

export function grupoAdministrativoComprovado(ctx, gid) {
  if (gid === 0) return true;
  try {
    const texto = fs.readFileSync(sobRaiz(ctx.raiz, "/etc/group"), "utf8");
    for (const linha of texto.split(/\r?\n/)) {
      const campos = linha.split(":");
      if (campos.length >= 3 && Number(campos[2]) === gid) {
        return ["root", "adm", "syslog"].includes(campos[0]);
      }
    }
  } catch {
    // Sem /etc/group legível não há prova do grupo administrativo.
  }
  return false;
}

export function validarDiretorioDeLog(ctx, diretorio) {
  const raiz = path.resolve(ctx.raiz || "/");
  const resolvido = path.resolve(diretorio);
  const relativo = path.relative(raiz, resolvido);
  if (
    !path.isAbsolute(diretorio) ||
    resolvido !== diretorio ||
    (raiz !== "/" &&
      (!relativo ||
        relativo === ".." ||
        relativo.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relativo)))
  ) {
    throw falhaPublicacao("Um caminho do agendador está fora da raiz de laboratório.");
  }
  const info = fs.lstatSync(diretorio, { throwIfNoEntry: false });
  if (!info) return null;
  const autoridade = autoridadeDosLogs(ctx);
  const conferir = (caminho) => {
    const atual = fs.lstatSync(caminho, { throwIfNoEntry: false });
    const grupoAdministrativo =
      raiz === "/" &&
      caminho === "/var/log" &&
      atual &&
      (atual.mode & 0o020) !== 0 &&
      grupoAdministrativoComprovado(ctx, atual.gid);
    const escritaColetiva = grupoAdministrativo ? 0o002 : 0o022;
    if (
      !atual ||
      atual.isSymbolicLink() ||
      !atual.isDirectory() ||
      atual.uid !== autoridade ||
      (atual.mode & escritaColetiva) !== 0
    ) {
      throw falhaPublicacao("Um diretório do agendador não pertence à autoridade do laboratório.");
    }
    let real;
    try {
      real = fs.realpathSync(caminho);
    } catch {
      throw falhaPublicacao("Um diretório do agendador não pertence à autoridade do laboratório.");
    }
    if (real !== caminho) {
      throw falhaPublicacao("Um diretório do agendador não pertence à autoridade do laboratório.");
    }
  };
  conferir(raiz);
  let atual = raiz;
  const partes =
    raiz === "/"
      ? resolvido.slice(1).split("/").filter(Boolean)
      : path.relative(raiz, resolvido).split(path.sep).filter(Boolean);
  for (const parte of partes) {
    atual = path.join(atual, parte);
    conferir(atual);
  }
  return info;
}

function validarLogExecutor(ctx, log) {
  const diretorio = path.dirname(log);
  const pai = validarDiretorioDeLog(ctx, diretorio);
  if (!pai) throw falhaPublicacao("O diretório de log do backup novo não existe.");
  const info = fs.lstatSync(log, { throwIfNoEntry: false });
  if (
    info &&
    (!info.isFile() ||
      info.isSymbolicLink() ||
      info.nlink !== 1 ||
      info.uid !== pai.uid ||
      (info.mode & 0o7777) !== 0o600)
  ) {
    throw falhaPublicacao(
      "O log do backup novo precisa ser um arquivo regular exclusivo, de modo 0600 e do dono do diretório.",
    );
  }
  try {
    if ((pai.mode & 0o300) !== 0o300) throw new Error();
    fs.accessSync(diretorio, fs.constants.W_OK | fs.constants.X_OK);
  } catch {
    throw falhaPublicacao("O diretório de log do backup novo não é gravável.");
  }
}

// Valida os destinos das rotinas habilitadas e o executor do laboratório.
function validarDestino(ctx, cron, rotinas, estagio) {
  const rotinasExecutor = rotinas.filter((rotina) => rotina.tipo === "executor");
  for (const rotina of rotinasExecutor) validarLogExecutor(ctx, rotina.log);
  const executor =
    estagio === "par-ativo" || estagio === "final"
      ? verificarExecutorAtivoBackup(ctx, { exigirAutomatico: estagio === "final" })
      : null;
  if (estagio === "final" && executor) validarPoliticaFinal(ctx, executor);
  for (const rotina of rotinasExecutor) {
    let observado = null;
    try {
      observado = fs.realpathSync(rotina.script);
    } catch {
      // Ausência do caminho também invalida a observação do par.
    }
    if (observado !== executor.binario) {
      throw falhaPublicacao("A referência atual mudou durante a validação do executor ativo.");
    }
  }
  const rotinasServico = rotinas.filter((rotina) => rotina.tipo !== "executor");
  if (rotinasServico.length) {
    const identidade = identidadeServico(ctx);
    for (const { script: caminho } of rotinasServico) {
      const script = path.basename(caminho);
      const info = fs.lstatSync(caminho, { throwIfNoEntry: false });
      if (!info?.isFile()) {
        throw falha("E_VALIDACAO", `O script ${script} não existe no checkout operacional.`, {
          dica: "Confira o checkout em appDir antes de repetir; a agenda anterior foi preservada.",
          documentacao: "docs/instalador.md#agendador",
        });
      }
      if (!executavelPelaConta(info, identidade)) {
        throw falha(
          "E_VALIDACAO",
          `O script ${script} não é executável pela conta agendada ${ctx.usuarioServico}.`,
          {
            dica: "Corrija as permissões do checkout operacional antes de repetir; a agenda anterior foi preservada.",
            documentacao: "docs/instalador.md#agendador",
          },
        );
      }
    }
    validarNodeCron(ctx, cron, identidade, rotinasServico, [
      ctx.caminhos.appEnv,
      ctx.caminhos.opsEnv,
    ]);
  }
  return executor;
}

function falhaPublicacao(mensagem) {
  return falha("E_VALIDACAO", mensagem, {
    dica: "Confira os arquivos do cron antes de repetir a instalação.",
    documentacao: "docs/instalador.md#agendador",
  });
}

function caminhoCronGerenciado(ctx) {
  return ctx.caminhos.cronFrequenciapp ?? sobRaiz(ctx.raiz, CAMINHO_CRON);
}

export function verificarPrecondicoesDaTroca(ctx, estagio = "transicao", opcoes = {}) {
  const legada = UNIDADES_LEGADAS.find((nome) =>
    fs.lstatSync(sobRaiz(ctx.raiz, path.join(DIRETORIO_UNIDADES, nome)), { throwIfNoEntry: false }),
  );
  if (legada) {
    throw falha(
      "E_VALIDACAO",
      `Unidade legada ${legada} encontrada; faça a migração fora do instalador.`,
      {
        dica: "Na janela autorizada, desarme e drene as rotinas antigas e retire as unidades do serviço antes de instalar o cron. O instalador não as altera.",
        documentacao: "docs/instalador.md#agendador",
      },
    );
  }

  const ambiente = ambienteDosArquivos(ctx);
  const estadoEfetivo = estadoDirEfetivo(ctx, ambiente);
  const estadoCronTransicao = opcoes.ambienteVaiExecutar ? ctx.caminhos.estadoDir : estadoEfetivo;
  if (estagio === "par-ativo") {
    const informado = ambiente.ESTADO_DIR ?? estadoEfetivo;
    if (informado !== estadoEfetivo) {
      throw falhaPublicacao("O ESTADO_DIR precisa apontar para a raiz de laboratório.");
    }
    diretorioLaboratorio(ctx, estadoEfetivo);
  } else if (
    estagio === "transicao" &&
    (ambiente.BACKUP_HABILITADO ?? "true") === "true" &&
    formatoBackupNoDiretorio(estadoCronTransicao) === "go"
  ) {
    throw falha(
      "E_VALIDACAO",
      "O formato de backup configurado é go; o cron de transição agenda o produtor legado, que recusa esse formato.",
      {
        dica: "Preserve o marcador, use o executor configurado e não substitua a agenda se a situação for inconclusiva. A agenda anterior foi preservada.",
        documentacao: "docs/instalador.md#agendador",
      },
    );
  }
  for (const dir of new Set([ctx.caminhos.estadoDir, estadoEfetivo])) {
    for (const nome of ["atualizacao-em-andamento.json", "atualizacao-manual-pendente.json"]) {
      if (fs.lstatSync(path.join(dir, nome), { throwIfNoEntry: false })) {
        throw falha("E_VALIDACAO", "Há uma atualização em curso ou pendente.", {
          dica: "Confirme o término da atualização e a situação da pilha antes de retomar. Não encerre o atualizador para liberar a instalação.",
          documentacao: "docs/instalador.md#agendador",
        });
      }
    }
  }

  const caminhoCron = caminhoCronGerenciado(ctx);
  validarDiretorioGerenciado(path.dirname(caminhoCron));
  const { bytes } = lerArquivoGerenciado(caminhoCron);
  const atualizacaoAgendada = (bytes?.toString("utf8") ?? "").split("\n").some((linha) => {
    const comando = linha.trim();
    if (!comando || comando.startsWith("#") || /^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(comando))
      return false;
    return /(?:^|[\s/"'])atualizar\.sh(?:[\s"']|$)/.test(comando);
  });
  if (atualizacaoAgendada) {
    throw falha("E_VALIDACAO", "O gatilho legado de atualização ainda está armado.", {
      dica: "Na janela autorizada, desarme a atualização agendada e confirme o término de qualquer atualização já iniciada antes de instalar.",
      documentacao: "docs/instalador.md#agendador",
    });
  }
  return ambiente;
}

function validarDiretorioGerenciado(caminho) {
  const info = fs.lstatSync(caminho, { throwIfNoEntry: false });
  if (info && !info.isDirectory()) {
    throw falhaPublicacao(`O caminho ${caminho} precisa ser um diretório regular.`);
  }
}

function lerArquivoGerenciado(caminho) {
  const info = fs.lstatSync(caminho, { throwIfNoEntry: false });
  if (!info) return { bytes: null, info: null };
  if (!info.isFile()) throw falhaPublicacao(`O arquivo gerenciado ${caminho} não é regular.`);
  return { bytes: fs.readFileSync(caminho), info };
}

function gravarSeMudou(ctx, caminho, conteudo, opcoes = {}) {
  const { bytes, info } = lerArquivoGerenciado(caminho);
  const diretorio = path.dirname(caminho);
  if (bytes?.equals(Buffer.from(conteudo)) && metadadosCronValidos(info, ctx.raiz)) {
    // Os bytes podem vir de um rename seguido por falha de fsync na tentativa anterior.
    sincronizarDiretorio(diretorio, { estrita: true });
    return false;
  }
  fs.mkdirSync(diretorio, { recursive: true, mode: 0o755 });
  ctx.gravarArquivoAtomico(caminho, conteudo, {
    modo: 0o644,
    sincronizacaoEstrita: true,
    ...opcoes,
  });
  return true;
}

function conferirCorte(ctx, cron) {
  const pasta = path.dirname(cron);
  const info = validarDiretorioDeLog(ctx, pasta);
  const pai = validarDiretorioDeLog(ctx, path.dirname(pasta));
  if (!info || !(info.mode & 0o001) || !pai || !(pai.mode & 0o001)) {
    throw falhaPublicacao(
      "O diretório da agenda final precisa ser protegido e acessível à conta legada.",
    );
  }
  // Um checkout anterior não trava a invocação manual ao ver a agenda nova.
  const relativo = "scripts/servidor/backup-banco.sh";
  const referencia = fs.readFileSync(path.join(RAIZ_MODELOS, relativo));
  const arquivo = path.join(ctx.caminhos.appDir, relativo);
  const produtor = fs.lstatSync(arquivo, { throwIfNoEntry: false });
  if (
    !produtor?.isFile() ||
    produtor.size !== referencia.length ||
    fs.realpathSync(arquivo) !== arquivo ||
    !fs.readFileSync(arquivo).equals(referencia)
  ) {
    throw falhaPublicacao(
      "O produtor legado do checkout não corresponde à revisão que reconhece o cron final; atualize o checkout antes de publicar a agenda.",
    );
  }
}

const OPCOES_LOGROTATE_ADOCAO = [
  "weekly",
  "rotate 12",
  "compress",
  "delaycompress",
  "missingok",
  "notifempty",
  "copytruncate",
]
  .sort()
  .join("\n");

function semComentarioLogrotate(linha) {
  let aspas = null;
  let escape = false;
  let saida = "";
  for (const caractere of linha) {
    if (escape) {
      saida += caractere;
      escape = false;
    } else if (aspas) {
      if (caractere === "\\") escape = true;
      else if (caractere === aspas) aspas = null;
      saida += caractere;
    } else if (caractere === '"' || caractere === "'") {
      aspas = caractere;
      saida += caractere;
    } else if (caractere === "#") {
      break;
    } else {
      saida += caractere;
    }
  }
  return saida;
}

function posicaoLogrotate(texto, simbolo) {
  let aspas = null;
  let escape = false;
  for (let i = 0; i < texto.length; i += 1) {
    const caractere = texto[i];
    if (escape) escape = false;
    else if (aspas) {
      if (caractere === "\\") escape = true;
      else if (caractere === aspas) aspas = null;
    } else if (caractere === '"' || caractere === "'") aspas = caractere;
    else if (caractere === simbolo) return i;
  }
  return -1;
}

function palavrasLogrotate(texto) {
  const palavras = [];
  let atual = "";
  let aspas = null;
  let escape = false;
  const fechar = () => {
    if (atual) palavras.push(atual);
    atual = "";
  };
  for (const caractere of texto) {
    if (escape) {
      atual += caractere;
      escape = false;
    } else if (aspas) {
      if (caractere === "\\") escape = true;
      else if (caractere === aspas) aspas = null;
      else atual += caractere;
    } else if (caractere === '"' || caractere === "'") aspas = caractere;
    else if (caractere === "\\") escape = true;
    else if (/\s/.test(caractere)) fechar();
    else atual += caractere;
  }
  fechar();
  return palavras;
}

function opcoesLogrotateNormalizadas(linhas) {
  return linhas
    .map((linha) => linha.trim().replace(/\s+/g, " "))
    .filter(Boolean)
    .sort()
    .join("\n");
}

function blocosLogrotate(texto) {
  const blocos = [];
  let cabecalho = [];
  let padroes = [];
  let opcoes = [];
  let emBloco = false;
  let emScript = false;
  let valido = true;
  const finalizar = () => {
    if (!padroes.length) valido = false;
    else blocos.push({ padroes, opcoes: opcoesLogrotateNormalizadas(opcoes) });
    padroes = [];
    opcoes = [];
    emBloco = false;
    emScript = false;
  };
  for (const bruta of String(texto ?? "").split(/\r?\n/)) {
    const linha = semComentarioLogrotate(bruta).trim();
    if (!linha) continue;
    if (!emBloco) {
      const indice = posicaoLogrotate(linha, "{");
      if (indice < 0) {
        cabecalho.push(linha);
        continue;
      }
      const antes = linha.slice(0, indice).trim();
      if (antes) cabecalho.push(antes);
      padroes = palavrasLogrotate(cabecalho.join(" "));
      cabecalho = [];
      emBloco = true;
      opcoes = [];
      const resto = linha.slice(indice + 1).trim();
      if (resto) {
        const fecha = posicaoLogrotate(resto, "}");
        if (fecha < 0) opcoes.push(resto);
        else {
          const dentro = resto.slice(0, fecha).trim();
          if (dentro) opcoes.push(dentro);
          finalizar();
          if (resto.slice(fecha + 1).trim()) valido = false;
        }
      }
      continue;
    }
    if (emScript) {
      if (linha === "endscript") emScript = false;
      continue;
    }
    if (/^(?:postrotate|prerotate|firstaction|lastaction)(?:\s|$)/.test(linha)) {
      emScript = true;
      opcoes.push(linha.split(/\s+/)[0]);
      continue;
    }
    const fecha = posicaoLogrotate(linha, "}");
    if (fecha < 0) opcoes.push(linha);
    else {
      const antes = linha.slice(0, fecha).trim();
      if (antes) opcoes.push(antes);
      finalizar();
      if (linha.slice(fecha + 1).trim()) valido = false;
    }
  }
  if (emBloco || cabecalho.length) valido = false;
  return { blocos, valido };
}

function regexGlobLogrotate(padrao) {
  let expressao = "^";
  try {
    for (let i = 0; i < padrao.length; i += 1) {
      const caractere = padrao[i];
      if (caractere === "*") expressao += "[^/]*";
      else if (caractere === "?") expressao += "[^/]";
      else if (caractere === "[") {
        const fim = padrao.indexOf("]", i + 1);
        if (fim > i + 1) {
          let classe = padrao.slice(i + 1, fim);
          if (classe.startsWith("!")) classe = `^${classe.slice(1)}`;
          expressao += `[${classe.replace(/\\/g, "\\\\")}]`;
          i = fim;
        } else {
          expressao += "\\[";
        }
      } else if (caractere === "\\" && i + 1 < padrao.length) {
        i += 1;
        expressao += padrao[i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      } else {
        expressao += caractere.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      }
    }
    return new RegExp(`${expressao}$`);
  } catch {
    return new RegExp(`^${padrao.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
  }
}

function padraoLogrotateCasaCaminho(padrao, caminho) {
  return regexGlobLogrotate(padrao).test(caminho);
}

function segmentoLogrotatePodeCasarLog(segmento) {
  const ultimo = Math.max(
    segmento.lastIndexOf("*"),
    segmento.lastIndexOf("?"),
    segmento.lastIndexOf("]"),
  );
  if (ultimo < 0) return segmento.endsWith(".log");
  const sufixo = segmento.slice(ultimo + 1);
  return !sufixo || ".log".endsWith(sufixo);
}

function padraoSobrepoeAlvoLogrotate(padrao, alvo) {
  if (padrao === alvo.valor) return true;
  if (!alvo.glob) return padraoLogrotateCasaCaminho(padrao, alvo.valor);
  const segmentosPadrao = padrao.split("/");
  const segmentosAlvo = alvo.valor.split("/");
  if (segmentosPadrao.length !== segmentosAlvo.length) return false;
  for (let i = 0; i < segmentosAlvo.length - 1; i += 1) {
    if (!padraoLogrotateCasaCaminho(segmentosPadrao[i], segmentosAlvo[i])) return false;
  }
  return segmentoLogrotatePodeCasarLog(segmentosPadrao.at(-1) ?? "");
}

function regrasLogrotateExistentes(ctx, caminhoGerenciado) {
  const diretorio = sobRaiz(ctx.raiz, "/etc/logrotate.d");
  const infoDiretorio = fs.lstatSync(diretorio, { throwIfNoEntry: false });
  if (!infoDiretorio) return [];
  if (!infoDiretorio.isDirectory() || infoDiretorio.isSymbolicLink()) {
    throw falhaPublicacao("O diretório de logrotate do host não é regular.");
  }
  const legado = sobRaiz(ctx.raiz, DIRETORIO_LOGROTATE);
  const regras = [];
  for (const nome of fs.readdirSync(diretorio).sort()) {
    const caminho = path.join(diretorio, nome);
    if (caminho === caminhoGerenciado) continue;
    const info = fs.lstatSync(caminho, { throwIfNoEntry: false });
    if (!info) continue;
    if (info.isSymbolicLink() || !info.isFile() || info.size > 1024 * 1024) {
      throw falhaPublicacao(
        "Uma regra de logrotate existente não pôde ser conferida com segurança.",
      );
    }
    let texto;
    try {
      texto = fs.readFileSync(caminho, "utf8");
    } catch {
      throw falhaPublicacao("Uma regra de logrotate existente não pôde ser lida.");
    }
    const { blocos, valido } = blocosLogrotate(texto);
    if (!valido) {
      throw falhaPublicacao(
        "Uma regra de logrotate existente não pôde ser interpretada com segurança.",
      );
    }
    for (const bloco of blocos) regras.push({ ...bloco, caminho, legado: caminho === legado });
  }
  return regras;
}

function alvosLogrotate(ctx, rotinas) {
  const alvos = [
    { valor: `${ctx.caminhos.logDir}/*.log`, glob: true },
    ...rotinas
      .filter(({ tipo }) => tipo === "executor")
      .map(({ log }) => ({ valor: log, glob: false })),
  ];
  const vistos = new Set();
  return alvos.filter(({ valor }) => {
    if (vistos.has(valor)) return false;
    vistos.add(valor);
    return true;
  });
}

function alvosLogrotateSemSobreposicao(ctx, alvos, caminhoGerenciado) {
  if (!ctx.adocao) return alvos;
  const regras = regrasLogrotateExistentes(ctx, caminhoGerenciado);
  return alvos.filter((alvo) => {
    const sobrepostas = regras.filter((regra) =>
      regra.padroes.some((padrao) => padraoSobrepoeAlvoLogrotate(padrao, alvo)),
    );
    if (!sobrepostas.length) return true;
    if (
      sobrepostas.length === 1 &&
      sobrepostas[0].legado &&
      sobrepostas[0].opcoes === OPCOES_LOGROTATE_ADOCAO
    ) {
      return false;
    }
    throw falha(
      "E_VALIDACAO",
      "A rotação existente de logs sobrepõe os logs da adoção sem cobertura legada compatível.",
      {
        dica: "Preserve as regras existentes e reconcilie a rotação de logs antes de repetir; cron e logrotate não foram publicados.",
        documentacao: "docs/instalador.md#adotar-a-manutenção-de-uma-instalação-existente",
      },
    );
  });
}

function conteudoLogrotate(ctx, alvos) {
  if (ctx.adocao && /[?*\[\]"\\]/.test(ctx.caminhos.logDir)) {
    throw falhaPublicacao(
      "O diretório de logs não pode ser representado com segurança no logrotate.",
    );
  }
  if (!alvos.length) return "";
  const caminhos = alvos.map(({ valor }) =>
    ctx.adocao && /\s|'/u.test(valor) ? `"${valor}"` : valor,
  );
  return `${caminhos.join("\n")} {\n    weekly\n    rotate 12\n    compress\n    delaycompress\n    missingok\n    notifempty\n    copytruncate\n}\n`;
}

function conferirLogrotate(ctx, rotinas) {
  const caminho = sobRaiz(
    ctx.raiz,
    ctx.adocao ? `${DIRETORIO_LOGROTATE}-${ctx.adocao.projeto}` : DIRETORIO_LOGROTATE,
  );
  validarDiretorioGerenciado(path.dirname(caminho));
  if (ctx.adocao) {
    validarDiretorioDeLog(ctx, path.dirname(path.dirname(caminho)));
    validarDiretorioDeLog(ctx, path.dirname(caminho));
  }
  const { bytes, info } = lerArquivoGerenciado(caminho);
  const alvos = alvosLogrotateSemSobreposicao(ctx, alvosLogrotate(ctx, rotinas), caminho);
  const conteudo = conteudoLogrotate(ctx, alvos);
  if (
    ctx.adocao &&
    bytes &&
    (!metadadosCronValidos(info, ctx.raiz) || !bytes.equals(Buffer.from(conteudo)))
  ) {
    throw falhaPublicacao(
      "O destino do logrotate já pertence a outra configuração ou não tem custódia válida.",
    );
  }
  return { caminho, conteudo };
}

function publicarCron(ctx, caminhoCron, anteriorCron, conteudoCron, rotinas, volta = false) {
  const logrotate = conferirLogrotate(ctx, rotinas);
  if (anteriorCron && !anteriorCron.equals(Buffer.from(conteudoCron))) {
    const recibo = path.join(ctx.caminhos.estadoDir, "cron-anterior.txt");
    validarDiretorioGerenciado(path.dirname(recibo));
    lerArquivoGerenciado(recibo);
    garantirDiretorio(ctx.caminhos.estadoDir, 0o700);
    ctx.gravarArquivoAtomico(recibo, anteriorCron, { modo: 0o600, sincronizacaoEstrita: true });
  }

  const gravarLogrotate = () => {
    try {
      return gravarSeMudou(ctx, logrotate.caminho, logrotate.conteudo, {
        sobrescrever: !ctx.adocao,
      });
    } catch (erro) {
      if (!ctx.adocao || erro.code !== "EEXIST") throw erro;
      throw falhaPublicacao(
        "O destino do logrotate foi ocupado por outra configuração durante a publicação.",
      );
    }
  };
  // Na volta, não descarte a evidência da agenda Go antes de publicar o Bash.
  const alterouLogrotate = volta ? false : gravarLogrotate();
  let alterouCron;
  try {
    alterouCron = gravarSeMudou(ctx, caminhoCron, conteudoCron, {
      sobrescrever: (!ctx.adocao && !volta) || Boolean(anteriorCron),
    });
  } catch {
    // Uma falha de sincronização pode vir depois do rename.
    throw falha(
      "E_VALIDACAO",
      "Não foi possível confirmar a publicação do cron; o arquivo pode já ter sido trocado.",
      {
        dica: "Confira o destino e a cópia cron-anterior.txt (quando disponível) antes de repetir. Nenhum timer ou serviço antigo foi alterado.",
        documentacao: "docs/instalador.md#agendador",
      },
    );
  }
  return { alterouCron, alterouLogrotate: volta ? gravarLogrotate() : alterouLogrotate };
}

function conferirParDaVolta(ctx, ambiente) {
  const cfg = lerParAtivo(ctx)?.configuracao;
  const { projetoCompose, appDir, configDir, appEnv, opsEnv, identidade } = ctx.caminhos;
  if (
    !cfg ||
    cfg.projeto !== projetoCompose ||
    cfg.diretorioCompose !== appDir ||
    cfg.arquivoEnvCompose !== appEnv ||
    cfg.arquivoEnvOperacao !== opsEnv ||
    (ambiente.COMPOSE_PROJECT_NAME ?? projetoCompose) !== projetoCompose ||
    (ambiente.COMPOSE_DIR || ambiente.APP_DIR || appDir) !== appDir ||
    (ambiente.SERVIDOR_CONFIG_DIR ?? configDir) !== configDir ||
    (ambiente.SERVIDOR_IDENTIDADE_ARQUIVO || identidade) !== identidade ||
    (ambiente.BACKUP_MODO || "compose") !== "compose" ||
    (ambiente.SERVIDOR_SERVICO_DB ?? "db") !== cfg.servicoBanco ||
    (ambiente.POSTGRES_DB || "frequencia") !== cfg.nomeBanco ||
    (ambiente.DOCKER_HOST || "unix:///var/run/docker.sock") !== "unix:///var/run/docker.sock" ||
    (ambiente.DOCKER_CONTEXT || "default") !== "default" ||
    ambiente.DOCKER_CONFIG
  )
    throw falhaPublicacao(
      "O par ativo e o produtor legado não correspondem ao mesmo alvo Compose.",
    );
  if (cfg.atualizacao?.habilitada !== false || cfg.atualizacao?.permitirMigracoes !== false)
    throw falhaPublicacao(
      "Desative a atualização e as migrações no par do executor antes da volta.",
    );
}

function autoridadeTravaLegada(ctx, ambiente, uid) {
  const { caminhos } = ctx;
  const literal = ambiente.SERVIDOR_LOCK_DIR ?? sobRaiz(ctx.raiz, "/var/lock/frequenciapp");
  let lockDir;
  try {
    if (!path.isAbsolute(literal) || path.resolve(literal) !== literal) throw new Error();
    lockDir = fs.realpathSync(literal);
    const relativo = path.relative(ctx.raiz, lockDir);
    if (
      !relativo ||
      relativo === ".." ||
      relativo.startsWith("../") ||
      fs.realpathSync(caminhos.lockDir) !== lockDir ||
      (ambiente.SERVIDOR_IDENTIDADE_ARQUIVO || caminhos.identidade) !== caminhos.identidade ||
      (ambiente.COMPOSE_PROJECT_NAME ?? caminhos.projetoCompose) !== caminhos.projetoCompose
    )
      throw new Error();
  } catch {
    throw falhaPublicacao("A autoridade da trava legada diverge do produtor deste projeto.");
  }
  return {
    lockDir,
    ...lerIdentidadeDaTravaLegada(caminhos.identidade, caminhos.projetoCompose, uid),
  };
}

function publicarVolta(ctx, caminhoCron, anteriorCron, conteudoCron, rotinas, linhaTz, ambiente) {
  const { uid } = identidadeServico(ctx);
  const autoridade = autoridadeTravaLegada(ctx, ambiente, uid);
  return sobTravaLegada(
    { ...ctx, caminhos: { ...ctx.caminhos, lockDir: autoridade.lockDir } },
    (verificarTravaLegada) =>
      protegerRetiradaDoCronFinal(ctx, (verificarTravaGo) => {
        conferirRotinasLegadas(ctx, { volta: true });
        const atual = verificarPrecondicoesDaTroca(ctx, "transicao");
        conferirParDaVolta(ctx, atual);
        const rotinasAtuais = rotinasAtivas(ctx, atual, "transicao");
        const { bytes } = lerArquivoGerenciado(caminhoCron);
        if (
          JSON.stringify(autoridadeTravaLegada(ctx, atual, uid)) !== JSON.stringify(autoridade) ||
          renderizarCron(ctx, atual, linhaTz, rotinasAtuais) !== conteudoCron ||
          !(bytes?.equals(anteriorCron ?? Buffer.alloc(0)) ?? !anteriorCron)
        )
          throw falhaPublicacao("O alvo ou a agenda mudou durante a preparação da volta.");
        verificarTravaLegada();
        verificarTravaGo();
        return publicarCron(ctx, caminhoCron, bytes, conteudoCron, rotinas, true);
      }),
    autoridade,
  );
}

function publicarFinalComLegado(
  ctx,
  caminhoCron,
  anteriorCron,
  conteudoCron,
  linhaTz,
  ambiente,
  formato,
  publicar,
) {
  if (Buffer.byteLength(conteudoCron) > 1024 * 1024) {
    throw falhaPublicacao("A agenda final excede o limite de leitura do produtor legado.");
  }
  const { uid } = identidadeServico(ctx);
  const autoridade = autoridadeTravaLegada(ctx, ambiente, uid);
  const estadoDir = estadoDirEfetivo(ctx, ambiente);
  return sobTravaLegada(
    { ...ctx, caminhos: { ...ctx.caminhos, lockDir: autoridade.lockDir } },
    (verificarTravaLegada) => {
      conferirRotinasLegadas(ctx, { finalPadrao: true });
      const atual = verificarPrecondicoesDaTroca(ctx, "final");
      const rotinas = rotinasAtivas(ctx, atual, "final");
      const { bytes } = lerArquivoGerenciado(caminhoCron);
      if (
        JSON.stringify(autoridadeTravaLegada(ctx, atual, uid)) !== JSON.stringify(autoridade) ||
        estadoDirEfetivo(ctx, atual) !== estadoDir ||
        formatoBackupNoDiretorio(estadoDir) !== formato ||
        renderizarCron(ctx, atual, linhaTz, rotinas) !== conteudoCron ||
        !(bytes?.equals(anteriorCron ?? Buffer.alloc(0)) ?? !anteriorCron)
      ) {
        throw falhaPublicacao("O alvo ou a agenda mudou durante a preparação do cron final.");
      }
      conferirCorte(ctx, caminhoCron);
      verificarTravaLegada();
      return publicar();
    },
    autoridade,
  );
}

export function executar(ctx) {
  const estagio = estagioCronDeclarado(ctx);
  if (estagio === "par-ativo") validarEstagioLaboratorio(ctx);
  if (["controlador", "completo"].includes(ctx.configuracao.perfil)) {
    return {
      estado: "pulada",
      acoes: [acao("As rotinas do controlador são instaladas na etapa controlador", null, false)],
      avisos: [
        avisoEtapa(
          "A_AGENDADOR_CONTROLADOR",
          "O perfil com controlador usa as entradas estáveis em cron.",
          "docs/controlador-manutencao.md#rotinas-estáveis",
        ),
      ],
      detalhes: { semMudancas: true, agendador: "cron" },
    };
  }
  if (ctx.configuracao?.agendador !== undefined) throw erroAgendadorRemovido();
  const ambiente = verificarPrecondicoesDaTroca(ctx, estagio);
  validarCron(ctx);
  const iniciador = iniciadorCron(ctx);
  const observacao = verificarCronAtivo(ctx, iniciador);
  const linhaTz = linhaCronTz(ctx, ambiente, iniciador, observacao);
  const fuso = conferirFuso(ctx, ambiente, Boolean(linhaTz));
  const avisos = [...fuso.avisos];
  if (ctx.configuracao.habilitarAtualizacoes && estagio !== "final") {
    avisos.push(
      avisoEtapa(
        "A_ATUALIZACAO_ADIADA",
        "A atualização automática agendada entra em etapa posterior e não é instalada por este estágio.",
        "docs/instalador.md#agendador",
      ),
    );
  }

  const caminhoCron = caminhoCronGerenciado(ctx);
  if (ctx.adocao) conferirCorte(ctx, caminhoCron);
  const rotinas = rotinasAtivas(ctx, ambiente, estagio);
  const conteudoCron = renderizarCron(ctx, ambiente, linhaTz, rotinas);
  if (ctx.adocao && Buffer.byteLength(conteudoCron) > 1024 * 1024) {
    throw falhaPublicacao("A agenda adotada excede o limite de leitura do produtor legado.");
  }
  const executor = validarDestino(ctx, conteudoCron, rotinas, estagio);
  validarDiretorioGerenciado(path.dirname(caminhoCron));
  const { bytes: anteriorCron, info: infoAnterior } = lerArquivoGerenciado(caminhoCron);
  if (ctx.adocao && anteriorCron) {
    const previstos = new Set(comandosDaAgenda(conteudoCron));
    if (
      !metadadosCronValidos(infoAnterior, ctx.raiz) ||
      !cronFinalAdotado(ctx, anteriorCron) ||
      comandosDaAgenda(anteriorCron.toString("utf8")).some((comando) => !previstos.has(comando))
    ) {
      throw falhaPublicacao(
        "O destino do cron já pertence a outra agenda ou não tem custódia válida.",
      );
    }
  }
  if (ctx.adocao) conferirLogrotate(ctx, rotinas);
  if (ctx.simular) {
    return {
      estado: "concluida",
      avisos,
      acoes: [
        acao("Confere o par ativo e simula a publicação do cron sem gravar arquivos", null, false),
      ],
      detalhes: {
        estagio,
        cronArquivo: caminhoCron,
        projeto: ctx.caminhos.projetoCompose,
        simulado: true,
      },
    };
  }
  const formatoFinalPadrao =
    !ctx.adocao && estagio === "final"
      ? formatoBackupNoDiretorio(estadoDirEfetivo(ctx, ambiente))
      : null;
  const finalComLegado =
    formatoFinalPadrao === "legado" ||
    (formatoFinalPadrao === "" && fs.existsSync(ctx.caminhos.identidade));
  const publicar = () => publicarCron(ctx, caminhoCron, anteriorCron, conteudoCron, rotinas);
  const { alterouCron, alterouLogrotate } = ctx.adocao
    ? sobTravaLegada(ctx, (verificarTravaLegada) =>
        protegerRetiradaDoCronFinal(ctx, (verificarTravaGo) => {
          reconferirAutoridadeAdocao(ctx);
          const atual = validarDestino(ctx, conteudoCron, rotinas, estagio);
          conferirRotinasLegadas(ctx);
          reconferirAutoridadeAdocao(ctx);
          const ambienteAtual = verificarPrecondicoesDaTroca(ctx, estagio);
          conferirCorte(ctx, caminhoCron);
          const rotinasAtuais = rotinasAtivas(ctx, ambienteAtual, estagio);
          const { bytes, info } = lerArquivoGerenciado(caminhoCron);
          if (
            atual.versaoId !== executor.versaoId ||
            atual.configSha256 !== executor.configSha256 ||
            atual.binarioSha256 !== executor.binarioSha256 ||
            JSON.stringify(atual.banco) !== JSON.stringify(executor.banco) ||
            renderizarCron(ctx, ambienteAtual, linhaTz, rotinasAtuais) !== conteudoCron ||
            (bytes && !metadadosCronValidos(info, ctx.raiz)) ||
            !(bytes?.equals(anteriorCron ?? Buffer.alloc(0)) ?? !anteriorCron)
          ) {
            throw falhaPublicacao("O par ou a agenda mudou durante a preparação do cron.");
          }
          verificarTravaLegada();
          verificarTravaGo();
          return publicar();
        }),
      )
    : finalComLegado
      ? publicarFinalComLegado(
          ctx,
          caminhoCron,
          anteriorCron,
          conteudoCron,
          linhaTz,
          ambiente,
          formatoFinalPadrao,
          publicar,
        )
      : estagio === "transicao" && (ctx.retirandoCronFinal || retirandoCronFinal(ctx))
        ? publicarVolta(ctx, caminhoCron, anteriorCron, conteudoCron, rotinas, linhaTz, ambiente)
        : publicar();
  const alterou = alterouCron || alterouLogrotate;
  const acoes = [
    acao(
      estagio === "final"
        ? "Instala as rotinas do FrequenciApp no cron final com o executor"
        : estagio === "par-ativo"
          ? "Instala as rotinas do FrequenciApp no cron com o backup do executor"
          : "Instala as rotinas do FrequenciApp no cron de transição",
      null,
      alterouCron,
    ),
  ];
  if (alterouLogrotate) {
    acoes.push(acao("Instala a rotação de logs das rotinas", null, true));
  }
  if (!alterou) {
    acoes.push(acao("As rotinas do FrequenciApp já estão no cron", null, false));
  }

  return {
    estado: "concluida",
    acoes,
    avisos,
    detalhes: {
      semMudancas: !alterou,
      agendador: "cron",
      estagio,
      backup: estagio === "transicao" ? "legado" : "executor",
      executor: executor
        ? {
            diretorio: executor.diretorio,
            versaoId: executor.versaoId,
            revisao: executor.revisao,
            binario: executor.binario,
          }
        : null,
      fuso,
      atualizacoes: estagio === "final",
      certificado: rotinas.some((rotina) => rotina.nome === "certificado"),
      cronArquivo: caminhoCron,
      linhas: conteudoCron.split("\n").filter(Boolean).length,
    },
  };
}
