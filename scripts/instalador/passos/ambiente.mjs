// Etapa de ambiente: gera app.env e ops.env com segredos e permissões corretas.
import fs from "node:fs";
import path from "node:path";
import {
  acao,
  atualizarEnv,
  avisoEtapa,
  executarEtapa,
  falha,
  gravarArquivoPrivado,
  lerEnv,
  lerSegredo,
  senhaAleatoria,
  segredoAleatorio,
  sha256Arquivo,
} from "./contexto.mjs";
import { contemSegredo } from "../redigir.mjs";
import { resolverProxy } from "../configuracao-proxy.mjs";
import { resolverProxyDoAmbiente } from "../../servidor/proxy-compose.mjs";
import { estagioCronDeclarado, lerFusoHost } from "./agendador.mjs";
import { CHAVE_MIGRACOES_AUTO, politicaMigracoesAuto } from "../../servidor/ambiente-seguro.mjs";
import { inicializarFormato } from "../../servidor/backup-compat.mjs";

export const id = "ambiente";
export const titulo = "Gera app.env e ops.env com segredos e permissões corretas";
export const limiteSegundos = 300;

const FORMATO_METRICAS_TOKEN = /^[A-Za-z0-9_-]{32,200}$/;

export function lerTextoRotinas(caminho, rotulo) {
  try {
    const info = fs.lstatSync(caminho);
    if (info.isSymbolicLink() || !info.isFile()) {
      throw falha("E_VALIDACAO", `O arquivo de ${rotulo} precisa ser um arquivo regular.`, {
        documentacao: "docs/instalador.md#segurança",
      });
    }
    return fs.readFileSync(caminho, "utf8");
  } catch (erro) {
    if (erro.code === "ENOENT") return "";
    throw erro;
  }
}

function valor(mapa, chave, padrao) {
  const atual = mapa.get(chave);
  return atual && atual.trim() ? atual : padrao;
}

export function seletoresDasRotinas(textoApp, textoOps, configuracao = {}) {
  const app = lerEnv(textoApp).mapa;
  const ops = lerEnv(textoOps).mapa;
  const chaves = [
    "AGENDA_HABILITADA",
    "AGENDA_NOTIFICACOES",
    "AGENDA_PLANILHAS",
    "AGENDA_INDICADORES",
    "BACKUP_PLANILHAS_HABILITADO",
  ];
  for (const [rotulo, texto] of [
    ["app.env", textoApp],
    ["ops.env", textoOps],
  ]) {
    const vistas = new Set();
    for (const linha of texto.split(/\r?\n/)) {
      const chave = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=/.exec(linha)?.[1];
      if (!chaves.includes(chave)) continue;
      if (vistas.has(chave)) {
        throw falha("E_VALIDACAO", `${chave} está duplicada em ${rotulo}.`, {
          documentacao: "docs/instalador.md#agendador",
        });
      }
      vistas.add(chave);
    }
  }
  for (const [rotulo, mapa] of [
    ["app.env", app],
    ["ops.env", ops],
  ]) {
    for (const chave of chaves) {
      if (mapa.has(chave) && !["true", "false"].includes(mapa.get(chave))) {
        throw falha("E_VALIDACAO", `${chave} em ${rotulo} deve ser true ou false.`, {
          documentacao: "docs/instalador.md#agendador",
        });
      }
    }
  }
  const config = configuracao ?? {};
  const seletor = (chave, campo, padrao = "true") =>
    config[campo] ??
    (app.get(chave) === "false" || ops.get(chave) === "false"
      ? "false"
      : (ops.get(chave) ?? app.get(chave) ?? padrao));
  return {
    agenda: seletor("AGENDA_HABILITADA", "agendaHabilitada") === "true",
    notificacoes: seletor("AGENDA_NOTIFICACOES", "agendaNotificacoes") === "true",
    planilhas: seletor("AGENDA_PLANILHAS", "agendaPlanilhas") === "true",
    indicadores: seletor("AGENDA_INDICADORES", "agendaIndicadores") === "true",
    backupPlanilhas:
      seletor("BACKUP_PLANILHAS_HABILITADO", "backupPlanilhasHabilitado", "false") === "true",
  };
}

export function rotinasPrevistas(ctx) {
  const textoApp = lerTextoRotinas(ctx.caminhos.appEnv, "app.env");
  const textoOps = lerTextoRotinas(ctx.caminhos.opsEnv, "ops.env");
  return seletoresDasRotinas(textoApp, textoOps, ctx.configuracao ?? {});
}

export function validarModoProxyPersistido(ctx) {
  if (!ctx.estadoResultado?.presente && !fs.existsSync(ctx.caminhos.identidade)) return;
  const texto = lerTextoRotinas(ctx.caminhos.opsEnv, "ops.env");
  if (!texto) return;
  const desejado = resolverProxy(ctx.configuracao);
  let atual;
  try {
    atual = resolverProxyDoAmbiente(Object.fromEntries(lerEnv(texto).mapa));
  } catch (erro) {
    throw falha("E_VALIDACAO", erro.message, {
      documentacao: "docs/auto-hospedagem.md#proxy-do-host",
    });
  }
  if (
    atual.modo !== desejado.modo ||
    atual.porta !== desejado.porta ||
    (atual.modo === "sistema" && atual.tipo !== desejado.tipo)
  ) {
    throw falha("E_VALIDACAO", "A escolha diverge do proxy registrado em ops.env.", {
      dica: "Aplique com a configuração registrada. A troca de borda exige operação separada.",
      documentacao: "docs/auto-hospedagem.md#proxy-do-host",
    });
  }
}

// Impede que a retomada descarte uma seleção de proxy ainda não persistida.
export function validarProxySemAmbiente(ctx) {
  const ops = lerEnv(lerTextoRotinas(ctx.caminhos.opsEnv, "ops.env")).mapa;
  const { ambiente } = resolverProxy(ctx.configuracao);
  for (const [chave, desejado] of Object.entries(ambiente)) {
    const atual = ops.get(chave) ?? { PROXY_MODO: "container", PROXY_HOST_PORTA: "" }[chave];
    if (atual !== desejado) {
      throw falha("E_VALIDACAO", "A seleção do proxy exige reconciliar o ambiente.", {
        dica: "Retome com --desde-etapa ambiente para persistir a configuração do proxy.",
        documentacao: "docs/instalador.md#retomada",
      });
    }
  }
}

export function validarRotinasSemAmbiente(ctx) {
  const app = lerEnv(lerTextoRotinas(ctx.caminhos.appEnv, "app.env")).mapa;
  const ops = lerEnv(lerTextoRotinas(ctx.caminhos.opsEnv, "ops.env")).mapa;
  const previsto = rotinasPrevistas(ctx);
  for (const [chave, campo] of [
    ["AGENDA_NOTIFICACOES", "notificacoes"],
    ["AGENDA_PLANILHAS", "planilhas"],
    ["AGENDA_INDICADORES", "indicadores"],
  ]) {
    if (
      (app.get(chave) ?? "true") !== (ops.get(chave) ?? "true") ||
      (ops.get(chave) ?? app.get(chave) ?? "true") !== String(previsto[campo])
    ) {
      throw falha("E_VALIDACAO", `${chave} exige reconciliar os arquivos de ambiente.`, {
        dica: "Retome a partir da etapa ambiente.",
        documentacao: "docs/instalador.md#retomada",
      });
    }
  }
  for (const [chave, campo] of [
    ["AGENDA_HABILITADA", "agenda"],
    ["BACKUP_PLANILHAS_HABILITADO", "backupPlanilhas"],
  ]) {
    const padrao = campo === "backupPlanilhas" ? "false" : "true";
    if ((ops.get(chave) ?? app.get(chave) ?? padrao) !== String(previsto[campo])) {
      throw falha("E_VALIDACAO", `${chave} exige reconciliar os arquivos de ambiente.`, {
        dica: "Retome a partir da etapa ambiente.",
        documentacao: "docs/instalador.md#retomada",
      });
    }
  }
}

export function ajustarProprietario(ctx, caminho) {
  if (ctx.modoTeste || ctx.uid !== 0) return false;
  const usuario = ctx.usuarioServico;
  const uid = executarEtapa(ctx, "id", ["-u", usuario], { timeout: 10000 });
  const gid = executarEtapa(ctx, "id", ["-g", usuario], { timeout: 10000 });
  if (uid.status !== 0 || gid.status !== 0) return false;
  const numeroUid = Number(String(uid.stdout).trim());
  const numeroGid = Number(String(gid.stdout).trim());
  if (!Number.isFinite(numeroUid) || !Number.isFinite(numeroGid)) return false;
  const informacao = fs.statSync(caminho);
  if (informacao.uid === numeroUid && informacao.gid === numeroGid) return false;
  const resultado = executarEtapa(ctx, "chown", [`${numeroUid}:${numeroGid}`, caminho], {
    timeout: 30000,
  });
  if (resultado.status !== 0) {
    throw falha(
      "E_VALIDACAO",
      "Não foi possível ajustar o proprietário de um arquivo de ambiente.",
      {
        dica: "Confira a conta de implantação e a permissão de root.",
        documentacao: "docs/instalador.md#segurança",
        saida: 5,
      },
    );
  }
  return true;
}

function imagemAplicacao(configuracao) {
  const base = configuracao.imagem || "ghcr.io/eemtijca/frequenciapp";
  if (configuracao.imagemDigest) return `${base}@${configuracao.imagemDigest}`;
  if (configuracao.tag) return `${base}:${configuracao.tag}`;
  if (base.includes(":")) return base;
  return "frequenciapp:local";
}

function lerArquivoGoogle(caminho) {
  if (!caminho) return new Map();
  return lerEnv(lerSegredo(caminho, "credencial do Google")).mapa;
}

function prepararSenha(ctx, email, arquivoInformado, rotulo, chave) {
  if (!email) return { caminho: "", senha: "", gerada: false };
  if (arquivoInformado) {
    const senha = lerSegredo(arquivoInformado, `senha de ${rotulo}`);
    ctx.segredos.push(senha);
    return { caminho: arquivoInformado, senha, gerada: false };
  }
  const caminho = path.join(ctx.caminhos.configDir, `senha-${chave}`);
  if (fs.existsSync(caminho)) {
    const senha = lerSegredo(caminho, `senha de ${rotulo}`);
    ctx.segredos.push(senha);
    return { caminho, senha, gerada: false };
  }
  const senha = senhaAleatoria();
  ctx.segredos.push(senha);
  gravarArquivoPrivado(caminho, `${senha}\n`, ctx.gravarArquivoAtomico);
  return { caminho, senha, gerada: true };
}

export function executar(ctx) {
  const configuracao = ctx.configuracao;
  const estagioCron = estagioCronDeclarado(ctx);
  const appExistente = lerTextoRotinas(ctx.caminhos.appEnv, "app.env");
  const opsExistente = lerTextoRotinas(ctx.caminhos.opsEnv, "ops.env");
  const migracoesAuto = politicaMigracoesAuto(appExistente, opsExistente);
  const appAtual = lerEnv(appExistente).mapa;
  const opsAtual = lerEnv(opsExistente).mapa;
  const rotinas = rotinasPrevistas(ctx);
  const acoes = [];
  const avisos = [];

  const postgresUsuario = valor(appAtual, "POSTGRES_USER", "frequencia");
  const postgresBanco = valor(appAtual, "POSTGRES_DB", "frequencia");
  let senhaBanco = valor(appAtual, "POSTGRES_PASSWORD", "");
  let authSecret = valor(appAtual, "AUTH_SECRET", "");
  let cronSecret = valor(appAtual, "CRON_SECRET", "");
  let metricasToken = valor(appAtual, "METRICAS_TOKEN", "");
  const gerados = [];
  if (!senhaBanco) {
    senhaBanco = segredoAleatorio(24)
      .replace(/[^A-Za-z0-9]/g, "")
      .slice(0, 40);
    gerados.push("POSTGRES_PASSWORD");
  }
  if (!authSecret || authSecret.length < 32) {
    authSecret = segredoAleatorio(32);
    gerados.push("AUTH_SECRET");
  }
  if (!cronSecret || cronSecret.length < 32) {
    cronSecret = segredoAleatorio(32);
    gerados.push("CRON_SECRET");
  }
  // O token vale para toda a vida da instalação: trocar invalida a coleta.
  if (!FORMATO_METRICAS_TOKEN.test(metricasToken)) {
    metricasToken = segredoAleatorio(32);
    gerados.push("METRICAS_TOKEN");
  }
  ctx.segredos.push(senhaBanco, authSecret, cronSecret, metricasToken);

  const usuarioUrl = encodeURIComponent(postgresUsuario);
  const senhaUrl = encodeURIComponent(senhaBanco);
  const bancoUrl = `postgresql://${usuarioUrl}:${senhaUrl}@db:5432/${encodeURIComponent(postgresBanco)}`;
  const commit = ctx.commitDetectado || configuracao.commit || ctx.estado?.commit || "local";
  const google = lerArquivoGoogle(configuracao.arquivoGoogle);

  const appDesejado = new Map([
    ["POSTGRES_USER", postgresUsuario],
    ["POSTGRES_PASSWORD", senhaBanco],
    ["POSTGRES_DB", postgresBanco],
    // O Compose resolve as conexões internas; o host não recebe uma conexão paralela.
    ["DATABASE_URL", ["controlador", "completo"].includes(configuracao.perfil) ? "" : bancoUrl],
    ["DIRECT_URL", ["controlador", "completo"].includes(configuracao.perfil) ? "" : bancoUrl],
    ["AUTH_SECRET", authSecret],
    ["CRON_SECRET", cronSecret],
    ["METRICAS_TOKEN", metricasToken],
    ["COMMIT_SHA", commit],
    ["TZ_APP", configuracao.fuso],
    ["PERMITIR_HTTP", "false"],
    ["MIGRAR_NA_PARTIDA", estagioCron === "final" ? "false" : "true"],
    ["AGENDA_URL", "http://127.0.0.1:3000"],
    ["AGENDA_TIMEOUT", "300"],
    ["AGENDA_NOTIFICACOES", String(rotinas.notificacoes)],
    ["AGENDA_PLANILHAS", String(rotinas.planilhas)],
    ["AGENDA_INDICADORES", String(rotinas.indicadores)],
  ]);
  for (const [chave, item] of google) {
    if (
      ![
        "AGENDA_HABILITADA",
        "AGENDA_NOTIFICACOES",
        "AGENDA_PLANILHAS",
        "AGENDA_INDICADORES",
        "BACKUP_PLANILHAS_HABILITADO",
      ].includes(chave)
    ) {
      appDesejado.set(chave, item);
    }
  }

  const dominio = configuracao.dominio;
  const fingerprintGpg = (
    process.env.BACKUP_GPG_FINGERPRINT ||
    configuracao.destinatarioGpg ||
    ""
  ).toUpperCase();
  const portaHttp = String(configuracao.portaHttp);
  const portaHttps = String(configuracao.portaHttps);
  const proxy = resolverProxy(configuracao);
  const instalacaoNova = !appExistente && !opsExistente;
  const observabilidadeAtual = opsAtual.get("OBSERVABILIDADE_HABILITADA");
  const observabilidadeHabilitada =
    observabilidadeAtual && observabilidadeAtual.trim()
      ? observabilidadeAtual
      : instalacaoNova
        ? "true"
        : "false";
  const prometheusPorta = valor(opsAtual, "PROMETHEUS_PORTA", "9090");
  const portaSaude = proxy.modo === "sistema" && portaHttps !== "443" ? `:${portaHttps}` : "";
  const opsDesejado = new Map([
    ...Object.entries(proxy.ambiente),
    ["PROXY_HTTP_PORTA", portaHttp],
    ["PROXY_HTTPS_PORTA", portaHttps],
    ["OBSERVABILIDADE_HABILITADA", observabilidadeHabilitada],
    ["PROMETHEUS_PORTA", prometheusPorta],
    ...(proxy.modo === "container"
      ? [["CERTBOT_CERTS_DIR", `${ctx.caminhos.appDir}/infra/servidor/nginx/certificados`]]
      : []),
    ["APP_DIR", ctx.caminhos.appDir],
    ["APP_ENV_FILE", ctx.caminhos.appEnv],
    ["OPS_ENV_FILE", ctx.caminhos.opsEnv],
    ["SERVIDOR_CONFIG_DIR", ctx.caminhos.configDir],
    ["ESTADO_DIR", ctx.caminhos.estadoDir],
    ["LOG_DIR", ctx.caminhos.logDir],
    ["BACKUP_DIR", ctx.caminhos.backupDir],
    ["BACKUP_BANCO_DIR", ctx.caminhos.backupBancoDir],
    ["BACKUP_PLANILHAS_DIR", ctx.caminhos.backupPlanilhasDir],
    ["SERVIDOR_USUARIO", ctx.usuarioServico],
    ["SERVIDOR_IDENTIDADE_ARQUIVO", ctx.caminhos.identidade],
    ["SERVIDOR_LOCK_DIR", ctx.caminhos.lockDir],
    ["COMPOSE_PROJECT_NAME", ctx.caminhos.projetoCompose],
    ["APP_IMAGEM", imagemAplicacao(configuracao)],
    ["APP_IMAGEM_BACKUP", "frequenciapp-backup:local"],
    ["BACKUP_MODO", configuracao.modoBackup],
    ["BACKUP_CRIPTOGRAFIA", configuracao.criptografia],
    ["BACKUP_GPG_DESTINATARIO", fingerprintGpg],
    ["BACKUP_GPG_FINGERPRINT", fingerprintGpg],
    [
      "BACKUP_GPG_CHAVE_PUBLICA",
      process.env.BACKUP_GPG_CHAVE_PUBLICA ||
        path.join(ctx.caminhos.configDir, "backup-publica.asc"),
    ],
    ["GPG_BASE_CURTA", "/tmp"],
    ["BACKUP_AGE_DESTINATARIOS", configuracao.destinatariosAge || ""],
    ["BACKUP_AGE_DESTINATARIOS_SHA256", ""],
    ["BACKUP_CATALOGO_PERSISTENTE", "true"],
    [
      "BACKUP_RCLONE_CONFIG",
      configuracao.configRclone || path.join(ctx.caminhos.configDir, "rclone.conf"),
    ],
    ["BACKUP_REMOTO", configuracao.destino || ""],
    ["BACKUP_VERIFICAR_REMOTO", "true"],
    ["BACKUP_RETER_DIAS", String(configuracao.retencaoDias)],
    ["BACKUP_RETER_MINIMO", String(configuracao.retencaoMinimo)],
    ["BACKUP_RETER_REMOTO", "false"],
    ["BACKUP_ESPACO_MINIMO_MB", "512"],
    ["BACKUP_INCLUIR_AMBIENTE", "true"],
    ["BACKUP_AMBIENTE_ARQUIVO", ctx.caminhos.appEnv],
    ["BACKUP_PLANILHAS_HABILITADO", String(rotinas.backupPlanilhas)],
    ["ATUALIZAR_HABILITADO", "false"],
    ["ATUALIZAR_MODO", "auto"],
    ["ATUALIZAR_REF", "origin/main"],
    ["ATUALIZAR_REMOTO", "origin"],
    ["ATUALIZAR_BACKUP_ANTES", "true"],
    ["ATUALIZAR_PERMITIR_MIGRACOES", "false"],
    [CHAVE_MIGRACOES_AUTO, String(migracoesAuto)],
    ["ATUALIZAR_VERIFICAR_IMAGEM", "true"],
    ["ATUALIZAR_SAUDE_URL", `https://${dominio}${portaSaude}/api/saude`],
    ["ATUALIZAR_TIMEOUT_SAUDE", "180"],
    ["ATUALIZAR_ESPACO_MINIMO_MB", "2048"],
    ["AGENDA_HABILITADA", String(rotinas.agenda)],
    ["AGENDA_NOTIFICACOES", String(rotinas.notificacoes)],
    ["AGENDA_PLANILHAS", String(rotinas.planilhas)],
    ["AGENDA_INDICADORES", String(rotinas.indicadores)],
    ["AGENDA_URL", "http://127.0.0.1:3000"],
    ["AGENDA_TIMEOUT", "300"],
    ["AGENDA_HORARIO", valor(opsAtual, "AGENDA_HORARIO", "*/5 * * * *")],
    ["BACKUP_HORARIO", valor(opsAtual, "BACKUP_HORARIO", "30 2 * * *")],
    ["BACKUP_PLANILHAS_HORARIO", valor(opsAtual, "BACKUP_PLANILHAS_HORARIO", "0 3 * * *")],
    ["ATUALIZAR_HORARIO", valor(opsAtual, "ATUALIZAR_HORARIO", "30 4 * * *")],
    ["CERTBOT_RENOVAR_HORARIO", valor(opsAtual, "CERTBOT_RENOVAR_HORARIO", "15 2 * * *")],
    ["TZ_APP", configuracao.fuso],
  ]);
  if (["controlador", "completo"].includes(configuracao.perfil)) {
    // O cron consome a observação, nunca o fuso desejado como se fosse prova.
    const fuso = lerFusoHost(ctx);
    opsDesejado.set(
      "CRON_FUSO_SISTEMA",
      fuso.verificado && /^[a-zA-Z0-9_+/-]+$/.test(fuso.host) ? fuso.host : "",
    );
  }
  if (configuracao.criptografia === "age" && configuracao.destinatariosAge) {
    const arquivo = configuracao.destinatariosAge;
    if (!fs.existsSync(arquivo)) {
      throw falha("E_BACKUP", "O arquivo de destinatários age não foi encontrado.", {
        documentacao: "docs/instalador.md#backup",
      });
    }
    opsDesejado.set("BACKUP_AGE_DESTINATARIOS_SHA256", sha256Arquivo(arquivo));
  }

  const app = atualizarEnv(
    appExistente,
    appDesejado,
    "# FrequenciApp. Ambiente da aplicação gerado pelo instalador. Não editar à mão.\n# Este arquivo contém segredos e deve permanecer com modo 600.",
  );
  const ops = atualizarEnv(
    opsExistente,
    opsDesejado,
    "# FrequenciApp. Ambiente operacional gerado pelo instalador. Não editar à mão.\n# Este arquivo contém configuração do host e deve permanecer com modo 600.",
  );
  const modoApp = fs.existsSync(ctx.caminhos.appEnv)
    ? fs.statSync(ctx.caminhos.appEnv).mode & 0o777
    : null;
  const modoOps = fs.existsSync(ctx.caminhos.opsEnv)
    ? fs.statSync(ctx.caminhos.opsEnv).mode & 0o777
    : null;
  if (app.alterou || modoApp !== 0o600) {
    gravarArquivoPrivado(ctx.caminhos.appEnv, app.texto, ctx.gravarArquivoAtomico);
    acoes.push(acao("Grava o app.env com modo 600", "install -m 600 app.env", true));
  } else {
    acoes.push(acao("O app.env já está atualizado com modo 600", null, false));
  }
  if (ops.alterou || modoOps !== 0o600) {
    gravarArquivoPrivado(ctx.caminhos.opsEnv, ops.texto, ctx.gravarArquivoAtomico);
    acoes.push(acao("Grava o ops.env com modo 600", "install -m 600 ops.env", true));
  } else {
    acoes.push(acao("O ops.env já está atualizado com modo 600", null, false));
  }
  if (ajustarProprietario(ctx, ctx.caminhos.appEnv)) {
    acoes.push(
      acao(
        `Ajusta o app.env para a conta ${ctx.usuarioServico}`,
        `chown ${ctx.usuarioServico}:${ctx.usuarioServico} app.env`,
        true,
      ),
    );
  }
  if (ajustarProprietario(ctx, ctx.caminhos.opsEnv)) {
    acoes.push(
      acao(
        `Ajusta o ops.env para a conta ${ctx.usuarioServico}`,
        `chown ${ctx.usuarioServico}:${ctx.usuarioServico} ops.env`,
        true,
      ),
    );
  }
  // O inicializador já entrega posse e modo duráveis ao dono do diretório
  // de estado; nenhum ajuste posterior de proprietário pode enfraquecê-los.
  if (!ctx.backupInicialExecutor) inicializarFormato(ctx.caminhos.estadoDir);

  const chavesConfig = [
    "perfil",
    "canal",
    "tag",
    "ref",
    "diretorioFonte",
    "imagem",
    "imagemDigest",
    "proxy",
    "proxyModo",
    "proxyHostPorta",
    "tls",
    "dominio",
    "emailAcme",
    "emailAdmin",
    "arquivoSenhaAdmin",
    "emailCoordenacao",
    "arquivoSenhaCoordenacao",
    "arquivoGoogle",
    "pularContas",
    "seed",
    "modoBackup",
    "criptografia",
    "destinatarioGpg",
    "destinatariosAge",
    "configRclone",
    "configDropbox",
    "arquivoTokenDropbox",
    "operadorControlador",
    "destino",
    "retencaoDias",
    "retencaoMinimo",
    "agendaHabilitada",
    "agendaNotificacoes",
    "agendaPlanilhas",
    "agendaIndicadores",
    "backupPlanilhasHabilitado",
    "fuso",
    "habilitarAtualizacoes",
    "canalAtualizacao",
    "refAtualizacao",
    "firewall",
    "portaSsh",
    "portaHttp",
    "portaHttps",
    "tempoLimite",
    "acmeStaging",
  ];
  const configuracaoEfetiva = {};
  for (const chave of chavesConfig) {
    const valor = configuracao[chave];
    if (valor === undefined || valor === null || valor === "") continue;
    configuracaoEfetiva[chave] = valor;
  }
  if (contemSegredo(configuracaoEfetiva)) {
    throw falha("E_VALIDACAO", "A configuração efetiva contém um valor que parece segredo.", {
      documentacao: "docs/instalador.md#segurança",
    });
  }
  const caminhoConfig = path.join(ctx.caminhos.configDir, "instalador.json");
  const textoConfig = `${JSON.stringify(configuracaoEfetiva, null, 2)}\n`;
  const configExistente = fs.existsSync(caminhoConfig)
    ? fs.readFileSync(caminhoConfig, "utf8")
    : "";
  const modoConfig = fs.existsSync(caminhoConfig) ? fs.statSync(caminhoConfig).mode & 0o777 : null;
  if (configExistente !== textoConfig || modoConfig !== 0o600) {
    gravarArquivoPrivado(caminhoConfig, textoConfig, ctx.gravarArquivoAtomico);
    acoes.push(acao("Grava a configuração efetiva em instalador.json com modo 600", null, true));
  } else {
    acoes.push(acao("A configuração efetiva já está gravada com modo 600", null, false));
  }

  const senhaAdmin = configuracao.pularContas
    ? { caminho: "", senha: "", gerada: false }
    : prepararSenha(
        ctx,
        configuracao.emailAdmin,
        configuracao.arquivoSenhaAdmin,
        "administração",
        "admin",
      );
  const senhaCoordenacao = configuracao.pularContas
    ? { caminho: "", senha: "", gerada: false }
    : prepararSenha(
        ctx,
        configuracao.emailCoordenacao,
        configuracao.arquivoSenhaCoordenacao,
        "coordenação",
        "coordenacao",
      );
  if (senhaAdmin.gerada) {
    acoes.push(acao("Gera a senha inicial da administração em arquivo 600", null, true));
  }
  if (senhaCoordenacao.gerada) {
    acoes.push(acao("Gera a senha inicial da coordenação em arquivo 600", null, true));
  }
  if (senhaAdmin.caminho) {
    avisos.push(
      avisoEtapa(
        "A_SENHA_ARQUIVO",
        `A senha inicial da administração está em ${senhaAdmin.caminho}; remova o arquivo após o primeiro acesso.`,
        "docs/instalador.md#segurança",
      ),
    );
  }
  if (senhaCoordenacao.caminho) {
    avisos.push(
      avisoEtapa(
        "A_SENHA_ARQUIVO",
        `A senha inicial da coordenação está em ${senhaCoordenacao.caminho}; remova o arquivo após o primeiro acesso.`,
        "docs/instalador.md#segurança",
      ),
    );
  }
  for (const nome of gerados) {
    avisos.push(
      avisoEtapa(
        "A_SEGREDO_GERADO",
        `O segredo ${nome} foi gerado e gravado apenas nos arquivos de ambiente com modo 600.`,
        "docs/instalador.md#segurança",
      ),
    );
  }
  ctx.senhas = { admin: senhaAdmin, coordenacao: senhaCoordenacao };
  ctx.ambiente = new Map([...appDesejado, ...opsDesejado]);
  ctx.ambienteBase = {
    ...(ctx.ambienteBase ?? {}),
    APP_DIR: ctx.caminhos.appDir,
    APP_ENV_FILE: ctx.caminhos.appEnv,
    OPS_ENV_FILE: ctx.caminhos.opsEnv,
    SERVIDOR_CONFIG_DIR: ctx.caminhos.configDir,
    ESTADO_DIR: ctx.caminhos.estadoDir,
    LOG_DIR: ctx.caminhos.logDir,
    BACKUP_DIR: ctx.caminhos.backupDir,
    BACKUP_BANCO_DIR: ctx.caminhos.backupBancoDir,
    SERVIDOR_LOCK_DIR: ctx.caminhos.lockDir,
    SERVIDOR_USUARIO: ctx.usuarioServico,
    COMPOSE_PROJECT_NAME: ctx.caminhos.projetoCompose,
    SERVIDOR_IDENTIDADE_ARQUIVO: ctx.caminhos.identidade,
  };
  return {
    estado: "concluida",
    acoes,
    avisos,
    detalhes: {
      semMudancas: acoes.every((item) => !item.altera),
      gerados,
      appEnv: ctx.caminhos.appEnv,
      opsEnv: ctx.caminhos.opsEnv,
      arquivoAdmin: senhaAdmin.caminho || null,
      arquivoCoordenacao: senhaCoordenacao.caminho || null,
    },
  };
}
