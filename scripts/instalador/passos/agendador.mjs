// Gera o cron de transição do FrequenciApp: somente executáveis já existentes no host.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalizarHorarioCron } from "../../servidor/controlador/horario-cron.mjs";
import { prepararArquivoAtomico } from "../estado.mjs";
import {
  acao,
  avisoEtapa,
  executarEtapa,
  falha,
  garantirDiretorio,
  lerEnv,
  sobRaiz,
} from "./contexto.mjs";
import {
  CAMINHO_CRON,
  iniciadorCron,
  metadadosCronValidos,
  observarCron,
  SYSTEMCTL_EFETIVO,
} from "./cron-host.mjs";

export const id = "agendador";
export const titulo = "Agenda as rotinas em cron";
export const limiteSegundos = 600;

const PREFIXO = "frequenciapp";
const ATUALIZADOR_LEGADO = `${PREFIXO}-atualizar.service`;
const TIMER_ATUALIZADOR = `${PREFIXO}-atualizar.timer`;
const DIRETORIO_UNIDADES = "/etc/systemd/system";
const DIRETORIO_LOGROTATE = "/etc/logrotate.d/frequenciapp";
const RAIZ_MODELOS = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));

// Inventário fechado de unidades legadas gerenciadas na reaplicação.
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
]);

function erroAgendadorRemovido() {
  return falha("E_USO", "A opção --agendador foi removida; o instalador agenda somente em cron.", {
    dica: "Remova a opção --agendador e repita o comando.",
    documentacao: "docs/instalador.md#agendador",
  });
}

// Fixa a escolha para esta aplicação: sempre cron, sem compilação no preflight.
export function preparar(ctx) {
  if (ctx.configuracao?.agendador !== undefined) throw erroAgendadorRemovido();
  return { tipo: "cron" };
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
  for (const caminho of [ctx.caminhos.appEnv, ctx.caminhos.opsEnv]) {
    let texto;
    try {
      texto = fs.readFileSync(caminho, "utf8");
    } catch {
      continue;
    }
    const { mapa } = lerEnv(texto);
    for (const [chave, valor] of mapa) {
      if (chave !== "BACKUP_PLANILHAS_HABILITADO" || ambiente[chave] !== "false")
        ambiente[chave] = valor;
    }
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
  if (observacao.estado === "ativo") return observacao.pid;
  if (observacao.estado === "ambiguo")
    throw falhaDrenagem("Há mais de uma instância de cron ativa.");
  if (observacao.estado === "inconclusivo") {
    throw falhaDrenagem(
      `Estado do daemon de cron inconclusivo${observacao.servico ? ` (${observacao.servico})` : ""}.`,
    );
  }
  throw falhaDrenagem("Não foi possível comprovar um serviço de cron ativo no iniciador do host.");
}

function identidadeBinarioCron(ctx, pid) {
  const caminho = sobRaiz(ctx.raiz, `/proc/${pid}/exe`);
  try {
    const info = fs.statSync(caminho);
    const alvo = fs.readlinkSync(caminho).replace(/ \(deleted\)$/, "");
    if (info.isFile() && ["cron", "crond"].includes(path.basename(alvo))) {
      return { caminho, dev: info.dev, ino: info.ino };
    }
  } catch {
    // O processo pode ter terminado ou mudado enquanto era observado.
  }
  throw falhaDrenagem(
    "Não foi possível identificar o executável em uso pelo daemon de cron ativo.",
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
  throw falhaDrenagem(
    "A zona de CRON_TZ não corresponde a um fuso instalado em /usr/share/zoneinfo.",
  );
}

function linhaCronTz(ctx, ambiente, iniciador) {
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
  const pid = verificarCronAtivo(ctx, iniciador);
  const binario = identidadeBinarioCron(ctx, pid);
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
  const pidAtual = verificarCronAtivo(ctx, iniciador);
  const atual = identidadeBinarioCron(ctx, pidAtual);
  if (pid !== pidAtual || binario.dev !== atual.dev || binario.ino !== atual.ino) {
    throw falhaDrenagem("O daemon de cron mudou durante a sondagem do fuso.");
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

function linhaRota(ctx, horario, script, log) {
  if (!/^\S+$/.test(String(ctx.usuarioServico ?? ""))) {
    throw falha("E_VALIDACAO", "A conta de serviço do cron é inválida.", {
      documentacao: "docs/instalador.md#agendador",
    });
  }
  return `${horario} ${ctx.usuarioServico} "${path.join(ctx.caminhos.appDir, "scripts", "servidor", script)}" >>"${path.join(ctx.caminhos.logDir, log)}" 2>&1`;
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

function montarLinhas(ctx, ambiente) {
  const horario = (nome, chave) =>
    validarHorario(nome, ambiente[chave] || HORARIOS_PADRAO.get(nome));
  const linhas = {
    "@LINHA_AGENDA@": "",
    "@LINHA_BACKUP@": "",
    "@LINHA_BACKUP_PLANILHAS@": "",
    "@LINHA_ATUALIZAR@": "",
    "@LINHA_CERTBOT@": "",
  };
  if (ambiente.AGENDA_HABILITADA !== "false") {
    linhas["@LINHA_AGENDA@"] = linhaRota(
      ctx,
      horario("agenda", "AGENDA_HORARIO"),
      "agenda.sh",
      "agenda.log",
    );
  }
  if (ambiente.BACKUP_HABILITADO !== "false") {
    // Cron de transição: o produtor do banco continua sendo o script legado já
    // existente no host; nenhum binário novo é agendado neste estágio.
    linhas["@LINHA_BACKUP@"] = linhaRota(
      ctx,
      horario("backup-banco", "BACKUP_HORARIO"),
      "backup-banco.sh",
      "backup.log",
    );
  }
  if (ambiente.BACKUP_PLANILHAS_HABILITADO === "true") {
    linhas["@LINHA_BACKUP_PLANILHAS@"] = linhaRota(
      ctx,
      horario("backup-planilhas", "BACKUP_PLANILHAS_HORARIO"),
      "backup-planilhas.sh",
      "backup-planilhas.log",
    );
  }
  if (ctx.configuracao.proxy === "nginx" && ctx.configuracao.tls === "acme") {
    linhas["@LINHA_CERTBOT@"] = linhaRota(
      ctx,
      horario("certificado", "CERTBOT_RENOVAR_HORARIO"),
      "renovar-certificado.sh",
      "certificado.log",
    );
  }
  return linhas;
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

function renderizarCron(ctx, ambiente, linhaTz) {
  const valores = {
    "@MAILTO@": String(process.env.MAILTO || ambiente.MAILTO || ""),
    "@CRON_TZ_LINHA@": linhaTz,
    ...montarLinhas(ctx, ambiente),
  };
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
  return `${saida.split("\n").filter(Boolean).join("\n")}\n`;
}

function estadoDirEfetivo(ctx, ambiente) {
  if (!Object.hasOwn(ambiente, "ESTADO_DIR")) return ctx.caminhos.estadoDir;
  const valor = ambiente.ESTADO_DIR;
  if (!valor?.trim()) {
    throw falhaDrenagem("O ESTADO_DIR configurado está vazio.");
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
  if (valor.startsWith(`${ctx.raiz}/`)) return valor;
  return sobRaiz(ctx.raiz, valor);
}

function formatoBackupConfigurado(ctx, ambiente) {
  const arquivo = path.join(estadoDirEfetivo(ctx, ambiente), "formato-backup.json");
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
function validarNodeCron(ctx, cron, identidade, scripts = [], envFiles = []) {
  const caminhos = [...cron.matchAll(/^PATH=([^\n]+)$/gm)].map((resultado) => resultado[1]);
  if (caminhos.length !== 1 || caminhos[0].split(":").some((p) => !path.isAbsolute(p))) {
    throw falhaDrenagem("O modelo precisa declarar um PATH do cron com diretórios absolutos.");
  }
  const fonte = `const fs = require("node:fs");
const [maior, menor] = process.versions.node.split(".").map(Number);
if (maior < 22 || (maior === 22 && menor < 12)) process.exit(42);
const [quantidadeEnv, validador, ...caminhos] = process.argv.slice(1);
const arquivos = caminhos.slice(0, Number(quantidadeEnv));
try {
  for (const caminho of arquivos) {
    const info = fs.statSync(caminho);
    if (!info.isFile() || (info.mode & 0o037) !== 0) process.exit(43);
    fs.accessSync(caminho, fs.constants.R_OK);
  }
} catch { process.exit(43); }
try {
  for (const caminho of caminhos.slice(Number(quantidadeEnv))) fs.accessSync(caminho, fs.constants.X_OK);
} catch { process.exit(44); }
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
      ...scripts,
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
    throw falhaDrenagem("A conta agendada não consegue acessar os scripts do cron.");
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

// Valida os scripts habilitados e o marcador lido pelo produtor legado.
function validarDestino(ctx, ambiente, cron) {
  const exigidos = [];
  if (ambiente.AGENDA_HABILITADA !== "false") exigidos.push("agenda.sh");
  if (ambiente.BACKUP_HABILITADO !== "false") exigidos.push("backup-banco.sh");
  if (ambiente.BACKUP_PLANILHAS_HABILITADO === "true") exigidos.push("backup-planilhas.sh");
  if (ctx.configuracao.proxy === "nginx" && ctx.configuracao.tls === "acme") {
    exigidos.push("renovar-certificado.sh");
  }
  if (exigidos.length) {
    const identidade = identidadeServico(ctx);
    const caminhos = exigidos.map((script) =>
      path.join(ctx.caminhos.appDir, "scripts", "servidor", script),
    );
    for (const caminho of caminhos) {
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
    validarNodeCron(ctx, cron, identidade, caminhos, [ctx.caminhos.appEnv, ctx.caminhos.opsEnv]);
  }
  if (exigidos.includes("backup-banco.sh") && formatoBackupConfigurado(ctx, ambiente) === "go") {
    throw falha(
      "E_VALIDACAO",
      "O formato de backup configurado é go; o cron de transição agenda o produtor legado, que recusa esse formato.",
      {
        dica: "Trate a migração do formato na janela de corte; a agenda anterior foi preservada.",
        documentacao: "docs/instalador.md#agendador",
      },
    );
  }
}

const TIMERS_LEGADOS = [
  `${PREFIXO}-agenda.timer`,
  `${PREFIXO}-backup-banco.timer`,
  `${PREFIXO}-backup-planilhas.timer`,
  TIMER_ATUALIZADOR,
  `${PREFIXO}-certificado.timer`,
  `${PREFIXO}-manutencao-backup.timer`,
];

function erroTimerInconclusivo(nome) {
  const tipo = nome.endsWith(".timer") ? "timer" : "serviço";
  return falha("E_VALIDACAO", `Não foi possível comprovar o estado do ${tipo} ${nome}.`, {
    dica: "O cron não foi trocado. Se o desarme já começou, confira os timers e os fragmentos antes de retomar.",
    documentacao: "docs/instalador.md#agendador",
  });
}

function consultarTimer(ctx, nome) {
  const resultado = executarEtapa(
    ctx,
    SYSTEMCTL_EFETIVO,
    ["show", nome, "--property=LoadState,ActiveState", "--value"],
    { timeout: 10000 },
  );
  const linhas = String(resultado.stdout ?? "")
    .split("\n")
    .map((linha) => linha.trim())
    .filter(Boolean);
  if (resultado.status !== 0 || linhas.length < 2) throw erroTimerInconclusivo(nome);
  const [carga, atividade] = linhas;
  if (
    !["loaded", "not-found", "masked"].includes(carga) ||
    ![
      "inactive",
      "failed",
      "active",
      "activating",
      "deactivating",
      "reloading",
      "refreshing",
      "maintenance",
    ].includes(atividade)
  )
    throw erroTimerInconclusivo(nome);
  return { carga, atividade };
}

function timerHabilitado(ctx, nome) {
  const resultado = executarEtapa(ctx, SYSTEMCTL_EFETIVO, ["is-enabled", nome], {
    timeout: 10000,
  });
  const texto = String(resultado.stdout ?? "").trim();
  if (
    resultado.status === 0 &&
    ["enabled", "enabled-runtime", "linked", "linked-runtime"].includes(texto)
  ) {
    return true;
  }
  if ((resultado.status === 0 && ["static", "masked"].includes(texto)) || texto === "disabled") {
    return false;
  }
  throw erroTimerInconclusivo(nome);
}

const SERVICOS_LEGADOS = [
  ...TIMERS_LEGADOS.map((nome) => nome.replace(/\.timer$/, ".service")),
  `${PREFIXO}-manutencao-backup-entrada.service`,
];

// Fase de inspeção: consulta timers e serviços sem mutar nada. Qualquer
// resposta inconclusiva recusa aqui, antes da primeira alteração.
function inspecionarLegados(ctx) {
  const inspecao = new Map();
  for (const nome of [...TIMERS_LEGADOS, ...SERVICOS_LEGADOS]) {
    const estado = consultarTimer(ctx, nome);
    const habilitado =
      nome.endsWith(".timer") && estado.carga === "loaded" ? timerHabilitado(ctx, nome) : false;
    inspecao.set(nome, { ...estado, habilitado });
  }
  return inspecao;
}

function falhaDrenagem(mensagem) {
  return falha("E_VALIDACAO", mensagem, {
    dica: "O arquivo cron não foi trocado. Se o desarme já começou, confira os timers e fragmentos no gerenciador antes de retomar.",
    documentacao: "docs/instalador.md#agendador",
  });
}

function falhaAtualizador() {
  return falha("E_VALIDACAO", "Há uma atualização em curso, pendente ou com estado inconclusivo.", {
    dica: "Confirme o término da atualização e a situação da pilha antes de retomar. Se os timers já foram desarmados, confira a agenda. Não encerre o atualizador para liberar a instalação.",
    documentacao: "docs/instalador.md#agendador",
  });
}

function verificarMarcadoresAtualizacao(ctx, ambiente) {
  for (const dir of new Set([ctx.caminhos.estadoDir, estadoDirEfetivo(ctx, ambiente)])) {
    for (const nome of ["atualizacao-em-andamento.json", "atualizacao-manual-pendente.json"]) {
      if (fs.lstatSync(path.join(dir, nome), { throwIfNoEntry: false })) throw falhaAtualizador();
    }
  }
}

function verificarAtualizadorParado(estado, jobs) {
  // Uma falha do serviço não comprova a conclusão de efeitos já enviados ao Docker.
  if (
    estado.atividade !== "inactive" ||
    jobs.some(({ unidade }) => unidade === ATUALIZADOR_LEGADO)
  ) {
    throw falhaAtualizador();
  }
}

function verificarGatilhosAtualizador(cron, timer, jobs) {
  const cronDeAtualizacao = (cron ?? "").split("\n").some((linha) => {
    const texto = linha.trim();
    if (!texto || texto.startsWith("#") || /^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(texto)) return false;
    return /(?:^|[\s/"'])atualizar\.sh(?:[\s"']|$)/.test(texto);
  });
  if (
    cronDeAtualizacao ||
    (timer && (!unidadeParada(timer) || timer.habilitado)) ||
    jobs.some(({ unidade }) => unidade === TIMER_ATUALIZADOR)
  ) {
    throw falha("E_VALIDACAO", "O gatilho legado de atualização ainda está armado.", {
      dica: "Na janela autorizada, desarme somente a atualização agendada e confirme a conclusão de qualquer atualização já iniciada antes de reaplicar.",
      documentacao: "docs/instalador.md#agendador",
    });
  }
}

export function verificarAtualizacaoAntesDaTroca(ctx, iniciador) {
  verificarMarcadoresAtualizacao(ctx, ambienteDosArquivos(ctx));
  const cron = lerArquivoGerenciado(ctx.caminhos.cronFrequenciapp).texto;
  if (iniciador === "systemd") {
    const jobs = listarJobsLegados(ctx);
    const timer = consultarTimer(ctx, TIMER_ATUALIZADOR);
    verificarGatilhosAtualizador(
      cron,
      {
        ...timer,
        habilitado: timer.carga === "loaded" && timerHabilitado(ctx, TIMER_ATUALIZADOR),
      },
      jobs,
    );
    verificarAtualizadorParado(consultarTimer(ctx, ATUALIZADOR_LEGADO), jobs);
  } else {
    verificarGatilhosAtualizador(cron, null, []);
  }
}

// Fase de mutação, somente sobre a inspeção concluída: primeiro desarma os
// timers e os reconfere; só depois consulta os serviços outra vez (um disparo
// entre a inspeção e a parada do timer aparece aqui), para cada um ativo e
// reconferir a ausência de execução antes de publicar.
function drenarInspecionados(ctx, inspecao) {
  const drenados = [];
  const ativa = (estado) => !unidadeParada(estado);
  for (const nome of TIMERS_LEGADOS) {
    const estado = inspecao.get(nome);
    if (!estado || !(ativa(estado) || estado.habilitado)) continue;
    const parada = executarEtapa(ctx, SYSTEMCTL_EFETIVO, ["disable", "--now", nome], {
      timeout: 30000,
    });
    if (parada.status !== 0) {
      throw falhaDrenagem(`Não foi possível parar o timer ${nome} antes de publicar o cron.`);
    }
    const depois = consultarTimer(ctx, nome);
    if (ativa(depois) || (depois.carga === "loaded" && timerHabilitado(ctx, nome))) {
      throw falhaDrenagem(
        `O timer ${nome} continua ativo ou habilitado; o cron anterior foi preservado.`,
      );
    }
    drenados.push(nome);
  }
  for (const nome of SERVICOS_LEGADOS) {
    let estado = consultarTimer(ctx, nome);
    if (nome === ATUALIZADOR_LEGADO) {
      verificarAtualizadorParado(estado, []);
      continue;
    }
    if (!ativa(estado)) continue;
    const parada = executarEtapa(ctx, SYSTEMCTL_EFETIVO, ["stop", nome], { timeout: 60000 });
    if (parada.status !== 0) {
      throw falhaDrenagem(`Não foi possível parar o serviço ${nome} antes de publicar o cron.`);
    }
    estado = consultarTimer(ctx, nome);
    if (ativa(estado)) {
      throw falhaDrenagem(
        `O serviço ${nome} continua em execução; o cron anterior foi preservado.`,
      );
    }
    drenados.push(nome);
  }
  return drenados;
}

// A recarga é sempre confirmada quando há gerenciador, mesmo sem fragmentos
// restantes para remover: uma tentativa anterior pode ter removido os
// arquivos e falhado aqui, e a reaplicação precisa concluir a recarga antes
// de publicar o cron novo.
function recarregarGerenciador(ctx) {
  const resultado = executarEtapa(ctx, SYSTEMCTL_EFETIVO, ["daemon-reload"], { timeout: 60000 });
  if (resultado.status !== 0) {
    throw falhaDrenagem(
      "Não foi possível recarregar o gerenciador após remover as unidades; o cron anterior foi preservado.",
    );
  }
  return true;
}

// O gerenciador pode manter um início pendente mesmo com o serviço inativo e
// o timer desarmado. Jobs das unidades legadas são cancelados e reconferidos;
// qualquer dúvida recusa sem publicar o cron novo.
function listarJobsLegados(ctx) {
  const resultado = executarEtapa(
    ctx,
    SYSTEMCTL_EFETIVO,
    ["list-jobs", "--no-pager", "--no-legend", "--plain", "--full"],
    { timeout: 15000 },
  );
  const erro = () => falhaDrenagem("Não foi possível comprovar a fila de jobs do gerenciador.");
  if (resultado.status !== 0) throw erro();
  const jobs = [];
  for (const linha of resultado.stdout.trim().split("\n")) {
    if (!linha.trim() || linha.trim() === "No jobs running.") continue;
    const [id, unidade, tipo, estado] = linha.trim().split(/\s+/);
    if (!/^\d+$/.test(id) || !unidade || !tipo || !estado) throw erro();
    if (UNIDADES_LEGADAS.includes(unidade)) jobs.push({ id, unidade });
  }
  return jobs;
}

function cancelarJobsLegados(ctx) {
  const jobs = listarJobsLegados(ctx);
  if (jobs.some(({ unidade }) => unidade === ATUALIZADOR_LEGADO)) throw falhaAtualizador();
  for (const { id, unidade } of jobs) {
    const resultado = executarEtapa(ctx, SYSTEMCTL_EFETIVO, ["cancel", id], { timeout: 30000 });
    if (resultado.status !== 0) {
      throw falhaDrenagem(`Não foi possível cancelar o job pendente ${id} (${unidade}).`);
    }
  }
}

function verificarSemJobsPendentes(ctx) {
  const [job] = listarJobsLegados(ctx);
  if (job) throw falhaDrenagem(`Ainda há job pendente do gerenciador (${job.unidade}).`);
}

function unidadeParada(estado) {
  return ["inactive", "failed"].includes(estado.atividade);
}

function confirmarDrenagem(ctx) {
  verificarSemJobsPendentes(ctx);
  for (const nome of [...TIMERS_LEGADOS, ...SERVICOS_LEGADOS]) {
    const estado = consultarTimer(ctx, nome);
    if (nome === ATUALIZADOR_LEGADO) verificarAtualizadorParado(estado, []);
    if (
      !unidadeParada(estado) ||
      (nome.endsWith(".timer") && estado.carga === "loaded" && timerHabilitado(ctx, nome))
    ) {
      throw falhaDrenagem(`A unidade ${nome} continua em execução ou habilitada.`);
    }
  }
  verificarSemJobsPendentes(ctx);
}

function inventariarUnidadesLegadas(ctx) {
  const diretorio = sobRaiz(ctx.raiz, DIRETORIO_UNIDADES);
  validarDiretorioGerenciado(diretorio);
  const fragmentos = new Map();
  for (const nome of UNIDADES_LEGADAS) {
    const caminho = path.join(diretorio, nome);
    const info = fs.lstatSync(caminho, { throwIfNoEntry: false });
    if (!info) continue;
    if (!info.isFile() && !info.isSymbolicLink()) {
      throw falha("E_VALIDACAO", `A unidade legada ${nome} não é um arquivo regular.`, {
        dica: "Resolva o caminho manualmente antes de repetir a instalação.",
        documentacao: "docs/instalador.md#agendador",
      });
    }
    fragmentos.set(nome, { caminho, dev: info.dev, ino: info.ino });
  }
  return fragmentos;
}

function removerUnidadesLegadas(ctx, anterior) {
  const atual = inventariarUnidadesLegadas(ctx);
  for (const [nome, info] of atual) {
    const original = anterior.get(nome);
    if (!original || original.dev !== info.dev || original.ino !== info.ino) {
      throw falhaDrenagem(
        `O fragmento ${nome} mudou durante a drenagem; confira os timers antes de retomar.`,
      );
    }
  }
  const removidas = [];
  for (const [nome, { caminho }] of atual) {
    try {
      fs.unlinkSync(caminho);
    } catch {
      throw falhaDrenagem(
        `A remoção das unidades parou em ${nome}; pode haver unidades já removidas.`,
      );
    }
    removidas.push(nome);
  }
  return removidas;
}

function validarDiretorioGerenciado(caminho) {
  const info = fs.lstatSync(caminho, { throwIfNoEntry: false });
  if (info && !info.isDirectory()) {
    throw falhaDrenagem(`O caminho ${caminho} precisa ser um diretório regular.`);
  }
}

function lerArquivoGerenciado(caminho) {
  const info = fs.lstatSync(caminho, { throwIfNoEntry: false });
  if (!info) return { texto: null, info: null };
  if (!info.isFile()) throw falhaDrenagem(`O arquivo gerenciado ${caminho} não é regular.`);
  return { texto: fs.readFileSync(caminho, "utf8"), info };
}

function verificarCronSubstituivel(ctx, caminho) {
  let montagens;
  let destino;
  try {
    // O cron pode estar montado como arquivo em um diretório gravável.
    destino = fs.realpathSync(caminho);
    const lerMontagens =
      ctx.lerMontagens ?? (() => fs.readFileSync("/proc/self/mountinfo", "utf8"));
    montagens = lerMontagens().trim();
    if (!montagens) throw new Error();
  } catch {
    throw falhaDrenagem("Não foi possível confirmar que o arquivo do cron é substituível.");
  }
  const montado = montagens.split("\n").some((linha) => {
    const ponto = linha.split(" ")[4];
    return (
      ponto?.replace(/\\(040|011|012|134)/g, (_, octal) =>
        String.fromCharCode(Number.parseInt(octal, 8)),
      ) === destino
    );
  });
  if (montado)
    throw falhaDrenagem("O arquivo do cron é um ponto de montagem e não pode ser substituído.");
}

function gravarSeMudou(ctx, caminho, conteudo) {
  const { texto, info } = lerArquivoGerenciado(caminho);
  if (texto === conteudo && metadadosCronValidos(info, ctx.raiz)) return false;
  garantirDiretorio(path.dirname(caminho), 0o755);
  ctx.gravarArquivoAtomico(caminho, conteudo, { modo: 0o644 });
  return true;
}

function conteudoLogrotate(ctx) {
  return `${ctx.caminhos.logDir}/*.log {\n    weekly\n    rotate 12\n    compress\n    delaycompress\n    missingok\n    notifempty\n    copytruncate\n}\n`;
}

export function executar(ctx) {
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
  preparar(ctx);
  validarCron(ctx);
  const iniciador = iniciadorCron(ctx);
  verificarCronAtivo(ctx, iniciador);
  const ambiente = ambienteDosArquivos(ctx);
  const linhaTz = linhaCronTz(ctx, ambiente, iniciador);
  const fuso = conferirFuso(ctx, ambiente, Boolean(linhaTz));
  const avisos = [...fuso.avisos];
  if (ctx.configuracao.habilitarAtualizacoes) {
    avisos.push(
      avisoEtapa(
        "A_ATUALIZACAO_ADIADA",
        "A atualização automática agendada entra em etapa posterior; o cron de transição não agenda o binário novo.",
        "docs/instalador.md#agendador",
      ),
    );
  }

  const caminhoCron = ctx.caminhos.cronFrequenciapp ?? sobRaiz(ctx.raiz, CAMINHO_CRON);
  const conteudoCron = renderizarCron(ctx, ambiente, linhaTz);
  validarDestino(ctx, ambiente, conteudoCron);
  validarDiretorioGerenciado(path.dirname(caminhoCron));
  const { texto: anteriorCron, info: infoCron } = lerArquivoGerenciado(caminhoCron);
  const precisaPublicar =
    anteriorCron !== conteudoCron || !metadadosCronValidos(infoCron, ctx.raiz);
  if (precisaPublicar && infoCron) verificarCronSubstituivel(ctx, caminhoCron);
  const caminhoLogrotate = sobRaiz(ctx.raiz, DIRETORIO_LOGROTATE);
  validarDiretorioGerenciado(path.dirname(caminhoLogrotate));
  lerArquivoGerenciado(caminhoLogrotate);
  const fragmentos = inventariarUnidadesLegadas(ctx);
  const inspecao = iniciador === "systemd" ? inspecionarLegados(ctx) : null;
  verificarMarcadoresAtualizacao(ctx, ambiente);
  const jobs = inspecao ? listarJobsLegados(ctx) : [];
  verificarGatilhosAtualizador(anteriorCron, inspecao?.get(TIMER_ATUALIZADOR), jobs);
  if (inspecao) verificarAtualizadorParado(inspecao.get(ATUALIZADOR_LEGADO), jobs);
  const copiarAnterior = anteriorCron !== null && anteriorCron !== conteudoCron;
  const recibo = path.join(ctx.caminhos.estadoDir, "cron-anterior.txt");
  if (copiarAnterior) {
    validarDiretorioGerenciado(path.dirname(recibo));
    lerArquivoGerenciado(recibo);
    garantirDiretorio(ctx.caminhos.estadoDir, 0o700);
    ctx.gravarArquivoAtomico(recibo, anteriorCron, { modo: 0o600 });
  }
  // O temporário oculto é escrito e sincronizado no destino real antes do desarme.
  garantirDiretorio(path.dirname(caminhoCron), 0o755);
  let preparado = null;
  if (precisaPublicar) {
    try {
      const prepararArquivo = ctx.prepararArquivoAtomico ?? prepararArquivoAtomico;
      preparado = prepararArquivo(caminhoCron, conteudoCron, { modo: 0o644 });
    } catch {
      throw falhaDrenagem(
        "Não foi possível preparar a escrita do cron; nenhum timer foi desarmado nesta etapa.",
      );
    }
  }
  let alterouLogrotate;
  let drenados;
  let removidas;
  try {
    alterouLogrotate = gravarSeMudou(ctx, caminhoLogrotate, conteudoLogrotate(ctx));
    drenados = inspecao ? drenarInspecionados(ctx, inspecao) : [];
    if (inspecao) {
      cancelarJobsLegados(ctx);
      confirmarDrenagem(ctx);
    }
    removidas = removerUnidadesLegadas(ctx, fragmentos);
    if (inspecao) recarregarGerenciador(ctx);
    if (iniciadorCron(ctx) !== iniciador)
      throw falhaDrenagem("O iniciador do host mudou durante a reaplicação.");
    verificarCronAtivo(ctx, iniciador);
    if (linhaTz) linhaCronTz(ctx, ambiente, iniciador);
    if (inspecao) confirmarDrenagem(ctx);
    verificarMarcadoresAtualizacao(ctx, ambiente);
    validarDiretorioGerenciado(path.dirname(caminhoCron));
    const atual = lerArquivoGerenciado(caminhoCron);
    if (
      atual.texto !== anteriorCron ||
      atual.info?.dev !== infoCron?.dev ||
      atual.info?.ino !== infoCron?.ino ||
      (!precisaPublicar && !metadadosCronValidos(atual.info, ctx.raiz))
    ) {
      throw falhaDrenagem(
        "O cron em uso mudou durante a reaplicação; a versão preparada não foi publicada.",
      );
    }
    try {
      preparado?.publicar();
    } catch {
      // Uma falha de sincronização pode vir depois do rename.
      throw falha(
        "E_VALIDACAO",
        "Não foi possível confirmar a publicação do cron; o arquivo pode já ter sido trocado.",
        {
          dica: "Confira a agenda ativa e a cópia cron-anterior.txt (quando disponível) antes de repetir ou reativar o legado.",
          documentacao: "docs/instalador.md#agendador",
        },
      );
    }
  } finally {
    preparado?.descartar();
  }
  const alterouCron = precisaPublicar;
  const alterou = alterouCron || alterouLogrotate || removidas.length > 0 || drenados.length > 0;

  const acoes = [];
  if (drenados.length > 0) {
    acoes.push(
      acao(`Para e drena os timers legados do systemd (${drenados.join(", ")})`, null, true),
    );
  }
  if (removidas.length > 0) {
    acoes.push(acao(`Remove as unidades legadas do systemd (${removidas.join(", ")})`, null, true));
  }
  acoes.push(acao("Instala as rotinas do FrequenciApp no cron de transição", null, alterouCron));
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
      estagio: "transicao",
      fuso,
      atualizacoes: false,
      certificado: ctx.configuracao.proxy === "nginx" && ctx.configuracao.tls === "acme",
      cronArquivo: caminhoCron,
      timersDrenados: drenados,
      unidadesRemovidas: removidas,
      linhas: conteudoCron.split("\n").filter(Boolean).length,
    },
  };
}
