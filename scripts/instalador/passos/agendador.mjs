// Instala timers do systemd com o notificador Go ou configura cron.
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

import {
  CAMINHO_NOTIFICADOR,
  compilarNotificador,
  provisionarNotificador,
} from "./notificador.mjs";

export const id = "agendador";
export const titulo = "Instala systemd timers ou cron";
export const limiteSegundos = 600;

const PREFIXO = "frequenciapp";
const DIRETORIO_UNIDADES = "/etc/systemd/system";
const UNIDADE_FALHA = `${PREFIXO}-falha@.service`;
const DIRETORIO_CRON = "/etc/cron.d/frequenciapp";
const RAIZ_MODELOS = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const CANDIDATO_BACKUP = "manutencao-backup";
const CANDIDATO_SERVICO = `${PREFIXO}-${CANDIDATO_BACKUP}.service`;
const CANDIDATO_TIMER = `${PREFIXO}-${CANDIDATO_BACKUP}.timer`;
const ENTRADA_CANDIDATA = `${PREFIXO}-${CANDIDATO_BACKUP}-entrada.service`;
const SYSTEMCTL_EFETIVO = "/usr/bin/systemctl";
const INSTANCIA_FALHA_CANDIDATA = `${PREFIXO}-falha@${CANDIDATO_SERVICO}`;

export const CALENDARIOS = new Map([
  ["agenda", "*-*-* *:0/5:00"],
  ["backup-banco", "*-*-* 02:30:00"],
  ["backup-planilhas", "*-*-* 03:00:00"],
  ["atualizar", "*-*-* 04:30:00"],
  ["certificado", "*-*-* 02:15:00"],
]);

const ATRASOS = new Map([
  ["agenda", "30s"],
  ["backup-banco", "5min"],
  ["backup-planilhas", "5min"],
  ["atualizar", "15min"],
  ["certificado", "5min"],
]);

const SERVICOS = [
  { id: "agenda", titulo: "agenda" },
  { id: "backup-banco", titulo: "backup do banco" },
  { id: "backup-planilhas", titulo: "backup das planilhas" },
  { id: "atualizar", titulo: "atualização" },
  { id: "certificado", titulo: "renovação do certificado" },
];

function formatoBackup(ctx) {
  const arquivo = path.join(ctx.caminhos.estadoDir, "formato-backup.json");
  if (!fs.existsSync(arquivo)) return "";
  const dados = JSON.parse(fs.readFileSync(arquivo, "utf8"));
  if (dados?.versao === 1 && ["legado", "go"].includes(dados.formato)) return dados.formato;
  throw new Error("Formato de backup desconhecido; preserve o estado e revise o arquivo.");
}

function deveInstalar(servico, ctx) {
  const ambiente = ambienteDosArquivos(ctx);
  if (servico.id === "agenda") return ambiente.AGENDA_HABILITADA !== "false";
  if (servico.id === "backup-banco") {
    if (formatoBackup(ctx) === "go") return false;
    return ambiente.BACKUP_HABILITADO !== "false";
  }
  if (servico.id === "backup-planilhas") {
    return ambiente.BACKUP_PLANILHAS_HABILITADO !== "false";
  }
  if (servico.id === "atualizar") return Boolean(ctx.configuracao.habilitarAtualizacoes);
  if (servico.id === "certificado") {
    return ctx.configuracao.proxy === "nginx" && ctx.configuracao.tls === "acme";
  }
  return false;
}

function resolverAgendador(ctx) {
  if (["controlador", "completo"].includes(ctx.configuracao.perfil)) return "controlador";
  const escolhido = ctx.configuracao.agendador ?? "auto";
  if (escolhido === "cron") return "cron";
  const systemdDisponivel =
    ctx.deteccao?.iniciador === "systemd" &&
    typeof ctx.comandoExiste === "function" &&
    ctx.comandoExiste("systemctl");
  if (escolhido === "systemd") {
    if (!systemdDisponivel) {
      throw falha("E_VALIDACAO", "O systemd não está disponível neste host.", {
        dica: "Use --agendador cron ou inicie o systemd antes de repetir o comando.",
        documentacao: "docs/instalador.md#agendador",
      });
    }
    return "systemd";
  }
  return systemdDisponivel ? "systemd" : "cron";
}

// Fixa a escolha para esta aplicação e guarda em memória os bytes compilados no preflight.
export function preparar(ctx) {
  const tipo = resolverAgendador(ctx);
  // Leia antes de o executor substituir o registro anterior por uma nova tentativa.
  const anterior = ctx.estado?.etapas?.find((etapa) => etapa.id === id);
  const notificadorCronGo =
    tipo === "cron" &&
    formatoBackup(ctx) === "go" &&
    ambienteDosArquivos(ctx).BACKUP_HABILITADO !== "false";
  return {
    tipo,
    notificador:
      tipo === "systemd" || notificadorCronGo ? compilarNotificador(ctx, RAIZ_MODELOS) : null,
    recargaIncerta:
      ["systemd", "cron"].includes(tipo) && ["executando", "falhou"].includes(anterior?.estado),
  };
}

function validarCron(ctx) {
  const temCrontab = typeof ctx.comandoExiste === "function" && ctx.comandoExiste("crontab");
  const temDaemon =
    typeof ctx.comandoExiste === "function" &&
    (ctx.comandoExiste("cron") || ctx.comandoExiste("crond"));
  if (!temCrontab || !temDaemon) {
    throw falha("E_VALIDACAO", "O cron não está instalado neste host.", {
      dica: "Instale o cron da distribuição ou use --agendador systemd.",
      documentacao: "docs/instalador.md#agendador",
    });
  }
}

function validarAtualizacoes(ctx) {
  const referencia = String(ctx.configuracao.refAtualizacao ?? "");
  if (referencia && !/^[A-Za-z0-9._/-]+$/.test(referencia)) {
    throw falha("E_USO", "A referência da atualização agendada é inválida.", {
      dica: "Use um ramo, uma tag ou um commit com letras, números, ponto, hífen ou barra.",
      documentacao: "docs/instalador.md#agendador",
    });
  }
  if (ctx.configuracao.canalAtualizacao !== "main") return;
  if (ctx.permitirInstavel) return;
  throw falha("E_CANAL", "O canal main exige confirmação explícita.", {
    dica: "Repita o comando com --permitir-instavel para usar o canal main.",
    documentacao: "docs/instalador.md#canal-release-e-main",
  });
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

function conferirFuso(ctx, agendador) {
  const esperado = String(ctx.configuracao.fuso ?? "");
  const lido = lerFusoHost(ctx);
  const avisos = [];
  if (!lido.verificado) {
    avisos.push(
      avisoEtapa(
        "A_FUSO_NAO_VERIFICADO",
        "Não foi possível confirmar o fuso do host pelo timedatectl.",
        "docs/instalador.md#agendador",
      ),
    );
    return { host: lido.host, esperado, confirmado: false, avisos };
  }
  if (esperado && lido.host !== esperado) {
    const cronTz =
      agendador === "cron" ? process.env.CRON_TZ || ambienteDosArquivos(ctx).CRON_TZ || "" : "";
    const confirmado = Boolean(ctx.permitirFusoDivergente) || Boolean(cronTz);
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

function validarCalendarios(ctx, avisos) {
  if (typeof ctx.comandoExiste !== "function" || !ctx.comandoExiste("systemd-analyze")) {
    avisos.push(
      avisoEtapa(
        "A_SYSTEMD_ANALYZE",
        "O systemd-analyze não está disponível; as expressões de agenda não foram validadas.",
        "docs/instalador.md#agendador",
      ),
    );
    return;
  }
  for (const [nome, expressao] of CALENDARIOS) {
    const resultado = executarEtapa(ctx, "systemd-analyze", ["calendar", expressao], {
      timeout: 15000,
    });
    if (resultado.status !== 0) {
      throw falha("E_VALIDACAO", `A expressão de agenda de ${nome} não é válida.`, {
        dica: "Confira o modelo da unidade e a versão do systemd.",
        documentacao: "docs/instalador.md#agendador",
      });
    }
  }
}

function diretorioModelos(ctx) {
  const preferido = path.join(ctx.raizRepositorio ?? RAIZ_MODELOS, "infra", "servidor", "systemd");
  if (fs.existsSync(preferido)) return preferido;
  return path.join(RAIZ_MODELOS, "infra", "servidor", "systemd");
}

function diretorioModelosCandidato(ctx) {
  const base = path.join("infra", "servidor", "manutencao", "servico");
  const preferido = path.join(ctx.raizRepositorio ?? RAIZ_MODELOS, base);
  if (fs.existsSync(preferido)) return preferido;
  return path.join(RAIZ_MODELOS, base);
}

function valoresComuns(ctx) {
  return {
    "@USUARIO@": ctx.usuarioServico,
    "@APP_DIR@": ctx.caminhos.appDir,
    "@CONFIG_DIR@": ctx.caminhos.configDir,
    "@ESTADO_DIR@": ctx.caminhos.estadoDir,
    "@LOG_DIR@": ctx.caminhos.logDir,
    "@BACKUP_DIR@": ctx.caminhos.backupDir,
    "@LOCK_DIR@": ctx.caminhos.lockDir,
  };
}

function renderizar(texto, valores) {
  let saida = texto;
  for (const [marcador, valor] of Object.entries(valores)) {
    const bruto = String(valor);
    if (/[\r\n]/.test(bruto)) {
      throw falha("E_VALIDACAO", "Um valor da unidade do systemd tem quebra de linha.", {
        documentacao: "docs/instalador.md#agendador",
      });
    }
    // O systemd expande especificadores em todas as diretivas; %% preserva o literal.
    saida = saida.split(marcador).join(bruto.split("%").join("%%"));
  }
  const restante = /@[A-Z0-9_]+@/.exec(saida);
  if (restante) {
    throw falha("E_VALIDACAO", `O modelo de unidade tem o marcador ${restante[0]} sem valor.`, {
      documentacao: "docs/instalador.md#agendador",
    });
  }
  return saida;
}

function lerModelo(diretorio, nome, dica = "Confira o checkout em infra/servidor/systemd.") {
  const caminho = path.join(diretorio, nome);
  try {
    return fs.readFileSync(caminho, "utf8");
  } catch {
    throw falha("E_VALIDACAO", `O modelo de unidade ${nome} não foi encontrado.`, {
      dica,
      documentacao: "docs/instalador.md#agendador",
    });
  }
}

function lerArquivoRegular(caminho, codificacao = "utf8") {
  let informacao;
  try {
    informacao = fs.lstatSync(caminho);
  } catch (erro) {
    if (erro.code === "ENOENT") return null;
    throw falha("E_VALIDACAO", "Não foi possível consultar uma unidade do systemd.", {
      documentacao: "docs/instalador.md#agendador",
    });
  }
  if (informacao.isSymbolicLink() || !informacao.isFile()) {
    throw falha("E_VALIDACAO", "Uma unidade do systemd precisa ser um arquivo regular.", {
      dica: "Remova o link simbólico antes de repetir a instalação.",
      documentacao: "docs/instalador.md#agendador",
    });
  }
  return fs.readFileSync(caminho, codificacao);
}

function gravarUnidade(ctx, caminho, conteudo) {
  const existente = lerArquivoRegular(caminho);
  if (existente === conteudo) {
    const modo = fs.statSync(caminho).mode & 0o777;
    if (modo !== 0o644) fs.chmodSync(caminho, 0o644);
    return false;
  }
  ctx.gravarArquivoAtomico(caminho, conteudo, { modo: 0o644 });
  fs.chmodSync(caminho, 0o644);
  return true;
}

function systemctl(ctx, argumentos, opcoes = {}) {
  const resultado = executarEtapa(ctx, SYSTEMCTL_EFETIVO, argumentos, {
    timeout: opcoes.timeout ?? 30000,
  });
  if (resultado.status === 0 || opcoes.ignorarFalha) return resultado;
  const texto = `${resultado.stderr}\n${resultado.stdout}`;
  if (/not been booted|Failed to connect to bus/i.test(texto)) {
    throw falha("E_VALIDACAO", "O systemd não está em execução neste host.", {
      dica: "Use --agendador cron ou inicie o systemd antes de repetir o comando.",
      documentacao: "docs/instalador.md#agendador",
    });
  }
  throw falha("E_VALIDACAO", `Não foi possível ${opcoes.rotulo ?? "configurar o systemd"}.`, {
    documentacao: "docs/instalador.md#agendador",
  });
}

function timerAtivo(ctx, nome) {
  const resultado = systemctl(ctx, ["is-active", nome], { ignorarFalha: true });
  return resultado.status === 0 && String(resultado.stdout ?? "").trim() === "active";
}

function timerHabilitado(ctx, nome) {
  const resultado = systemctl(ctx, ["is-enabled", nome], { ignorarFalha: true });
  return resultado.status === 0;
}

function removerPar(ctx, nome, opcoes = {}) {
  const diretorio = sobRaiz(ctx.raiz, DIRETORIO_UNIDADES);
  const timer = `${PREFIXO}-${nome}.timer`;
  const servico = `${PREFIXO}-${nome}.service`;
  let removeu = false;
  for (const [arquivo, unidade] of [
    [path.join(diretorio, timer), timer],
    [path.join(diretorio, servico), null],
  ]) {
    // Com parada exigida, o timer é consultado pelo nome mesmo sem
    // fragmento na raiz gerenciada (pode ter vindo de outra raiz); apenas
    // arquivos desta raiz são removidos.
    if (unidade && opcoes.exigirParada) pararTimerCron(ctx, unidade);
    if (!fs.existsSync(arquivo)) continue;
    if (unidade && !opcoes.exigirParada) {
      systemctl(ctx, ["disable", "--now", unidade], { ignorarFalha: true });
    }
    fs.unlinkSync(arquivo);
    removeu = true;
  }
  return removeu;
}

// A entrada candidata do cron depende do systemd de sistema ao vivo, não
// apenas do binário presente: a sonda toca o barramento antes de qualquer
// mutação no cron ou nas unidades vigentes.
function sondarSystemdAcessivel(ctx) {
  if (typeof ctx.comandoExiste === "function" && !ctx.comandoExiste("systemctl")) {
    throw falha("E_VALIDACAO", "O systemd não está disponível para a entrada do backup Go.", {
      dica: "Instale e inicie o systemd ou mantenha o formato legado antes de repetir.",
      documentacao: "docs/instalador.md#agendador",
    });
  }
  const sonda = executarEtapa(ctx, SYSTEMCTL_EFETIVO, ["show-environment"], { timeout: 10000 });
  if (sonda.status !== 0) {
    throw falha(
      "E_VALIDACAO",
      "O systemd efetivo não está acessível para a entrada do backup Go.",
      {
        dica: "Confira o serviço systemd do host antes de repetir; o cron vigente foi preservado.",
        documentacao: "docs/instalador.md#agendador",
      },
    );
  }
}

function erroConsultaTimer(ctx, nome) {
  return falha(
    "E_VALIDACAO",
    `Não foi possível comprovar o estado do timer ${nome}; o cron não foi publicado.`,
    { documentacao: "docs/instalador.md#agendador" },
  );
}

// Distingue ausência/parada comprovadas de falha de consulta: qualquer
// resposta fora dos estados conhecidos é inconclusiva e bloqueia.
function estadoTimerCron(ctx, nome) {
  const consulta = executarEtapa(
    ctx,
    SYSTEMCTL_EFETIVO,
    ["show", nome, "--property=LoadState,ActiveState", "--value"],
    { timeout: 10000 },
  );
  const linhas = String(consulta.stdout ?? "")
    .split("\n")
    .map((linha) => linha.trim())
    .filter(Boolean);
  const [carga, atividade] = linhas;
  if (["active", "activating", "deactivating"].includes(atividade)) return "ativo";
  if (
    consulta.status === 0 &&
    carga === "not-found" &&
    ["inactive", "failed"].includes(atividade)
  ) {
    return "ausente";
  }
  if (consulta.status === 0 && carga === "loaded" && ["inactive", "failed"].includes(atividade)) {
    return "parado";
  }
  throw erroConsultaTimer(ctx, nome);
}

function timerHabilitadoEfetivo(ctx, nome) {
  const resultado = executarEtapa(ctx, SYSTEMCTL_EFETIVO, ["is-enabled", nome], {
    timeout: 10000,
  });
  const texto = String(resultado.stdout ?? "").trim();
  // Static/masked não podem ser habilitados pelo administrador nem disparam
  // por si: não são habilitação efetiva concorrente quando inativos.
  if (
    resultado.status === 0 &&
    ["enabled", "enabled-runtime", "linked", "linked-runtime"].includes(texto)
  ) {
    return true;
  }
  if (resultado.status === 0 && ["static", "masked"].includes(texto)) return false;
  if (texto === "disabled") return false;
  throw erroConsultaTimer(ctx, nome);
}

function pararTimerCron(ctx, nome) {
  let estado = estadoTimerCron(ctx, nome);
  if (estado === "ausente") return;
  if (estado === "parado" && !timerHabilitadoEfetivo(ctx, nome)) return;
  const parada = executarEtapa(ctx, SYSTEMCTL_EFETIVO, ["disable", "--now", nome], {
    timeout: 30000,
  });
  if (parada.status !== 0) {
    throw falha("E_VALIDACAO", `Não foi possível parar o timer ${nome}.`, {
      dica: "Confira o systemd do host antes de repetir; o cron vigente foi preservado.",
      documentacao: "docs/instalador.md#agendador",
    });
  }
  estado = estadoTimerCron(ctx, nome);
  if (estado === "ativo" || (estado !== "ausente" && timerHabilitadoEfetivo(ctx, nome))) {
    throw falha(
      "E_VALIDACAO",
      `O timer ${nome} continua ativo ou habilitado; o cron não foi publicado.`,
      { documentacao: "docs/instalador.md#agendador" },
    );
  }
}

function conferirUnidadesCarregadas(ctx, nomes) {
  for (const nome of nomes) {
    const consulta = executarEtapa(
      ctx,
      SYSTEMCTL_EFETIVO,
      ["show", nome, "--property=LoadState,FragmentPath", "--value"],
      { timeout: 10000 },
    );
    const linhas = String(consulta.stdout ?? "")
      .split("\n")
      .map((linha) => linha.trim())
      .filter(Boolean);
    const [carga, fragmento] = linhas;
    const fragmentoEsperado = nome.startsWith(INSTANCIA_FALHA_CANDIDATA.split("@")[0])
      ? path.join(sobRaiz(ctx.raiz, DIRETORIO_UNIDADES), UNIDADE_FALHA)
      : fragmento;
    if (
      consulta.status !== 0 ||
      carga !== "loaded" ||
      !fragmento ||
      fragmento !== fragmentoEsperado
    ) {
      throw falha(
        "E_VALIDACAO",
        `A unidade ${nome} não está carregada no systemd efetivo; o cron não foi publicado.`,
        {
          dica: "Confira o recarregamento das unidades antes de repetir.",
          documentacao: "docs/instalador.md#agendador",
        },
      );
    }
  }
}

// Apagar o arquivo da unidade não prova que o timer parou. Timer concorrente
// que não para bloqueia a publicação do novo cron.
function pararTimersConcorrentes(ctx) {
  for (const nome of [`${PREFIXO}-backup-banco.timer`, CANDIDATO_TIMER]) {
    pararTimerCron(ctx, nome);
  }
}

function textosCandidatos(ctx) {
  const modelos = diretorioModelosCandidato(ctx);
  const dica = "Confira o checkout em infra/servidor/manutencao/servico.";
  return {
    servico: lerModelo(modelos, CANDIDATO_SERVICO, dica),
    entrada: lerModelo(modelos, ENTRADA_CANDIDATA, dica),
  };
}

// No modo cron, o serviço principal e a entrada são compartilhados com a
// linha do cron; o timer candidato continua sem instalação neste modo.
function instalarUnidadesCandidatasCron(ctx, textos) {
  const diretorio = sobRaiz(ctx.raiz, DIRETORIO_UNIDADES);
  garantirDiretorio(diretorio, 0o755);
  const alterouServico = gravarUnidade(
    ctx,
    path.join(diretorio, CANDIDATO_SERVICO),
    textos.servico,
  );
  const alterouEntrada = gravarUnidade(
    ctx,
    path.join(diretorio, ENTRADA_CANDIDATA),
    textos.entrada,
  );
  return alterouServico || alterouEntrada;
}

function renderizarUnidadeFalha(ctx, modelos, identidade = {}) {
  return renderizar(lerModelo(modelos, UNIDADE_FALHA), {
    ...valoresComuns(ctx),
    "@USUARIO@": identidade.usuario ?? ctx.usuarioServico,
    "@GRUPO@": identidade.grupo ?? ctx.usuarioServico,
    "@NOTIFICADOR@": sobRaiz(ctx.raiz, CAMINHO_NOTIFICADOR),
  });
}

function caminhoUnidadeFalha(ctx) {
  return sobRaiz(ctx.raiz, `${DIRETORIO_UNIDADES}/${UNIDADE_FALHA}`);
}

const CAMPOS_FALHA = [
  "Id",
  "LoadState",
  "FragmentPath",
  "DropInPaths",
  "NeedDaemonReload",
  "User",
  "Group",
  "DynamicUser",
];

// Modelo de a73981d, com marcador próprio para o grupo efetivo observado.
const FRAGMENTO_FALHA_LEGADO = `[Unit]
Description=Notifica a falha da unidade %i do FrequenciApp

[Service]
Type=oneshot
User=@USUARIO@
Group=@GRUPO@
WorkingDirectory=@APP_DIR@
Environment=APP_DIR=@APP_DIR@
Environment=APP_ENV_FILE=@CONFIG_DIR@/app.env
Environment=OPS_ENV_FILE=@CONFIG_DIR@/ops.env
EnvironmentFile=-@CONFIG_DIR@/ops.env
Environment=ESTADO_DIR=@ESTADO_DIR@
Environment=LOG_DIR=@LOG_DIR@
Environment=SERVIDOR_LOCK_DIR=@LOCK_DIR@
ExecStart=/bin/bash @APP_DIR@/scripts/servidor/notificar-falha.sh %i
TimeoutStartSec=2min
UMask=0077
ProtectSystem=strict
ProtectHome=read-only
PrivateTmp=true
NoNewPrivileges=true
ReadWritePaths=@ESTADO_DIR@ @LOG_DIR@
`;
const DESTINO_SYSTEMD = "org.freedesktop.systemd1";
const OBJETO_SYSTEMD = "/org/freedesktop/systemd1";
// Caminhos padrão de unidades de sistema (systemd.unit(5)), incluindo /lib sem usrmerge.
const CAMINHOS_UNIDADES_SISTEMA = [
  "/etc/systemd/system.control",
  "/run/systemd/system.control",
  "/run/systemd/transient",
  "/run/systemd/generator.early",
  DIRETORIO_UNIDADES,
  "/etc/systemd/system.attached",
  "/run/systemd/system",
  "/run/systemd/system.attached",
  "/run/systemd/generator",
  "/usr/local/lib/systemd/system",
  "/usr/lib/systemd/system",
  "/lib/systemd/system",
  "/run/systemd/generator.late",
];

function semSystemd(raiz) {
  try {
    for (const caminho of ["/run/systemd/system", "/run/systemd/private"]) {
      if (fs.lstatSync(sobRaiz(raiz, caminho), { throwIfNoEntry: false })) return false;
    }
    const nome = fs.readFileSync(sobRaiz(raiz, "/proc/1/comm"), "utf8").trim();
    // Sem runtime systemd, qualquer init que não seja o systemd pode seguir
    // pelo cron; um systemd real exige o barramento para comprovar ausência.
    return nome !== "systemd";
  } catch {
    return false;
  }
}

function aliasLibMergedUsr(raiz) {
  try {
    const lib = sobRaiz(raiz, "/lib");
    const info = fs.lstatSync(lib, { throwIfNoEntry: false });
    if (!info || !info.isSymbolicLink()) return false;
    const alvo = fs.readlinkSync(lib);
    if (alvo !== "usr/lib" && alvo !== "/usr/lib") return false;
    const usr = fs.lstatSync(sobRaiz(raiz, "/usr"), { throwIfNoEntry: false });
    if (!usr || !usr.isDirectory()) return false;
    const destino = fs.lstatSync(sobRaiz(raiz, "/usr/lib"), { throwIfNoEntry: false });
    return Boolean(destino?.isDirectory());
  } catch {
    return false;
  }
}

function listarEntradasSemSeguirLinks(raiz, diretorio) {
  let caminho = sobRaiz(raiz, "/");
  try {
    for (const componente of diretorio.slice(1).split("/")) {
      caminho = path.join(caminho, componente);
      const info = fs.lstatSync(caminho, { throwIfNoEntry: false });
      if (!info) return [];
      if (!info.isDirectory()) return null;
    }
    return fs.readdirSync(caminho);
  } catch {
    return null;
  }
}

function conferirAusenciaFalhaEmDisco(raiz) {
  for (const diretorio of CAMINHOS_UNIDADES_SISTEMA) {
    if (diretorio === "/lib/systemd/system" && aliasLibMergedUsr(raiz)) continue;
    const entradas = listarEntradasSemSeguirLinks(raiz, diretorio);
    if (entradas === null) {
      throw erroMigracaoFalha("Não foi possível comprovar a ausência do notificador em disco.");
    }
    if (
      entradas.some((nome) => nome.startsWith(`${PREFIXO}-falha@`) && nome.endsWith(".service"))
    ) {
      throw erroMigracaoFalha("Foi encontrado um notificador sem fragmento no caminho gerenciado.");
    }
  }
}

function consultarUnidadesFalha(ctx, metodo, tipo) {
  const resultado = executarEtapa(
    ctx,
    "busctl",
    [
      "--system",
      "--auto-start=no",
      "--json=short",
      "call",
      DESTINO_SYSTEMD,
      OBJETO_SYSTEMD,
      `${DESTINO_SYSTEMD}.Manager`,
      metodo,
      "asas",
      "0",
      "1",
      `${PREFIXO}-falha@*.service`,
    ],
    { timeout: 15000, ambienteExclusivo: true, env: { PATH: ctx.ambienteBase.PATH, LC_ALL: "C" } },
  );
  if (
    resultado.status !== 0 &&
    (!resultado.erro || resultado.erro === "ENOENT") &&
    metodo === "ListUnitsByPatterns" &&
    semSystemd(ctx.raiz)
  ) {
    return null;
  }
  if (resultado.status === 0 && !resultado.erro) {
    try {
      const { type, data } = JSON.parse(resultado.stdout);
      if (type === tipo && Array.isArray(data) && data.length === 1 && Array.isArray(data[0])) {
        return data[0];
      }
    } catch {
      // Uma resposta inválida não demonstra ausência.
    }
  }
  throw erroMigracaoFalha("Não foi possível comprovar a ausência da unidade do notificador.");
}

// A troca de canal e a atualização não podem inferir ausência pela distribuição
// ou pelo fragmento padrão. A descoberta efetiva roda sob a trava comum.
export function descobrirUnidadeFalha(ctx) {
  if (fs.lstatSync(caminhoUnidadeFalha(ctx), { throwIfNoEntry: false })) return true;
  const carregadas = consultarUnidadesFalha(ctx, "ListUnitsByPatterns", "a(ssssssouso)");
  if (carregadas === null) {
    conferirAusenciaFalhaEmDisco(ctx.raiz);
    return false;
  }
  // A unidade pode residir no gerenciador sem arquivo ou estar em outro caminho sem ser residente.
  if (carregadas.length || consultarUnidadesFalha(ctx, "ListUnitFilesByPatterns", "a(ss)").length) {
    throw erroMigracaoFalha("Foi encontrado um notificador sem fragmento no caminho gerenciado.");
  }
  return false;
}

function erroMigracaoFalha(mensagem) {
  return falha("E_VALIDACAO", mensagem, {
    dica: "Confira a conta, a unidade e as sobreposições locais antes de repetir a atualização.",
    documentacao: "docs/instalador.md#atualizar",
  });
}

function lerDadosSystemd(ctx, tipo, argumentos) {
  const resultado = executarEtapa(
    ctx,
    "busctl",
    ["--system", "--auto-start=no", "--json=short", ...argumentos],
    { timeout: 15000 },
  );
  if (resultado.status === 0) {
    try {
      const resposta = JSON.parse(resultado.stdout);
      if (resposta?.type === tipo && Array.isArray(resposta.data)) return resposta.data;
    } catch {
      // Sem resposta estruturada, não é possível demonstrar o ExecStart.
    }
  }
  throw erroMigracaoFalha("Não foi possível comprovar o ExecStart do notificador pelo D-Bus.");
}

function lerComandoFalha(ctx, nome) {
  // Entre o show e esta consulta, o systemd pode descartar uma instância inativa.
  // LoadUnit volta a ler a unidade se necessário, sem iniciar o serviço.
  const objetos = lerDadosSystemd(ctx, "o", [
    "call",
    DESTINO_SYSTEMD,
    OBJETO_SYSTEMD,
    `${DESTINO_SYSTEMD}.Manager`,
    "LoadUnit",
    "s",
    nome,
  ]);
  if (
    objetos.length !== 1 ||
    typeof objetos[0] !== "string" ||
    !/^\/org\/freedesktop\/systemd1\/unit\/[A-Za-z0-9_]+$/.test(objetos[0])
  ) {
    throw erroMigracaoFalha("Não foi possível identificar pelo D-Bus a unidade do notificador.");
  }
  // ExecStartEx: caminho, vetor de argumentos, vetor de flags e metadados de cada comando.
  const comandos = lerDadosSystemd(ctx, "a(sasasttttuii)", [
    "get-property",
    DESTINO_SYSTEMD,
    objetos[0],
    `${DESTINO_SYSTEMD}.Service`,
    "ExecStartEx",
  ]);
  const comando = comandos[0];
  if (
    comandos.length !== 1 ||
    !Array.isArray(comando) ||
    comando.length !== 10 ||
    !Array.isArray(comando[1]) ||
    !Array.isArray(comando[2]) ||
    comando[2].length !== 0
  ) {
    throw erroMigracaoFalha("O ExecStart efetivo do notificador não é reconhecido.");
  }
  return comando;
}

function lerInstanciaFalha(ctx, instancia) {
  const nome = `${PREFIXO}-falha@${instancia}.service`;
  const { stdout } = systemctl(
    ctx,
    ["show", "--all", `--property=${CAMPOS_FALHA.join(",")}`, nome],
    { rotulo: "consultar a instância de notificação do systemd" },
  );
  const campos = new Map();
  for (const linha of stdout.trimEnd().split("\n")) {
    const posicao = linha.indexOf("=");
    const chave = linha.slice(0, posicao);
    if (posicao <= 0 || campos.has(chave) || !CAMPOS_FALHA.includes(chave)) {
      throw erroMigracaoFalha("A configuração efetiva do notificador não é demonstrável.");
    }
    campos.set(chave, linha.slice(posicao + 1));
  }
  const recarga = campos.get("NeedDaemonReload");
  if (
    campos.size !== CAMPOS_FALHA.length ||
    campos.get("Id") !== nome ||
    campos.get("LoadState") !== "loaded" ||
    campos.get("FragmentPath") !== caminhoUnidadeFalha(ctx) ||
    campos.get("DropInPaths") !== "" ||
    campos.get("DynamicUser") !== "no" ||
    !["yes", "no"].includes(recarga)
  ) {
    throw erroMigracaoFalha(
      "A unidade carregada do notificador não corresponde ao modelo gerenciado.",
    );
  }
  const [executavel, argv] = lerComandoFalha(ctx, nome);
  const binario = sobRaiz(ctx.raiz, CAMINHO_NOTIFICADOR);
  const script = path.join(ctx.caminhos.appDir, "scripts/servidor/notificar-falha.sh");
  const novo =
    executavel === binario && argv.length === 2 && argv[0] === binario && argv[1] === instancia;
  const legado =
    executavel === "/bin/bash" &&
    argv.length === 3 &&
    argv[0] === "/bin/bash" &&
    argv[1] === script &&
    argv[2] === instancia;
  if (!novo && !legado) {
    throw erroMigracaoFalha("O ExecStart efetivo do notificador não é reconhecido.");
  }
  return {
    nome,
    usuario: campos.get("User"),
    grupo: campos.get("Group"),
    recarga: recarga === "yes",
    novo,
  };
}

function lerIdentidadeFalha(ctx, base, nome, tamanho) {
  if (!/^[A-Za-z_][A-Za-z0-9_.-]*\$?$/.test(nome) || nome === "root") {
    throw erroMigracaoFalha(
      "O notificador precisa de usuário e grupo explícitos, estáticos e sem root.",
    );
  }
  const resultado = executarEtapa(ctx, "getent", [base, nome], { timeout: 15000 });
  const linha = resultado.stdout.trimEnd();
  const campos = linha.split(":");
  const numero = campos[2];
  if (
    resultado.status !== 0 ||
    /[\r\n]/.test(linha) ||
    campos.length !== tamanho ||
    campos[0] !== nome ||
    !/^[1-9][0-9]{0,9}$/.test(numero) ||
    Number(numero) >= 4294967295
  ) {
    throw erroMigracaoFalha(
      "Não foi possível comprovar uma identidade não privilegiada para o notificador.",
    );
  }
  return numero;
}

function observarUnidadeFalha(ctx) {
  const instancias = SERVICOS.map(({ id }) => lerInstanciaFalha(ctx, `${PREFIXO}-${id}`));
  const { usuario, grupo } = instancias[0];
  if (instancias.some((instancia) => instancia.usuario !== usuario || instancia.grupo !== grupo)) {
    throw erroMigracaoFalha("As instâncias de falha têm usuários ou grupos divergentes.");
  }
  return {
    usuario,
    grupo,
    uid: lerIdentidadeFalha(ctx, "passwd", usuario, 7),
    gid: lerIdentidadeFalha(ctx, "group", grupo, 4),
    instancias,
  };
}

function conferirFontesEmDisco(ctx, instancias) {
  const { stdout } = systemctl(ctx, ["show", "--property=UnitPath", "--value"], {
    rotulo: "consultar os caminhos de unidade do systemd",
  });
  const caminhos = stdout.trimEnd().split(" ");
  const diretorio = sobRaiz(ctx.raiz, DIRETORIO_UNIDADES);
  if (!caminhos.includes(diretorio) || caminhos.some((caminho) => !/^\/[^\s]*$/.test(caminho))) {
    throw erroMigracaoFalha("Os caminhos de unidade do systemd não são demonstráveis.");
  }
  const nomes = [UNIDADE_FALHA, ...instancias.map(({ nome }) => nome)];
  const sobreposicoes = new Set(["service.d"]);
  for (const nome of nomes) {
    sobreposicoes.add(`${nome}.d`);
    for (const parte of nome.matchAll(/-/g)) {
      sobreposicoes.add(`${nome.slice(0, parte.index + 1)}.service.d`);
    }
  }
  for (const caminho of caminhos) {
    if (
      caminho !== diretorio &&
      caminhos.indexOf(caminho) < caminhos.indexOf(diretorio) &&
      fs.lstatSync(path.join(caminho, UNIDADE_FALHA), { throwIfNoEntry: false })
    ) {
      throw erroMigracaoFalha("Existe outra fonte em disco para a unidade de falha.");
    }
    if (
      nomes
        .slice(1)
        .some((nome) => fs.lstatSync(path.join(caminho, nome), { throwIfNoEntry: false })) ||
      [...sobreposicoes].some((nome) => {
        const pasta = path.join(caminho, nome);
        const info = fs.lstatSync(pasta, { throwIfNoEntry: false });
        return (
          info &&
          (!info.isDirectory() ||
            fs.readdirSync(pasta).some((arquivo) => arquivo.endsWith(".conf")))
        );
      })
    ) {
      throw erroMigracaoFalha("Existe uma sobreposição em disco para a unidade de falha.");
    }
  }
}

// Migra só a unidade já instalada, a partir do próprio instalador, não do checkout alvo.
export function migrarUnidadeFalha(contexto) {
  // As duas consultas e a recarga usam o gerenciador local, sem endereço herdado.
  const ctx = { ...contexto, ambienteBase: { PATH: contexto.ambienteBase.PATH, LC_ALL: "C" } };
  const unidade = caminhoUnidadeFalha(ctx);
  const anterior = lerArquivoRegular(unidade, null);
  if (anterior === null) {
    throw erroMigracaoFalha("A unidade de falha deixou de existir antes da migração.");
  }
  const modelo = path.join(RAIZ_MODELOS, "infra", "servidor", "systemd");
  const identidade = observarUnidadeFalha(ctx);
  const texto = renderizarUnidadeFalha(ctx, modelo, identidade);
  const textoLegado = renderizar(FRAGMENTO_FALHA_LEGADO, {
    ...valoresComuns(ctx),
    "@USUARIO@": identidade.usuario,
    "@GRUPO@": identidade.grupo,
  });
  const fragmentoNovo = anterior.equals(Buffer.from(texto));
  if (!fragmentoNovo && !anterior.equals(Buffer.from(textoLegado))) {
    throw erroMigracaoFalha(
      "O fragmento do notificador diverge dos modelos gerenciados e foi preservado.",
    );
  }
  const recargaPendente = identidade.instancias.some(({ recarga }) => recarga);
  if (!fragmentoNovo && (recargaPendente || identidade.instancias.some(({ novo }) => novo))) {
    throw erroMigracaoFalha(
      "A unidade de falha tem alterações em disco que o systemd não carregou.",
    );
  }
  conferirFontesEmDisco(ctx, identidade.instancias);
  const binario = compilarNotificador(ctx, RAIZ_MODELOS);
  if (!lerArquivoRegular(unidade, null)?.equals(anterior)) {
    throw erroMigracaoFalha(
      "O fragmento do notificador mudou durante a compilação e foi preservado.",
    );
  }
  const provisionado = provisionarNotificador(ctx, binario);
  const gravado = gravarUnidade(ctx, unidade, texto);
  const acoes = [];
  if (provisionado) acoes.push(acao("Instala o notificador Go do systemd", null, true));
  if (gravado || recargaPendente || identidade.instancias.some(({ novo }) => !novo)) {
    // Uma recarga anterior pode ter falhado mesmo com os arquivos novos em disco.
    systemctl(ctx, ["daemon-reload"], { rotulo: "recarregar o systemd para atualizar" });
    acoes.push(
      acao("Recarrega a unidade de notificação do systemd", "systemctl daemon-reload", true),
    );
  }
  const efetiva = observarUnidadeFalha(ctx);
  if (
    efetiva.usuario !== identidade.usuario ||
    efetiva.grupo !== identidade.grupo ||
    efetiva.uid !== identidade.uid ||
    efetiva.gid !== identidade.gid ||
    efetiva.instancias.some(({ novo, recarga }) => !novo || recarga)
  ) {
    throw erroMigracaoFalha(
      "O systemd não confirmou a conta e o ExecStart esperados do notificador Go.",
    );
  }
  acoes.push(acao("Confere a conta e o ExecStart efetivos do notificador Go", null, false));
  return acoes;
}

function instalarSystemd(ctx, fuso, avisos, notificador) {
  const modelos = diretorioModelos(ctx);
  const diretorio = sobRaiz(ctx.raiz, DIRETORIO_UNIDADES);
  validarCalendarios(ctx, avisos);
  const falhaTexto = renderizarUnidadeFalha(ctx, modelos);
  const alterouNotificador = provisionarNotificador(ctx, notificador);
  garantirDiretorio(diretorio, 0o755);

  const acoes = [];
  const arquivos = [];
  const timers = [];
  if (alterouNotificador) acoes.push(acao("Instala o notificador Go do systemd", null, true));
  let alterouArquivos = false;

  for (const servico of SERVICOS) {
    if (servico.id === "backup-banco") {
      if (formatoBackup(ctx) === "go") {
        if (removerPar(ctx, servico.id, { exigirParada: true })) {
          alterouArquivos = true;
          acoes.push(acao(`Remove o agendamento de ${servico.titulo}`, null, true));
        }
        if (ambienteDosArquivos(ctx).BACKUP_HABILITADO === "false") {
          if (removerPar(ctx, CANDIDATO_BACKUP, { exigirParada: true })) alterouArquivos = true;
          continue;
        }
        // O par candidato é gravado sem habilitação: marcador, binários e
        // unidades companheiras dependem do gate operacional de corte.
        const modelosCandidato = diretorioModelosCandidato(ctx);
        const dicaCandidato = "Confira o checkout em infra/servidor/manutencao/servico.";
        const servicoCandidato = lerModelo(modelosCandidato, CANDIDATO_SERVICO, dicaCandidato);
        const timerCandidato = lerModelo(modelosCandidato, CANDIDATO_TIMER, dicaCandidato);
        const alterouServicoCandidato = gravarUnidade(
          ctx,
          path.join(diretorio, CANDIDATO_SERVICO),
          servicoCandidato,
        );
        const alterouTimerCandidato = gravarUnidade(
          ctx,
          path.join(diretorio, CANDIDATO_TIMER),
          timerCandidato,
        );
        if (alterouServicoCandidato || alterouTimerCandidato) {
          alterouArquivos = true;
          acoes.push(
            acao("Instala o par candidato do backup Go sem habilitar o timer", null, true),
          );
        }
        arquivos.push(CANDIDATO_SERVICO, CANDIDATO_TIMER);
        timers.push({ nome: CANDIDATO_TIMER, alterado: alterouTimerCandidato, candidato: true });
        continue;
      }
      if (removerPar(ctx, CANDIDATO_BACKUP, { exigirParada: true })) {
        alterouArquivos = true;
        acoes.push(acao("Remove o par candidato do backup Go", null, true));
      }
    }
    const instalar = deveInstalar(servico, ctx);
    if (!instalar) {
      if (removerPar(ctx, servico.id)) {
        alterouArquivos = true;
        acoes.push(acao(`Remove o agendamento de ${servico.titulo}`, null, true));
      }
      continue;
    }
    const nomeServico = `${PREFIXO}-${servico.id}.service`;
    const nomeTimer = `${PREFIXO}-${servico.id}.timer`;
    const extras = {
      "@ON_CALENDAR@": CALENDARIOS.get(servico.id),
      "@RANDOMIZED_DELAY@": ATRASOS.get(servico.id),
      "@MODO_ATUALIZACAO@": ctx.configuracao.canalAtualizacao ?? "release",
      "@REF_ATUALIZACAO@": ctx.configuracao.refAtualizacao || "origin/main",
    };
    const servicoTexto = renderizar(lerModelo(modelos, nomeServico), {
      ...valoresComuns(ctx),
      ...extras,
    });
    const timerTexto = renderizar(lerModelo(modelos, nomeTimer), {
      ...valoresComuns(ctx),
      ...extras,
    });
    const alterouServico = gravarUnidade(ctx, path.join(diretorio, nomeServico), servicoTexto);
    const alterouTimer = gravarUnidade(ctx, path.join(diretorio, nomeTimer), timerTexto);
    if (alterouServico || alterouTimer) alterouArquivos = true;
    arquivos.push(nomeServico, nomeTimer);
    timers.push({ nome: nomeTimer, alterado: alterouTimer });
  }

  if (gravarUnidade(ctx, caminhoUnidadeFalha(ctx), falhaTexto)) {
    alterouArquivos = true;
  }
  arquivos.push(UNIDADE_FALHA);

  // Os arquivos de uma tentativa anterior podem estar no disco sem terem sido carregados.
  const recarregar = alterouArquivos || ctx.agendamentoPreparado.recargaIncerta;
  if (recarregar) {
    systemctl(ctx, ["daemon-reload"], { rotulo: "recarregar o systemd" });
    acoes.push(acao("Recarrega as unidades do systemd", "systemctl daemon-reload", true));
  }

  let alterouTimer = false;
  for (const timer of timers) {
    if (timer.candidato) continue;
    if (!timerHabilitado(ctx, timer.nome)) {
      systemctl(ctx, ["enable", timer.nome], { rotulo: `habilitar ${timer.nome}` });
      acoes.push(acao(`Habilita o timer ${timer.nome}`, `systemctl enable ${timer.nome}`, true));
      alterouTimer = true;
    }
    if (!timerAtivo(ctx, timer.nome)) {
      systemctl(ctx, ["start", timer.nome], { rotulo: `iniciar ${timer.nome}` });
      acoes.push(acao(`Inicia o timer ${timer.nome}`, `systemctl start ${timer.nome}`, true));
      alterouTimer = true;
    } else if (timer.alterado) {
      systemctl(ctx, ["restart", timer.nome], { rotulo: `reiniciar ${timer.nome}` });
      acoes.push(acao(`Reinicia o timer ${timer.nome}`, `systemctl restart ${timer.nome}`, true));
      alterouTimer = true;
    }
  }

  const semMudancas = !recarregar && !alterouTimer && !alterouNotificador;
  if (semMudancas) {
    acoes.push(acao("Os timers do FrequenciApp já estão ativos", null, false));
  }
  return {
    estado: "concluida",
    acoes,
    avisos,
    detalhes: {
      semMudancas,
      agendador: "systemd",
      fuso,
      atualizacoes: Boolean(ctx.configuracao.habilitarAtualizacoes),
      certificado: ctx.configuracao.proxy === "nginx" && ctx.configuracao.tls === "acme",
      arquivos,
      timers: timers.map((timer) => timer.nome),
      calendarios: Object.fromEntries(CALENDARIOS),
    },
  };
}

function limparSystemd(ctx, opcoes = {}) {
  const diretorio = sobRaiz(ctx.raiz, DIRETORIO_UNIDADES);
  let removeu = false;
  let entradas;
  try {
    entradas = fs.readdirSync(diretorio);
  } catch {
    return false;
  }
  for (const nome of entradas) {
    const ehFalha = nome === `${PREFIXO}-falha@.service`;
    // No cron candidato, o notificador é preservado: ele serve ao OnFailure
    // das unidades do sistema e não é recriado pelo caminho cron.
    if (ehFalha && opcoes.preservarFalha) continue;
    if (
      !ehFalha &&
      !new RegExp(
        `^${PREFIXO}-(agenda|backup-banco|backup-planilhas|atualizar|certificado|manutencao-backup|manutencao-backup-entrada)\\.(service|timer)$`,
      ).test(nome)
    ) {
      continue;
    }
    if (opcoes.preservarCandidato && (nome === CANDIDATO_SERVICO || nome === ENTRADA_CANDIDATA)) {
      continue;
    }
    if (nome.endsWith(".timer") && typeof ctx.comandoExiste === "function") {
      if (ctx.comandoExiste("systemctl")) {
        systemctl(ctx, ["disable", "--now", nome], { ignorarFalha: true });
      }
    }
    fs.unlinkSync(path.join(diretorio, nome));
    removeu = true;
  }
  if (removeu && typeof ctx.comandoExiste === "function" && ctx.comandoExiste("systemctl")) {
    // Com recarga exigida, quem chama recarrega uma única vez ao final,
    // depois de instalar as unidades substitutas; a falha é fatal ali.
    if (!opcoes.exigirRecarga) {
      systemctl(ctx, ["daemon-reload"], { ignorarFalha: true });
    }
  }
  return removeu;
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

function ajustarLinhaAtualizacao(ctx, caminho) {
  let texto;
  try {
    texto = fs.readFileSync(caminho, "utf8");
  } catch {
    throw falha("E_VALIDACAO", "O arquivo de cron do FrequenciApp não foi encontrado.", {
      dica: "Confira a execução de scripts/servidor/instalar-rotinas.sh.",
      documentacao: "docs/instalador.md#agendador",
    });
  }
  const modo = ctx.configuracao.canalAtualizacao === "main" ? "main" : "release";
  const linhas = texto.split("\n");
  let encontrou = false;
  let alterou = false;
  for (let indice = 0; indice < linhas.length; indice += 1) {
    if (/^\s*#/.test(linhas[indice])) continue;
    if (!/atualizar\.sh/.test(linhas[indice])) continue;
    encontrou = true;
    if (/--modo\s+/.test(linhas[indice])) continue;
    const nova = linhas[indice].replace(/(atualizar\.sh["']?)/, `$1 --modo ${modo}`);
    if (nova !== linhas[indice]) {
      linhas[indice] = nova;
      alterou = true;
    }
  }
  if (!encontrou) {
    throw falha("E_VALIDACAO", "O instalar-rotinas.sh não gerou a linha de atualização.", {
      dica: "Confira ATUALIZAR_HABILITADO e o modelo de cron.",
      documentacao: "docs/instalador.md#agendador",
    });
  }
  if (alterou) {
    ctx.gravarArquivoAtomico(caminho, linhas.join("\n"), { modo: 0o644 });
    fs.chmodSync(caminho, 0o644);
  }
  return alterou;
}

function instalarCron(ctx, fuso, avisos) {
  const caminhoCron = sobRaiz(ctx.raiz, DIRETORIO_CRON);
  const ambienteArquivos = ambienteDosArquivos(ctx);
  const backupGoHabilitado =
    formatoBackup(ctx) === "go" && ambienteArquivos.BACKUP_HABILITADO !== "false";
  let textos = null;
  if (backupGoHabilitado) {
    sondarSystemdAcessivel(ctx);
    textos = textosCandidatos(ctx);
    pararTimersConcorrentes(ctx);
  }
  const removeuSystemd = limparSystemd(ctx, {
    preservarCandidato: backupGoHabilitado,
    preservarFalha: backupGoHabilitado,
    exigirRecarga: backupGoHabilitado,
  });
  const anterior = fs.existsSync(caminhoCron) ? fs.readFileSync(caminhoCron, "utf8") : null;
  let instalouUnidadesCandidatas = false;
  if (backupGoHabilitado) {
    instalouUnidadesCandidatas = instalarUnidadesCandidatasCron(ctx, textos);
    const alterouFalha = gravarUnidade(
      ctx,
      caminhoUnidadeFalha(ctx),
      renderizarUnidadeFalha(ctx, diretorioModelos(ctx)),
    );
    const alterouNotificador = provisionarNotificador(ctx, ctx.agendamentoPreparado?.notificador);
    if (
      instalouUnidadesCandidatas ||
      alterouFalha ||
      alterouNotificador ||
      removeuSystemd ||
      ctx.agendamentoPreparado?.recargaIncerta
    ) {
      systemctl(ctx, ["daemon-reload"], { rotulo: "recarregar o systemd" });
    }
    conferirUnidadesCarregadas(ctx, [
      CANDIDATO_SERVICO,
      ENTRADA_CANDIDATA,
      INSTANCIA_FALHA_CANDIDATA,
    ]);
    instalouUnidadesCandidatas = instalouUnidadesCandidatas || alterouFalha || alterouNotificador;
  }
  const ambiente = {
    ...ambienteArquivos,
    SERVIDOR_AMBIENTE_INJETADO: "true",
    APP_DIR: ctx.caminhos.appDir,
    APP_ENV_FILE: ctx.caminhos.appEnv,
    OPS_ENV_FILE: ctx.caminhos.opsEnv,
    SERVIDOR_CONFIG_DIR: ctx.caminhos.configDir,
    ESTADO_DIR: ctx.caminhos.estadoDir,
    LOG_DIR: ctx.caminhos.logDir,
    BACKUP_DIR: ctx.caminhos.backupDir,
    BACKUP_BANCO_DIR: ctx.caminhos.backupBancoDir,
    BACKUP_PLANILHAS_DIR: ctx.caminhos.backupPlanilhasDir,
    SERVIDOR_LOCK_DIR: ctx.caminhos.lockDir,
    SERVIDOR_USUARIO: ctx.usuarioServico,
    COMPOSE_PROJECT_NAME: ctx.caminhos.projetoCompose,
    PROXY_TIPO: ctx.configuracao.proxy ?? "caddy",
    TLS_MODO: ctx.configuracao.tls ?? "acme",
    ATUALIZAR_HABILITADO: String(Boolean(ctx.configuracao.habilitarAtualizacoes)),
    ATUALIZAR_MODO: ctx.configuracao.canalAtualizacao ?? "release",
    ATUALIZAR_REF: ctx.configuracao.refAtualizacao || "origin/main",
    TZ_APP: ctx.configuracao.fuso ?? "",
    CRON_TZ: process.env.CRON_TZ ?? "",
    MAILTO: process.env.MAILTO ?? "",
  };
  const resultado = executarEtapa(
    ctx,
    "bash",
    [path.join(ctx.caminhos.appDir, "scripts", "servidor", "instalar-rotinas.sh")],
    { timeout: 300000, env: ambiente },
  );
  if (resultado.status !== 0) {
    throw falha("E_VALIDACAO", "Não foi possível instalar as rotinas no cron.", {
      dica: "Confira o cron, o fuso do host e o log da instalação.",
      documentacao: "docs/instalador.md#agendador",
    });
  }
  if (ctx.configuracao.habilitarAtualizacoes) {
    ajustarLinhaAtualizacao(ctx, caminhoCron);
  }
  const depois = fs.existsSync(caminhoCron) ? fs.readFileSync(caminhoCron, "utf8") : null;
  const alterou = removeuSystemd || instalouUnidadesCandidatas || anterior !== depois;
  const acoes = [];
  if (removeuSystemd) {
    acoes.push(acao("Remove os timers antigos do systemd", null, true));
  }
  acoes.push(
    acao(
      "Instala as rotinas do FrequenciApp no cron",
      "scripts/servidor/instalar-rotinas.sh",
      alterou,
    ),
  );
  if (alterou && ctx.configuracao.habilitarAtualizacoes) {
    acoes.push(
      acao(
        `Ajusta a atualização agendada para o canal ${ctx.configuracao.canalAtualizacao}`,
        null,
        true,
      ),
    );
  }
  if (instalouUnidadesCandidatas) {
    acoes.push(acao("Instala as unidades candidatas do backup Go para o cron", null, true));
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
      fuso,
      atualizacoes: Boolean(ctx.configuracao.habilitarAtualizacoes),
      certificado: ctx.configuracao.proxy === "nginx" && ctx.configuracao.tls === "acme",
      cronArquivo: caminhoCron,
      linhas: fs.existsSync(caminhoCron)
        ? fs.readFileSync(caminhoCron, "utf8").split("\n").filter(Boolean).length
        : 0,
    },
  };
}

export function executar(ctx) {
  const { tipo, notificador } = ctx.agendamentoPreparado;
  if (tipo === "controlador") {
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
      detalhes: { semMudancas: true, agendador: "controlador" },
    };
  }
  if (tipo === "cron") validarCron(ctx);
  validarAtualizacoes(ctx);
  const fuso = conferirFuso(ctx, tipo);
  const avisos = [...fuso.avisos];
  if (tipo === "systemd") return instalarSystemd(ctx, fuso, avisos, notificador);
  return instalarCron(ctx, fuso, avisos);
}
