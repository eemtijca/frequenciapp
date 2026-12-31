// Gera a config pt-BR, compila o executor em contêiner pinado e publica o par versionado.
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  identidadeDaConexao,
  identificadorPostgres,
  resolverSchema,
} from "../../src/infra/schema-postgres.mjs";
import { politicaMigracoesAuto, validarConteudoAmbiente } from "../servidor/ambiente-seguro.mjs";
import { destinatarioGpg as selecionarChaveDeCifra } from "../servidor/destinatario.mjs";
import { compararRegistro, identidadeCompose } from "../servidor/identidade.mjs";
import {
  resolverProxyDoAmbiente,
  validarArquivosProxy,
  validarModeloProxy,
} from "../servidor/proxy-compose.mjs";
import { reconferirAutoridadeAdocao } from "./adocao-manutencao.mjs";
import { sincronizarDiretorio } from "./estado.mjs";
import { conferirLeituraObservabilidade } from "./observabilidade.mjs";
import { ErroInstalador } from "./json.mjs";
import { acao, executarEtapa, falha, lerEnv, sha256Arquivo, sobRaiz } from "./passos/contexto.mjs";

export const IMAGEM_GO_PINADA =
  "golang:1.27.5-bookworm@sha256:d545147393d9f53226bb60624f0f53a6173493c9d3eb456ec800e15b9152036e";
export const NOME_BINARIO_EXECUTOR = "frequenciapp-manutencao";
export const NOME_CONFIG_EXECUTOR = "manutencao.json";
export const NOME_MANIFESTO_EXECUTOR = "manifesto.json";
export const ESQUEMA_MANIFESTO_EXECUTOR = 1;
export const LIMITE_CONFIG_MANUTENCAO = 1024 * 1024;

const CHAVES_CONFIG = [
  "esquema",
  "diretorioCompose",
  "arquivosCompose",
  "arquivoEnvCompose",
  "arquivoEnvOperacao",
  "projeto",
  "servicoBanco",
  "nomeBanco",
  "usuarioBanco",
  "usuarioRestauracao",
  "diretorioBackup",
  "diretorioEstado",
  "remoto",
  "arquivoRclone",
  "caminhoTrava",
  "cifra",
  "atualizacao",
];

const CHAVES_ATUALIZACAO = [
  "habilitada",
  "canal",
  "release",
  "referenciaMain",
  "permitirMigracoes",
  "automacao",
  "imagem",
];

export const MODOS_AUTOMACAO = ["manual", "preparo", "completa"];

const PADROES_CAMPOS = new Map([
  ["criptografia", "gpg"],
  ["destinatarioGpg", ""],
  ["destinatariosAge", ""],
  ["configRclone", ""],
  ["destino", ""],
  ["habilitarAtualizacoes", false],
  ["canalAtualizacao", "release"],
  ["refAtualizacao", ""],
  ["imagem", "ghcr.io/eemtijca/frequenciapp"],
]);

const REGEX_IDENTIFICADOR = /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/;
const REGEX_PROJETO = /^[a-z0-9][a-z0-9_-]*$/;
const REGEX_SERVICO = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
const REGEX_REVISAO = /^[a-f0-9]{40}$|^[a-f0-9]{64}$/;
const REGEX_SHA256 = /^[a-f0-9]{64}$/;
const REGEX_RELEASE = /^v\d+\.\d+\.\d+$/;
const REGEX_AGE = /^age1[0-9a-z]+$/;
const DIRETORIO_ESTADO_EXECUTOR = "/var/lib/frequenciapp-manutencao";
const NOME_PENDENCIA = "tentativa-pendente.json";

export function caminhosExecutor(raiz = "/", adocao) {
  const sufixo = adocao ? `-${adocao.projeto}` : "";
  const base = path.resolve(sobRaiz(raiz, `/opt/frequenciapp-executor${sufixo}`));
  const versoes = path.join(base, "versoes");
  const atual = path.join(base, "atual");
  return {
    base,
    versoes,
    atual,
    atualBinario: path.join(atual, NOME_BINARIO_EXECUTOR),
    atualConfig: path.join(atual, NOME_CONFIG_EXECUTOR),
    atualManifesto: path.join(atual, NOME_MANIFESTO_EXECUTOR),
  };
}

function caminhoEstadoExecutor(ctx) {
  const sufixo = ctx.adocao ? `-${ctx.adocao.projeto}` : "";
  return sobRaiz(ctx.raiz, `${DIRETORIO_ESTADO_EXECUTOR}${sufixo}`);
}

function erroExecutor(mensagem, dica, opcoes = {}) {
  return falha(opcoes.codigo ?? "E_VALIDACAO", mensagem, {
    dica,
    documentacao: "docs/instalador.md#executor",
    ...opcoes,
  });
}

export function validarModoAutomacao(valor, origem = "A automação da atualização") {
  const texto = typeof valor === "string" ? valor.trim() : "";
  if (!MODOS_AUTOMACAO.includes(texto)) {
    throw erroExecutor(
      `${origem} precisa ser manual, preparo ou completa.`,
      "Corrija a política de automação antes de repetir.",
    );
  }
  return texto;
}

function lstatSeguro(caminho, rotulo, opcoes) {
  try {
    return fs.lstatSync(caminho, opcoes);
  } catch (erro) {
    if (erro.code === "ENOENT") return null;
    throw erroExecutor(
      `Não foi possível consultar ${rotulo}.`,
      "Confira as permissões do caminho.",
    );
  }
}

function exigirDiretorioCanonico(caminho, rotulo) {
  const info = lstatSeguro(caminho, rotulo);
  if (!info || info.isSymbolicLink() || !info.isDirectory()) {
    throw erroExecutor(
      `${rotulo} precisa ser um diretório regular.`,
      "Confira o caminho antes de repetir.",
    );
  }
  let real;
  try {
    real = fs.realpathSync(caminho);
  } catch {
    throw erroExecutor(
      `Não foi possível resolver ${rotulo}.`,
      "Confira o caminho antes de repetir.",
    );
  }
  if (real !== caminho) {
    throw erroExecutor(
      `${rotulo} precisa usar caminho canônico.`,
      "Remova links simbólicos do caminho.",
    );
  }
  return info;
}

function autoridadeExecutor(ctx) {
  const raiz = ctx.raiz ?? "/";
  if (ctx.modoTeste && raiz === "/") {
    throw erroExecutor(
      "O modo teste do executor exige uma raiz descartável diferente de /.",
      "Informe uma raiz sintética explícita no ambiente de laboratório.",
    );
  }
  const uid = raiz === "/" ? 0 : process.geteuid();
  const info = exigirDiretorioCanonico(raiz, "A raiz da custódia do executor");
  // A raiz real e a raiz sintética seguem a mesma regra: dono esperado e
  // nenhuma escrita por grupo ou por terceiros.
  if (info.uid !== uid || info.mode & 0o022) {
    throw erroExecutor(
      "A raiz da custódia do executor não é privada da conta esperada.",
      "Use uma raiz controlada pela conta que publica o par.",
    );
  }
  return { raiz, uid };
}

const cacheUidServicoExecutor = new WeakMap();

function uidServicoExecutor(ctx) {
  if (ctx.raiz !== "/" || ctx.modoTeste === true) return null;
  if (cacheUidServicoExecutor.has(ctx)) return cacheUidServicoExecutor.get(ctx);
  const conta = String(ctx.usuarioServico ?? process.env.SERVIDOR_USUARIO ?? "").trim();
  let uid = null;
  if (/^[a-z_][a-z0-9_-]*[$]?$/.test(conta) && typeof ctx.executar === "function") {
    const resultado = executarEtapa(ctx, "id", ["-u", "--", conta], {
      timeout: 5000,
      ambienteExclusivo: true,
      env: ambienteMinimo(ctx),
    });
    const numero = Number(String(resultado.stdout ?? "").trim());
    if (resultado.status === 0 && Number.isInteger(numero) && numero > 0 && numero <= 4294967294) {
      uid = numero;
    }
  }
  cacheUidServicoExecutor.set(ctx, uid);
  return uid;
}

function donosPermitidos(ctx, permitirServico) {
  const { uid } = autoridadeExecutor(ctx);
  const donos = new Set([uid]);
  if (permitirServico) {
    const servico = uidServicoExecutor(ctx);
    if (servico !== null) donos.add(servico);
  }
  return donos;
}

function caminhoRelativoCustodiado(raiz, caminho) {
  const relativo = path.relative(raiz, caminho);
  if (
    !path.isAbsolute(caminho) ||
    path.resolve(caminho) !== caminho ||
    relativo === ".." ||
    relativo.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativo)
  ) {
    throw erroExecutor(
      "Um caminho do executor está fora da raiz de custódia.",
      "Confira os caminhos do par, da trava e do estado persistente.",
    );
  }
  return relativo;
}

function diretorioCustodiado(
  ctx,
  caminho,
  { ausente = false, privado = false, permitirServico = false } = {},
) {
  const { raiz } = autoridadeExecutor(ctx);
  const donos = donosPermitidos(ctx, permitirServico);
  const relativo = caminhoRelativoCustodiado(raiz, caminho);
  let atual = raiz;
  let info = fs.lstatSync(atual);
  if (!info.isDirectory() || !donos.has(info.uid) || info.mode & 0o022) {
    throw erroExecutor(
      "O diretório de custódia do executor ou um de seus pais não é regular e protegido pela conta esperada.",
      "Preserve os arquivos e confira a posse, os modos e os caminhos antes de repetir.",
    );
  }
  for (const parte of relativo ? relativo.split(path.sep) : []) {
    atual = path.join(atual, parte);
    info = lstatSeguro(atual, "o diretório de custódia do executor");
    if (!info && ausente) return null;
    if (!info?.isDirectory() || !donos.has(info.uid) || info.mode & 0o022) {
      throw erroExecutor(
        "O diretório de custódia do executor ou um de seus pais não é regular e protegido pela conta esperada.",
        "Preserve os arquivos e confira a posse, os modos e os caminhos antes de repetir.",
      );
    }
  }
  if (privado && (info.mode & 0o777) !== 0o700) {
    throw erroExecutor(
      "O diretório privado de custódia do executor precisa ter modo 0700.",
      "Confira a proteção do estado da manutenção.",
    );
  }
  return info;
}

function arquivoCustodiado(ctx, caminho, rotulo, opcoes = {}) {
  const { permitirServico = false, ...resto } = opcoes;
  diretorioCustodiado(ctx, path.dirname(caminho), { permitirServico });
  const info = exigirArquivoRegular(caminho, rotulo, resto);
  const donos = donosPermitidos(ctx, permitirServico);
  if (!donos.has(info.uid) || info.nlink !== 1 || info.mode & 0o022) {
    throw erroExecutor(
      `${rotulo} não está sob a custódia da conta esperada.`,
      "Confira a posse, as permissões e os links do arquivo antes de usar o executor.",
    );
  }
  return info;
}

function exigirArquivoRegular(caminho, rotulo, opcoes = {}) {
  const info = lstatSeguro(caminho, rotulo);
  if (!info || info.isSymbolicLink() || !info.isFile()) {
    throw erroExecutor(
      `${rotulo} precisa ser um arquivo regular.`,
      "Confira o caminho antes de repetir.",
    );
  }
  let real;
  try {
    real = fs.realpathSync(caminho);
  } catch {
    throw erroExecutor(
      `Não foi possível resolver ${rotulo}.`,
      "Confira o caminho antes de repetir.",
    );
  }
  if (real !== caminho) {
    throw erroExecutor(
      `${rotulo} precisa usar caminho canônico.`,
      "Remova links simbólicos do caminho.",
    );
  }
  if (opcoes.privado && (info.mode & 0o037) !== 0) {
    throw erroExecutor(
      `${rotulo} não pode ter execução ou escrita de grupo nem acesso de outros.`,
      "Ajuste as permissões para modo restrito antes de repetir.",
    );
  }
  if (opcoes.modoPrivado && (info.mode & 0o077) !== 0) {
    throw erroExecutor(
      `${rotulo} não pode ter permissões para grupo ou outros.`,
      "Ajuste as permissões para modo 600 antes de repetir.",
    );
  }
  if (opcoes.executavel && (info.mode & 0o111) === 0) {
    throw erroExecutor(`${rotulo} precisa ser executável.`, "Confira a compilação do executor.");
  }
  if (opcoes.maxBytes !== undefined && info.size > opcoes.maxBytes) {
    throw erroExecutor(
      `${rotulo} excede o limite permitido.`,
      "Confira o arquivo antes de repetir.",
    );
  }
  return info;
}

function lerJsonRegular(caminho, rotulo, opcoes = {}) {
  exigirArquivoRegular(caminho, rotulo, opcoes);
  let texto;
  try {
    texto = fs.readFileSync(caminho, "utf8");
  } catch {
    throw erroExecutor(`Não foi possível ler ${rotulo}.`, "Confira a permissão do arquivo.");
  }
  try {
    return JSON.parse(texto);
  } catch {
    throw erroExecutor(
      `${rotulo} não contém JSON válido.`,
      "Corrija o arquivo ou preserve o par anterior.",
    );
  }
}

function valorEnv(mapa, chave, padrao = "") {
  // O legado compara e usa os valores literalmente após carregar os env-files.
  return mapa.get(chave) || padrao;
}

function valorEnvDeclarado(mapa, chave, padrao = "") {
  if (!mapa.has(chave)) return padrao;
  return String(mapa.get(chave) ?? "");
}

function booleanoEnv(mapa, chave, padrao = false) {
  if (!mapa.has(chave)) return padrao;
  const valor = String(mapa.get(chave) ?? "").trim();
  if (!valor) return padrao;
  if (valor === "true") return true;
  if (valor === "false") return false;
  throw erroExecutor(
    `A variável ${chave} precisa ser true ou false.`,
    "Corrija o arquivo de ambiente antes de repetir.",
  );
}

function campoExplicitado(ctx, campo) {
  if (ctx.definidos instanceof Set) return ctx.definidos.has(campo);
  if (ctx.explicitos instanceof Set) return ctx.explicitos.has(campo);
  const valor = ctx.configuracao?.[campo];
  if (valor === undefined || valor === null || valor === "") return false;
  if (PADROES_CAMPOS.has(campo) && valor === PADROES_CAMPOS.get(campo)) return false;
  return true;
}

function valorConfiguracao(ctx, campo, padrao = "") {
  const valor = ctx.configuracao?.[campo];
  if (valor === undefined || valor === null) return padrao;
  return valor;
}

function lerTextoAmbiente(caminho, rotulo) {
  exigirArquivoRegular(caminho, rotulo, { privado: true, maxBytes: 1024 * 1024 });
  try {
    return fs.readFileSync(caminho, "utf8");
  } catch {
    throw erroExecutor(
      `Não foi possível ler ${rotulo}.`,
      "Confira a permissão do arquivo de ambiente.",
    );
  }
}

function lerAmbientesInstalacao(ctx, textos = {}) {
  const appTexto = textos.app ?? lerTextoAmbiente(ctx.caminhos.appEnv, "app.env");
  const opsTexto = textos.ops ?? lerTextoAmbiente(ctx.caminhos.opsEnv, "ops.env");
  try {
    validarConteudoAmbiente(appTexto, "app.env");
    validarConteudoAmbiente(opsTexto, "ops.env");
  } catch {
    throw erroExecutor(
      "Os arquivos de ambiente da instalação contêm sintaxe inválida.",
      "Confira app.env e ops.env com o validador privado antes de repetir.",
    );
  }
  const app = lerEnv(appTexto).mapa;
  const ops = lerEnv(opsTexto).mapa;
  for (const [rotulo, mapa] of [
    ["app.env", app],
    ["ops.env", ops],
  ]) {
    for (const [chave, esperado] of [
      ["APP_ENV_FILE", ctx.caminhos.appEnv],
      ["OPS_ENV_FILE", ctx.caminhos.opsEnv],
    ]) {
      if (mapa.has(chave) && String(mapa.get(chave) ?? "") !== esperado) {
        throw erroExecutor(
          `O arquivo ${rotulo} redireciona ${chave} para fora do par validado.`,
          "Confira APP_ENV_FILE e OPS_ENV_FILE nos arquivos privados antes de repetir.",
        );
      }
    }
  }
  if (ops.has("ATUALIZAR_AUTOMACAO")) {
    validarModoAutomacao(ops.get("ATUALIZAR_AUTOMACAO"), "ATUALIZAR_AUTOMACAO em ops.env");
  }
  let migracoesAuto;
  try {
    migracoesAuto = politicaMigracoesAuto(appTexto, opsTexto);
  } catch {
    throw erroExecutor(
      "A política de migrações automáticas do ambiente é inválida.",
      "Mantenha ATUALIZAR_APROVAR_MIGRACOES_AUTOMATICAMENTE somente no ops.env privado, com true ou false.",
    );
  }
  const mapa = new Map([...app, ...ops]);
  if (
    ctx.adocao &&
    (mapa.get("ESTADO_DIR") ?? sobRaiz(ctx.raiz, "/var/lib/frequenciapp")) !==
      ctx.caminhos.estadoDir
  ) {
    throw erroExecutor(
      "O ESTADO_DIR efetivo do produtor legado diverge da adoção.",
      "Confira o estado usado pelo Bash após carregar app.env e ops.env.",
    );
  }
  return { app, ops, mapa, migracoesAuto };
}

export function lerAmbienteInstalacao(ctx, textos) {
  return lerAmbientesInstalacao(ctx, textos).mapa;
}

function fontesAmbiente(ctx, ambiente) {
  if (ambiente === undefined) return lerAmbientesInstalacao(ctx);
  if (ambiente instanceof Map) {
    return { app: ambiente, ops: ambiente, mapa: ambiente, migracoesAuto: false };
  }
  if (
    ambiente &&
    typeof ambiente === "object" &&
    ambiente.ops instanceof Map &&
    ambiente.mapa instanceof Map
  ) {
    return ambiente;
  }
  return lerAmbientesInstalacao(ctx);
}

function caminhoDentroDeApp(ctx, item, rotulo) {
  const appDir = path.resolve(ctx.caminhos.appDir);
  // Resolve pelo sistema de arquivos antes de cancelar um componente de diretório pai.
  const absoluto = path.isAbsolute(item) ? item : `${appDir}/${item}`;
  let real;
  try {
    real = fs.realpathSync.native(absoluto);
  } catch {
    throw erroExecutor(
      `${rotulo} não foi encontrado no checkout operacional.`,
      "Confira o checkout e a lista efetiva de arquivos Compose.",
    );
  }
  const relativo = path.relative(appDir, real);
  if (!relativo || relativo.startsWith("..") || path.isAbsolute(relativo)) {
    throw erroExecutor(
      `${rotulo} precisa ficar dentro de diretorioCompose.`,
      "Ajuste a lista efetiva de arquivos Compose antes de repetir.",
    );
  }
  const info = lstatSeguro(real, rotulo);
  if (!info || info.isSymbolicLink() || !info.isFile()) {
    throw erroExecutor(
      `${rotulo} precisa ser um arquivo regular dentro de diretorioCompose.`,
      "Confira o checkout operacional antes de repetir.",
    );
  }
  return { absoluto: real, relativo };
}

function proxyDoAmbiente(ambiente) {
  try {
    return resolverProxyDoAmbiente(Object.fromEntries(ambiente));
  } catch (erro) {
    throw erroExecutor(erro.message, "Confira a configuração efetiva do proxy em ops.env.");
  }
}

export function arquivosComposeEfetivos(ctx, ambiente) {
  const appDir = path.resolve(ctx.caminhos.appDir);
  exigirDiretorioCanonico(appDir, "O diretório Compose");
  const proxy = proxyDoAmbiente(ambiente);
  const explicito = valorEnv(ambiente, "COMPOSE_ARQUIVOS", "");
  const lista = [];
  if (explicito) {
    for (const item of explicito.split(":")) {
      if (!item) {
        throw erroExecutor(
          "COMPOSE_ARQUIVOS contém item vazio.",
          "Corrija a lista de arquivos Compose no ops.env.",
        );
      }
      lista.push(item);
    }
  } else {
    lista.push(...proxy.arquivosCompose);
    if (valorEnv(ambiente, "OBSERVABILIDADE_HABILITADA", "false") === "true") {
      lista.push("compose.observabilidade.yml");
    }
    if (valorEnv(ambiente, "FILA_HABILITADA", "false") === "true") {
      lista.push("compose.fila.yml");
    }
  }
  const resolvidos = [];
  const vistos = new Set();
  const relativos = new Set();
  for (const item of lista) {
    const resolvido = caminhoDentroDeApp(ctx, item, "O arquivo Compose");
    relativos.add(resolvido.relativo);
    if (vistos.has(resolvido.absoluto)) continue;
    vistos.add(resolvido.absoluto);
    resolvidos.push(resolvido.relativo);
  }
  if (
    explicito &&
    valorEnv(ambiente, "OBSERVABILIDADE_HABILITADA", "false") === "true" &&
    !relativos.has("compose.observabilidade.yml")
  ) {
    throw erroExecutor(
      "OBSERVABILIDADE_HABILITADA=true exige compose.observabilidade.yml em COMPOSE_ARQUIVOS.",
      "Inclua o overlay na lista explícita de arquivos Compose.",
    );
  }
  if (
    explicito &&
    valorEnv(ambiente, "FILA_HABILITADA", "false") === "true" &&
    !relativos.has("compose.fila.yml")
  ) {
    throw erroExecutor(
      "FILA_HABILITADA=true exige compose.fila.yml em COMPOSE_ARQUIVOS.",
      "Inclua o overlay da fila na lista explícita de arquivos Compose.",
    );
  }
  try {
    validarArquivosProxy(proxy, resolvidos, appDir);
  } catch (erro) {
    throw erroExecutor(erro.message, "Confira PROXY_MODO e a lista efetiva de arquivos Compose.");
  }
  return resolvidos;
}

function lerDestinatarioAgeDeArquivo(caminho, pin) {
  if (!path.isAbsolute(caminho)) {
    throw erroExecutor(
      "O arquivo de destinatários age precisa usar caminho absoluto.",
      "Ajuste --destinatarios-age ou BACKUP_AGE_DESTINATARIOS.",
    );
  }
  exigirArquivoRegular(caminho, "O arquivo de destinatários age", { maxBytes: 1024 * 1024 });
  let conteudo;
  try {
    conteudo = fs.readFileSync(caminho);
  } catch {
    throw erroExecutor(
      "Não foi possível ler o arquivo de destinatários age.",
      "Confira a permissão do arquivo indicado em BACKUP_AGE_DESTINATARIOS.",
    );
  }
  if (pin && (!REGEX_SHA256.test(pin) || hashConteudo(conteudo) !== pin)) {
    throw erroExecutor(
      "O arquivo de destinatários age diverge do pin SHA-256 do ops.env.",
      "Confira BACKUP_AGE_DESTINATARIOS e BACKUP_AGE_DESTINATARIOS_SHA256.",
    );
  }
  const destinatarios = new Set(
    conteudo
      .toString("utf8")
      .split(/\r?\n/)
      .map((linha) => linha.trim())
      .filter((linha) => linha && !linha.startsWith("#")),
  );
  const [destinatario] = destinatarios;
  if (destinatarios.size !== 1 || !REGEX_AGE.test(destinatario ?? "")) {
    throw erroExecutor(
      "O esquema do executor só preserva um destinatário age1 por configuração.",
      "Não reduza a lista existente: mantenha o produtor anterior se a custódia não couber no par.",
    );
  }
  return destinatario;
}

function destinatarioAge(ctx, base, ambiente) {
  const explicito = campoExplicitado(ctx, "destinatariosAge");
  const arquivoLegado = valorEnv(ambiente, "BACKUP_AGE_DESTINATARIOS", "");
  const anterior = base?.cifra?.tipo === "age" ? base.cifra.destinatario : "";
  const pin = valorEnv(ambiente, "BACKUP_AGE_DESTINATARIOS_SHA256");
  if (arquivoLegado && !REGEX_SHA256.test(pin)) {
    throw erroExecutor(
      "Informe o pin SHA-256 independente do arquivo de destinatários age.",
      "Confira BACKUP_AGE_DESTINATARIOS_SHA256 antes de preparar o par.",
    );
  }
  const legado = arquivoLegado ? lerDestinatarioAgeDeArquivo(arquivoLegado, pin) : "";
  const origem = explicito
    ? String(valorConfiguracao(ctx, "destinatariosAge", ""))
    : anterior || legado || valorEnv(ambiente, "BACKUP_AGE_DESTINATARIO", "");
  if (!origem) {
    throw erroExecutor(
      "A cifra age exige um destinatário age1.",
      "Informe --destinatarios-age ou BACKUP_AGE_DESTINATARIOS com uma chave pública age.",
    );
  }
  const destinatario =
    origem === arquivoLegado
      ? legado
      : REGEX_AGE.test(origem)
        ? origem
        : lerDestinatarioAgeDeArquivo(origem);
  if (legado && destinatario !== legado) {
    throw erroExecutor(
      "O destinatário age do par diverge da lista legada conferida.",
      "Preserve o produtor anterior até que a configuração e o pin indiquem o mesmo destinatário.",
    );
  }
  return destinatario;
}

function normalizarDestinatarioGpg(valor) {
  const texto = String(valor ?? "").trim();
  if (!texto) return "";
  if (/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(texto)) return texto.toUpperCase();
  return texto;
}

function destinatarioGpg(ctx, base, ambiente) {
  let valor = "";
  if (campoExplicitado(ctx, "destinatarioGpg")) {
    valor = String(valorConfiguracao(ctx, "destinatarioGpg", "")).trim();
  } else if (
    base?.cifra?.tipo === "gpg" &&
    typeof base.cifra.destinatario === "string" &&
    base.cifra.destinatario
  ) {
    valor = base.cifra.destinatario;
  } else if (campoExplicitado(ctx, "destinatariosAge")) {
    valor = "";
  } else {
    valor =
      valorEnv(ambiente, "BACKUP_GPG_DESTINATARIO", "") ||
      valorEnv(ambiente, "BACKUP_GPG_FINGERPRINT", "") ||
      String(valorConfiguracao(ctx, "destinatarioGpg", "")).trim();
  }
  const destinatario = normalizarDestinatarioGpg(valor.replace(/!$/, ""));
  if (!/^(?:[A-F0-9]{40}|[A-F0-9]{64})$/.test(destinatario)) {
    throw erroExecutor(
      "A cifra gpg exige o fingerprint completo do destinatário.",
      "Informe --destinatario-gpg ou BACKUP_GPG_DESTINATARIO com o fingerprint completo.",
    );
  }
  return destinatario;
}

function validarTipoCriptografia(tipo) {
  if (!["age", "gpg"].includes(tipo)) {
    throw erroExecutor(
      "A criptografia do backup precisa ser age ou gpg.",
      "Confira BACKUP_CRIPTOGRAFIA e --criptografia antes de repetir.",
    );
  }
  return tipo;
}

function montarCifra(ctx, ambiente, base) {
  let tipo = "";
  const legado = valorEnv(ambiente, "BACKUP_CRIPTOGRAFIA", "");
  if (campoExplicitado(ctx, "criptografia")) {
    tipo = String(valorConfiguracao(ctx, "criptografia", "")).trim();
  } else {
    if (legado) validarTipoCriptografia(legado);
    if (base?.cifra && typeof base.cifra.tipo === "string" && base.cifra.tipo) {
      tipo = base.cifra.tipo;
    } else {
      tipo = legado || String(valorConfiguracao(ctx, "criptografia", "gpg"));
    }
  }
  validarTipoCriptografia(tipo);
  if (tipo === "age") {
    return { tipo, destinatario: destinatarioAge(ctx, base, ambiente) };
  }
  const destinatario = destinatarioGpg(ctx, base, ambiente);
  const arquivoChavePublica = valorCaminhoAbsoluto(
    valorEnv(ambiente, "BACKUP_GPG_CHAVE_PUBLICA"),
    "BACKUP_GPG_CHAVE_PUBLICA",
  );
  exigirArquivoRegular(arquivoChavePublica, "A chave pública GPG", { maxBytes: 1024 * 1024 });
  const lido = executarEtapa(
    ctx,
    "gpg",
    [
      "--homedir",
      "/dev/null",
      "--no-options",
      "--batch",
      "--no-autostart",
      "--no-keyring",
      "--no-auto-check-trustdb",
      "--trust-model",
      "always",
      "--with-colons",
      "--with-fingerprint",
      "--with-subkey-fingerprint",
      "--show-keys",
      "--",
      arquivoChavePublica,
    ],
    { ambienteExclusivo: true, env: ambienteMinimo(ctx), timeout: 5000 },
  );
  try {
    if (lido.status === 0) {
      const chave = selecionarChaveDeCifra(
        lido.stdout,
        valorEnv(ambiente, "BACKUP_GPG_FINGERPRINT"),
        destinatario,
      );
      return { tipo, destinatario: `${chave}!`, arquivoChavePublica };
    }
  } catch {
    // O diagnóstico não inclui material ou saída da ferramenta de cifra.
  }
  throw erroExecutor(
    "Não foi possível conferir o destinatário de cifra GPG contra o pin independente.",
    "Confira BACKUP_GPG_FINGERPRINT, a chave pública e o fingerprint do destinatário.",
  );
}

function limparImagem(valor) {
  let imagem = String(valor ?? "").trim();
  if (!imagem) return "";
  imagem = imagem.replace(/@sha256:[a-f0-9]{64}$/i, "");
  const barra = imagem.lastIndexOf("/");
  const doisPontos = imagem.lastIndexOf(":");
  if (doisPontos > barra) imagem = imagem.slice(0, doisPontos);
  return imagem;
}

function canalLegado(ctx, ambienteOps) {
  const modo = String(ambienteOps.get("ATUALIZAR_MODO") ?? "").trim();
  if (modo === "main") return "main";
  if (modo === "release") return "release";
  if (modo && modo !== "auto") {
    throw erroExecutor(
      "ATUALIZAR_MODO contém um canal inválido.",
      "Use release, main ou auto no ops.env legado.",
    );
  }
  const registrado = String(ctx.estado?.canal ?? "").trim();
  return registrado === "main" ? "main" : "release";
}

function montarAtualizacao(ctx, fontes, base) {
  const ambienteOps = fontes.ops;
  const baseAtualizacao =
    base?.atualizacao && typeof base.atualizacao === "object" && !Array.isArray(base.atualizacao)
      ? base.atualizacao
      : {};
  const habilitadaExplicita = campoExplicitado(ctx, "habilitarAtualizacoes");
  const habilitada = habilitadaExplicita
    ? Boolean(valorConfiguracao(ctx, "habilitarAtualizacoes", false))
    : typeof baseAtualizacao.habilitada === "boolean"
      ? baseAtualizacao.habilitada
      : booleanoEnv(ambienteOps, "ATUALIZAR_HABILITADO", false);

  let canal;
  if (campoExplicitado(ctx, "canalAtualizacao")) {
    canal = String(valorConfiguracao(ctx, "canalAtualizacao", "release")).trim();
  } else if (typeof baseAtualizacao.canal === "string" && baseAtualizacao.canal) {
    canal = baseAtualizacao.canal;
  } else {
    canal = canalLegado(ctx, ambienteOps);
  }
  if (!["release", "main"].includes(canal)) {
    throw erroExecutor(
      "O canal de atualização precisa ser release ou main.",
      "Ajuste --canal-atualizacao antes de repetir.",
    );
  }

  let release = "ultima";
  if (campoExplicitado(ctx, "tag")) {
    const tag = String(valorConfiguracao(ctx, "tag", "")).trim();
    if (REGEX_RELEASE.test(tag)) release = tag;
  } else if (typeof baseAtualizacao.release === "string" && baseAtualizacao.release) {
    release = baseAtualizacao.release;
  } else {
    const tag = String(ctx.estado?.tag || "").trim();
    if (REGEX_RELEASE.test(tag)) release = tag;
  }
  if (release !== "ultima" && !REGEX_RELEASE.test(release)) {
    throw erroExecutor(
      "A release da configuração precisa ser ultima ou vX.Y.Z.",
      "Ajuste a tag ou a configuração do host antes de repetir.",
    );
  }

  let referenciaMain;
  if (
    campoExplicitado(ctx, "refAtualizacao") &&
    String(valorConfiguracao(ctx, "refAtualizacao", "")).trim()
  ) {
    referenciaMain = String(valorConfiguracao(ctx, "refAtualizacao", "")).trim();
  } else if (
    typeof baseAtualizacao.referenciaMain === "string" &&
    baseAtualizacao.referenciaMain.trim()
  ) {
    referenciaMain = baseAtualizacao.referenciaMain.trim();
  } else {
    referenciaMain = valorEnv(ambienteOps, "ATUALIZAR_REF").trim() || "origin/main";
  }
  if (!referenciaMain || /[\s\u0000-\u001F\u007F]/.test(referenciaMain)) {
    throw erroExecutor(
      "A referência main da atualização é inválida.",
      "Ajuste --ref-atualizacao ou ATUALIZAR_REF antes de repetir.",
    );
  }

  const booleanos = ctx.opcoes?.booleanos;
  let permitirMigracoes;
  if (booleanos?.has("--permitir-migracoes")) {
    permitirMigracoes = booleanos.get("--permitir-migracoes");
  } else if (ctx.opcoes?.booleanas?.has("--permitir-migracoes")) {
    permitirMigracoes = true;
  } else if (typeof baseAtualizacao.permitirMigracoes === "boolean") {
    permitirMigracoes = baseAtualizacao.permitirMigracoes;
  } else {
    const permitir = booleanoEnv(ambienteOps, "ATUALIZAR_PERMITIR_MIGRACOES", false);
    const aprovar = ambienteOps.has("ATUALIZAR_APROVAR_MIGRACOES_AUTOMATICAMENTE")
      ? Boolean(fontes.migracoesAuto)
      : booleanoEnv(ambienteOps, "ATUALIZAR_APROVAR_MIGRACOES_AUTOMATICAS", false);
    permitirMigracoes = permitir && aprovar;
  }

  let automacao;
  if (campoExplicitado(ctx, "automacao")) {
    automacao = validarModoAutomacao(valorConfiguracao(ctx, "automacao", ""), "--automacao");
  } else if (Object.hasOwn(baseAtualizacao, "automacao")) {
    automacao = validarModoAutomacao(
      baseAtualizacao.automacao,
      "atualizacao.automacao do par ativo",
    );
  } else if (ambienteOps.has("ATUALIZAR_AUTOMACAO")) {
    automacao = validarModoAutomacao(
      ambienteOps.get("ATUALIZAR_AUTOMACAO"),
      "ATUALIZAR_AUTOMACAO em ops.env",
    );
  } else {
    automacao = "manual";
  }

  let imagem = "";
  if (campoExplicitado(ctx, "imagem")) {
    imagem = limparImagem(valorConfiguracao(ctx, "imagem", ""));
  } else if (typeof baseAtualizacao.imagem === "string" && baseAtualizacao.imagem.trim()) {
    imagem = limparImagem(baseAtualizacao.imagem);
  } else {
    imagem =
      limparImagem(valorEnv(ambienteOps, "APP_IMAGEM_REPOSITORIO", "")) ||
      limparImagem(valorEnv(ambienteOps, "APP_IMAGEM", "")) ||
      "ghcr.io/eemtijca/frequenciapp";
  }
  if (!imagem) {
    throw erroExecutor(
      "A imagem da atualização precisa ser informada.",
      "Confira APP_IMAGEM_REPOSITORIO ou --imagem antes de repetir.",
    );
  }
  const parSemAutomacao =
    Object.keys(baseAtualizacao).length > 0 && !Object.hasOwn(baseAtualizacao, "automacao");
  return {
    habilitada,
    canal,
    release,
    referenciaMain,
    permitirMigracoes,
    ...(automacao === "manual" && parSemAutomacao ? {} : { automacao }),
    imagem,
  };
}

function valorCaminhoAbsoluto(valor, rotulo) {
  if (typeof valor !== "string" || /[\r\n\u0000]/.test(valor) || !path.isAbsolute(valor)) {
    throw erroExecutor(
      `${rotulo} precisa ser um caminho absoluto.`,
      "Corrija o caminho no ambiente ou na configuração antes de repetir.",
    );
  }
  if (valor.split("/").includes("..")) {
    throw erroExecutor(
      `${rotulo} não pode conter o componente de diretório pai (..).`,
      "Informe o caminho absoluto do destino efetivo sem subir pelo diretório pai.",
    );
  }
  return valor;
}

function normalizarCaminhoLegado(valor, rotulo) {
  const literal = valorCaminhoAbsoluto(valor, rotulo);
  const normalizado = path.resolve(literal);
  if (normalizado === literal) return literal;
  let real;
  try {
    // A consulta equivalente à do consumidor impede encurtar uma grafia que não abre.
    fs.lstatSync(literal);
    real = fs.realpathSync.native(literal);
  } catch (erro) {
    if (erro.code === "ENOENT") return literal;
    throw erroExecutor(
      `Não foi possível consultar ${rotulo}.`,
      "Confira o caminho e as permissões antes de repetir.",
    );
  }
  if (real !== normalizado) {
    throw erroExecutor(
      `${rotulo} precisa usar caminho canônico.`,
      "Remova links simbólicos do caminho antes de repetir.",
    );
  }
  return real;
}

function normalizarCaminhoRclone(valor) {
  if (valor === "") return "";
  return normalizarCaminhoLegado(valor, "O arquivo do rclone");
}

function alvoBackupLegado(ctx, env) {
  if (valorEnv(env, "BACKUP_MODO", "compose") !== "compose") {
    throw erroExecutor(
      "O executor só representa o backup legado em modo compose.",
      "Mantenha o produtor anterior para o modo url; o instalador não troca o alvo por padrão.",
    );
  }
  if (
    valorEnv(env, "DOCKER_HOST", "unix:///var/run/docker.sock") !== "unix:///var/run/docker.sock" ||
    valorEnv(env, "DOCKER_CONTEXT", "default") !== "default" ||
    valorEnv(env, "DOCKER_CONFIG")
  ) {
    throw erroExecutor(
      "A seleção Docker do produtor legado não corresponde ao daemon local fixado pelo par.",
      "Preserve o produtor anterior nessa instalação.",
    );
  }
  for (const [chave, esperado] of [
    ["APP_DIR", ctx.caminhos.appDir],
    ["SERVIDOR_CONFIG_DIR", ctx.caminhos.configDir],
    ["COMPOSE_DIR", ctx.caminhos.appDir],
    ["APP_ENV_FILE", ctx.caminhos.appEnv],
    ["OPS_ENV_FILE", ctx.caminhos.opsEnv],
    ["SERVIDOR_IDENTIDADE_ARQUIVO", ctx.caminhos.identidade],
  ]) {
    const valor = env.get(chave) ?? esperado;
    const usaPadrao =
      valor === "" && ["COMPOSE_DIR", "SERVIDOR_IDENTIDADE_ARQUIVO"].includes(chave);
    if (!usaPadrao && valor !== esperado) {
      throw erroExecutor(
        `O executor não representa a instalação com ${chave} divergente.`,
        "Preserve a configuração legada e confira os caminhos efetivos do Compose.",
      );
    }
  }
  return {
    projeto: valorEnvDeclarado(
      env,
      "COMPOSE_PROJECT_NAME",
      ctx.caminhos.projetoCompose || "frequenciapp",
    ),
    servicoBanco: valorEnvDeclarado(env, "SERVIDOR_SERVICO_DB", "db"),
    nomeBanco: valorEnv(env, "POSTGRES_DB", "frequencia"),
    usuarioBanco: valorEnv(env, "POSTGRES_USER", "frequencia"),
  };
}

function diretorioBackupLegadoEfetivo(ctx, env) {
  const backupBancoLegado = env.get("BACKUP_BANCO_DIR");
  if (backupBancoLegado) {
    return normalizarCaminhoLegado(backupBancoLegado, "BACKUP_BANCO_DIR");
  }
  const backupLegado = env.get("BACKUP_DIR");
  if (backupLegado !== undefined) {
    return normalizarCaminhoLegado(
      `${valorCaminhoAbsoluto(backupLegado, "BACKUP_DIR")}/banco`,
      "BACKUP_DIR",
    );
  }
  return path.resolve(ctx.caminhos.backupBancoDir);
}

function conferirAlvoLegado(alvo, configuracao) {
  if (
    Object.keys(alvo).some(
      (chave) => Object.hasOwn(configuracao, chave) && alvo[chave] !== configuracao[chave],
    )
  ) {
    throw erroExecutor(
      "O par diverge da identidade do backup legado (projeto, serviço, banco ou usuário).",
      "Preserve o par anterior, confira o produtor efetivo e não redirecione o backup automaticamente.",
    );
  }
}

function conferirPoliticaRemota(ctx, env, remoto, arquivoRclone, { agendado = false } = {}) {
  const obrigatorio = booleanoEnv(env, "BACKUP_EXIGIR_REMOTO", false);
  if (obrigatorio && (!remoto || !arquivoRclone)) {
    throw erroExecutor(
      "A política legada define um destino remoto obrigatório, mas ele não está configurado no par.",
      "Mantenha BACKUP_REMOTO e BACKUP_RCLONE_CONFIG válidos antes de repetir.",
    );
  }
  if (obrigatorio && !booleanoEnv(env, "BACKUP_VERIFICAR_REMOTO", true)) {
    throw erroExecutor(
      "A política legada exige verificação do remoto obrigatório.",
      "Preserve BACKUP_VERIFICAR_REMOTO=true para preparar o par.",
    );
  }
  if (!remoto) return;
  const erroPerfil = () =>
    erroExecutor(
      "O destino precisa nomear um perfil definido no arquivo privado do rclone, sem opções inline.",
      "Confira o nome do perfil no rclone.conf. Não coloque credenciais no destino.",
    );
  const [, perfil, destino] = /^([\w][\w. -]*):([^\r\n\u0000]*)$/.exec(remoto) ?? [];
  if (!perfil || !arquivoRclone) throw erroPerfil();
  exigirArquivoRegular(arquivoRclone, "O arquivo do rclone", {
    modoPrivado: true,
    maxBytes: 1024 * 1024,
  });
  // listremotes consulta só a configuração. O par validado não recebe opções ou senha do shell.
  const argumentos = ["--config", arquivoRclone, "--ask-password=false", "listremotes"];
  if (agendado) argumentos.push("--long");
  const lido = executarEtapa(ctx, "rclone", argumentos, {
    ambienteExclusivo: true,
    env: ambienteMinimo(ctx),
    timeout: 5000,
  });
  if (lido.status !== 0) throw erroPerfil();
  const prefixo = `${perfil}:`;
  const linha = lido.stdout
    .split(/\r?\n/)
    .find((texto) => (agendado ? texto.startsWith(`${prefixo} `) : texto === prefixo));
  if (!linha) throw erroPerfil();
  const tipo = linha.slice(prefixo.length).trimStart().split(/\s+/, 1)[0];
  if (agendado && tipo === "local" && !path.isAbsolute(destino)) {
    throw erroExecutor(
      "O destino local do rclone precisa ser absoluto para agendar o par.",
      "Use um caminho que não dependa do diretório de trabalho da conta do cron.",
    );
  }
}

function exigirLeituraObservabilidade(ctx, ambiente) {
  const problemas = conferirLeituraObservabilidade({
    appDir: ctx.caminhos.appDir,
    ambiente,
  });
  if (problemas.length) {
    throw erroExecutor(
      "Os arquivos de observabilidade não podem ser lidos pelos contêineres.",
      `Corrija as permissões de leitura sem expor configurações privadas: ${problemas.join("; ")}.`,
      { documentacao: "docs/instalador.md#observabilidade" },
    );
  }
}

function conferirArquivoRealocado(anterior, novo, rotulo, opcoes = {}) {
  if (anterior === novo) return;
  if (!anterior || !novo) {
    throw erroExecutor(
      `A migração de configuração não pode adicionar nem remover o arquivo indicado (${rotulo}).`,
      "Preserve o arquivo existente ou publique a mudança separadamente.",
    );
  }
  const limites = { maxBytes: 1024 * 1024, ...opcoes };
  exigirArquivoRegular(anterior, `${rotulo} anterior`, limites);
  exigirArquivoRegular(novo, rotulo, limites);
  let hashAnterior;
  let hashNovo;
  try {
    hashAnterior = sha256Arquivo(anterior);
    hashNovo = sha256Arquivo(novo);
  } catch {
    throw erroExecutor(
      `Não foi possível conferir o conteúdo de ${rotulo} durante a migração.`,
      "Confira a leitura dos dois caminhos antes de repetir.",
    );
  }
  if (hashAnterior !== hashNovo) {
    throw erroExecutor(
      `${rotulo} mudou de conteúdo durante a migração de configuração.`,
      "Mantenha o mesmo arquivo ao mudar o caminho; mudanças de conteúdo exigem publicação separada.",
    );
  }
}

function configuracaoSemCaminhosDeMigracao(config) {
  const resto = {};
  for (const [chave, valor] of Object.entries(config)) {
    if (["arquivoEnvCompose", "arquivoEnvOperacao", "arquivoRclone", "cifra"].includes(chave)) {
      continue;
    }
    resto[chave] = valor;
  }
  if (config.cifra && typeof config.cifra === "object" && !Array.isArray(config.cifra)) {
    const cifra = {};
    for (const [chave, valor] of Object.entries(config.cifra)) {
      if (chave !== "arquivoChavePublica") cifra[chave] = valor;
    }
    resto.cifra = cifra;
  } else {
    resto.cifra = config.cifra;
  }
  return resto;
}

export function montarConfiguracaoManutencao(
  ctx,
  { ambiente, base, migrarConfiguracao = false } = {},
) {
  const fontes = fontesAmbiente(ctx, ambiente);
  const env = fontes.mapa;
  const baseAtiva = base === undefined ? lerParAtivo(ctx)?.configuracao : base;
  const baseObjeto =
    baseAtiva && typeof baseAtiva === "object" && !Array.isArray(baseAtiva) ? baseAtiva : {};
  const appDir = path.resolve(ctx.caminhos.appDir);
  exigirDiretorioCanonico(appDir, "O diretório Compose");

  const alvo = alvoBackupLegado(ctx, env);
  conferirAlvoLegado(alvo, baseObjeto);
  const { projeto, servicoBanco, nomeBanco, usuarioBanco } = alvo;
  if (!REGEX_PROJETO.test(projeto)) {
    throw erroExecutor(
      "O projeto Compose gerado é inválido.",
      "Defina COMPOSE_PROJECT_NAME compatível com o Compose.",
    );
  }
  if (!REGEX_SERVICO.test(servicoBanco)) {
    throw erroExecutor(
      "O serviço do banco gerado é inválido.",
      "Confira SERVIDOR_SERVICO_DB antes de repetir.",
    );
  }
  if (!REGEX_IDENTIFICADOR.test(nomeBanco)) {
    throw erroExecutor(
      "O nome do banco gerado é inválido.",
      "Confira POSTGRES_DB antes de repetir.",
    );
  }
  if (!REGEX_IDENTIFICADOR.test(usuarioBanco)) {
    throw erroExecutor(
      "O usuário do banco gerado é inválido.",
      "Confira POSTGRES_USER antes de repetir.",
    );
  }
  let usuarioRestauracao;
  if (
    Object.hasOwn(baseObjeto, "usuarioRestauracao") &&
    typeof baseObjeto.usuarioRestauracao === "string"
  ) {
    usuarioRestauracao = baseObjeto.usuarioRestauracao;
  } else {
    usuarioRestauracao =
      valorEnv(env, "MANUTENCAO_USUARIO_RESTAURACAO").trim() || `${usuarioBanco}_restauracao`;
  }
  if (usuarioRestauracao && !REGEX_IDENTIFICADOR.test(usuarioRestauracao)) {
    throw erroExecutor(
      "O usuário de restauração gerado é inválido.",
      "Use até 63 caracteres iniciando por letra ou sublinhado, com letras, números e sublinhado.",
    );
  }
  const backupLegadoEfetivo = diretorioBackupLegadoEfetivo(ctx, env);
  const backupBase = baseObjeto.diretorioBackup
    ? normalizarCaminhoLegado(baseObjeto.diretorioBackup, "diretorioBackup")
    : "";
  if (backupBase && backupBase !== backupLegadoEfetivo) {
    throw erroExecutor(
      "O diretório de backup do par diverge do destino legado efetivo.",
      "Preserve o par anterior, ajuste o produtor legado e não redirecione o backup automaticamente.",
    );
  }
  const diretorioBackup = backupBase || backupLegadoEfetivo;
  const diretorioEstado = baseObjeto.diretorioEstado
    ? valorCaminhoAbsoluto(baseObjeto.diretorioEstado, "diretorioEstado")
    : caminhoEstadoExecutor(ctx);
  const montagemBackup =
    ctx.adocao?.montagemBackup === undefined
      ? baseObjeto.montagemBackup
      : ctx.adocao.montagemBackup;
  const mudouArquivosAmbiente =
    Boolean(baseAtiva) &&
    (baseAtiva.arquivoEnvCompose !== ctx.caminhos.appEnv ||
      baseAtiva.arquivoEnvOperacao !== ctx.caminhos.opsEnv);
  if (
    ctx.adocao &&
    baseAtiva &&
    (baseAtiva.diretorioCompose !== appDir ||
      diretorioEstado !== caminhoEstadoExecutor(ctx) ||
      (mudouArquivosAmbiente && !migrarConfiguracao))
  ) {
    throw erroExecutor(
      "O par ativo está vinculado a outra instalação.",
      "Preserve o par e confira a identidade do alvo.",
    );
  }

  const rcloneExplicito = campoExplicitado(ctx, "configRclone");
  const remotoLegado = valorEnv(env, "BACKUP_REMOTO");
  const rcloneLegado = valorEnv(env, "BACKUP_RCLONE_CONFIG");
  let remoto;
  if (campoExplicitado(ctx, "destino")) {
    remoto = String(valorConfiguracao(ctx, "destino", ""));
  } else if (typeof baseObjeto.remoto === "string") {
    remoto = baseObjeto.remoto;
  } else {
    remoto = remotoLegado;
  }
  if (/[\r\n\u0000]/.test(remoto) || remoto.startsWith("-")) {
    throw erroExecutor(
      "O destino remoto gerado é inválido.",
      "Confira BACKUP_REMOTO ou --destino antes de repetir.",
    );
  }

  const rcloneMigrado =
    migrarConfiguracao &&
    !rcloneExplicito &&
    typeof baseObjeto.arquivoRclone === "string" &&
    baseObjeto.arquivoRclone &&
    rcloneLegado
      ? normalizarCaminhoRclone(rcloneLegado)
      : "";
  let arquivoRclone;
  if (rcloneExplicito) {
    arquivoRclone = String(valorConfiguracao(ctx, "configRclone", ""));
  } else if (rcloneMigrado) {
    arquivoRclone = rcloneMigrado;
  } else if (typeof baseObjeto.arquivoRclone === "string" && baseObjeto.arquivoRclone) {
    arquivoRclone = baseObjeto.arquivoRclone;
  } else {
    arquivoRclone = rcloneLegado;
  }
  arquivoRclone = normalizarCaminhoRclone(arquivoRclone);
  if (
    !remoto &&
    arquivoRclone &&
    !baseObjeto.arquivoRclone &&
    !rcloneExplicito &&
    !fs.existsSync(arquivoRclone)
  ) {
    arquivoRclone = "";
  }
  if (
    remoto &&
    !rcloneExplicito &&
    (remotoLegado || env.has("BACKUP_RCLONE_CONFIG")) &&
    arquivoRclone !== normalizarCaminhoRclone(rcloneLegado)
  ) {
    throw erroExecutor(
      "O arquivo do rclone do par diverge do ambiente legado.",
      "Confira o arquivo efetivo ou indique --config-rclone explicitamente.",
    );
  }
  const cifra = montarCifra(ctx, env, baseObjeto);
  conferirPoliticaRemota(ctx, env, remoto, arquivoRclone);
  if (!remoto && arquivoRclone) {
    arquivoCustodiado(ctx, arquivoRclone, "O arquivo do rclone", { permitirServico: true });
  }

  const caminhoTrava = baseObjeto.caminhoTrava
    ? valorCaminhoAbsoluto(baseObjeto.caminhoTrava, "caminhoTrava")
    : path.join(diretorioEstado, "manutencao.lock");
  const atualizacao = montarAtualizacao(ctx, fontes, baseObjeto);
  if (ctx.adocao && !baseAtiva && (atualizacao.habilitada || atualizacao.permitirMigracoes)) {
    throw erroExecutor(
      "O primeiro par da adoção exige atualização e migrações automáticas desligadas.",
      "Repita com --desabilitar-atualizacoes e --nao-permitir-migracoes, preservando a agenda.",
    );
  }

  const config = {
    esquema: 1,
    diretorioCompose: appDir,
    arquivosCompose: arquivosComposeEfetivos(ctx, env),
    arquivoEnvCompose: valorCaminhoAbsoluto(ctx.caminhos.appEnv, "arquivoEnvCompose"),
    arquivoEnvOperacao: valorCaminhoAbsoluto(ctx.caminhos.opsEnv, "arquivoEnvOperacao"),
    projeto,
    servicoBanco,
    nomeBanco,
    usuarioBanco,
    usuarioRestauracao,
    diretorioBackup,
    ...(montagemBackup !== undefined ? { montagemBackup } : {}),
    diretorioEstado,
    remoto,
    arquivoRclone,
    caminhoTrava,
    cifra,
    atualizacao,
  };
  validarConfiguracaoManutencao(config);
  if (migrarConfiguracao) {
    if (!ctx.adocao || !baseAtiva) {
      throw erroExecutor(
        "A migração de configuração exige uma adoção com par ativo.",
        "Use --migrar-configuracao com --config de adoção e um par ativo.",
      );
    }
    if (
      !isDeepStrictEqual(
        configuracaoSemCaminhosDeMigracao(config),
        configuracaoSemCaminhosDeMigracao(baseAtiva),
      )
    ) {
      throw erroExecutor(
        "A migração de configuração só pode alterar os arquivos de ambiente e os caminhos do rclone e da chave pública GPG.",
        "Preserve estado, trava, backup, montagem, remoto, tipo e destinatário da cifra, atualização e os demais campos; publique essas mudanças separadamente.",
      );
    }
    if (config.arquivoRclone !== baseAtiva.arquivoRclone) {
      conferirArquivoRealocado(
        baseAtiva.arquivoRclone,
        config.arquivoRclone,
        "O arquivo do rclone",
        { modoPrivado: true },
      );
    }
    if (
      config.cifra?.tipo === "gpg" &&
      config.cifra.arquivoChavePublica !== baseAtiva?.cifra?.arquivoChavePublica
    ) {
      conferirArquivoRealocado(
        baseAtiva?.cifra?.arquivoChavePublica,
        config.cifra.arquivoChavePublica,
        "A chave pública GPG",
      );
    }
  }
  return config;
}

export function validarConfiguracaoManutencao(config) {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw erroExecutor(
      "A configuração do executor não é um objeto.",
      "Revise os dados do host antes de repetir.",
    );
  }
  const chavesOrdenadas = Object.keys(config).sort();
  const esperadas = Object.hasOwn(config, "montagemBackup")
    ? [...CHAVES_CONFIG, "montagemBackup"]
    : [...CHAVES_CONFIG];
  if (chavesOrdenadas.join(",") !== esperadas.sort().join(",")) {
    throw erroExecutor(
      "A configuração do executor tem chaves divergentes.",
      "Revise o gerador de configuração antes de repetir.",
    );
  }
  if (config.esquema !== 1) {
    throw erroExecutor(
      "A configuração do executor precisa usar o esquema 1.",
      "Atualize o instalador antes de repetir.",
    );
  }
  if (!Array.isArray(config.arquivosCompose) || !config.arquivosCompose.length) {
    throw erroExecutor(
      "A configuração do executor não lista arquivos Compose.",
      "Confira o checkout e a lista efetiva de arquivos Compose.",
    );
  }
  for (const item of config.arquivosCompose) {
    if (typeof item !== "string" || !item.trim() || /[\r\n\u0000]/.test(item)) {
      throw erroExecutor(
        "A configuração do executor contém um arquivo Compose inválido.",
        "Revise a lista efetiva de arquivos Compose.",
      );
    }
  }
  for (const campo of [
    "diretorioCompose",
    "arquivoEnvCompose",
    "arquivoEnvOperacao",
    "diretorioBackup",
    "diretorioEstado",
    "caminhoTrava",
  ]) {
    if (
      typeof config[campo] !== "string" ||
      !config[campo].trim() ||
      /[\r\n\u0000]/.test(config[campo]) ||
      !path.isAbsolute(config[campo])
    ) {
      throw erroExecutor(
        `O campo ${campo} precisa ser um caminho absoluto.`,
        "Revise a configuração gerada antes de repetir.",
      );
    }
  }
  if (Object.hasOwn(config, "montagemBackup")) {
    const montagem = config.montagemBackup;
    if (
      !montagem ||
      typeof montagem !== "object" ||
      Array.isArray(montagem) ||
      Object.keys(montagem).sort().join(",") !== "diretorio,uuid" ||
      typeof montagem.diretorio !== "string" ||
      !path.isAbsolute(montagem.diretorio) ||
      path.resolve(montagem.diretorio) !== montagem.diretorio ||
      montagem.diretorio === "/" ||
      /[\x00-\x1f\x7f]/.test(montagem.diretorio) ||
      typeof montagem.uuid !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(montagem.uuid) ||
      !(
        config.diretorioBackup === montagem.diretorio ||
        config.diretorioBackup.startsWith(`${montagem.diretorio}/`)
      )
    ) {
      throw erroExecutor(
        "A montagem declarada não identifica o disco que contém o backup.",
        "Declare um ponto de montagem absoluto e seu UUID; não use a raiz.",
      );
    }
  }
  if (!REGEX_PROJETO.test(config.projeto || "")) {
    throw erroExecutor(
      "O projeto Compose gerado é inválido.",
      "Defina COMPOSE_PROJECT_NAME compatível com o Compose.",
    );
  }
  if (!REGEX_SERVICO.test(config.servicoBanco || "")) {
    throw erroExecutor("O serviço do banco gerado é inválido.", "Confira SERVIDOR_SERVICO_DB.");
  }
  for (const campo of ["nomeBanco", "usuarioBanco"]) {
    if (!REGEX_IDENTIFICADOR.test(config[campo] || "")) {
      throw erroExecutor(
        `O campo ${campo} precisa ser um identificador PostgreSQL válido.`,
        "Revise a configuração do host.",
      );
    }
  }
  if (
    config.usuarioRestauracao !== "" &&
    !REGEX_IDENTIFICADOR.test(config.usuarioRestauracao || "")
  ) {
    throw erroExecutor(
      "O usuário de restauração precisa ser um identificador PostgreSQL válido.",
      "Revise a configuração do host.",
    );
  }
  if (
    typeof config.remoto !== "string" ||
    /[\r\n\u0000]/.test(config.remoto) ||
    config.remoto.startsWith("-")
  ) {
    throw erroExecutor(
      "O destino remoto gerado é inválido.",
      "Confira BACKUP_REMOTO ou --destino.",
    );
  }
  if (
    typeof config.arquivoRclone !== "string" ||
    (config.arquivoRclone !== "" && !path.isAbsolute(config.arquivoRclone)) ||
    /[\r\n\u0000]/.test(config.arquivoRclone)
  ) {
    throw erroExecutor(
      "O arquivo do rclone precisa ser um caminho absoluto.",
      "Confira BACKUP_RCLONE_CONFIG ou --config-rclone.",
    );
  }
  if (config.remoto && !config.arquivoRclone) {
    throw erroExecutor(
      "O destino remoto exige o arquivo de configuração do rclone.",
      "Informe BACKUP_RCLONE_CONFIG ou --config-rclone.",
    );
  }
  const cifra = config.cifra;
  if (!cifra || typeof cifra !== "object" || Array.isArray(cifra)) {
    throw erroExecutor("A cifra gerada é inválida.", "Revise a configuração de criptografia.");
  }
  if (!["age", "gpg"].includes(cifra.tipo)) {
    throw erroExecutor(
      "O tipo de criptografia precisa ser age ou gpg.",
      "Confira BACKUP_CRIPTOGRAFIA.",
    );
  }
  if (
    typeof cifra.destinatario !== "string" ||
    !cifra.destinatario.trim() ||
    /[\r\n\u0000]/.test(cifra.destinatario)
  ) {
    throw erroExecutor(
      "O destinatário da cifra precisa ser informado.",
      "Revise a configuração de criptografia.",
    );
  }
  if (cifra.tipo === "age") {
    if (Object.keys(cifra).sort().join(",") !== ["destinatario", "tipo"].join(",")) {
      throw erroExecutor(
        "O ramo age aceita somente tipo e destinatario.",
        "Informe apenas o destinatário age1.",
      );
    }
    if (!REGEX_AGE.test(cifra.destinatario)) {
      throw erroExecutor(
        "O destinatário age precisa começar por age1.",
        "Informe uma chave pública age válida.",
      );
    }
  } else {
    if (
      Object.keys(cifra).sort().join(",") !==
      ["arquivoChavePublica", "destinatario", "tipo"].join(",")
    ) {
      throw erroExecutor(
        "O ramo gpg aceita somente tipo, destinatario e arquivoChavePublica.",
        "Revise a configuração de criptografia.",
      );
    }
    if (
      typeof cifra.arquivoChavePublica !== "string" ||
      !cifra.arquivoChavePublica.trim() ||
      !path.isAbsolute(cifra.arquivoChavePublica) ||
      /[\r\n\u0000]/.test(cifra.arquivoChavePublica)
    ) {
      throw erroExecutor(
        "A chave pública GPG precisa ser um caminho absoluto.",
        "Confira BACKUP_GPG_CHAVE_PUBLICA.",
      );
    }
  }
  const atualizacao = config.atualizacao;
  if (!atualizacao || typeof atualizacao !== "object" || Array.isArray(atualizacao)) {
    throw erroExecutor(
      "O bloco de atualização gerado é inválido.",
      "Revise as respostas de atualização.",
    );
  }
  const chavesAtualizacao = Object.keys(atualizacao).sort().join(",");
  const chavesNovas = [...CHAVES_ATUALIZACAO].sort().join(",");
  const chavesLegadas = CHAVES_ATUALIZACAO.filter((chave) => chave !== "automacao")
    .sort()
    .join(",");
  if (chavesAtualizacao !== chavesNovas && chavesAtualizacao !== chavesLegadas) {
    throw erroExecutor(
      "O bloco de atualização gerado tem chaves divergentes.",
      "Revise o gerador de configuração.",
    );
  }
  if (Object.hasOwn(atualizacao, "automacao")) {
    validarModoAutomacao(atualizacao.automacao, "atualizacao.automacao");
  }
  if (
    typeof atualizacao.habilitada !== "boolean" ||
    typeof atualizacao.permitirMigracoes !== "boolean" ||
    !["release", "main"].includes(atualizacao.canal) ||
    (atualizacao.release !== "ultima" && !REGEX_RELEASE.test(String(atualizacao.release))) ||
    typeof atualizacao.referenciaMain !== "string" ||
    !atualizacao.referenciaMain.trim() ||
    /[\s\u0000-\u001F\u007F]/.test(atualizacao.referenciaMain) ||
    typeof atualizacao.imagem !== "string" ||
    !atualizacao.imagem.trim() ||
    /[\s\u0000-\u001F\u007F]/.test(atualizacao.imagem)
  ) {
    throw erroExecutor(
      "O bloco de atualização gerado é inválido.",
      "Revise as respostas de atualização e o ops.env.",
    );
  }
  return config;
}

function serializarJson(objeto) {
  return `${JSON.stringify(objeto, null, 2)}\n`;
}

function hashConteudo(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function escreverArquivoSincrono(caminho, bytes, modo) {
  let descritor;
  try {
    descritor = fs.openSync(
      caminho,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
      modo,
    );
    fs.writeFileSync(descritor, bytes);
    fs.fchmodSync(descritor, modo);
    fs.fsyncSync(descritor);
  } catch {
    if (descritor !== undefined) {
      try {
        fs.closeSync(descritor);
      } catch {}
    }
    throw erroExecutor(
      "Não foi possível gravar um arquivo do par versionado do executor.",
      "Confira o espaço em disco e a permissão do diretório de versões.",
    );
  } finally {
    if (descritor !== undefined) {
      try {
        fs.closeSync(descritor);
      } catch {}
    }
  }
}

function ambienteMinimo(ctx) {
  const base = ctx.ambienteBase ?? {};
  return {
    PATH:
      base.PATH ??
      process.env.PATH ??
      "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    HOME: base.HOME ?? process.env.HOME ?? "/tmp",
    TMPDIR: base.TMPDIR ?? process.env.TMPDIR ?? "/tmp",
  };
}

function ambienteGit(ctx) {
  return {
    ...ambienteMinimo(ctx),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_NO_LAZY_FETCH: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_ALLOW_PROTOCOL: "",
    GIT_TERMINAL_PROMPT: "0",
    LC_ALL: "C",
    LANG: "C",
  };
}

function ambienteDockerExecutor(ctx) {
  return {
    ...ambienteMinimo(ctx),
    DOCKER_HOST: "unix:///var/run/docker.sock",
    DOCKER_CONTEXT: "default",
  };
}

function conferirContaOperacional(ctx, cfg, ambiente) {
  const conta = String(ambiente.get("SERVIDOR_USUARIO") ?? ctx.usuarioServico ?? "").trim();
  if (!/^[a-z_][a-z0-9_-]*[$]?$/.test(conta)) {
    throw erroExecutor(
      "Não foi possível identificar a conta operacional da instalação.",
      "Confira SERVIDOR_USUARIO no ops.env privado.",
    );
  }
  const resultado = executarEtapa(ctx, "id", ["-u", "--", conta], {
    timeout: 5000,
    env: ambienteMinimo(ctx),
    ambienteExclusivo: true,
  });
  const uid = Number(String(resultado.stdout ?? "").trim());
  if (resultado.status !== 0 || !Number.isInteger(uid) || uid < 0) {
    throw erroExecutor(
      "Não foi possível confirmar a conta operacional da instalação.",
      "Confira SERVIDOR_USUARIO e a existência da conta no host.",
    );
  }
  const identidade = lstatSeguro(ctx.caminhos.identidade, "O registro da identidade legada");
  const checkout = exigirDiretorioCanonico(
    cfg.diretorioCompose,
    "O diretório do checkout operacional",
  );
  if (!identidade || identidade.uid !== uid || checkout.uid !== uid) {
    throw erroExecutor(
      "A conta operacional diverge do registro ou do checkout da instalação.",
      "Preserve o alvo físico e confira SERVIDOR_USUARIO, a posse do registro e a origem do checkout.",
    );
  }
}

function conferirDaemonDoCompose(ctx, cfg) {
  const identidade = ctx.caminhos.identidade;
  const rotulo = "O registro da identidade legada";
  if (!ctx.adocao && ctx.raiz !== "/" && !lstatSeguro(identidade, rotulo)) {
    return { registrado: null, ambiente: null };
  }
  const limites = { privado: true, maxBytes: 64 * 1024 };
  const registrado = lerJsonRegular(identidade, rotulo, limites);
  const ambiente = lerAmbienteInstalacao(ctx);
  conferirContaOperacional(ctx, cfg, ambiente);
  const daemon = executarEtapa(ctx, "docker", ["info", "--format", "{{.ID}}"], {
    cwd: cfg.diretorioCompose,
    timeout: 30000,
    env: ambienteDockerExecutor(ctx),
    ambienteExclusivo: true,
  });
  if (
    registrado?.versao !== 1 ||
    registrado?.projeto !== cfg.projeto ||
    daemon.status !== 0 ||
    !daemon.stdout.trim() ||
    daemon.stdout.trim() !== registrado.daemon
  ) {
    throw erroExecutor(
      "O daemon Docker local diverge da identidade legada registrada.",
      "Preserve o par anterior e confira o daemon e o projeto efetivos.",
    );
  }
  return { registrado, ambiente };
}

function ambienteContainer(container) {
  const ambiente = new Map();
  for (const item of container.Config.Env) {
    const separador = item.indexOf("=");
    const chave = item.slice(0, separador);
    if (separador < 1 || ambiente.has(chave)) throw new Error();
    ambiente.set(chave, item.slice(separador + 1));
  }
  return ambiente;
}

function schemaDaAplicacao(cfg, ambiente) {
  const schemas = [ambiente.DATABASE_URL, ambiente.DIRECT_URL ?? ambiente.DATABASE_URL].map(
    (url) => {
      const endereco = new URL(url);
      const alvo = identidadeDaConexao(url);
      if (
        endereco.hash ||
        [...endereco.searchParams.keys()].some((chave) => chave !== "schema") ||
        alvo.host !== cfg.servicoBanco.toLowerCase() ||
        alvo.port !== "5432" ||
        alvo.database !== cfg.nomeBanco
      ) {
        throw new Error();
      }
      return resolverSchema({ url, schemaExplicito: ambiente.DATABASE_SCHEMA });
    },
  );
  if (schemas[0] !== schemas[1]) throw new Error();
  return schemas[0];
}

function prepararBancoAdotado(cfg, modelo, registrado, containers, ids, servicoApp) {
  const [app, banco] = [servicoApp, cfg.servicoBanco].map((servico) =>
    containers.find((item) => item.Config?.Labels?.["com.docker.compose.service"] === servico),
  );
  const dadosBanco = modelo.services[cfg.servicoBanco];
  let pgdata;
  try {
    pgdata = ambienteContainer(banco).get("PGDATA");
    if (
      !REGEX_SHA256.test(banco.Id ?? "") ||
      !ids.includes(banco.Id) ||
      typeof pgdata !== "string" ||
      !path.posix.isAbsolute(pgdata) ||
      path.posix.normalize(pgdata) !== pgdata ||
      /[\x00-\x1f\x7f]/.test(pgdata) ||
      (Object.hasOwn(dadosBanco.environment ?? {}, "PGDATA") &&
        dadosBanco.environment.PGDATA !== pgdata)
    ) {
      throw new Error();
    }
    const montagens = registrado.recursos.find(
      ({ servico }) => servico === cfg.servicoBanco,
    ).montagens;
    const montagem = montagens
      .filter(
        ({ destino }) => destino === "/" || pgdata === destino || pgdata.startsWith(`${destino}/`),
      )
      .sort((a, b) => b.destino.length - a.destino.length)[0];
    if (
      !montagem ||
      !["volume", "bind"].includes(montagem.tipo) ||
      !dadosBanco.volumes.some(({ target }) => target === montagem.destino)
    ) {
      throw new Error();
    }
  } catch {
    throw erroExecutor(
      "O PGDATA do banco não corresponde à montagem persistente registrada.",
      "Confira o contêiner e a montagem do banco, sem movê-lo.",
    );
  }
  let schema;
  try {
    schema = schemaDaAplicacao(cfg, Object.fromEntries(ambienteContainer(app)));
    if (schema !== schemaDaAplicacao(cfg, modelo.services[servicoApp].environment))
      throw new Error();
  } catch {
    throw erroExecutor(
      "O banco ou schema efetivo da aplicação diverge do alvo de adoção.",
      "Confira o destino de DATABASE_URL, DIRECT_URL e DATABASE_SCHEMA sem consultar outro banco.",
    );
  }
  return { id: banco.Id, pgdata, schema };
}

function conferirMontagensDoBanco(ctx, cfg, ambiente, modelo, registrado, opcoes) {
  const args = [
    "compose",
    "--project-name",
    cfg.projeto,
    "--project-directory",
    cfg.diretorioCompose,
    "--env-file",
    cfg.arquivoEnvCompose,
    "--env-file",
    cfg.arquivoEnvOperacao,
    ...cfg.arquivosCompose.flatMap((arquivo) => ["-f", path.join(cfg.diretorioCompose, arquivo)]),
  ];
  const ps = executarEtapa(ctx, "docker", [...args, "ps", "-aq"], opcoes);
  const ids = String(ps.stdout ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (ps.status !== 0 || ids.length === 0) {
    throw erroExecutor(
      "Não foi possível confirmar os containers do projeto para a identidade legada.",
      "Preserve o par anterior e confira a pilha e o alvo físico do banco.",
    );
  }
  const inspecao = executarEtapa(ctx, "docker", ["inspect", ...ids], opcoes);
  let containers;
  try {
    containers = JSON.parse(inspecao.stdout);
  } catch {}
  if (inspecao.status !== 0 || !Array.isArray(containers)) {
    throw erroExecutor(
      "Não foi possível inspecionar os containers do projeto para a identidade legada.",
      "Preserve o par anterior e confira o alvo físico do banco.",
    );
  }
  if (ctx.adocao) {
    const app = valorEnv(ambiente, "SERVIDOR_SERVICO_APP", "app");
    const labels = (servico) =>
      containers.find((item) => item.Config?.Labels?.["com.docker.compose.service"] === servico)
        ?.Config.Labels;
    const prefixo = "com.docker.compose.project.";
    const envFiles = `${cfg.arquivoEnvCompose},${cfg.arquivoEnvOperacao}`;
    const arquivos = cfg.arquivosCompose
      .map((item) => path.join(cfg.diretorioCompose, item))
      .join(",");
    const appLabels = labels(app);
    const dbLabels = labels(cfg.servicoBanco);
    if (
      appLabels?.[`${prefixo}config_files`] !== arquivos ||
      [appLabels, dbLabels].some(
        (l) =>
          l?.[`${prefixo}working_dir`] !== cfg.diretorioCompose ||
          l?.[`${prefixo}environment_file`] !== envFiles,
      )
    ) {
      throw erroExecutor(
        "Os arquivos efetivos da instalação em execução divergem da adoção.",
        "Confira a origem do app e os env-files do mesmo projeto, sem mover o banco.",
      );
    }
    const hash = executarEtapa(
      ctx,
      "docker",
      [...args, "config", "--hash", cfg.servicoBanco],
      opcoes,
    );
    const campos = String(hash.stdout ?? "")
      .trim()
      .split(/\s+/);
    if (
      hash.status !== 0 ||
      campos.length !== 2 ||
      campos[0] !== cfg.servicoBanco ||
      !REGEX_SHA256.test(campos[1]) ||
      dbLabels?.["com.docker.compose.config-hash"] !== campos[1]
    ) {
      throw erroExecutor(
        "O modelo renderizado de db diverge do contêiner em execução.",
        "Preserve seus parâmetros e pino de imagem; não recrie o banco para adotar o executor.",
      );
    }
  }
  let atual;
  try {
    atual = identidadeCompose(
      modelo,
      { ID: registrado.daemon },
      containers,
      {
        projeto: cfg.projeto,
        app: valorEnv(ambiente, "SERVIDOR_SERVICO_APP", "app"),
        db: cfg.servicoBanco,
      },
      "conferir",
    );
  } catch {
    throw erroExecutor(
      "O alvo físico do banco diverge da identidade legada registrada.",
      "Preserve o par anterior e confira projeto, volumes, conta e containers efetivos.",
    );
  }
  try {
    compararRegistro(
      registrado,
      atual,
      {
        config: modelo,
        containers,
        parametros: {
          projeto: cfg.projeto,
          app: valorEnv(ambiente, "SERVIDOR_SERVICO_APP", "app"),
          db: cfg.servicoBanco,
        },
      },
      valorCaminhoAbsoluto(ambiente.get("ESTADO_DIR") ?? ctx.caminhos.estadoDir, "ESTADO_DIR"),
      null,
    );
  } catch {
    throw erroExecutor(
      "O alvo físico do banco diverge da identidade legada registrada.",
      "Preserve o par anterior e confira projeto, volumes, conta e containers efetivos.",
    );
  }
  return ctx.adocao
    ? prepararBancoAdotado(
        cfg,
        modelo,
        registrado,
        containers,
        ids,
        valorEnv(ambiente, "SERVIDOR_SERVICO_APP", "app"),
      )
    : null;
}

function conferirBancoDoCompose(ctx, cfg) {
  const observacao = conferirDaemonDoCompose(ctx, cfg);
  const { registrado } = observacao;
  const ambiente = observacao.ambiente ?? lerAmbienteInstalacao(ctx);
  const proxy = proxyDoAmbiente(ambiente);
  const opcoes = {
    cwd: cfg.diretorioCompose,
    timeout: 30000,
    env: ambienteDockerExecutor(ctx),
    ambienteExclusivo: true,
  };
  const args = [
    "compose",
    "--project-name",
    cfg.projeto,
    "--project-directory",
    cfg.diretorioCompose,
    "--env-file",
    cfg.arquivoEnvCompose,
    "--env-file",
    cfg.arquivoEnvOperacao,
    ...cfg.arquivosCompose.flatMap((arquivo) => ["-f", path.join(cfg.diretorioCompose, arquivo)]),
  ];
  const perfis = proxy.modo === "sistema" ? ["--profile", "*"] : [];
  const lido = executarEtapa(
    ctx,
    "docker",
    [...args, ...perfis, "config", "--format", "json"],
    opcoes,
  );
  let modelo;
  if (lido.status === 0) {
    try {
      modelo = JSON.parse(lido.stdout);
    } catch {}
  }
  if (modelo?.name !== cfg.projeto || !Object.hasOwn(modelo?.services ?? {}, cfg.servicoBanco)) {
    throw erroExecutor(
      "Não foi possível identificar o projeto e o serviço do banco no Compose efetivo.",
      "Confira os arquivos, os env-files e o nome do serviço no daemon local.",
    );
  }
  try {
    validarModeloProxy(modelo, proxy, {
      app: valorEnv(ambiente, "SERVIDOR_SERVICO_APP", "app"),
      db: cfg.servicoBanco,
    });
  } catch (erro) {
    throw erroExecutor(erro.message, "Confira a composição efetiva antes de publicar o par.");
  }
  const alvo = registrado
    ? conferirMontagensDoBanco(ctx, cfg, ambiente, modelo, registrado, opcoes)
    : null;
  const ambienteBanco = modelo.services[cfg.servicoBanco]?.environment;
  if (
    ambienteBanco?.POSTGRES_DB !== cfg.nomeBanco ||
    ambienteBanco?.POSTGRES_USER !== cfg.usuarioBanco
  ) {
    throw erroExecutor(
      "O nome ou usuário do banco diverge dos valores explícitos no Compose efetivo.",
      "Confira POSTGRES_DB e POSTGRES_USER; a publicação não redireciona o backup.",
    );
  }
  // Não volte a resolver o serviço depois de conferir o contêiner e seus mounts.
  const exec = alvo ? ["exec", alvo.id] : [...args, "exec", "-T", cfg.servicoBanco];
  const conexao = executarEtapa(
    ctx,
    "docker",
    [
      ...exec,
      "sh",
      "-c",
      'test "${PGHOST:-/var/run/postgresql}" = /var/run/postgresql && ' +
        'test "${PGPORT:-5432}" = 5432 && ' +
        'test -z "${PGHOSTADDR-}${PGSERVICE+x}${PGOPTIONS-}"' +
        (alvo ? ' && test -d "${PGDATA:?}" && readlink -f -- "$PGDATA" && printf .' : ""),
    ],
    opcoes,
  );
  if (conexao.status !== 0) {
    throw erroExecutor(
      "Não foi possível confirmar que os seletores libpq do backup legado usam o socket e a porta do par.",
      "Confira a conexão efetiva no contêiner do banco; não altere o destino para publicar.",
    );
  }
  if (!alvo) return null;
  // O executor padrão remove espaços nas bordas da saída. O ponto conserva o LF
  // e evita aceitar um PGDATA parecido com o caminho canônico.
  if (conexao.stdout !== `${alvo.pgdata}\n.`) {
    throw erroExecutor(
      "O PGDATA resolvido no banco não corresponde à montagem registrada.",
      "Confira se o caminho efetivo usa links ou diverge do contêiner inspecionado.",
    );
  }
  const sql = `BEGIN READ ONLY;
    SET LOCAL search_path = pg_catalog;
    SET LOCAL row_security = off;
    SELECT json_build_object(
      'cluster', (pg_control_system()).system_identifier::text,
      'oid', (SELECT oid::text FROM pg_database WHERE datname = current_database()),
      'diretorioDados', current_setting('data_directory'),
      'incompletas', count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL),
      'ledger', encode(sha256(convert_to(coalesce(jsonb_agg(
        jsonb_build_array(id, migration_name, checksum, finished_at, rolled_back_at)
        ORDER BY id)::text, '[]'), 'UTF8')), 'hex')
    ) FROM ONLY ${identificadorPostgres(alvo.schema)}._prisma_migrations;
    COMMIT;`;
  const prova = executarEtapa(
    ctx,
    "docker",
    [
      ...exec,
      "psql",
      "-XqAt",
      "-v",
      "ON_ERROR_STOP=1",
      "-h",
      "/var/run/postgresql",
      "-p",
      "5432",
      "-U",
      cfg.usuarioBanco,
      "-d",
      cfg.nomeBanco,
      "-c",
      sql,
    ],
    opcoes,
  );
  let banco;
  try {
    banco = JSON.parse(prova.stdout);
  } catch {
    /* resultado sem prova */
  }
  if (
    prova.status !== 0 ||
    !/^\d+$/.test(banco?.cluster ?? "") ||
    !/^\d+$/.test(banco?.oid ?? "") ||
    banco?.diretorioDados !== alvo.pgdata ||
    banco?.incompletas !== 0 ||
    !REGEX_SHA256.test(banco?.ledger ?? "")
  ) {
    throw erroExecutor(
      "Não foi possível conferir o cluster e o histórico de migrações somente leitura.",
      "Confira a identidade e migrações pendentes sem executar o migrador.",
    );
  }
  return { ...banco, schema: alvo.schema };
}

function comandoAusente(resultado) {
  return (
    resultado?.status === 127 || resultado?.erro?.code === "ENOENT" || resultado?.erro === "ENOENT"
  );
}

function manifestoEsperado(revisao, binarioSha, configSha) {
  return {
    esquema: ESQUEMA_MANIFESTO_EXECUTOR,
    revisao,
    binario: { arquivo: NOME_BINARIO_EXECUTOR, sha256: binarioSha },
    config: { arquivo: NOME_CONFIG_EXECUTOR, sha256: configSha },
  };
}

function validarManifesto(dados, rotulo = "O manifesto do par do executor") {
  if (!dados || typeof dados !== "object" || Array.isArray(dados)) {
    throw erroExecutor(
      `${rotulo} precisa ser um objeto JSON.`,
      "Preserve o par anterior e revise o diretório de versões.",
    );
  }
  if (
    Object.keys(dados).sort().join(",") !==
    ["binario", "config", "esquema", "revisao"].sort().join(",")
  ) {
    throw erroExecutor(
      `${rotulo} contém chaves divergentes.`,
      "Preserve o par anterior e revise o diretório de versões.",
    );
  }
  if (dados.esquema !== ESQUEMA_MANIFESTO_EXECUTOR) {
    throw erroExecutor(
      `${rotulo} usa um esquema desconhecido.`,
      "Preserve o par anterior e revise o diretório de versões.",
    );
  }
  if (typeof dados.revisao !== "string" || !REGEX_REVISAO.test(dados.revisao)) {
    throw erroExecutor(
      `${rotulo} não tem uma revisão exata.`,
      "Preserve o par anterior e revise o diretório de versões.",
    );
  }
  for (const [campo, nomeEsperado] of [
    ["binario", NOME_BINARIO_EXECUTOR],
    ["config", NOME_CONFIG_EXECUTOR],
  ]) {
    const valor = dados[campo];
    if (
      !valor ||
      typeof valor !== "object" ||
      Array.isArray(valor) ||
      Object.keys(valor).sort().join(",") !== ["arquivo", "sha256"].join(",") ||
      valor.arquivo !== nomeEsperado ||
      typeof valor.sha256 !== "string" ||
      !REGEX_SHA256.test(valor.sha256)
    ) {
      throw erroExecutor(
        `${rotulo} tem a seção ${campo} inválida.`,
        "Preserve o par anterior e revise o diretório de versões.",
      );
    }
  }
  return dados;
}

export function lerParAtivo(ctx) {
  const caminhos = caminhosExecutor(ctx.raiz, ctx.adocao);
  if (!diretorioCustodiado(ctx, caminhos.base, { ausente: true })) return null;
  const infoAtual = lstatSeguro(caminhos.atual, "a referência atual do executor");
  if (!infoAtual) return null;
  if (!infoAtual.isSymbolicLink() || infoAtual.uid !== autoridadeExecutor(ctx).uid) {
    throw erroExecutor(
      "A referência atual do executor precisa ser um link simbólico.",
      "Preserve o diretório de versões e revise o caminho atual.",
    );
  }
  let real;
  try {
    real = fs.realpathSync(caminhos.atual);
  } catch {
    throw erroExecutor(
      "A referência atual do executor está quebrada.",
      "Preserve o diretório de versões e revise o par ativo.",
    );
  }
  diretorioCustodiado(ctx, caminhos.versoes);
  const relativo = path.relative(caminhos.versoes, real);
  if (
    !relativo ||
    relativo === "." ||
    relativo.startsWith("..") ||
    path.isAbsolute(relativo) ||
    relativo.includes(path.sep) ||
    fs.readlinkSync(caminhos.atual) !== path.join("versoes", relativo)
  ) {
    throw erroExecutor(
      "A referência atual do executor aponta para fora do diretório de versões.",
      "Preserve o diretório de versões e revise o link atual.",
    );
  }
  diretorioCustodiado(ctx, real);
  const manifestoCaminho = path.join(real, NOME_MANIFESTO_EXECUTOR);
  arquivoCustodiado(ctx, manifestoCaminho, "O manifesto do par ativo", {
    modoPrivado: true,
    maxBytes: 64 * 1024,
  });
  const manifesto = validarManifesto(
    lerJsonRegular(manifestoCaminho, "O manifesto do par ativo", {
      maxBytes: 64 * 1024,
    }),
  );
  const binarioCaminho = path.join(real, NOME_BINARIO_EXECUTOR);
  const configCaminho = path.join(real, NOME_CONFIG_EXECUTOR);
  arquivoCustodiado(ctx, binarioCaminho, "O binário do par ativo", { executavel: true });
  arquivoCustodiado(ctx, configCaminho, "A configuração do par ativo", {
    modoPrivado: true,
    maxBytes: LIMITE_CONFIG_MANUTENCAO,
  });
  if (sha256Arquivo(binarioCaminho) !== manifesto.binario.sha256) {
    throw erroExecutor(
      "O binário do par ativo diverge do manifesto.",
      "Preserve o par anterior e revise o diretório de versões.",
    );
  }
  if (sha256Arquivo(configCaminho) !== manifesto.config.sha256) {
    throw erroExecutor(
      "A configuração do par ativo diverge do manifesto.",
      "Preserve o par anterior e revise o diretório de versões.",
    );
  }

  const configuracao = lerJsonRegular(configCaminho, "A configuração do par ativo", {
    modoPrivado: true,
    maxBytes: LIMITE_CONFIG_MANUTENCAO,
  });
  return {
    diretorio: real,
    versaoId: relativo,
    manifesto,
    binarioCaminho,
    configCaminho,
    configuracao,
  };
}

function validarVersaoPublicada(ctx, diretorio, revisao, binarioSha, configSha) {
  const rotulo = "O manifesto do par do executor";
  const caminhoManifesto = path.join(diretorio, NOME_MANIFESTO_EXECUTOR);
  arquivoCustodiado(ctx, caminhoManifesto, rotulo, {
    modoPrivado: true,
    maxBytes: 64 * 1024,
  });
  const manifesto = validarManifesto(
    lerJsonRegular(caminhoManifesto, rotulo, { maxBytes: 64 * 1024 }),
  );
  const esperado = manifestoEsperado(revisao, binarioSha, configSha);
  if (
    manifesto.esquema !== esperado.esquema ||
    manifesto.revisao !== esperado.revisao ||
    manifesto.binario.arquivo !== esperado.binario.arquivo ||
    manifesto.binario.sha256 !== esperado.binario.sha256 ||
    manifesto.config.arquivo !== esperado.config.arquivo ||
    manifesto.config.sha256 !== esperado.config.sha256
  ) {
    throw erroExecutor(
      "O manifesto da versão do executor diverge do par candidato.",
      "Preserve o diretório existente e revise a origem do artefato.",
    );
  }
  const binario = path.join(diretorio, NOME_BINARIO_EXECUTOR);
  const config = path.join(diretorio, NOME_CONFIG_EXECUTOR);
  arquivoCustodiado(ctx, binario, "O binário da versão do executor", { executavel: true });
  arquivoCustodiado(ctx, config, "A configuração da versão do executor", {
    modoPrivado: true,
    maxBytes: LIMITE_CONFIG_MANUTENCAO,
  });
  if (sha256Arquivo(binario) !== binarioSha) {
    throw erroExecutor(
      "O binário da versão existente diverge do manifesto.",
      "Preserve o diretório existente e revise o conteúdo.",
    );
  }
  if (sha256Arquivo(config) !== configSha) {
    throw erroExecutor(
      "A configuração da versão existente diverge do manifesto.",
      "Preserve o diretório existente e revise o conteúdo.",
    );
  }
  return manifesto;
}

export function executarCandidato(ctx, binario, argumentos, timeout = 120000) {
  const resultado = executarEtapa(ctx, binario, argumentos, {
    timeout,
    env: ambienteMinimo(ctx),
    ambienteExclusivo: true,
  });
  let corpo = null;
  try {
    corpo = JSON.parse(String(resultado.stdout ?? "").trim());
  } catch {}
  const contrato = corpo?.esquema === 1 && corpo.comando === argumentos[0];
  if (resultado.status !== 0 || !contrato || corpo.ok !== true || corpo.codigo !== 0) {
    const motivos = new Map([
      ["configuracao_invalida", "A configuração do par ou o Compose efetivo é inválido."],
      ["instalacao_ausente", "O serviço do banco não está em execução."],
      ["instalacao_incompativel", "O contêiner em execução diverge da configuração esperada."],
      ["servico_ausente", "O serviço do banco está ausente no Compose efetivo."],
      ["falha_banco", "O banco não respondeu à consulta somente leitura."],
      ["falha_compose", "Não foi possível consultar o Docker Compose local."],
      ["estado_incerto", "Há uma tentativa de manutenção cujo término não foi comprovado."],
    ]);
    throw erroExecutor(
      `O par candidato do executor não passou na validação de ${argumentos[0]}.`,
      (contrato && motivos.get(corpo.motivo)) ||
        "Confira o estado do host e a configuração protegida.",
    );
  }
  return corpo;
}

function validarVersaoPar(ctx, binario, revisao, exigirAutomatico) {
  exigirArquivoRegular(binario, "O binário candidato do executor", { executavel: true });
  const versao = executarCandidato(ctx, binario, ["versao", "--json"]);
  if (revisao && versao?.dados?.revisao !== revisao) {
    throw erroExecutor(
      "A revisão do binário candidato diverge da revisão do checkout.",
      "Reconstrua o binário a partir da revisão exata.",
    );
  }
  if (!Array.isArray(versao.dados?.comandos) || !versao.dados.comandos.includes("backup")) {
    throw erroExecutor(
      "O executor precisa oferecer o comando backup.",
      "Publique um binário compatível com o par de manutenção.",
    );
  }
  if (
    exigirAutomatico &&
    (!Array.isArray(versao.dados?.subcomandos) ||
      !versao.dados.subcomandos.includes("atualizar automatico"))
  ) {
    throw erroExecutor(
      "O cron final exige um executor com o subcomando atualizar automatico.",
      "Publique um par novo que inclua a aplicação e a automação da atualização.",
    );
  }
  return versao;
}

function validarParCandidato(
  ctx,
  binario,
  configCaminho,
  revisao,
  { exigirAutomatico = false } = {},
) {
  const versao = validarVersaoPar(ctx, binario, revisao, exigirAutomatico);
  executarCandidato(ctx, binario, ["validar-config", "--config", configCaminho, "--json"]);
  const situacao = executarCandidato(ctx, binario, [
    "situacao",
    "--config",
    configCaminho,
    "--json",
  ]);
  if (Object.hasOwn(situacao.dados ?? {}, "pendencia")) {
    throw erroExecutor(
      "O executor anunciou uma pendência de manutenção.",
      "Confira o término da tentativa e preserve o par e a agenda anteriores.",
    );
  }
  const simulacao = executarCandidato(ctx, binario, [
    "backup",
    "--simular",
    "--config",
    configCaminho,
    "--json",
  ]);
  if (simulacao.dados?.simulado !== true) {
    throw erroExecutor(
      "O executor não confirmou a consulta ao banco em backup --simular.",
      "Use um binário compatível com a verificação somente leitura.",
    );
  }
  return versao;
}

export function verificarExecutorAtivoBackup(ctx, { exigirAutomatico = false } = {}) {
  const par = lerParAtivo(ctx);
  if (!par) {
    throw erroExecutor(
      "O estágio de cron com executor exige um par ativo com o comando backup.",
      "Publique o par versionado antes de gerar esse estágio.",
    );
  }
  const cfg = validarConfiguracaoManutencao(par.configuracao);
  verificarCaminhosDoEstado(ctx, cfg);
  impedirPendencia(ctx, cfg);
  arquivoCustodiado(ctx, cfg.caminhoTrava, "A trava do par ativo", { modoPrivado: true });
  const montagemDeclarada = ctx.adocao?.montagemBackup;
  if (
    ctx.adocao &&
    (cfg.diretorioEstado !== caminhoEstadoExecutor(ctx) ||
      (montagemDeclarada !== undefined &&
        (!cfg.montagemBackup ||
          cfg.montagemBackup.diretorio !== montagemDeclarada?.diretorio ||
          cfg.montagemBackup.uuid !== montagemDeclarada?.uuid)))
  ) {
    throw erroExecutor(
      "O estado ou a montagem do par ativo diverge da adoção.",
      "Confira o descritor e publique o par correto antes de preparar a agenda.",
    );
  }

  for (const arquivo of [
    ctx.caminhos.appEnv,
    ctx.caminhos.opsEnv,
    cfg.arquivoRclone,
    cfg.cifra.arquivoChavePublica,
  ].filter(Boolean)) {
    arquivoCustodiado(ctx, arquivo, "O insumo do backup de laboratório", {
      permitirServico: true,
    });
  }
  diretorioCustodiado(ctx, cfg.diretorioBackup, { permitirServico: true });
  const ambiente = lerAmbienteInstalacao(ctx);
  exigirLeituraObservabilidade(ctx, ambiente);
  conferirAlvoLegado(alvoBackupLegado(ctx, ambiente), cfg);
  const listaAge = valorEnv(ambiente, "BACKUP_AGE_DESTINATARIOS");
  if (cfg.cifra.tipo === "age" && !listaAge) {
    throw erroExecutor(
      "A lista de destinatários age do legado precisa estar declarada para agendar o par.",
      "Confira BACKUP_AGE_DESTINATARIOS no ops.env privado.",
    );
  }
  if (listaAge) {
    arquivoCustodiado(ctx, listaAge, "A lista de destinatários do laboratório", {
      permitirServico: true,
    });
  }
  const alvo = arquivosComposeEfetivos(ctx, ambiente);
  const cifraLegada = montarCifra({ ...ctx, configuracao: {}, definidos: new Set() }, ambiente, {});
  const backupLegadoEfetivo = diretorioBackupLegadoEfetivo(ctx, ambiente);
  if (
    cfg.diretorioCompose !== ctx.caminhos.appDir ||
    cfg.diretorioBackup !== backupLegadoEfetivo ||
    cfg.arquivoEnvCompose !== ctx.caminhos.appEnv ||
    cfg.arquivoEnvOperacao !== ctx.caminhos.opsEnv ||
    cfg.remoto !== valorEnv(ambiente, "BACKUP_REMOTO") ||
    (cfg.remoto &&
      cfg.arquivoRclone !== normalizarCaminhoRclone(valorEnv(ambiente, "BACKUP_RCLONE_CONFIG"))) ||
    serializarJson(cfg.arquivosCompose) !== serializarJson(alvo) ||
    Object.keys(cifraLegada).some((chave) => cfg.cifra[chave] !== cifraLegada[chave])
  ) {
    throw erroExecutor(
      "O par ativo diverge do destino, dos arquivos Compose ou da cifra de laboratório.",
      "Preserve a agenda anterior e prepare o par com a configuração efetiva do laboratório.",
    );
  }
  conferirPoliticaRemota(ctx, ambiente, cfg.remoto, cfg.arquivoRclone, { agendado: true });
  const banco = conferirBancoDoCompose(ctx, cfg);
  validarParCandidato(ctx, par.binarioCaminho, par.configCaminho, par.manifesto.revisao, {
    exigirAutomatico,
  });
  impedirPendencia(ctx, cfg);
  return {
    diretorio: par.diretorio,
    versaoId: par.versaoId,
    revisao: par.manifesto.revisao,
    binarioSha256: par.manifesto.binario.sha256,
    configSha256: par.manifesto.config.sha256,
    binario: par.binarioCaminho,
    arquivoConfiguracao: par.configCaminho,
    configuracao: par.configuracao,
    banco,
  };
}

function conferirAutoridadeCheckout(ctx, cfg, ambiente) {
  const identidade = ctx.caminhos.identidade;
  if (ctx.raiz !== "/" && !lstatSeguro(identidade, "O registro da identidade legada")) return;
  conferirContaOperacional(ctx, cfg, ambiente);
}

function resolverRevisaoExecutor(ctx, cfg, ambiente) {
  const appDir = path.resolve(ctx.caminhos.appDir);
  const checkout = exigirDiretorioCanonico(appDir, "O diretório do checkout operacional");
  conferirAutoridadeCheckout(ctx, cfg, ambiente);
  const infoGit = lstatSeguro(path.join(appDir, ".git"), "os metadados Git do checkout");
  if (!infoGit || (!infoGit.isDirectory() && !infoGit.isFile()) || infoGit.uid !== checkout.uid) {
    throw erroExecutor(
      "O checkout não oferece origem Git verificável para compilar o executor.",
      "Use um checkout Git regular com o módulo manutencao versionado.",
    );
  }
  const git = (args) =>
    ctx.executar(
      "git",
      ["-c", `safe.directory=${appDir}`, "-c", "core.fsmonitor=false", "-C", appDir, ...args],
      { timeout: 30000, env: ambienteGit(ctx), maxBuffer: 4 * 1024 * 1024 },
    );
  const estado = git(["status", "--porcelain", "--", "manutencao"]);
  if (estado.status !== 0 || String(estado.stdout ?? "").trim() !== "") {
    throw erroExecutor(
      "Não foi possível conferir o checkout ou a árvore do módulo manutencao tem alterações locais.",
      "Use um checkout limpo com os objetos da revisão.",
    );
  }
  const informada = ctx.definidos?.has("ref") ? String(ctx.configuracao?.ref ?? "") : "";
  if (informada && !/^[0-9a-f]{7,64}$/.test(informada)) {
    throw erroExecutor(
      "A opção --ref do executor exige um SHA Git.",
      "Informe o commit ou seu prefixo inequívoco.",
    );
  }
  const cabeca = git(["rev-parse", "--verify", "HEAD^{commit}"]);
  const revisao = String(cabeca.stdout ?? "").trim();
  if (cabeca.status !== 0 || !REGEX_REVISAO.test(revisao)) {
    throw erroExecutor(
      "Não foi possível resolver a revisão exata do executor no checkout.",
      "Confira os metadados Git do checkout operacional.",
    );
  }
  if (informada && !revisao.startsWith(informada)) {
    throw erroExecutor(
      "A revisão do checkout diverge da opção --ref.",
      "Atualize o checkout para a revisão exata antes de repetir.",
    );
  }
  return revisao;
}

function arquiteturaGo(ctx) {
  const arquitetura = String(ctx.deteccao?.arquitetura || "");
  if (arquitetura === "amd64") return { goarch: "amd64", elf: 62 };
  if (arquitetura === "arm64") return { goarch: "arm64", elf: 183 };
  throw erroExecutor(
    "A arquitetura do host não é suportada para o executor.",
    "Use uma arquitetura amd64 ou arm64.",
  );
}

function verificarElf(bytes, esperado) {
  if (
    !bytes ||
    bytes.length < 64 ||
    bytes[0] !== 0x7f ||
    bytes[1] !== 0x45 ||
    bytes[2] !== 0x4c ||
    bytes[3] !== 0x46
  ) {
    throw erroExecutor(
      "O artefato compilado não é um binário ELF válido.",
      "Confira a compilação no contêiner Go pinado.",
    );
  }
  if (bytes[4] !== 2) {
    throw erroExecutor(
      "O artefato compilado precisa ser ELF de 64 bits.",
      "Confira a arquitetura do host e do contêiner.",
    );
  }
  const little = bytes[5] === 1;
  const big = bytes[5] === 2;
  if (!little && !big) {
    throw erroExecutor(
      "O artefato compilado tem ordem de bytes desconhecida.",
      "Confira a compilação no contêiner Go pinado.",
    );
  }
  const maquina = little ? bytes.readUInt16LE(18) : bytes.readUInt16BE(18);
  if (maquina !== esperado) {
    throw erroExecutor(
      "A arquitetura do binário compilado diverge do host.",
      "Recompile para a arquitetura correta.",
    );
  }
}

function prepararImagemGo(ctx) {
  const ambiente = ambienteDockerExecutor(ctx);
  const inspecao = executarEtapa(ctx, "docker", ["image", "inspect", IMAGEM_GO_PINADA], {
    timeout: 30000,
    env: ambiente,
    ambienteExclusivo: true,
  });
  if (comandoAusente(inspecao)) {
    throw erroExecutor(
      "O Docker não foi encontrado para compilar o executor.",
      "Instale o Docker Engine e repita o comando.",
    );
  }
  if (inspecao.status === 0) return;
  const pull = executarEtapa(ctx, "docker", ["pull", IMAGEM_GO_PINADA], {
    timeout: 900000,
    env: ambiente,
    ambienteExclusivo: true,
  });
  if (comandoAusente(pull)) {
    throw erroExecutor(
      "O Docker não foi encontrado para obter a imagem Go pinada.",
      "Instale o Docker Engine e repita o comando.",
    );
  }
  if (pull.status !== 0) {
    throw erroExecutor(
      "Não foi possível obter a imagem Go pinada para compilar o executor.",
      "Confira a rede e o daemon Docker. A imagem é obtida somente pelo digest fixado, sem tag alternativa e sem fallback.",
      { codigo: "E_REDE" },
    );
  }
}

function membrosDaRevisaoExecutor(ctx, appDir, revisao) {
  const listagem = executarEtapa(
    ctx,
    "git",
    [
      "-c",
      `safe.directory=${appDir}`,
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.attributesFile=/dev/null",
      "-C",
      appDir,
      "ls-tree",
      "-r",
      "-z",
      "--full-tree",
      revisao,
      "--",
      "manutencao",
    ],
    {
      timeout: 30000,
      env: ambienteGit(ctx),
      ambienteExclusivo: true,
    },
  );
  if (listagem.status !== 0 || !listagem.stdout || !listagem.stdout.endsWith("\0")) {
    throw erroExecutor(
      "Não foi possível materializar a fonte da revisão declarada.",
      "Confira os objetos Git e o módulo manutencao no checkout operacional.",
    );
  }
  const membros = [];
  const vistos = new Set();
  for (const registro of listagem.stdout.slice(0, -1).split("\0")) {
    const membro = /^(100644|100755) blob ([a-f0-9]{40}|[a-f0-9]{64})\tmanutencao\/(.+)$/.exec(
      registro,
    );
    const nome = membro?.[3];
    if (
      !membro ||
      membro[2].length !== revisao.length ||
      !nome ||
      nome
        .split("/")
        .some((parte) => !parte || parte === "." || parte === ".." || parte === ".git") ||
      /[\\\u0000-\u001f\u007f\ufffd]/.test(nome) ||
      vistos.has(nome)
    ) {
      throw erroExecutor(
        "A revisão contém um membro não regular no módulo manutencao.",
        "Publique uma revisão com os arquivos do módulo versionados diretamente no Git.",
      );
    }
    vistos.add(nome);
    membros.push({ nome, oid: membro[2] });
  }
  if (!vistos.has("go.mod")) {
    throw erroExecutor(
      "A revisão do executor não contém manutencao/go.mod.",
      "Confira os arquivos versionados do módulo.",
    );
  }
  return membros;
}

function conferirFonteExtraida(moduloDir, membros, revisao) {
  const esperados = new Map(membros.map(({ nome, oid }) => [nome, oid]));
  const vistos = new Set();
  const algoritmo = revisao.length === 40 ? "sha1" : "sha256";
  let total = 0;
  const pilha = [{ diretorio: moduloDir, prefixo: "" }];
  const recusar = () =>
    erroExecutor(
      "A fonte do executor diverge da árvore verificada da revisão.",
      "Confira os objetos Git locais e os atributos do repositório; nenhum par foi alterado.",
    );
  while (pilha.length) {
    const { diretorio, prefixo } = pilha.pop();
    for (const nome of fs.readdirSync(diretorio)) {
      const relativo = prefixo ? `${prefixo}/${nome}` : nome;
      const caminho = path.join(diretorio, nome);
      const info = fs.lstatSync(caminho);
      if (info.isDirectory()) {
        pilha.push({ diretorio: caminho, prefixo: relativo });
        continue;
      }
      const oid = esperados.get(relativo);
      if (!info.isFile() || info.isSymbolicLink() || !oid || vistos.has(relativo)) throw recusar();
      const bytes = fs.readFileSync(caminho);
      total += bytes.length;
      if (total > 32 * 1024 * 1024) throw recusar();
      const hash = crypto
        .createHash(algoritmo)
        .update(`blob ${bytes.length}\0`)
        .update(bytes)
        .digest("hex");
      if (hash !== oid) throw recusar();
      vistos.add(relativo);
    }
  }
  if (vistos.size !== esperados.size) throw recusar();
}

function extrairFonteExecutor(ctx, revisao, destino) {
  const appDir = path.resolve(ctx.caminhos.appDir);
  const arquivo = path.join(destino, "fonte.tar");
  const membros = membrosDaRevisaoExecutor(ctx, appDir, revisao);
  const git = executarEtapa(
    ctx,
    "git",
    [
      "-c",
      `safe.directory=${appDir}`,
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.attributesFile=/dev/null",
      "-C",
      appDir,
      "archive",
      "--format=tar",
      `--output=${arquivo}`,
      revisao,
      "--",
      "manutencao",
    ],
    {
      timeout: 120000,
      env: ambienteGit(ctx),
      ambienteExclusivo: true,
    },
  );
  if (git.status !== 0) {
    throw erroExecutor(
      "Não foi possível materializar a fonte da revisão declarada.",
      "Confira os objetos Git e o módulo manutencao no checkout operacional.",
    );
  }
  const tar = executarEtapa(
    ctx,
    "tar",
    ["--no-same-owner", "--no-same-permissions", "-xf", arquivo, "-C", destino],
    {
      timeout: 120000,
      env: ambienteMinimo(ctx),
      ambienteExclusivo: true,
    },
  );
  if (tar.status !== 0) {
    throw erroExecutor(
      "Não foi possível extrair a fonte da revisão declarada.",
      "Confira o arquivo temporário e o módulo manutencao no checkout operacional.",
    );
  }
  const moduloDir = path.join(destino, "manutencao");
  exigirDiretorioCanonico(moduloDir, "O módulo manutencao da revisão declarada");
  conferirFonteExtraida(moduloDir, membros, revisao);
  exigirArquivoRegular(path.join(moduloDir, "go.mod"), "O arquivo manutencao/go.mod");
  return moduloDir;
}

function compilarExecutor(ctx, revisao, arquitetura) {
  const estagio = fs.mkdtempSync(path.join(os.tmpdir(), "frequenciapp-executor-build-"));
  fs.chmodSync(estagio, 0o700);
  try {
    const fonte = path.join(estagio, "fonte");
    const saida = path.join(estagio, "saida");
    fs.mkdirSync(fonte, { mode: 0o700 });
    fs.mkdirSync(saida, { mode: 0o700 });
    const moduloDir = extrairFonteExecutor(ctx, revisao, fonte);
    prepararImagemGo(ctx);
    const argumentos = [
      "run",
      "--rm",
      "--pull",
      "never",
      "--network",
      "none",
      "--read-only",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
      "--user",
      `${typeof process.getuid === "function" ? process.getuid() : 0}:${
        typeof process.getgid === "function" ? process.getgid() : 0
      }`,
      "--pids-limit",
      "256",
      "--memory",
      "2g",
      "--cpus",
      "2",
      "--tmpfs",
      "/tmp:rw,nosuid,nodev,size=1g",
      "-v",
      `${moduloDir}:/src:ro`,
      "-v",
      `${saida}:/saida:rw`,
      "-e",
      "CGO_ENABLED=0",
      "-e",
      "GOOS=linux",
      "-e",
      `GOARCH=${arquitetura.goarch}`,
      "-e",
      "GOENV=off",
      "-e",
      "GOPROXY=off",
      "-e",
      "GOSUMDB=off",
      "-e",
      "GOTOOLCHAIN=local",
      "-e",
      "GOWORK=off",
      "-e",
      "HOME=/tmp",
      "-e",
      "GOCACHE=/tmp/go-cache",
      "-e",
      "GOMODCACHE=/tmp/go-mod",
      "-w",
      "/src",
      IMAGEM_GO_PINADA,
      "go",
      "build",
      "-trimpath",
      "-buildvcs=false",
      "-ldflags",
      `-X main.revisao=${revisao}`,
      "-o",
      `/saida/${NOME_BINARIO_EXECUTOR}`,
      "./cmd/frequenciapp-manutencao",
    ];
    const resultado = executarEtapa(ctx, "docker", argumentos, {
      timeout: 1800000,
      env: ambienteDockerExecutor(ctx),
      ambienteExclusivo: true,
    });
    if (resultado.status !== 0) {
      throw erroExecutor(
        "A compilação do executor no contêiner Go pinado falhou.",
        "Confira o módulo versionado, a imagem Go pinada e o daemon Docker local.",
      );
    }
    const caminhoBinario = path.join(saida, NOME_BINARIO_EXECUTOR);
    const info = exigirArquivoRegular(caminhoBinario, "O binário compilado do executor", {
      executavel: true,
    });
    if (info.size < 1) {
      throw erroExecutor(
        "A compilação produziu um binário vazio.",
        "Confira o módulo manutencao e a revisão do checkout.",
      );
    }
    if (info.size > 512 * 1024 * 1024) {
      throw erroExecutor(
        "O binário compilado excede o limite permitido.",
        "Confira o módulo manutencao e a saída da compilação.",
      );
    }
    const bytes = fs.readFileSync(caminhoBinario);
    verificarElf(bytes, arquitetura.elf);
    return bytes;
  } catch (erro) {
    if (erro instanceof ErroInstalador) throw erro;
    throw erroExecutor(
      "Não foi possível preparar a compilação do executor.",
      "Confira o diretório temporário, o repositório Git, o Docker e o módulo manutencao.",
    );
  } finally {
    try {
      fs.rmSync(estagio, { recursive: true, force: true });
    } catch {}
  }
}

function idVersao(revisao, binarioSha, configSha) {
  const sufixo = hashConteudo(Buffer.from(`${binarioSha}:${configSha}`)).slice(0, 16);
  return `${revisao}-${sufixo}`;
}

function garantirDiretorioExecutor(ctx, caminho, rotulo) {
  diretorioCustodiado(ctx, path.dirname(caminho));
  if (diretorioCustodiado(ctx, caminho, { ausente: true, privado: false })) return false;
  try {
    fs.mkdirSync(caminho, { mode: 0o700 });
  } catch (erro) {
    if (erro.code === "EEXIST") {
      diretorioCustodiado(ctx, caminho);
      return false;
    }
    throw erroExecutor(
      `Não foi possível criar ${rotulo}.`,
      "Confira a permissão do diretório pai e o espaço em disco.",
    );
  }
  diretorioCustodiado(ctx, caminho);
  return true;
}

function verificarCaminhosDoEstado(ctx, config) {
  const basesLegadas = [
    ctx.caminhos.estadoDir,
    ctx.caminhos.configDir,
    ctx.caminhos.backupDir,
    ctx.caminhos.backupBancoDir,
    ctx.caminhos.logDir,
    ctx.caminhos.lockDir,
  ].filter(Boolean);
  for (const caminho of [config.diretorioEstado, config.caminhoTrava]) {
    caminhoRelativoCustodiado(autoridadeExecutor(ctx).raiz, caminho);
    if (basesLegadas.some((base) => caminho === base || caminho.startsWith(`${base}${path.sep}`))) {
      throw erroExecutor(
        "A trava ou o estado do executor está sob custódia do instalador legado.",
        "Preserve o par e as pendências; não migre nem substitua a trava automaticamente.",
      );
    }
  }
}

function impedirPendencia(ctx, config) {
  diretorioCustodiado(ctx, config.diretorioEstado, { privado: true });
  if (lstatSeguro(path.join(config.diretorioEstado, NOME_PENDENCIA), "a pendência da manutenção")) {
    throw erroExecutor(
      "Há uma pendência de manutenção; o par ativo não foi trocado.",
      "Use situacao para inspecionar a pendência e comprove o término da tentativa.",
    );
  }
}

function identidadeTrava(caminho) {
  const info = lstatSeguro(caminho, "a trava de manutenção", { bigint: true });
  if (!info) return null;
  return { dev: info.dev, ino: info.ino };
}

function mesmaIdentidadeTrava(inicial, atual) {
  if (!inicial || !atual) return inicial === atual;
  return inicial.dev === atual.dev && inicial.ino === atual.ino;
}

function caminhoTravaEsperado(ctx, base) {
  const baseObjeto = base && typeof base === "object" && !Array.isArray(base) ? base : {};
  const diretorioEstado = baseObjeto.diretorioEstado
    ? valorCaminhoAbsoluto(baseObjeto.diretorioEstado, "diretorioEstado")
    : caminhoEstadoExecutor(ctx);
  return baseObjeto.caminhoTrava
    ? valorCaminhoAbsoluto(baseObjeto.caminhoTrava, "caminhoTrava")
    : path.join(diretorioEstado, "manutencao.lock");
}

function snapshotCron(ctx) {
  const caminho = ctx.caminhos.cronFrequenciapp;
  const info = lstatSeguro(caminho, "o cron do FrequenciApp");
  if (!info) return "ausente";
  if (info.isSymbolicLink() || !info.isFile()) {
    throw erroExecutor(
      "O cron do FrequenciApp precisa ser um arquivo regular.",
      "Confira /etc/cron.d/frequenciapp antes de repetir.",
    );
  }
  try {
    return sha256Arquivo(caminho);
  } catch {
    throw erroExecutor(
      "Não foi possível conferir o cron do FrequenciApp.",
      "Confira a permissão de /etc/cron.d/frequenciapp.",
    );
  }
}

function adquirirTravaManutencao(ctx, caminho, anterior) {
  if (typeof ctx.deps?.adquirirTravaManutencao === "function") {
    return ctx.deps.adquirirTravaManutencao(caminho);
  }
  diretorioCustodiado(ctx, path.dirname(caminho), { privado: true });
  const uid = BigInt(autoridadeExecutor(ctx).uid);
  let descritor;
  const verificar = () => {
    const info = fs.fstatSync(descritor, { bigint: true });
    const nome = fs.lstatSync(caminho, { bigint: true });
    if (
      !info.isFile() ||
      info.uid !== uid ||
      info.nlink !== 1n ||
      (info.mode & 0o777n) !== 0o600n ||
      (anterior && (info.dev !== anterior.dev || info.ino !== anterior.ino)) ||
      info.dev !== nome.dev ||
      info.ino !== nome.ino
    ) {
      throw erroExecutor(
        "A identidade ou a custódia da trava de manutenção diverge do caminho configurado.",
        "Preserve a trava anterior e confira o inode, a posse e o modo do arquivo.",
      );
    }
  };
  try {
    const existente = lstatSeguro(caminho, "a trava de manutenção");
    if (existente) {
      arquivoCustodiado(ctx, caminho, "A trava de manutenção", { modoPrivado: true });
    }
    if (!anterior && existente) {
      throw erroExecutor(
        "A identidade da trava de manutenção mudou durante a preparação do executor.",
        "Preserve o par ativo e o cron; confira a trava e repita a prévia.",
      );
    }
    const { O_CREAT, O_RDWR, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
    const criar = anterior ? 0 : O_CREAT;
    descritor = fs.openSync(caminho, criar | O_RDWR | O_NOFOLLOW | O_NONBLOCK, 0o600);
    verificar();
    const resultado = spawnSync("flock", ["-w", "30", "-x", "3"], {
      env: ambienteMinimo(ctx),
      timeout: 40000,
      stdio: ["ignore", "ignore", "ignore", descritor],
    });
    if (resultado.status === 1) {
      throw erroExecutor(
        "A trava dos comandos de manutenção está ocupada.",
        "Aguarde a operação em andamento e repita o comando.",
      );
    }
    if (resultado.status !== 0) {
      throw erroExecutor(
        "Não foi possível adquirir a trava dos comandos de manutenção.",
        "Confira permissões e a instalação do flock de util-linux.",
      );
    }
    verificar();
    return { verificar, liberar: () => fs.closeSync(descritor) };
  } catch (erro) {
    if (descritor !== undefined) fs.closeSync(descritor);
    if (erro instanceof ErroInstalador) throw erro;
    throw erroExecutor(
      "Não foi possível abrir ou reconferir a trava de manutenção.",
      "Confira o diretório da trava e a permissão da conta de manutenção.",
    );
  }
}

export function protegerRetiradaDoCronFinal(ctx, publicar) {
  const dica = "Confira o par ativo e conclua a manutenção antes de trocar a agenda.";
  const par = lerParAtivo(ctx);
  if (!par) throw erroExecutor("Não há par ativo para conferir a retirada do cron final.", dica);
  const cfg = validarConfiguracaoManutencao(par.configuracao);
  verificarCaminhosDoEstado(ctx, cfg);
  const identidade = identidadeTrava(cfg.caminhoTrava);
  if (!identidade) throw erroExecutor("A trava do par ativo está ausente.", dica);
  const trava = adquirirTravaManutencao(ctx, cfg.caminhoTrava, identidade);
  try {
    const atual = lerParAtivo(ctx);
    if (
      atual?.versaoId !== par.versaoId ||
      serializarJson(atual.manifesto) !== serializarJson(par.manifesto)
    ) {
      throw erroExecutor("O par ativo mudou durante a verificação para trocar a agenda.", dica);
    }
    diretorioCustodiado(ctx, cfg.diretorioEstado, { privado: true });
    validarVersaoPar(ctx, par.binarioCaminho, par.manifesto.revisao, true);
    const { dados } = executarCandidato(ctx, par.binarioCaminho, [
      "situacao",
      "--config",
      par.configCaminho,
      "--json",
    ]);
    if (dados?.config !== par.configCaminho) {
      throw erroExecutor("O executor não confirmou a situação do par ativo.", dica);
    }
    if (Object.hasOwn(dados, "atualizacaoBloqueada") || Object.hasOwn(dados, "pendencia")) {
      throw erroExecutor(
        "Há uma atualização em curso ou pendente; a agenda não foi trocada.",
        dica,
      );
    }
    trava.verificar?.();
    return publicar?.(() => {
      trava.verificar?.();
      impedirPendencia(ctx, cfg);
    });
  } finally {
    trava.liberar();
  }
}

export function executarParExecutor(ctx, opcoes = {}) {
  const somenteConfig = Boolean(opcoes.somenteConfig);
  const migrarConfiguracao = Boolean(opcoes.migrarConfiguracao);
  const simular = Boolean(ctx.simular || opcoes.simular);
  const caminhos = caminhosExecutor(ctx.raiz, ctx.adocao);
  const avisos = [];
  const acoes = [];
  let estagio = null;
  let trava = null;
  let baseCriada = false;
  let versoesCriada = false;
  try {
    autoridadeExecutor(ctx);
    const ambiente = lerAmbientesInstalacao(ctx);
    exigirLeituraObservabilidade(ctx, ambiente.mapa);
    const parAtivo = lerParAtivo(ctx);
    if (somenteConfig && !parAtivo) {
      throw erroExecutor(
        "Não há par ativo para gerar somente a configuração.",
        "Publique o par completo antes de usar --somente-config.",
      );
    }
    const baseAtiva = parAtivo ? parAtivo.configuracao : null;
    if (migrarConfiguracao && (!ctx.adocao || !parAtivo)) {
      throw erroExecutor(
        "A migração de configuração exige uma adoção com par ativo.",
        "Use --migrar-configuracao com --config de adoção e um par ativo.",
      );
    }
    const caminhoTravaPreparo = caminhoTravaEsperado(ctx, baseAtiva);
    const travaInicial = identidadeTrava(caminhoTravaPreparo);
    const configuracao = montarConfiguracaoManutencao(ctx, {
      ambiente,
      base: baseAtiva,
      migrarConfiguracao,
    });
    if (
      configuracao.caminhoTrava !== caminhoTravaPreparo ||
      !mesmaIdentidadeTrava(travaInicial, identidadeTrava(configuracao.caminhoTrava))
    ) {
      throw erroExecutor(
        "A identidade da trava de manutenção mudou durante a preparação do executor.",
        "Preserve o par ativo e o cron; confira a trava e repita a prévia.",
      );
    }
    verificarCaminhosDoEstado(ctx, configuracao);
    let revisao;
    let binarioBytes;
    let binarioSha;
    if (somenteConfig) {
      revisao = parAtivo.manifesto.revisao;
      binarioBytes = fs.readFileSync(parAtivo.binarioCaminho);
      binarioSha = hashConteudo(binarioBytes);
      if (binarioSha !== parAtivo.manifesto.binario.sha256) {
        throw erroExecutor(
          "O binário do par ativo diverge do manifesto.",
          "Preserve o par anterior e revise o diretório de versões.",
        );
      }
      verificarElf(binarioBytes, arquiteturaGo(ctx).elf);
      acoes.push(acao("Reutiliza o binário do par ativo sem recompilar", null, false));
    } else {
      revisao = resolverRevisaoExecutor(ctx, configuracao, ambiente.mapa);
    }
    const configBytes = Buffer.from(serializarJson(configuracao));
    const configSha = hashConteudo(configBytes);
    if (simular) {
      const detalhes = {
        simulado: true,
        revisao,
        somenteConfig,
        diretorioCompose: configuracao.diretorioCompose,
        projeto: configuracao.projeto,
        servicoBanco: configuracao.servicoBanco,
        arquivosCompose: configuracao.arquivosCompose,
        idPrevisto: somenteConfig ? idVersao(revisao, binarioSha, configSha) : null,
        configuracao,
      };
      acoes.push(
        acao("Simula a publicação do par versionado do executor sem alterar o host", null, false),
      );
      return { acoes, avisos, detalhes };
    }
    exigirDiretorioCanonico(configuracao.diretorioBackup, "O diretório de backup");
    const cronInicial = snapshotCron(ctx);
    const bancoInicial =
      !somenteConfig || ctx.adocao ? conferirBancoDoCompose(ctx, configuracao) : null;
    if (!somenteConfig) {
      binarioBytes = compilarExecutor(ctx, revisao, arquiteturaGo(ctx));
      binarioSha = hashConteudo(binarioBytes);
      acoes.push(
        acao(
          "Compila o executor na revisão exata em contêiner Go pinado, sem rede e sem socket Docker",
          null,
          true,
        ),
      );
    }
    const versaoId = idVersao(revisao, binarioSha, configSha);
    const versaoDir = path.join(caminhos.versoes, versaoId);
    if (snapshotCron(ctx) !== cronInicial) {
      throw erroExecutor(
        "O arquivo de cron mudou durante a preparação do executor.",
        "Nada foi ativado; confira a agenda e repita o comando.",
      );
    }
    if (!mesmaIdentidadeTrava(travaInicial, identidadeTrava(configuracao.caminhoTrava))) {
      throw erroExecutor(
        "A identidade da trava de manutenção mudou durante a preparação do executor.",
        "Preserve o par ativo e o cron; confira a trava e repita a prévia.",
      );
    }
    garantirDiretorioExecutor(ctx, configuracao.diretorioEstado, "o estado próprio do executor");
    diretorioCustodiado(ctx, configuracao.diretorioEstado, { privado: true });
    sincronizarDiretorio(path.dirname(configuracao.diretorioEstado), { estrita: true });
    trava = adquirirTravaManutencao(ctx, configuracao.caminhoTrava, travaInicial);

    const atualSobTrava = lerParAtivo(ctx);
    if (
      parAtivo?.versaoId !== atualSobTrava?.versaoId ||
      serializarJson(parAtivo?.manifesto ?? null) !==
        serializarJson(atualSobTrava?.manifesto ?? null)
    ) {
      throw erroExecutor(
        "O par ativo mudou durante a preparação do executor.",
        "Faça uma nova prévia antes de reaplicar a escolha.",
      );
    }
    impedirPendencia(ctx, configuracao);
    if (
      serializarJson(
        montarConfiguracaoManutencao(ctx, {
          base: atualSobTrava?.configuracao ?? null,
          migrarConfiguracao,
        }),
      ) !== configBytes.toString("utf8")
    ) {
      throw erroExecutor(
        "A configuração do host mudou durante a preparação do executor.",
        "Confira a instalação e repita a prévia do par.",
      );
    }
    if (snapshotCron(ctx) !== cronInicial) {
      throw erroExecutor(
        "O arquivo de cron mudou durante a publicação do executor.",
        "Nada foi ativado; confira a agenda e repita o comando.",
      );
    }
    const bancoSobTrava = conferirBancoDoCompose(ctx, configuracao);
    if (ctx.adocao && serializarJson(bancoSobTrava) !== serializarJson(bancoInicial)) {
      throw erroExecutor(
        "O cluster, o banco ou o histórico mudaram durante a preparação do par.",
        "Preserve a agenda e confira a instalação antes de repetir.",
      );
    }

    baseCriada = garantirDiretorioExecutor(ctx, caminhos.base, "o diretório do executor");
    versoesCriada = garantirDiretorioExecutor(ctx, caminhos.versoes, "o diretório de versões");
    const existente = lstatSeguro(versaoDir, "o diretório de versão do executor");
    if (existente) {
      validarVersaoPublicada(ctx, versaoDir, revisao, binarioSha, configSha);
      acoes.push(acao("Reutiliza a versão já publicada e íntegra do par do executor", null, false));
    } else {
      try {
        estagio = fs.mkdtempSync(path.join(caminhos.versoes, `.staging-${versaoId}-`));
        fs.chmodSync(estagio, 0o700);
      } catch {
        throw erroExecutor(
          "Não foi possível preparar o diretório de staging do executor.",
          "Confira o espaço em disco e a permissão do diretório de versões.",
        );
      }
      const binarioEstagio = path.join(estagio, NOME_BINARIO_EXECUTOR);
      const configEstagio = path.join(estagio, NOME_CONFIG_EXECUTOR);
      const manifestoEstagio = path.join(estagio, NOME_MANIFESTO_EXECUTOR);
      escreverArquivoSincrono(binarioEstagio, binarioBytes, 0o555);
      escreverArquivoSincrono(configEstagio, configBytes, 0o600);
      const manifesto = manifestoEsperado(revisao, binarioSha, configSha);
      escreverArquivoSincrono(manifestoEstagio, Buffer.from(serializarJson(manifesto)), 0o600);
      try {
        sincronizarDiretorio(estagio, { estrita: true });
      } catch {
        throw erroExecutor(
          "Não foi possível sincronizar o diretório de staging do executor.",
          "Confira o sistema de arquivos e repita o comando.",
        );
      }
    }
    const candidato = estagio ?? versaoDir;
    validarParCandidato(
      ctx,
      path.join(candidato, NOME_BINARIO_EXECUTOR),
      path.join(candidato, NOME_CONFIG_EXECUTOR),
      revisao,
    );
    acoes.push(acao("Valida o par candidato na instalação efetiva", null, false));
    trava.verificar?.();
    impedirPendencia(ctx, configuracao);
    if (snapshotCron(ctx) !== cronInicial) {
      throw erroExecutor(
        "O arquivo de cron mudou durante a publicação do executor.",
        "Nada foi ativado; confira a agenda e repita o comando.",
      );
    }
    if (estagio) {
      try {
        fs.renameSync(estagio, versaoDir);
        estagio = null;
      } catch {
        throw erroExecutor(
          "Não foi possível publicar o diretório versionado do executor.",
          "Confira o espaço em disco e a permissão do diretório de versões.",
        );
      }
      acoes.push(acao("Publica a versão do par no diretório de versões", null, true));
    }
    validarVersaoPublicada(ctx, versaoDir, revisao, binarioSha, configSha);
    try {
      // A versão visível pode vir de um rename cuja sincronização falhou.
      sincronizarDiretorio(versaoDir, { estrita: true });
      sincronizarDiretorio(caminhos.versoes, { estrita: true });
      if (!atualSobTrava) sincronizarDiretorio(caminhos.base, { estrita: true });
      sincronizarDiretorio(path.dirname(caminhos.base), { estrita: true });
    } catch {
      throw erroExecutor(
        "O diretório versionado do executor não foi sincronizado.",
        "O seletor atual não foi alterado; confira o armazenamento antes de repetir.",
      );
    }
    if (ctx.adocao) {
      const bancoAntesDaTroca = conferirBancoDoCompose(ctx, configuracao);
      reconferirAutoridadeAdocao(ctx);
      if (serializarJson(bancoAntesDaTroca) !== serializarJson(bancoSobTrava)) {
        throw erroExecutor(
          "O cluster, o banco ou o histórico mudaram antes da promoção do par.",
          "Preserve o par anterior e a agenda; confira a instalação antes de repetir.",
        );
      }
    }
    trava.verificar?.();
    const infoAtual = lstatSeguro(caminhos.atual, "a referência atual do executor");
    if (infoAtual && !infoAtual.isSymbolicLink()) {
      throw erroExecutor(
        "A referência atual do executor precisa ser um link simbólico.",
        "Preserve o diretório de versões e revise o caminho atual.",
      );
    }
    let alvoAnterior = null;
    try {
      alvoAnterior = fs.readlinkSync(caminhos.atual);
    } catch {
      alvoAnterior = null;
    }
    const alvoRelativo = path.join("versoes", versaoId);
    const semMudancas = alvoAnterior === alvoRelativo;
    if (!semMudancas) {
      const temporario = path.join(
        caminhos.base,
        `.atual.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`,
      );
      try {
        fs.symlinkSync(alvoRelativo, temporario);
        fs.renameSync(temporario, caminhos.atual);
      } catch {
        try {
          fs.unlinkSync(temporario);
        } catch {}
        throw erroExecutor(
          "Não foi possível trocar a referência atual do executor.",
          "Confira o diretório do executor e tente novamente.",
        );
      }
      acoes.push(acao("Troca a referência atual do par com rename sob a trava comum", null, true));
    }
    try {
      sincronizarDiretorio(caminhos.base, { estrita: true });
    } catch {
      throw erroExecutor(
        "A referência atual está visível, mas o diretório pai não foi sincronizado.",
        "Confira o par ativo e o estado do sistema de arquivos antes de repetir.",
      );
    }
    if (snapshotCron(ctx) !== cronInicial) {
      throw erroExecutor(
        "O arquivo de cron mudou durante a troca do par do executor.",
        "Confira a agenda e o par ativo antes de repetir.",
      );
    }
    acoes.push(acao("Confere que o arquivo e o hash do cron permaneceram intactos", null, false));
    if (semMudancas) {
      acoes.push(acao("O par ativo já correspondia à versão validada", null, false));
    }
    return {
      acoes,
      avisos,
      detalhes: {
        revisao,
        versaoId,
        diretorio: versaoDir,
        binarioSha256: binarioSha,
        configSha256: configSha,
        esquema: ESQUEMA_MANIFESTO_EXECUTOR,
        anterior: alvoAnterior,
        cronIntacto: true,
        somenteConfig,
        simulado: false,
        criada: !existente,
        semMudancas,
        configuracao,
      },
    };
  } catch (erro) {
    if (erro instanceof ErroInstalador) throw erro;
    throw erroExecutor(
      "Não foi possível publicar o par versionado do executor.",
      "Confira o espaço em disco, a permissão dos diretórios e o estado do host.",
    );
  } finally {
    if (estagio) {
      try {
        fs.rmSync(estagio, { recursive: true, force: true });
      } catch {}
    }
    if (versoesCriada) {
      try {
        if (fs.readdirSync(caminhos.versoes).length === 0) fs.rmdirSync(caminhos.versoes);
      } catch {}
    }
    if (baseCriada) {
      try {
        if (fs.readdirSync(caminhos.base).length === 0) fs.rmdirSync(caminhos.base);
      } catch {}
    }
    if (trava) {
      try {
        trava.liberar();
      } catch {}
    }
  }
}
