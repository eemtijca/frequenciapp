// Gera o cron de transição do FrequenciApp: somente executáveis já existentes no host.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  acao,
  avisoEtapa,
  executarEtapa,
  falha,
  garantirDiretorio,
  lerEnv,
  sobRaiz,
} from "./contexto.mjs";

export const id = "agendador";
export const titulo = "Agenda as rotinas em cron";
export const limiteSegundos = 600;

const PREFIXO = "frequenciapp";
const DIRETORIO_UNIDADES = "/etc/systemd/system";
const DIRETORIO_CRON = "/etc/cron.d/frequenciapp";
const DIRETORIO_LOGROTATE = "/etc/logrotate.d/frequenciapp";
const RAIZ_MODELOS = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));

// Unidades legadas removidas ao reaplicar o instalador. A parada dos timers
// carregados pelo gerenciador do host é ato da janela de corte (§7.2 do plano);
// aqui só removemos os arquivos gerenciados desta instalação.
const UNIDADES_LEGADAS = [
  `${PREFIXO}-agenda.service`,
  `${PREFIXO}-agenda.timer`,
  `${PREFIXO}-backup-banco.service`,
  `${PREFIXO}-backup-banco.timer`,
  `${PREFIXO}-backup-planilhas.service`,
  `${PREFIXO}-backup-planilhas.timer`,
  `${PREFIXO}-atualizar.service`,
  `${PREFIXO}-atualizar.timer`,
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
    for (const [chave, valor] of mapa) ambiente[chave] = valor;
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

function cronTzConfigurado(ctx, ambiente) {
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

function servicoCronAtivo(ctx) {
  const servicoAtivo = (servico) => {
    const resultado = executarEtapa(ctx, SYSTEMCTL_EFETIVO, ["is-active", servico], {
      timeout: 10000,
    });
    return resultado.status === 0 && String(resultado.stdout ?? "").trim() === "active";
  };
  const candidatos = [];
  if (ctx.comandoExiste("cron")) candidatos.push(["cron", "cron"]);
  if (ctx.comandoExiste("crond")) candidatos.push(["cronie", "crond"], ["crond", "crond"]);
  for (const [servico, binario] of candidatos) {
    if (servicoAtivo(servico)) return { servico, binario };
  }
  return null;
}

function executavelEfetivoDoServico(ctx, servico) {
  const resultado = executarEtapa(
    ctx,
    SYSTEMCTL_EFETIVO,
    ["show", servico, "--property=ExecStart", "--value"],
    { timeout: 10000 },
  );
  if (resultado.status !== 0) return null;
  const caminho = /path=([^\s;]+)/.exec(String(resultado.stdout ?? ""))?.[1];
  if (!caminho || !["cron", "crond"].includes(path.basename(caminho))) return null;
  return caminho;
}

function resolverNoPath(ctx, nome) {
  const diretorios = String(ctx.ambienteBase?.PATH ?? process.env.PATH ?? "")
    .split(path.delimiter)
    .filter(Boolean);
  for (const diretorio of diretorios) {
    const candidato = path.join(diretorio, nome);
    try {
      fs.accessSync(candidato, fs.constants.X_OK);
      return candidato;
    } catch {
      // Segue procurando no restante do PATH.
    }
  }
  return nome;
}

// Herdado do instalar-rotinas.sh: CRON_TZ só entra na linha quando o daemon
// instalado declara suporte ao nome.
function linhaCronTz(ctx, ambiente) {
  const cronTz = cronTzConfigurado(ctx, ambiente);
  if (!cronTz) return "";
  if (/[\r\n]/.test(cronTz)) {
    throw falha("E_VALIDACAO", "O valor de CRON_TZ tem quebra de linha.", {
      documentacao: "docs/instalador.md#agendador",
    });
  }
  let binario;
  if (typeof ctx.comandoExiste === "function" && ctx.comandoExiste("systemctl")) {
    const ativo = servicoCronAtivo(ctx);
    binario = ativo ? executavelEfetivoDoServico(ctx, ativo.servico) : null;
    if (!binario) {
      throw falha(
        "E_VALIDACAO",
        "Não foi possível identificar o executável em uso pelo daemon de cron ativo para sondar o CRON_TZ.",
        {
          dica: "Ative o serviço de cron do host e confirme seu executável antes de repetir; a seleção ambígua é recusada.",
          documentacao: "docs/instalador.md#agendador",
        },
      );
    }
  } else {
    const nome =
      typeof ctx.comandoExiste === "function" && ctx.comandoExiste("cron") ? "cron" : "crond";
    binario = resolverNoPath(ctx, nome);
  }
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
  const resultado = executarEtapa(ctx, "strings", [binario], { timeout: 15000 });
  const suporta = resultado.status === 0 && String(resultado.stdout ?? "").includes("CRON_TZ");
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

const MESES = new Map(
  Object.entries({
    JAN: 1,
    FEB: 2,
    MAR: 3,
    APR: 4,
    MAY: 5,
    JUN: 6,
    JUL: 7,
    AUG: 8,
    SEP: 9,
    OCT: 10,
    NOV: 11,
    DEC: 12,
  }),
);
const DIAS_SEMANA = new Map(
  Object.entries({ SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6 }),
);

function valorCampoCron(token, nomes) {
  if (nomes?.has(token.toUpperCase())) return nomes.get(token.toUpperCase());
  if (!/^\d+$/.test(token)) return null;
  return Number(token);
}

function validarCampoCron(rotulo, campo, minimo, maximo, nomes) {
  const invalido = () =>
    falha("E_VALIDACAO", `O horário de ${rotulo} no cron é inválido: ${campo}.`, {
      dica: "Use cinco campos nas faixas do cron: minuto 0-59, hora 0-23, dia do mês 1-31, mês 1-12 e dia da semana 0-7.",
      documentacao: "docs/instalador.md#agendador",
    });
  for (const parte of campo.split(",")) {
    const segmentos = parte.split("/");
    if (segmentos.length > 2) throw invalido();
    const [base, passo] = segmentos;
    if (passo !== undefined && (!/^\d+$/.test(passo) || Number(passo) < 1)) throw invalido();
    if (passo !== undefined && base !== "*" && !base.includes("-")) throw invalido();
    if (base === "*") continue;
    const faixa = base.split("-");
    if (faixa.length > 2) throw invalido();
    const valores = faixa.map((token) => valorCampoCron(token, nomes));
    if (valores.some((valor) => valor === null || valor < minimo || valor > maximo)) {
      throw invalido();
    }
    if (faixa.length === 2 && valores[0] > valores[1]) throw invalido();
  }
}

function validarHorario(rotulo, valor) {
  const campos = String(valor).trim().split(/\s+/).filter(Boolean);
  if (campos.length !== 5) {
    throw falha("E_VALIDACAO", `O horário de ${rotulo} no cron é inválido: ${valor}.`, {
      dica: "Use cinco campos nas faixas do cron: minuto 0-59, hora 0-23, dia do mês 1-31, mês 1-12 e dia da semana 0-7.",
      documentacao: "docs/instalador.md#agendador",
    });
  }
  validarCampoCron(rotulo, campos[0], 0, 59, null);
  validarCampoCron(rotulo, campos[1], 0, 23, null);
  validarCampoCron(rotulo, campos[2], 1, 31, null);
  validarCampoCron(rotulo, campos[3], 1, 12, MESES);
  validarCampoCron(rotulo, campos[4], 0, 7, DIAS_SEMANA);
  return campos.join(" ");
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
  if (ambiente.BACKUP_PLANILHAS_HABILITADO !== "false") {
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

function renderizarCron(ctx, ambiente, linhaTz) {
  let texto;
  try {
    texto = fs.readFileSync(caminhoModeloCron(ctx), "utf8");
  } catch {
    throw falha("E_VALIDACAO", "O modelo de cron não foi encontrado.", {
      dica: "Confira o checkout em infra/servidor/cron/servidor.template.",
      documentacao: "docs/instalador.md#agendador",
    });
  }
  const valores = {
    "@MAILTO@": String(process.env.MAILTO || ambiente.MAILTO || ""),
    "@CRON_TZ_LINHA@": linhaTz,
    ...montarLinhas(ctx, ambiente),
  };
  let saida = texto;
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
  const valor = String(ambiente.ESTADO_DIR || "").trim();
  if (!valor) return ctx.caminhos.estadoDir;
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
  const gidRes = executarEtapa(ctx, "id", ["-G", String(ctx.usuarioServico)], { timeout: 15000 });
  const uid = Number(String(uidRes.stdout ?? "").trim());
  const gids = String(gidRes.stdout ?? "")
    .trim()
    .split(/\s+/)
    .map(Number)
    .filter(Number.isInteger);
  if (uidRes.status !== 0 || gidRes.status !== 0 || !Number.isInteger(uid) || !gids.length) {
    throw erro();
  }
  return { uid, gids: new Set(gids) };
}

function executavelPelaConta(info, identidade) {
  const modo = info.mode & 0o777;
  if (info.uid === identidade.uid) return Boolean(modo & 0o100);
  if (identidade.gids.has(info.gid)) return Boolean(modo & 0o010);
  return Boolean(modo & 0o001);
}

// A linha só é publicada quando o executável existe no checkout operacional,
// é executável pela conta agendada e o produtor legado correspondente aceita
// o formato vigente no estado que ele realmente lê.
function validarDestino(ctx, ambiente) {
  const exigidos = [];
  if (ambiente.AGENDA_HABILITADA !== "false") exigidos.push("agenda.sh");
  if (ambiente.BACKUP_HABILITADO !== "false") exigidos.push("backup-banco.sh");
  if (ambiente.BACKUP_PLANILHAS_HABILITADO !== "false") exigidos.push("backup-planilhas.sh");
  if (ctx.configuracao.proxy === "nginx" && ctx.configuracao.tls === "acme") {
    exigidos.push("renovar-certificado.sh");
  }
  if (exigidos.length) {
    const identidade = identidadeServico(ctx);
    for (const script of exigidos) {
      const caminho = path.join(ctx.caminhos.appDir, "scripts", "servidor", script);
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
  `${PREFIXO}-atualizar.timer`,
  `${PREFIXO}-certificado.timer`,
  `${PREFIXO}-manutencao-backup.timer`,
];
const SYSTEMCTL_EFETIVO = "/usr/bin/systemctl";

function semSystemd(raiz) {
  try {
    for (const caminho of ["/run/systemd/system", "/run/systemd/private"]) {
      if (fs.lstatSync(sobRaiz(raiz, caminho), { throwIfNoEntry: false })) return false;
    }
    const nome = fs.readFileSync(sobRaiz(raiz, "/proc/1/comm"), "utf8").trim();
    return nome !== "systemd";
  } catch {
    return false;
  }
}

function erroTimerInconclusivo(nome) {
  return falha(
    "E_VALIDACAO",
    `Não foi possível comprovar o estado do timer ${nome}; o cron e as unidades foram preservados.`,
    { documentacao: "docs/instalador.md#agendador" },
  );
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
  return { carga: linhas[0], atividade: linhas[1] };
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
  if (typeof ctx.comandoExiste !== "function") return null;
  if (!ctx.comandoExiste("systemctl")) {
    if (semSystemd(ctx.raiz)) return null;
    throw falha(
      "E_VALIDACAO",
      "O systemd está presente sem o cliente systemctl; o cron e as unidades foram preservados.",
      { documentacao: "docs/instalador.md#agendador" },
    );
  }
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
    dica: "Confira o gerenciador do host antes de repetir; o cron anterior foi preservado.",
    documentacao: "docs/instalador.md#agendador",
  });
}

// Fase de mutação, somente sobre a inspeção concluída: para serviços em
// execução, desabilita timers e reconfere cada unidade antes de seguir.
// Fase de mutação, somente sobre a inspeção concluída: primeiro desarma os
// timers e os reconfere; só depois consulta os serviços outra vez (um disparo
// entre a inspeção e a parada do timer aparece aqui), para cada um ativo e
// reconferir a ausência de execução antes de publicar.
function drenarInspecionados(ctx, inspecao) {
  const drenados = [];
  const ativa = (estado) => ["active", "activating", "deactivating"].includes(estado.atividade);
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
  if (typeof ctx.comandoExiste !== "function" || !ctx.comandoExiste("systemctl")) {
    return false;
  }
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
function verificarSemJobsPendentes(ctx) {
  if (typeof ctx.comandoExiste !== "function" || !ctx.comandoExiste("systemctl")) return;
  const listar = () =>
    executarEtapa(ctx, SYSTEMCTL_EFETIVO, ["list-jobs", "--no-pager"], { timeout: 15000 });
  let resultado = listar();
  if (resultado.status !== 0) {
    throw falhaDrenagem(
      "Não foi possível comprovar a ausência de jobs pendentes do gerenciador; o cron anterior foi preservado.",
    );
  }
  const pendentes = (saida) =>
    String(saida ?? "")
      .split("\n")
      .map((linha) => linha.trim().split(/\s+/))
      .filter((campos) => campos.length >= 2 && /^frequenciapp-/.test(campos[1] ?? ""));
  let fila = pendentes(resultado.stdout);
  for (const campos of fila) {
    const cancelamento = executarEtapa(ctx, SYSTEMCTL_EFETIVO, ["cancel", campos[0]], {
      timeout: 30000,
    });
    if (cancelamento.status !== 0) {
      throw falhaDrenagem(
        `Não foi possível cancelar o job pendente ${campos[0]} (${campos[1]}); o cron anterior foi preservado.`,
      );
    }
  }
  if (fila.length) {
    resultado = listar();
    if (resultado.status !== 0) {
      throw falhaDrenagem(
        "Não foi possível reconferir a fila de jobs do gerenciador; o cron anterior foi preservado.",
      );
    }
    fila = pendentes(resultado.stdout);
    if (fila.length) {
      throw falhaDrenagem(
        `Ainda há job pendente do gerenciador (${fila[0][1]}); o cron anterior foi preservado.`,
      );
    }
  }
}

function removerUnidadesLegadas(ctx) {
  const diretorio = sobRaiz(ctx.raiz, DIRETORIO_UNIDADES);
  const removidas = [];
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
    fs.unlinkSync(caminho);
    removidas.push(nome);
  }
  return removidas;
}

function gravarSeMudou(ctx, caminho, conteudo) {
  const anterior = fs.existsSync(caminho) ? fs.readFileSync(caminho, "utf8") : null;
  if (anterior === conteudo) return false;
  garantirDiretorio(path.dirname(caminho), 0o755);
  ctx.gravarArquivoAtomico(caminho, conteudo, { modo: 0o644 });
  try {
    fs.chmodSync(caminho, 0o644);
  } catch {
    // O modo já foi aplicado na gravação atômica.
  }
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
  const ambiente = ambienteDosArquivos(ctx);
  const linhaTz = linhaCronTz(ctx, ambiente);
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

  const caminhoCron = ctx.caminhos.cronFrequenciapp ?? sobRaiz(ctx.raiz, DIRETORIO_CRON);
  const conteudoCron = renderizarCron(ctx, ambiente, linhaTz);
  validarDestino(ctx, ambiente);
  const inspecao = inspecionarLegados(ctx);
  const drenados = inspecao ? drenarInspecionados(ctx, inspecao) : [];
  if (inspecao) verificarSemJobsPendentes(ctx);
  const anteriorCron = fs.existsSync(caminhoCron) ? fs.readFileSync(caminhoCron, "utf8") : null;
  const removidas = removerUnidadesLegadas(ctx);
  recarregarGerenciador(ctx);
  if (anteriorCron !== null && anteriorCron !== conteudoCron) {
    garantirDiretorio(ctx.caminhos.estadoDir, 0o700);
    ctx.gravarArquivoAtomico(path.join(ctx.caminhos.estadoDir, "cron-anterior.txt"), anteriorCron, {
      modo: 0o600,
    });
  }
  const alterouCron = gravarSeMudou(ctx, caminhoCron, conteudoCron);
  const caminhoLogrotate = sobRaiz(ctx.raiz, DIRETORIO_LOGROTATE);
  const alterouLogrotate = gravarSeMudou(ctx, caminhoLogrotate, conteudoLogrotate(ctx));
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
