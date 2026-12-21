// CLI do instalador: analisa flags, resolve configuração, despacha comandos e emite o contrato JSON.
import fs from "node:fs";
import path from "node:path";
import { isatty } from "node:tty";
import { fileURLToPath } from "node:url";
import { lerDescritorAdocao } from "./adocao-manutencao.mjs";
import { comandoExistePadrao, detectar, detectarBasico, executarPadrao } from "./detectar.mjs";
import { auditarPacotes } from "./pacotes.mjs";
import {
  ErroInstalador,
  SCHEMA_ESTADO,
  SCHEMA_SAIDA,
  aviso,
  codigoSaida,
  construirEsquema,
  erroObjeto,
  erroUso,
  erroValidacao,
} from "./json.mjs";
import {
  adquirirTravaInstalador,
  caminhoEstado,
  caminhoTrava,
  gravarArquivoAtomico,
  gravarEstado,
  lerEstado,
} from "./estado.mjs";
import { executarAplicacao, ORDEM_ETAPAS } from "./executor.mjs";
import { caminhosOperacao, lerEnv, sobRaiz } from "./passos/contexto.mjs";
import { rotinasPrevistas } from "./passos/ambiente.mjs";
import { portaProxyValida } from "../servidor/proxy-compose.mjs";
import { executarCanal } from "./canal.mjs";
import { COMANDOS_OPERACAO, executarOperacao } from "./operacao.mjs";
import { caminhosExecutor, lerParAtivo } from "./manutencao-executor.mjs";
import {
  DOCUMENTACAO,
  VERSAO_INSTALADOR,
  agoraPadrao,
  deduplicarAvisos,
  lerDisco,
  montarDiagnostico,
  montarDocumento,
  montarPlano,
  montarSituacao,
} from "./plano.mjs";
import { contemSegredo, redigir, redigirObjeto } from "./redigir.mjs";

export { SCHEMA_ESTADO, SCHEMA_SAIDA, VERSAO_INSTALADOR };

const CAMINHO_CONFIG_PADRAO = "/etc/frequenciapp/instalador.json";
const LIMITE_CONFIG = 1024 * 1024;

const ALIASES = new Map([
  ["-h", "--ajuda"],
  ["--help", "--ajuda"],
  ["--version", "--versao"],
  ["--dry-run", "--simular"],
  ["--yes", "--sim"],
  ["--profile", "--perfil"],
  ["--channel", "--canal"],
  ["--report", "--relatorio"],
  ["--non-interactive", "--nao-interativo"],
  ["--image", "--imagem"],
  ["--image-digest", "--imagem-digest"],
]);

const FLAGS_BOOLEANAS = new Set([
  "--ajuda",
  "--versao",
  "--json",
  "--nao-interativo",
  "--sim",
  "--forcar",
  "--retomar",
  "--sem-cor",
  "--silencioso",
  "--verboso",
  "--autoteste",
  "--nao-iniciar",
  "--pular-saude",
  "--modo-teste",
  "--planejar",
  "--aplicar",
  "--simular",
  "--sem-firewall",
  "--permitir-instavel",
  "--permitir-downgrade",
  "--permitir-migracoes",
  "--forcar-pacotes",
  "--do-remoto",
  "--remover-dados",
  "--pular-contas",
  "--seed",
  "--acme-staging",
  "--habilitar-atualizacoes",
  "--somente-config",
  "--migrar-configuracao",
]);

const FLAGS_NEGATIVAS = new Map([
  ["--desabilitar-atualizacoes", "--habilitar-atualizacoes"],
  ["--nao-permitir-migracoes", "--permitir-migracoes"],
]);

const FLAGS_VALOR = new Map([
  ["--config", "config"],
  ["--relatorio", "relatorio"],
  ["--arquivo-log", "arquivoLog"],
  ["--perfil", "perfil"],
  ["--canal", "canal"],
  ["--tag", "tag"],
  ["--ref", "ref"],
  ["--diretorio-fonte", "diretorioFonte"],
  ["--imagem", "imagem"],
  ["--imagem-digest", "imagemDigest"],
  ["--proxy", "proxy"],
  ["--proxy-modo", "proxyModo"],
  ["--proxy-host-porta", "proxyHostPorta"],
  ["--tls", "tls"],
  ["--dominio", "dominio"],
  ["--email-acme", "emailAcme"],
  ["--email-admin", "emailAdmin"],
  ["--arquivo-senha-admin", "arquivoSenhaAdmin"],
  ["--email-coordenacao", "emailCoordenacao"],
  ["--arquivo-senha-coordenacao", "arquivoSenhaCoordenacao"],
  ["--arquivo-google", "arquivoGoogle"],
  ["--modo-backup", "modoBackup"],
  ["--criptografia", "criptografia"],
  ["--destinatario-gpg", "destinatarioGpg"],
  ["--destinatarios-age", "destinatariosAge"],
  ["--config-rclone", "configRclone"],
  ["--destino", "destino"],
  ["--retencao-dias", "retencaoDias"],
  ["--retencao-minimo", "retencaoMinimo"],
  ["--config-dropbox", "configDropbox"],
  ["--arquivo-token-dropbox", "arquivoTokenDropbox"],
  ["--operador-controlador", "operadorControlador"],
  ["--adotar-cron-sha256", "adotarCronSha256"],
  ["--agenda-habilitada", "agendaHabilitada"],
  ["--agenda-notificacoes", "agendaNotificacoes"],
  ["--agenda-planilhas", "agendaPlanilhas"],
  ["--agenda-indicadores", "agendaIndicadores"],
  ["--backup-planilhas-habilitado", "backupPlanilhasHabilitado"],
  ["--fuso", "fuso"],
  ["--canal-atualizacao", "canalAtualizacao"],
  ["--ref-atualizacao", "refAtualizacao"],
  ["--estagio-cron", "estagioCron"],
  ["--firewall", "firewall"],
  ["--porta-ssh", "portaSsh"],
  ["--porta-http", "portaHttp"],
  ["--porta-https", "portaHttps"],
  ["--desde-etapa", "desdeEtapa"],
  ["--tempo-limite", "tempoLimite"],
  ["--arquivo", "arquivo"],
  ["--salvar-config", "salvarConfig"],
]);

const FLAGS_VALOR_OPCIONAL = new Set(["--salvar-config"]);

const CHAVES_CONFIG = new Map([
  ["perfil", "--perfil"],
  ["canal", "--canal"],
  ["tag", "--tag"],
  ["ref", "--ref"],
  ["diretorioFonte", "--diretorio-fonte"],
  ["imagem", "--imagem"],
  ["imagemDigest", "--imagem-digest"],
  ["proxy", "--proxy"],
  ["proxyModo", "--proxy-modo"],
  ["proxyHostPorta", "--proxy-host-porta"],
  ["tls", "--tls"],
  ["dominio", "--dominio"],
  ["emailAcme", "--email-acme"],
  ["emailAdmin", "--email-admin"],
  ["arquivoSenhaAdmin", "--arquivo-senha-admin"],
  ["emailCoordenacao", "--email-coordenacao"],
  ["arquivoSenhaCoordenacao", "--arquivo-senha-coordenacao"],
  ["arquivoGoogle", "--arquivo-google"],
  ["pularContas", "--pular-contas"],
  ["seed", "--seed"],
  ["modoBackup", "--modo-backup"],
  ["criptografia", "--criptografia"],
  ["destinatarioGpg", "--destinatario-gpg"],
  ["destinatariosAge", "--destinatarios-age"],
  ["configRclone", "--config-rclone"],
  ["destino", "--destino"],
  ["retencaoDias", "--retencao-dias"],
  ["retencaoMinimo", "--retencao-minimo"],
  ["configDropbox", "--config-dropbox"],
  ["arquivoTokenDropbox", "--arquivo-token-dropbox"],
  ["operadorControlador", "--operador-controlador"],
  ["adotarCronSha256", "--adotar-cron-sha256"],
  ["agendaHabilitada", "--agenda-habilitada"],
  ["agendaNotificacoes", "--agenda-notificacoes"],
  ["agendaPlanilhas", "--agenda-planilhas"],
  ["agendaIndicadores", "--agenda-indicadores"],
  ["backupPlanilhasHabilitado", "--backup-planilhas-habilitado"],
  ["fuso", "--fuso"],
  ["habilitarAtualizacoes", "--habilitar-atualizacoes"],
  ["canalAtualizacao", "--canal-atualizacao"],
  ["refAtualizacao", "--ref-atualizacao"],
  ["permitirMigracoes", "--permitir-migracoes"],
  ["estagioCron", "--estagio-cron"],
  ["firewall", "--firewall"],
  ["portaSsh", "--porta-ssh"],
  ["portaHttp", "--porta-http"],
  ["portaHttps", "--porta-https"],
  ["tempoLimite", "--tempo-limite"],
  ["acmeStaging", "--acme-staging"],
]);

const VALORES_ACEITOS = new Map([
  ["--perfil", ["simples", "controlador", "dropbox", "completo"]],
  ["--canal", ["release", "main"]],
  ["--proxy", ["caddy", "nginx"]],
  ["--proxy-modo", ["container", "sistema"]],
  ["--tls", ["acme", "interno"]],
  ["--agenda-habilitada", ["true", "false"]],
  ["--agenda-notificacoes", ["true", "false"]],
  ["--agenda-planilhas", ["true", "false"]],
  ["--agenda-indicadores", ["true", "false"]],
  ["--backup-planilhas-habilitado", ["true", "false"]],
  ["--modo-backup", ["compose", "url"]],
  ["--criptografia", ["gpg", "age"]],
  ["--firewall", ["auto", "sim", "nao"]],
  ["--canal-atualizacao", ["release", "main"]],
  ["--estagio-cron", ["transicao", "par-ativo", "final"]],
  ["--desde-etapa", ORDEM_ETAPAS],
]);

const PADROES = {
  perfil: "simples",
  canal: "release",
  tag: "",
  ref: "",
  diretorioFonte: "/opt/frequenciapp",
  imagem: "ghcr.io/eemtijca/frequenciapp",
  imagemDigest: "",
  proxy: "caddy",
  proxyModo: "container",
  tls: "acme",
  dominio: "",
  emailAcme: "",
  emailAdmin: "",
  arquivoSenhaAdmin: "",
  emailCoordenacao: "",
  arquivoSenhaCoordenacao: "",
  arquivoGoogle: "",
  pularContas: false,
  seed: false,
  modoBackup: "compose",
  criptografia: "gpg",
  destinatarioGpg: "",
  destinatariosAge: "",
  configRclone: "",
  destino: "",
  retencaoDias: 30,
  retencaoMinimo: 5,
  configDropbox: "",
  arquivoTokenDropbox: "",
  operadorControlador: "",
  fuso: "America/Fortaleza",
  habilitarAtualizacoes: false,
  canalAtualizacao: "release",
  refAtualizacao: "",
  estagioCron: "",
  firewall: "nao",
  portaSsh: 22,
  portaHttp: 80,
  portaHttps: 443,
  tempoLimite: "7200",
  acmeStaging: false,
};

const CAMPOS_CONFIG = [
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
  "destino",
  "retencaoDias",
  "retencaoMinimo",
  "configDropbox",
  "arquivoTokenDropbox",
  "operadorControlador",
  "agendaHabilitada",
  "agendaNotificacoes",
  "agendaPlanilhas",
  "agendaIndicadores",
  "backupPlanilhasHabilitado",
  "fuso",
  "habilitarAtualizacoes",
  "canalAtualizacao",
  "refAtualizacao",
  "estagioCron",
  "firewall",
  "portaSsh",
  "portaHttp",
  "portaHttps",
  "tempoLimite",
  "acmeStaging",
];

const COMANDOS_CONHECIDOS = new Set([
  "agendador",
  "planejar",
  "aplicar",
  "situacao",
  "diagnosticar",
  "atualizar",
  "backup",
  "restaurar",
  "desinstalar",
  "executor",
  "manutencao",
  "canal mostrar",
  "canal definir",
  "versao",
  "esquema",
]);

const COMANDOS_DISPONIVEIS = new Set([
  "agendador",
  "planejar",
  "aplicar",
  "versao",
  "esquema",
  "situacao",
  "diagnosticar",
  "atualizar",
  "backup",
  "restaurar",
  "desinstalar",
  "executor",
  "manutencao",
  "canal mostrar",
  "canal definir",
]);

function validarValor(flag, valor) {
  const texto = String(valor);
  if (!texto) {
    if (flag === "--tag") return "";
    throw erroUso(`A opção ${flag} exige um valor não vazio.`);
  }
  const aceitos = VALORES_ACEITOS.get(flag);
  if (aceitos && !aceitos.includes(texto)) {
    throw erroUso(`Valor inválido para ${flag}.`);
  }
  if (["--porta-ssh", "--porta-http", "--porta-https"].includes(flag)) {
    if (!/^\d+$/.test(texto)) throw erroUso(`A opção ${flag} exige um número de porta.`);
    const porta = Number(texto);
    if (porta < 1 || porta > 65535) throw erroUso(`A porta de ${flag} está fora do intervalo.`);
  }
  if (flag === "--proxy-host-porta" && !portaProxyValida(texto)) {
    throw erroUso("A opção --proxy-host-porta exige uma porta decimal de 1 a 65535.");
  }
  if (["--retencao-dias", "--retencao-minimo"].includes(flag)) {
    if (!/^\d+$/.test(texto)) throw erroUso(`A opção ${flag} exige um inteiro não negativo.`);
  }
  if (flag === "--tempo-limite" && !/^\d+[smh]?$/.test(texto)) {
    throw erroUso("A opção --tempo-limite aceita segundos ou os sufixos s, m e h.");
  }
  if (flag === "--tag" && !/^v\d+\.\d+\.\d+$/.test(texto)) {
    throw erroUso("A opção --tag exige o formato vX.Y.Z.");
  }
  if (flag === "--imagem-digest" && !/^sha256:[a-f0-9]{64}$/.test(texto)) {
    throw erroUso("A opção --imagem-digest exige sha256: seguido de 64 hexadecimais.");
  }
  if (flag === "--adotar-cron-sha256" && !/^[a-f0-9]{64}$/.test(texto)) {
    throw erroUso("A opção --adotar-cron-sha256 exige 64 hexadecimais minúsculos.");
  }
  if (contemSegredo(texto)) {
    throw erroUso("A opção recebeu um valor que parece segredo. Use um arquivo com modo 600.");
  }
  return texto;
}

function definirValor(opcoes, flag, valor) {
  if (valor === null) {
    if (opcoes.valores.has(flag) && opcoes.valores.get(flag) !== null) {
      throw erroUso(`A opção ${flag} foi repetida com valores diferentes.`);
    }
    opcoes.valores.set(flag, null);
    opcoes.origem.set(flag, "flag");
    return;
  }
  const texto = validarValor(flag, valor);
  if (opcoes.origem.get(flag) === "flag") {
    if (opcoes.valores.get(flag) !== texto) {
      throw erroUso(`A opção ${flag} foi repetida com valores diferentes.`);
    }
    return;
  }
  opcoes.valores.set(flag, texto);
  opcoes.origem.set(flag, "flag");
}

function definirBooleana(opcoes, flag, valor = true) {
  if (opcoes.origem.get(flag) === "flag" && opcoes.booleanos.get(flag) !== valor) {
    throw erroUso(`A opção ${flag} foi repetida com valores diferentes.`);
  }
  if (valor) opcoes.booleanas.add(flag);
  opcoes.booleanos.set(flag, valor);
  opcoes.origem.set(flag, "flag");
}

function analisarArgumentos(argv) {
  const opcoes = {
    operandos: [],
    valores: new Map(),
    booleanas: new Set(),
    booleanos: new Map(),
    origem: new Map(),
  };
  let indice = 0;
  while (indice < argv.length) {
    const bruto = argv[indice];
    if (bruto === "--") {
      opcoes.operandos.push(...argv.slice(indice + 1));
      break;
    }
    if (!bruto.startsWith("-") || bruto === "-") {
      opcoes.operandos.push(bruto);
      indice += 1;
      continue;
    }
    let nome = bruto;
    let valorInline = null;
    const igual = bruto.indexOf("=");
    if (igual > 0) {
      nome = bruto.slice(0, igual);
      valorInline = bruto.slice(igual + 1);
    }
    nome = ALIASES.get(nome) ?? nome;
    const positiva = FLAGS_NEGATIVAS.get(nome);
    if (positiva || FLAGS_BOOLEANAS.has(nome)) {
      if (valorInline !== null) throw erroUso(`A opção ${nome} não aceita valor.`);
      definirBooleana(opcoes, positiva ?? nome, !positiva);
      indice += 1;
      continue;
    }
    if (!FLAGS_VALOR.has(nome)) {
      if (nome === "--agendador") {
        throw erroUso(
          "A opção --agendador foi removida; o instalador agenda somente em cron. Remova a opção e repita o comando.",
        );
      }
      throw erroUso(`Opção desconhecida: ${nome}.`);
    }
    if (FLAGS_VALOR_OPCIONAL.has(nome)) {
      if (valorInline !== null) {
        definirValor(opcoes, nome, valorInline || null);
        indice += 1;
        continue;
      }
      const proximo = argv[indice + 1];
      if (proximo !== undefined && !proximo.startsWith("-")) {
        definirValor(opcoes, nome, proximo);
        indice += 2;
      } else {
        definirValor(opcoes, nome, null);
        indice += 1;
      }
      continue;
    }
    let valor = valorInline;
    if (valor === null) {
      if (indice + 1 >= argv.length) throw erroUso(`A opção ${nome} exige um valor.`);
      valor = argv[indice + 1];
      if (valor.startsWith("--")) throw erroUso(`A opção ${nome} exige um valor.`);
      indice += 2;
    } else {
      indice += 1;
    }
    definirValor(opcoes, nome, valor);
  }
  if (opcoes.booleanos.has("--sem-firewall")) {
    const firewallAtual = opcoes.valores.get("--firewall");
    if (firewallAtual && firewallAtual !== "nao" && opcoes.origem.get("--firewall") === "flag") {
      throw erroUso("As opções --firewall e --sem-firewall entram em conflito.");
    }
    opcoes.valores.set("--firewall", "nao");
    opcoes.origem.set("--firewall", "flag");
  }
  return opcoes;
}

function carregarConfig(opcoes, { raiz = "/", executor = false, agendador = false } = {}) {
  const caminhoInformado = opcoes.valores.get("--config");
  const explicitado = Boolean(caminhoInformado);
  const caminho = caminhoInformado ?? sobRaiz(raiz, CAMINHO_CONFIG_PADRAO);
  const origem = explicitado ? "config" : "config-padrao";
  let informacao;
  try {
    informacao = fs.lstatSync(caminho);
  } catch (erro) {
    if (erro.code === "ENOENT" && !explicitado) return [];
    if (erro.code === "EACCES" && !explicitado) {
      return [
        aviso(
          "A_CONFIG_ILEGIVEL",
          "A configuração padrão existe, mas não pode ser lida.",
          `${DOCUMENTACAO}#arquivo-de-configuração`,
        ),
      ];
    }
    throw erroValidacao("Não foi possível ler o arquivo de configuração.", {
      dica: "Confira o caminho indicado em --config.",
      documentacao: `${DOCUMENTACAO}#arquivo-de-configuração`,
    });
  }
  if (informacao.isSymbolicLink() || !informacao.isFile()) {
    throw erroValidacao("O arquivo de configuração precisa ser um arquivo regular.", {
      dica: "Remova links simbólicos do caminho indicado em --config.",
      documentacao: `${DOCUMENTACAO}#arquivo-de-configuração`,
    });
  }
  if (informacao.size > LIMITE_CONFIG) {
    throw erroValidacao("O arquivo de configuração excede o limite de 1 MiB.", {
      documentacao: `${DOCUMENTACAO}#arquivo-de-configuração`,
    });
  }
  let texto;
  try {
    texto = fs.readFileSync(caminho, "utf8");
  } catch (erro) {
    if (erro.code === "EACCES" && !explicitado) {
      return [
        aviso(
          "A_CONFIG_ILEGIVEL",
          "A configuração padrão existe, mas não pode ser lida.",
          `${DOCUMENTACAO}#arquivo-de-configuração`,
        ),
      ];
    }
    if (erro.code === "EACCES") {
      throw erroValidacao("Sem permissão para ler o arquivo de configuração.", {
        dica: "Confira a permissão do caminho indicado em --config.",
        documentacao: `${DOCUMENTACAO}#arquivo-de-configuração`,
        saida: 5,
      });
    }
    throw erroValidacao("Não foi possível ler o arquivo de configuração.", {
      dica: "Confira o caminho indicado em --config.",
      documentacao: `${DOCUMENTACAO}#arquivo-de-configuração`,
    });
  }
  let dados;
  try {
    dados = JSON.parse(texto);
  } catch {
    throw erroValidacao("O arquivo de configuração não contém JSON válido.", {
      dica: "Corrija o JSON e repita o comando.",
      documentacao: `${DOCUMENTACAO}#arquivo-de-configuração`,
    });
  }
  if (!dados || typeof dados !== "object" || Array.isArray(dados)) {
    throw erroValidacao("O arquivo de configuração precisa conter um objeto JSON.", {
      documentacao: `${DOCUMENTACAO}#arquivo-de-configuração`,
    });
  }
  if (Object.hasOwn(dados, "adocaoManutencao")) {
    if (!explicitado || (!executor && !agendador)) {
      throw erroUso("adocaoManutencao exige --config explícito no executor ou no agendador.");
    }
    if (opcoes.valores.has("--relatorio") || opcoes.valores.has("--arquivo-log")) {
      throw erroUso(
        "Na adoção, leia o resultado pela saída padrão; não informe arquivos de saída.",
      );
    }
    opcoes.adocaoManutencao = lerDescritorAdocao(dados.adocaoManutencao, caminho, raiz);
  }
  for (const [chave, valor] of Object.entries(dados)) {
    if (chave === "adocaoManutencao") continue;
    const flag = CHAVES_CONFIG.get(chave);
    if (!flag) {
      if (chave === "agendador") {
        // A versão anterior gravava agendador: "auto" por padrão no JSON
        // gerado; esse valor migra silenciosamente para o cron único.
        if (valor === "auto") continue;
        throw erroUso(
          "A chave agendador foi removida da configuração; o instalador agenda somente em cron. Remova a chave e repita o comando.",
        );
      }
      throw erroUso(`Chave de configuração desconhecida: ${chave}.`);
    }
    if (FLAGS_BOOLEANAS.has(flag)) {
      if (typeof valor !== "boolean") {
        throw erroUso(`A chave ${chave} exige um valor booleano.`);
      }
      // Uma autorização de migrações no JSON só vale se ele foi indicado para o executor.
      if (chave === "permitirMigracoes" && (!executor || !explicitado)) continue;
      if (!opcoes.booleanos.has(flag)) {
        opcoes.booleanos.set(flag, valor);
        opcoes.origem.set(flag, origem);
      }
      continue;
    }
    if (
      [
        "--agenda-habilitada",
        "--agenda-notificacoes",
        "--agenda-planilhas",
        "--agenda-indicadores",
        "--backup-planilhas-habilitado",
      ].includes(flag)
    ) {
      if (typeof valor !== "boolean" && typeof valor !== "string") {
        throw erroUso(`A chave ${chave} exige true ou false.`);
      }
      const texto = validarValor(flag, valor);
      if (!opcoes.valores.has(flag)) {
        opcoes.valores.set(flag, texto);
        opcoes.origem.set(flag, origem);
      }
      continue;
    }
    if (!["string", "number"].includes(typeof valor)) {
      throw erroUso(`A chave ${chave} exige texto ou número.`);
    }
    if (typeof valor === "string" && contemSegredo(valor)) {
      throw erroUso("A configuração contém um valor que parece segredo.", {
        dica: "Use os arquivos indicados pelas flags de senha, token e chave.",
        documentacao: `${DOCUMENTACAO}#arquivo-de-configuração`,
      });
    }
    if (!opcoes.valores.has(flag)) {
      const texto = validarValor(flag, valor);
      opcoes.valores.set(flag, texto);
      opcoes.origem.set(flag, origem);
    }
  }
  return [];
}

function raizDaConfig(opcoes, raiz) {
  return opcoes.booleanas.has("--modo-teste") ? raiz : "/";
}

function converterValor(chave, valor) {
  if (chave === "proxyHostPorta") return Number(valor);
  if (["retencaoDias", "retencaoMinimo", "portaSsh", "portaHttp", "portaHttps"].includes(chave)) {
    return Number(valor);
  }
  return valor;
}

function resolverConfiguracao(opcoes, estadoResultado, { explicitarPadrao = true } = {}) {
  const valores = { ...PADROES };
  if (explicitarPadrao) {
    for (const [chave, env] of [
      ["proxy", "PROXY_TIPO"],
      ["proxyModo", "PROXY_MODO"],
      ["proxyHostPorta", "PROXY_HOST_PORTA"],
    ]) {
      const flag = CHAVES_CONFIG.get(chave);
      if (!opcoes.valores.has(flag) && process.env[env]) {
        valores[chave] = converterValor(chave, validarValor(flag, process.env[env]));
      }
    }
  }
  const definidos = new Set();
  const definir = (chave, flag) => {
    if (explicitarPadrao || opcoes.origem.get(flag) !== "config-padrao") definidos.add(chave);
  };
  for (const [chave, flag] of CHAVES_CONFIG) {
    if (opcoes.booleanos.has(flag)) {
      valores[chave] = Boolean(opcoes.booleanos.get(flag));
      definir(chave, flag);
      continue;
    }
    if (opcoes.valores.has(flag)) {
      const bruto = opcoes.valores.get(flag);
      valores[chave] = converterValor(chave, bruto);
      definir(chave, flag);
    }
  }
  if (valores.canal === "main" && !valores.ref) valores.ref = "main";
  if (valores.imagemDigest) {
    valores.digest = valores.imagemDigest;
    definir("digest", "--imagem-digest");
  }
  if (/^[a-f0-9]{7,64}$/.test(String(valores.ref ?? ""))) {
    valores.commit = valores.ref;
    definir("commit", "--ref");
  }
  if (estadoResultado?.presente && estadoResultado.estado) {
    for (const campo of ["perfil", "canal", "tag", "commit", "imagem", "digest"]) {
      if (!definidos.has(campo) && estadoResultado.estado[campo]) {
        valores[campo] = estadoResultado.estado[campo];
      }
    }
  }
  return { valores, definidos };
}

function configuracaoParaArquivo(configuracao) {
  const saida = {};
  for (const chave of CAMPOS_CONFIG) {
    const valor = configuracao[chave];
    if (valor === undefined || valor === null || valor === "") continue;
    if (chave === "estagioCron" && (valor === "par-ativo" || valor === "final")) continue;
    if (typeof valor === "string" && contemSegredo(valor)) {
      throw erroUso("A configuração efetiva contém um valor que parece segredo.");
    }
    saida[chave] = valor;
  }
  return saida;
}

function lerEstadoSeguro(deps) {
  try {
    return deps.lerEstado({ raiz: deps.raiz });
  } catch (erro) {
    if (erro instanceof ErroInstalador) {
      return { presente: false, estado: null, avisos: [], erro };
    }
    throw erro;
  }
}

function auditarSeguro(deps, deteccao) {
  if (deteccao.tier === 3 || deteccao.gerenciador === "desconhecido") {
    return { auditoria: null, avisos: [] };
  }
  try {
    return {
      auditoria: deps.auditarPacotes({
        familia: deteccao.familia,
        gerenciador: deteccao.gerenciador,
        executar: deps.executar,
        comandoExiste: deps.comandoExiste,
      }),
      avisos: [],
    };
  } catch {
    return { auditoria: null, avisos: [] };
  }
}

function salvarConfig(opcoes, configuracao, deps, ctx) {
  const destino = opcoes.saidas.get("--salvar-config");
  const sobrescrever = Boolean(opcoes.booleanos.get("--forcar"));
  if (destino.info && !sobrescrever) {
    throw erroUso("O arquivo de configuração já existe. Use --forcar para sobrescrever.", {
      dica: "Escolha outro caminho ou confirme a sobrescrita com --forcar.",
      documentacao: `${DOCUMENTACAO}#arquivo-de-configuração`,
    });
  }
  const conteudo = `${JSON.stringify(configuracaoParaArquivo(configuracao), null, 2)}\n`;
  const trava = adquirirTravaInstalador({ ...ctx, opcoes }, deps);
  const gravarAtomico = deps.gravarArquivoAtomico ?? gravarArquivoAtomico;
  let fdPai;
  try {
    destino.revalidar();
    fdPai = abrirPaiValidado(destino);
    const arquivo = `/proc/self/fd/${fdPai}/${path.basename(destino.canonico)}`;
    gravarAtomico(arquivo, conteudo, {
      sobrescrever,
      sincronizacaoEstrita: true,
      antesDePublicar: () => destino.revalidar(),
    });
  } catch (erro) {
    try {
      trava?.liberar();
    } catch {}
    if (erro instanceof ErroInstalador) throw erro;
    throw erroDestino(destino.flag, "não pôde ser gravado com segurança", erro);
  } finally {
    if (fdPai !== undefined) fs.closeSync(fdPai);
  }
  return {
    caminho: destino.absoluto,
    liberar: () => {
      try {
        trava?.liberar();
      } catch {}
    },
  };
}

function etapaVersao(deteccao, avisos, agora) {
  return {
    id: "versao",
    estado: "concluida",
    inicio: agora,
    fim: agora,
    codigo: null,
    acoes: [
      {
        descricao: "Lê a versão do instalador, do projeto e a detecção básica",
        comando: null,
        altera: false,
      },
    ],
    avisos,
    detalhes: {
      schemaEstado: SCHEMA_ESTADO,
      schemaSaida: SCHEMA_SAIDA,
      versaoDistro: deteccao.versaoDistro,
    },
  };
}

function processarPlanejar(opcoes, io, deps) {
  const modoTeste = opcoes.booleanas.has("--modo-teste");
  const raiz = deps.raiz;
  const avisosConfig = carregarConfig(opcoes, { raiz: raizDaConfig(opcoes, raiz) });
  const estadoResultado = lerEstadoSeguro(deps);
  const { valores } = resolverConfiguracao(opcoes, estadoResultado);
  prepararSaidas(opcoes, raiz, valores, estadoResultado);
  const deteccao = deps.detectar({
    raiz: deps.raiz,
    executar: deps.executar,
    comandoExiste: deps.comandoExiste,
  });
  const { auditoria } = auditarSeguro(deps, deteccao);
  const caminhos = caminhosOperacao(raiz, valores, modoTeste);
  const rotinas = rotinasPrevistas({ caminhos, configuracao: valores });
  const documento = montarPlano({
    configuracao: valores,
    deteccao,
    auditoria,
    estadoResultado,
    avisosConfig,
    agora: deps.agora(),
    permitirInstavel: Boolean(opcoes.booleanos.get("--permitir-instavel")),
    modoTeste: Boolean(opcoes.booleanas.has("--modo-teste")),
    exigirConfiguracao: opcoes.valores.has("--salvar-config"),
    sondagemProxy:
      raiz === "/" || deps.executar !== executarPadrao
        ? { caminhos, executar: deps.executar, comandoExiste: deps.comandoExiste }
        : null,
  });
  documento.etapas[0].detalhes.rotinas = rotinas;
  let liberarTravaSaida = null;
  try {
    if (opcoes.valores.has("--salvar-config")) {
      if (!documento.ok) {
        documento.avisos = deduplicarAvisos([
          ...documento.avisos,
          aviso(
            "A_CONFIG_NAO_SALVA",
            "A configuração não foi gravada porque o plano tem erros bloqueantes.",
            `${DOCUMENTACAO}#arquivo-de-configuração`,
          ),
        ]);
      } else {
        const salvo = salvarConfig(opcoes, valores, deps, { raiz, caminhos, estadoResultado });
        liberarTravaSaida = salvo.liberar;
        const caminho = salvo.caminho;
        documento.avisos = deduplicarAvisos([
          ...documento.avisos,
          aviso(
            "A_CONFIG_SALVA",
            `A configuração efetiva foi gravada em ${caminho}.`,
            `${DOCUMENTACAO}#arquivo-de-configuração`,
          ),
        ]);
        documento.proximos = [
          `sudo ./instalar.sh aplicar --config ${caminho} --sim`,
          ...documento.proximos.slice(1),
        ];
      }
    }
    return emitir(documento, opcoes, io);
  } finally {
    liberarTravaSaida?.();
  }
}

function processarAplicar(opcoes, io, deps) {
  if (opcoes.operandos.length > 1) {
    throw erroUso("O comando aplicar não aceita argumentos posicionais.", {
      dica: "Use apenas as opções documentadas.",
      documentacao: `${DOCUMENTACAO}#aplicar`,
    });
  }
  recusarSalvarConfig(opcoes);
  const raiz =
    deps.raiz && deps.raiz !== "/"
      ? deps.raiz
      : opcoes.booleanas.has("--modo-teste") && process.env.INSTALADOR_RAIZ
        ? path.resolve(process.env.INSTALADOR_RAIZ)
        : (deps.raiz ?? "/");
  if (
    opcoes.booleanas.has("--modo-teste") &&
    !opcoes.booleanas.has("--autoteste") &&
    !opcoes.booleanas.has("--simular")
  ) {
    exigirRaizDeTeste(raiz);
  }
  const avisosConfig = carregarConfig(opcoes, { raiz: raizDaConfig(opcoes, raiz) });
  const estadoResultado = lerEstadoSeguro({ ...deps, raiz });
  const { valores } = resolverConfiguracao(opcoes, estadoResultado);
  prepararSaidas(opcoes, raiz, valores, estadoResultado);
  const deteccao = deps.detectar({
    raiz,
    executar: deps.executar,
    comandoExiste: deps.comandoExiste,
  });
  const { auditoria } = auditarSeguro(deps, deteccao);
  const emitirDocumento = (documento) => {
    documento.avisos = deduplicarAvisos([...avisosConfig, ...documento.avisos]);
    return emitir(documento, opcoes, io);
  };
  const resultado = executarAplicacao(
    opcoes,
    { ...deps, raiz },
    { raiz, configuracao: valores, deteccao, auditoria, estadoResultado, emitir: emitirDocumento },
  );
  if (typeof resultado === "number") return resultado;
  return emitirDocumento(resultado);
}

function recusarSalvarConfig(opcoes) {
  if (opcoes.valores.has("--salvar-config")) {
    throw erroUso("A opção --salvar-config só se aplica ao comando planejar.", {
      dica: "Use --salvar-config junto de planejar.",
      documentacao: `${DOCUMENTACAO}#arquivo-de-configuração`,
    });
  }
}

function processarVersao(opcoes, io, deps) {
  recusarSalvarConfig(opcoes);
  const avisosConfig = carregarConfig(opcoes, { raiz: raizDaConfig(opcoes, deps.raiz) });
  const deteccao = deps.detectarBasico(deps.raiz);
  const estadoResultado = lerEstadoSeguro(deps);
  const { valores } = resolverConfiguracao(opcoes, estadoResultado);
  prepararSaidas(opcoes, deps.raiz, valores, estadoResultado);
  const avisos = [...avisosConfig, ...(estadoResultado.avisos ?? [])];
  if (estadoResultado.erro) {
    avisos.push(
      aviso("A_ESTADO_INVALIDO", estadoResultado.erro.message, `${DOCUMENTACAO}#estado-durável`),
    );
  }
  const documento = montarDocumento({
    comando: "versao",
    configuracao: valores,
    estado: estadoResultado.estado,
    deteccao,
    dryRun: Boolean(opcoes.booleanos.get("--simular")),
    etapas: [etapaVersao(deteccao, [], deps.agora())],
    avisos,
    erros: [],
    proximos: ["sudo ./instalar.sh planejar --json --nao-interativo"],
  });
  return emitir(documento, opcoes, io);
}

function processarSituacao(opcoes, io, deps) {
  if (opcoes.operandos.length > 1) {
    throw erroUso("O comando situacao não aceita argumentos posicionais.");
  }
  recusarSalvarConfig(opcoes);
  const avisosConfig = carregarConfig(opcoes, { raiz: raizDaConfig(opcoes, deps.raiz) });
  const deteccao = deps.detectar({
    raiz: deps.raiz,
    executar: deps.executar,
    comandoExiste: deps.comandoExiste,
  });
  const estadoResultado = lerEstadoSeguro(deps);
  const { valores } = resolverConfiguracao(opcoes, estadoResultado);
  prepararSaidas(opcoes, deps.raiz, valores, estadoResultado);
  const documento = montarSituacao({
    configuracao: valores,
    deteccao,
    estadoResultado,
    executar: deps.executar,
    comandoExiste: deps.comandoExiste,
    raiz: deps.raiz,
    agora: deps.agora(),
    dryRun: Boolean(opcoes.booleanos.get("--simular")),
  });
  documento.avisos = deduplicarAvisos([...avisosConfig, ...documento.avisos]);
  return emitir(documento, opcoes, io);
}

function processarDiagnosticar(opcoes, io, deps) {
  if (opcoes.operandos.length > 1) {
    throw erroUso("O comando diagnosticar não aceita argumentos posicionais.");
  }
  recusarSalvarConfig(opcoes);
  const avisosConfig = carregarConfig(opcoes, { raiz: raizDaConfig(opcoes, deps.raiz) });
  const deteccao = deps.detectar({
    raiz: deps.raiz,
    executar: deps.executar,
    comandoExiste: deps.comandoExiste,
  });
  const estadoResultado = lerEstadoSeguro(deps);
  const { valores } = resolverConfiguracao(opcoes, estadoResultado);
  prepararSaidas(opcoes, deps.raiz, valores, estadoResultado);
  const { auditoria } = auditarSeguro(deps, deteccao);
  const documento = montarDiagnostico({
    configuracao: valores,
    deteccao,
    estadoResultado,
    auditoria,
    executar: deps.executar,
    comandoExiste: deps.comandoExiste,
    raiz: deps.raiz,
    agora: deps.agora(),
    dryRun: Boolean(opcoes.booleanos.get("--simular")),
  });
  documento.avisos = deduplicarAvisos([...avisosConfig, ...documento.avisos]);
  return emitir(documento, opcoes, io);
}

function processarCanal(opcoes, io, deps) {
  recusarSalvarConfig(opcoes);
  const avisosConfig = carregarConfig(opcoes, { raiz: raizDaConfig(opcoes, deps.raiz) });
  const deteccao = deps.detectarBasico(deps.raiz);
  const estadoResultado = lerEstadoSeguro(deps);
  const { valores } = resolverConfiguracao(opcoes, estadoResultado);
  prepararSaidas(opcoes, deps.raiz, valores, estadoResultado);
  const emitirDocumento = (documento) => {
    documento.avisos = deduplicarAvisos([...avisosConfig, ...documento.avisos]);
    return emitir(documento, opcoes, io);
  };
  const resultado = executarCanal(
    opcoes,
    { ...deps, detectarBasico: deps.detectarBasico },
    {
      raiz: deps.raiz,
      configuracao: valores,
      deteccao,
      estadoResultado,
      avisosConfig,
      emitir: emitirDocumento,
    },
  );
  if (typeof resultado === "number") return resultado;
  return emitirDocumento(resultado);
}

function lerLinhaTerminal(fd) {
  // A CLI é síncrona. O descritor original permanece bloqueante sem abrir process.stdin.
  const linha = Buffer.alloc(128);
  try {
    for (let i = 0; i < linha.length; i += 1) {
      if (!fs.readSync(fd, linha, i, 1, null)) return null;
      if (linha[i] === 10) return linha.toString("utf8", 0, i);
    }
  } catch {
    return null;
  }
  throw erroUso("A resposta no terminal é longa demais.");
}

function perguntarExecutor(io, mensagem, aceitas) {
  for (;;) {
    io.stdout.write(`${mensagem} `);
    const linha = io.stdin.lerLinha ? io.stdin.lerLinha() : lerLinhaTerminal(io.stdin.fd);
    if (linha == null) throw erroUso("A leitura das opções do executor foi interrompida.");
    const resposta = linha.trim().toLowerCase();
    if (!resposta || aceitas.includes(resposta)) return resposta;
    io.stdout.write("Resposta inválida. Escolha uma das opções indicadas.\n");
  }
}

function coletarOpcoesExecutor(opcoes, io) {
  const escolhas = [];
  const explicita = (flag) => ["flag", "config"].includes(opcoes.origem.get(flag));
  const booleana = (negativa, pergunta) => {
    const positiva = FLAGS_NEGATIVAS.get(negativa);
    if (explicita(positiva)) return;
    const resposta = perguntarExecutor(io, `${pergunta} [s/n, Enter mantém]`, [
      "s",
      "sim",
      "n",
      "nao",
      "não",
    ]);
    if (!resposta) return;
    const sim = resposta === "s" || resposta === "sim";
    definirBooleana(opcoes, positiva, sim);
    escolhas.push(sim ? positiva : negativa);
  };
  booleana("--desabilitar-atualizacoes", "Habilitar atualizações automáticas?");

  const canal = "--canal-atualizacao";
  if (!explicita(canal)) {
    const instavel = opcoes.booleanos.get("--permitir-instavel");
    const canais = instavel ? VALORES_ACEITOS.get(canal) : ["release"];
    const opcoesCanal = instavel ? "release/main" : "release; main requer --permitir-instavel";
    const resposta = perguntarExecutor(
      io,
      `Canal de atualização? [${opcoesCanal}, Enter mantém]`,
      canais,
    );
    if (resposta) {
      definirValor(opcoes, canal, resposta);
      escolhas.push(canal, resposta);
    }
  }
  booleana("--nao-permitir-migracoes", "Permitir migrações em atualizações automáticas?");
  return escolhas;
}

function citarArgumentoShell(valor) {
  return /^[a-z0-9_./:=@+,%-]+$/i.test(valor) ? valor : `'${valor.replaceAll("'", "'\\''")}'`;
}

function proximoComandoExecutor(argv, opcoes, raiz, escolhas) {
  const simulando = opcoes.booleanos.get("--simular");
  const separador = argv.indexOf("--");
  const fim = separador === -1 ? argv.length : separador;
  const argumentos = [
    ...argv
      .slice(0, fim)
      .filter((arg) => !["--simular", "--dry-run", "--sim", "--yes"].includes(arg)),
    ...escolhas,
    simulando ? "--sim" : "--simular",
    ...(!simulando && !opcoes.booleanos.get("--nao-interativo") ? ["--nao-interativo"] : []),
    ...argv.slice(fim),
  ];
  const modoTeste = opcoes.booleanos.get("--modo-teste");
  if (
    [...argumentos, ...(modoTeste ? [raiz] : [])].some(
      (arg) => /\p{C}/u.test(arg) || contemSegredo(arg),
    )
  ) {
    return null;
  }
  const prefixo = modoTeste ? `INSTALADOR_RAIZ=${citarArgumentoShell(path.resolve(raiz))}` : "sudo";
  const comando = `${prefixo} ./instalar.sh ${argumentos.map(citarArgumentoShell).join(" ")}`;
  return contemSegredo(comando) ? null : comando;
}

function exigirRaizDeTeste(raiz) {
  const absoluto = path.resolve(raiz);
  let canonico;
  try {
    canonico = fs.realpathSync(absoluto);
  } catch {}
  if (absoluto === "/" || absoluto !== canonico || !fs.lstatSync(absoluto).isDirectory()) {
    throw erroUso("O modo teste exige uma raiz descartável diferente de /.");
  }
}

function processarOperacao(comando, opcoes, io, deps, argv) {
  recusarSalvarConfig(opcoes);
  const modoTeste = opcoes.booleanas.has("--modo-teste");
  const raiz = modoTeste ? deps.raiz || process.env.INSTALADOR_RAIZ || "/" : "/";
  const executor = comando === "executor";
  const agendador = comando === "agendador";
  if (opcoes.booleanas.has("--migrar-configuracao") && !executor) {
    throw erroUso("A opção --migrar-configuracao só se aplica ao comando executor.", {
      dica: "Use --migrar-configuracao apenas com executor e --config de adoção.",
      documentacao: `${DOCUMENTACAO}#executor`,
    });
  }
  if (modoTeste) exigirRaizDeTeste(raiz);
  const avisosConfig = carregarConfig(opcoes, { raiz, executor, agendador });
  if (
    agendador &&
    (!opcoes.adocaoManutencao ||
      opcoes.valores.get("--estagio-cron") !== "final" ||
      opcoes.origem.get("--estagio-cron") !== "flag")
  ) {
    throw erroUso("O agendador exige --config de adoção e --estagio-cron final explícitos.");
  }
  let escolhas = [];
  if (
    executor &&
    opcoes.operandos.length === 1 &&
    !["--sim", "--json", "--nao-interativo"].some((flag) => opcoes.booleanos.get(flag)) &&
    io.stdin?.isTTY &&
    io.stdout.isTTY
  ) {
    // No terminal, a coleta prepara uma prévia; não substitui a autorização com --sim.
    definirBooleana(opcoes, "--simular");
    escolhas = coletarOpcoesExecutor(opcoes, io);
  }
  const deteccao = deps.detectarBasico(raiz);
  const estadoResultado = opcoes.adocaoManutencao
    ? { presente: false, estado: null, avisos: [], erro: null }
    : lerEstadoSeguro({ ...deps, raiz });
  const { valores, definidos } = resolverConfiguracao(opcoes, estadoResultado, {
    explicitarPadrao: !executor,
  });
  prepararSaidas(opcoes, raiz, valores, estadoResultado);
  const emitirDocumento = (documento) => {
    documento.avisos = deduplicarAvisos([...avisosConfig, ...documento.avisos]);
    return emitir(documento, opcoes, io);
  };
  const resultado = executarOperacao(opcoes, deps, {
    raiz,
    configuracao: valores,
    definidos,
    deteccao,
    estadoResultado,
    avisosConfig,
    proximoExecutor: executor ? proximoComandoExecutor(argv, opcoes, raiz, escolhas) : null,
    emitir: emitirDocumento,
  });
  if (typeof resultado === "number") return resultado;
  return emitirDocumento(resultado);
}

function processarEsquema(opcoes, io, deps) {
  if (opcoes.valores.has("--salvar-config")) {
    throw erroUso("A opção --salvar-config não se aplica ao comando esquema.", {
      dica: "Use --salvar-config apenas com planejar.",
    });
  }
  prepararSaidas(opcoes, deps.raiz);
  const esquema = construirEsquema();
  const conteudo = `${JSON.stringify(esquema, null, 2)}\n`;
  if (opcoes.saidas.has("--relatorio")) {
    escreverArquivo(opcoes.saidas.get("--relatorio"), conteudo);
  }
  if (opcoes.saidas.has("--arquivo-log")) {
    escreverArquivo(
      opcoes.saidas.get("--arquivo-log"),
      `${agoraPadrao()} comando=esquema ok=true\n`,
    );
  }
  io.stdout.write(conteudo);
  return 0;
}

function formatarTabelaPacotes(pacotes) {
  const largura = Math.max(6, ...pacotes.map((pacote) => pacote.pacote.length));
  const linhas = [
    `${"pacote".padEnd(largura)}  presente  versao    acao`,
    ...pacotes.map(
      (pacote) =>
        `${pacote.pacote.padEnd(largura)}  ${(pacote.presente ? "sim" : "nao").padEnd(
          8,
        )}  ${(pacote.versao || "-").padEnd(8)}  ${pacote.acao}`,
    ),
  ];
  return linhas.join("\n");
}

function formatarVersaoHumana(documentoFinal) {
  const etapa = documentoFinal.etapas.find((item) => item.id === "versao");
  const detalhes = etapa?.detalhes ?? {};
  return [
    `instalador: ${documentoFinal.versao.instalador}`,
    `projeto: ${documentoFinal.versao.projeto}`,
    `schema de saída: ${SCHEMA_SAIDA}`,
    `schema do estado: ${detalhes.schemaEstado ?? SCHEMA_ESTADO}`,
    `distribuição: ${documentoFinal.distro} ${detalhes.versaoDistro ?? ""}`.trim(),
    `codename: ${documentoFinal.codename}`,
    `família: ${documentoFinal.familia}`,
    `tier: ${documentoFinal.tier}`,
    `arquitetura: ${documentoFinal.arquitetura}`,
    `gerenciador: ${documentoFinal.gerenciador}`,
    `iniciador: ${documentoFinal.iniciador}`,
    `canal: ${documentoFinal.canal}`,
    `tag: ${documentoFinal.tag}`,
    `commit: ${documentoFinal.commit}`,
    `imagem: ${documentoFinal.imagem}`,
    `digest: ${documentoFinal.digest}`,
  ].join("\n");
}

function formatarRotinasHumanas(documentoFinal) {
  const etapa = documentoFinal.etapas.find(
    (item) => typeof item.detalhes?.rotinas === "object" || item.detalhes?.seletores,
  );
  if (!etapa) return [];
  const rotinas = etapa.detalhes.rotinas;
  const seletores = etapa.detalhes.seletores;
  const linhas = ["", "Rotinas:"];
  for (const [rotulo, campo, variavel] of [
    ["Agenda geral", "agenda", "AGENDA_HABILITADA"],
    ["Notificações", "notificacoes", "AGENDA_NOTIFICACOES"],
    ["Planilhas", "planilhas", "AGENDA_PLANILHAS"],
    ["Indicadores", "indicadores", "AGENDA_INDICADORES"],
    ["Backup de planilhas", "backupPlanilhas", "BACKUP_PLANILHAS_HABILITADO"],
  ]) {
    const ligado = seletores ? seletores[variavel] === "true" : rotinas[campo];
    linhas.push(`- ${rotulo}: ${ligado ? "habilitada" : "desabilitada"}`);
  }
  return linhas;
}

function formatarPlanoHumano(documentoFinal) {
  const linhas = [];
  const preflight = documentoFinal.etapas.find((etapa) => etapa.id === "preflight");
  const pacotes = documentoFinal.etapas.find((etapa) => etapa.id === "pacotes");
  const detalhes = preflight?.detalhes ?? {};
  const arquivosProxy = detalhes.proxy?.arquivos ?? [];
  linhas.push("FrequenciApp - instalador");
  linhas.push("");
  linhas.push(`Comando: ${documentoFinal.comando}`);
  linhas.push(
    `Distribuição: ${documentoFinal.distro} ${detalhes.versaoDistro ?? ""}${
      documentoFinal.codename ? ` (${documentoFinal.codename})` : ""
    }`.trim(),
  );
  linhas.push(`Família: ${documentoFinal.familia}  Tier: ${documentoFinal.tier}`);
  linhas.push(`Arquitetura: ${documentoFinal.arquitetura}`);
  linhas.push(`Gerenciador: ${documentoFinal.gerenciador}`);
  linhas.push(`Iniciador: ${documentoFinal.iniciador}`);
  linhas.push(`Firewall: ${documentoFinal.firewall}`);
  linhas.push(`SELinux: ${documentoFinal.selinux}  AppArmor: ${documentoFinal.apparmor}`);
  linhas.push(`Perfil: ${documentoFinal.perfil}  Canal: ${documentoFinal.canal}`);
  if (documentoFinal.tag) linhas.push(`Tag: ${documentoFinal.tag}`);
  linhas.push(...formatarRotinasHumanas(documentoFinal));
  if (detalhes.proxy) {
    const { tipo, modo, porta } = detalhes.proxy;
    linhas.push(`Proxy: ${tipo}, modo ${modo}${porta === null ? "" : ` em 127.0.0.1:${porta}`}`);
  }
  if (arquivosProxy.length) linhas.push(`Configuração do proxy: ${arquivosProxy.join(", ")}`);
  linhas.push("");
  linhas.push("Pacotes:");
  if (pacotes?.detalhes?.pacotes?.length) {
    linhas.push(formatarTabelaPacotes(pacotes.detalhes.pacotes));
  } else {
    linhas.push("nenhum pacote auditado");
  }
  if (documentoFinal.avisos.length) {
    linhas.push("");
    linhas.push("Avisos:");
    for (const item of documentoFinal.avisos) {
      linhas.push(`- ${item.codigo ? `${item.codigo}: ` : ""}${item.mensagem}`);
    }
  }
  if (documentoFinal.erros.length) {
    linhas.push("");
    linhas.push("Erros:");
    for (const item of documentoFinal.erros) {
      linhas.push(`- ${item.codigo}: ${item.mensagem}`);
      if (item.dica) linhas.push(`  Dica: ${item.dica}`);
    }
  }
  if (documentoFinal.proximos.length) {
    linhas.push("");
    linhas.push("Próximos passos:");
    for (const item of documentoFinal.proximos) linhas.push(`- ${item}`);
  }
  linhas.push("");
  linhas.push(`Resultado: ${documentoFinal.ok ? "ok" : documentoFinal.codigo}`);
  return `${linhas.join("\n")}\n`;
}

function formatarVerificacoes(documentoFinal) {
  const etapa = documentoFinal.etapas[0];
  const verificacoes = etapa?.detalhes?.verificacoes ?? [];
  const linhas = [];
  for (const item of verificacoes) {
    const rotulo =
      item.estado === "ok" ? "ok" : item.estado === "aviso" ? "aviso" : (item.codigo ?? "falha");
    linhas.push(`- [${rotulo}] ${item.titulo}: ${item.mensagem}`);
    if (item.estado !== "ok" && item.dica) linhas.push(`  Dica: ${item.dica}`);
    if (item.estado !== "ok" && item.comando) linhas.push(`  Comando: ${item.comando}`);
  }
  return linhas;
}

function formatarLeituraHumana(documentoFinal, titulo) {
  const linhas = [];
  const etapa = documentoFinal.etapas[0];
  const detalhes = etapa?.detalhes ?? {};
  linhas.push(`FrequenciApp - ${titulo}`);
  linhas.push("");
  linhas.push(`Comando: ${documentoFinal.comando}`);
  linhas.push(`Distribuição: ${documentoFinal.distro}  Tier: ${documentoFinal.tier}`);
  linhas.push(`Perfil: ${documentoFinal.perfil}  Canal: ${documentoFinal.canal}`);
  if (documentoFinal.tag) linhas.push(`Tag: ${documentoFinal.tag}`);
  if (documentoFinal.commit) linhas.push(`Commit: ${documentoFinal.commit}`);
  if (documentoFinal.imagem) linhas.push(`Imagem: ${documentoFinal.imagem}`);
  if (documentoFinal.digest) linhas.push(`Digest: ${documentoFinal.digest}`);
  const canalDetalhes = detalhes.canal;
  if (canalDetalhes?.preferido) {
    linhas.push(
      `Preferência: ${canalDetalhes.preferido.canal}${
        canalDetalhes.preferido.tag ? ` ${canalDetalhes.preferido.tag}` : ""
      }`,
    );
  }
  if (canalDetalhes?.instalado) {
    linhas.push(
      `Instalação: ${canalDetalhes.instalado.canal}${
        canalDetalhes.instalado.tag ? ` ${canalDetalhes.instalado.tag}` : ""
      }`,
    );
  }
  if (canalDetalhes) {
    linhas.push(`Divergência de canal: ${canalDetalhes.divergente ? "sim" : "não"}`);
  }
  if (documentoFinal.comando === "situacao") {
    const estado = detalhes.estado ?? {};
    linhas.push(`Instalação: ${estado.presente ? "presente" : "ausente"}`);
    const containers = detalhes.containers ?? [];
    linhas.push(`Containers: ${containers.length}`);
    for (const container of containers) {
      linhas.push(`- ${container.nome}: ${container.status}`);
    }
    const backup = detalhes.backup ?? {};
    if (backup.presente === null) {
      linhas.push(
        backup.formato === "go"
          ? "Backup: inventário Go não consultado"
          : "Backup: formato inconclusivo",
      );
    } else if (backup.presente) {
      linhas.push(
        `Backup: ${backup.valido ? "válido" : "inválido"}${
          backup.idadeDias !== null ? ` (${backup.idadeDias} dias)` : ""
        }`,
      );
    } else {
      linhas.push("Backup: ausente");
    }
    const disco = detalhes.disco;
    if (disco) linhas.push(`Disco: ${disco.livreGiB} GiB livres`);
    const timers = detalhes.timers ?? {};
    if (timers.disponivel) linhas.push(`Timers: ${timers.quantidade}`);
    const controlador = estado.controlador;
    if (controlador?.adotado) {
      linhas.push(
        `Controlador: adotado${controlador.readocaoPendente ? ", readoção pendente" : ""}`,
      );
    }
  }
  linhas.push("");
  linhas.push("Verificações:");
  linhas.push(...formatarVerificacoes(documentoFinal));
  if (documentoFinal.avisos.length) {
    linhas.push("");
    linhas.push("Avisos:");
    for (const item of documentoFinal.avisos) {
      linhas.push(`- ${item.codigo ? `${item.codigo}: ` : ""}${item.mensagem}`);
    }
  }
  if (documentoFinal.erros.length) {
    linhas.push("");
    linhas.push("Erros:");
    for (const item of documentoFinal.erros) {
      linhas.push(`- ${item.codigo}: ${item.mensagem}`);
      if (item.dica) linhas.push(`  Dica: ${item.dica}`);
      if (item.comando) linhas.push(`  Comando: ${item.comando}`);
    }
  }
  if (documentoFinal.proximos.length) {
    linhas.push("");
    linhas.push("Próximos passos:");
    for (const item of documentoFinal.proximos) linhas.push(`- ${item}`);
  }
  linhas.push("");
  linhas.push(`Resultado: ${documentoFinal.ok ? "ok" : documentoFinal.codigo}`);
  return `${linhas.join("\n")}\n`;
}

function formatarAplicacaoHumana(documentoFinal) {
  const linhas = [];
  linhas.push("FrequenciApp - aplicação");
  linhas.push("");
  linhas.push(`Comando: ${documentoFinal.comando}`);
  linhas.push(`Perfil: ${documentoFinal.perfil}  Canal: ${documentoFinal.canal}`);
  linhas.push(`Distribuição: ${documentoFinal.distro}  Tier: ${documentoFinal.tier}`);
  if (documentoFinal.tag) linhas.push(`Tag: ${documentoFinal.tag}`);
  if (documentoFinal.commit) linhas.push(`Commit: ${documentoFinal.commit}`);
  linhas.push(...formatarRotinasHumanas(documentoFinal));
  linhas.push("");
  linhas.push("Etapas:");
  for (const etapa of documentoFinal.etapas) {
    const rotulo = etapa.estado;
    linhas.push(`- ${etapa.id}: ${rotulo}${etapa.codigo ? ` (${etapa.codigo})` : ""}`);
    for (const item of etapa.acoes) {
      linhas.push(`  ${item.altera ? "altera" : "confere"}: ${item.descricao}`);
    }
    for (const aviso of etapa.avisos) {
      linhas.push(`  aviso: ${aviso.mensagem}`);
    }
  }
  if (documentoFinal.avisos.length) {
    linhas.push("");
    linhas.push("Avisos:");
    for (const item of documentoFinal.avisos) {
      linhas.push(`- ${item.codigo ? `${item.codigo}: ` : ""}${item.mensagem}`);
    }
  }
  if (documentoFinal.erros.length) {
    linhas.push("");
    linhas.push("Erros:");
    for (const item of documentoFinal.erros) {
      linhas.push(`- ${item.codigo}: ${item.mensagem}`);
      if (item.dica) linhas.push(`  Dica: ${item.dica}`);
      if (item.comando) linhas.push(`  Comando: ${item.comando}`);
    }
  }
  if (documentoFinal.proximos.length) {
    linhas.push("");
    linhas.push("Próximos passos:");
    for (const item of documentoFinal.proximos) linhas.push(`- ${item}`);
  }
  linhas.push("");
  linhas.push(`Resultado: ${documentoFinal.ok ? "ok" : documentoFinal.codigo}`);
  return `${linhas.join("\n")}\n`;
}

function formatarCanalHumano(documentoFinal) {
  const etapa = documentoFinal.etapas[0];
  const detalhes = etapa?.detalhes ?? {};
  const preferencia = detalhes.preferencia ?? {};
  const instalacao = detalhes.instalacao ?? {};
  const controlador = detalhes.controlador ?? {};
  const linhas = [];
  linhas.push("FrequenciApp - canal");
  linhas.push("");
  linhas.push(`Comando: ${documentoFinal.comando}`);
  linhas.push(
    `Preferência: ${preferencia.canal ?? documentoFinal.canal}${
      preferencia.tag ? ` ${preferencia.tag}` : ""
    }`,
  );
  linhas.push(
    `Instalação: ${instalacao.canal ?? documentoFinal.canal}${
      instalacao.tag ? ` ${instalacao.tag}` : ""
    }`,
  );
  if (documentoFinal.commit) linhas.push(`Commit instalado: ${documentoFinal.commit}`);
  if (documentoFinal.imagem) linhas.push(`Imagem: ${documentoFinal.imagem}`);
  if (documentoFinal.digest) linhas.push(`Digest: ${documentoFinal.digest}`);
  linhas.push(`Schema: ${detalhes.schema ?? SCHEMA_ESTADO}`);
  if (detalhes.migradorSha256) linhas.push(`Migrador: ${detalhes.migradorSha256}`);
  if (detalhes.instaladoEm) linhas.push(`Instalado em: ${detalhes.instaladoEm}`);
  if (detalhes.atualizadoEm) linhas.push(`Atualizado em: ${detalhes.atualizadoEm}`);
  linhas.push(
    `Divergência: ${detalhes.divergente ? "sim, a preferência ainda não foi aplicada" : "não"}`,
  );
  if (controlador?.adotado) {
    linhas.push(`Controlador: adotado${controlador.readocaoPendente ? ", readoção pendente" : ""}`);
  } else {
    linhas.push("Controlador: não adotado");
  }
  if (documentoFinal.etapas.length && documentoFinal.comando === "canal definir") {
    linhas.push("");
    linhas.push("Etapas:");
    for (const item of documentoFinal.etapas) {
      linhas.push(`- ${item.id}: ${item.estado}${item.codigo ? ` (${item.codigo})` : ""}`);
      for (const acao of item.acoes) {
        linhas.push(`  ${acao.altera ? "altera" : "confere"}: ${acao.descricao}`);
      }
    }
  }
  if (documentoFinal.avisos.length) {
    linhas.push("");
    linhas.push("Avisos:");
    for (const item of documentoFinal.avisos) {
      linhas.push(`- ${item.codigo ? `${item.codigo}: ` : ""}${item.mensagem}`);
    }
  }
  if (documentoFinal.erros.length) {
    linhas.push("");
    linhas.push("Erros:");
    for (const item of documentoFinal.erros) {
      linhas.push(`- ${item.codigo}: ${item.mensagem}`);
      if (item.dica) linhas.push(`  Dica: ${item.dica}`);
      if (item.comando) linhas.push(`  Comando: ${item.comando}`);
    }
  }
  if (documentoFinal.proximos.length) {
    linhas.push("");
    linhas.push("Próximos passos:");
    for (const item of documentoFinal.proximos) linhas.push(`- ${item}`);
  }
  linhas.push("");
  linhas.push(`Resultado: ${documentoFinal.ok ? "ok" : documentoFinal.codigo}`);
  return `${linhas.join("\n")}\n`;
}

function formatarOperacaoHumana(documentoFinal) {
  const linhas = [];
  linhas.push(`FrequenciApp - ${documentoFinal.comando}`);
  linhas.push("");
  linhas.push(`Comando: ${documentoFinal.comando}`);
  linhas.push(`Simulação: ${documentoFinal.dry_run ? "sim" : "não"}`);
  linhas.push(`Perfil: ${documentoFinal.perfil}  Canal: ${documentoFinal.canal}`);
  if (documentoFinal.tag) linhas.push(`Tag: ${documentoFinal.tag}`);
  if (documentoFinal.commit) linhas.push(`Commit: ${documentoFinal.commit}`);
  if (documentoFinal.comando === "executor") {
    const detalhes = documentoFinal.etapas[0]?.detalhes;
    const atualizacao = detalhes?.configuracao?.atualizacao;
    if (atualizacao) {
      linhas.push(
        "",
        "Configuração do executor:",
        `Modo: ${detalhes.somenteConfig ? "somente configuração" : "binário e configuração"}`,
        `Revisão do executor: ${detalhes.revisao}`,
        `Atualizações automáticas: ${atualizacao.habilitada ? "habilitadas" : "desabilitadas"}`,
        `Canal de atualização: ${atualizacao.canal}`,
        `Migrações automáticas permitidas: ${atualizacao.permitirMigracoes ? "sim" : "não"}`,
        `Release: ${atualizacao.release}`,
        `Referência main: ${atualizacao.referenciaMain}`,
        `Imagem de atualização: ${atualizacao.imagem}`,
      );
    }
  }
  linhas.push("");
  linhas.push("Etapas:");
  for (const etapa of documentoFinal.etapas) {
    linhas.push(`- ${etapa.id}: ${etapa.estado}${etapa.codigo ? ` (${etapa.codigo})` : ""}`);
    for (const acao of etapa.acoes) {
      linhas.push(`  ${acao.altera ? "altera" : "confere"}: ${acao.descricao}`);
    }
    for (const aviso of etapa.avisos) {
      linhas.push(`  aviso: ${aviso.mensagem}`);
    }
  }
  if (documentoFinal.avisos.length) {
    linhas.push("");
    linhas.push("Avisos:");
    for (const item of documentoFinal.avisos) {
      linhas.push(`- ${item.codigo ? `${item.codigo}: ` : ""}${item.mensagem}`);
    }
  }
  if (documentoFinal.erros.length) {
    linhas.push("");
    linhas.push("Erros:");
    for (const item of documentoFinal.erros) {
      linhas.push(`- ${item.codigo}: ${item.mensagem}`);
      if (item.dica) linhas.push(`  Dica: ${item.dica}`);
      if (item.comando) linhas.push(`  Comando: ${item.comando}`);
    }
  }
  if (documentoFinal.proximos.length) {
    linhas.push("");
    linhas.push("Próximos passos:");
    for (const item of documentoFinal.proximos) linhas.push(`- ${item}`);
  }
  linhas.push("");
  linhas.push(`Resultado: ${documentoFinal.ok ? "ok" : documentoFinal.codigo}`);
  return `${linhas.join("\n")}\n`;
}

function formatarHumano(documentoFinal) {
  if (documentoFinal.comando === "situacao") {
    return formatarLeituraHumana(documentoFinal, "situação");
  }
  if (documentoFinal.comando === "diagnosticar") {
    return formatarLeituraHumana(documentoFinal, "diagnóstico");
  }
  if (documentoFinal.comando === "aplicar") {
    return formatarAplicacaoHumana(documentoFinal);
  }
  if (documentoFinal.comando === "canal mostrar" || documentoFinal.comando === "canal definir") {
    return formatarCanalHumano(documentoFinal);
  }
  if (COMANDOS_OPERACAO.has(documentoFinal.comando)) {
    return formatarOperacaoHumana(documentoFinal);
  }
  return formatarPlanoHumano(documentoFinal);
}

const INFO_SAIDA = { bigint: true, throwIfNoEntry: false };
const mesmoInode = (a, b) => a && b && a.dev === b.dev && a.ino === b.ino;
const arquivoExclusivo = (info) => info?.isFile() && info.nlink === 1n;
const dentroDe = (alvo, dir) => alvo === dir || alvo.startsWith(dir === "/" ? dir : `${dir}/`);

function erroDestino(flag, motivo, causa) {
  return erroValidacao(`O destino de ${flag} ${motivo}.`, {
    documentacao: `${DOCUMENTACAO}#flags`,
    ...(flag === "--salvar-config" && ["EACCES", "EPERM"].includes(causa?.code)
      ? { saida: 5 }
      : {}),
  });
}

function caminhoProtegido(absoluto) {
  try {
    return fs.realpathSync(absoluto);
  } catch (erro) {
    // Um recurso pode ainda não existir ou estar atrás de um diretório privado.
    const pai = path.dirname(absoluto);
    if (pai === absoluto || !["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(erro.code)) {
      throw erro;
    }
    return path.join(caminhoProtegido(pai), path.basename(absoluto));
  }
}

function protecaoSaidas(opcoes, raiz, configPadrao, configuracao, estadoResultado) {
  const configDir = path.dirname(configPadrao);
  const trava = caminhoTrava(raiz);
  const estado = caminhoEstado(raiz);
  const par = caminhosExecutor(raiz);
  const ativo = fs.lstatSync(par.atual, INFO_SAIDA) ? lerParAtivo({ raiz })?.configuracao : null;
  const areas = [
    configDir,
    path.dirname(estado),
    path.dirname(trava),
    par.base,
    ...[
      "/etc/cron.d",
      "/opt/frequenciapp-controlador",
      "/var/lib/frequenciapp-manutencao",
      "/var/lock/frequenciapp",
      "/var/log/frequenciapp",
      "/var/backups/frequenciapp",
      configuracao.diretorioFonte,
      estadoResultado?.estado?.origem?.diretorioFonte,
    ]
      .filter(Boolean)
      .map((dir) => sobRaiz(raiz, dir)),
  ];
  const ambiente = new Map();
  for (const nome of ["app.env", "ops.env"]) {
    try {
      const arquivo = path.join(configDir, nome);
      const info = fs.lstatSync(arquivo, INFO_SAIDA);
      if (info?.isFile() && info.size <= BigInt(LIMITE_CONFIG)) {
        for (const [chave, valor] of lerEnv(fs.readFileSync(arquivo, "utf8")).mapa) {
          ambiente.set(chave, valor);
        }
      }
    } catch (erro) {
      if (!["ENOENT", "EACCES", "EPERM"].includes(erro.code)) throw erro;
    }
  }
  const caminhoDoAmbiente = (chave) => {
    const caminho = ambiente.get(chave);
    if (!caminho || !path.isAbsolute(caminho)) return null;
    return dentroDe(caminho, raiz) ? caminho : sobRaiz(raiz, caminho);
  };
  for (const chave of [
    "APP_DIR",
    "ESTADO_DIR",
    "SERVIDOR_LOCK_DIR",
    "LOG_DIR",
    "BACKUP_DIR",
    "BACKUP_BANCO_DIR",
  ]) {
    const diretorio = caminhoDoAmbiente(chave);
    if (diretorio) areas.push(diretorio);
  }
  areas.push(...[ativo?.diretorioBackup, ativo?.diretorioEstado].filter(Boolean));
  const reservadas = areas.map((dir) => caminhoProtegido(path.resolve(dir)));
  const arquivos = [
    trava,
    estado,
    sobRaiz(raiz, "/etc/crontab"),
    sobRaiz(raiz, "/etc/cron.d/frequenciapp"),
    sobRaiz(raiz, "/etc/logrotate.d/frequenciapp"),
    path.join(configDir, "app.env"),
    path.join(configDir, "ops.env"),
    par.atualBinario,
    par.atualConfig,
    par.atualManifesto,
    ativo?.arquivoEnvCompose,
    ativo?.arquivoEnvOperacao,
    ativo?.arquivoRclone,
    ativo?.caminhoTrava,
    ativo?.cifra?.arquivoChavePublica,
    ...(ativo?.arquivosCompose ?? []).map((arquivo) =>
      path.resolve(ativo.diretorioCompose, arquivo),
    ),
    opcoes.valores.get("--config"),
    opcoes.valores.get("--arquivo"),
    configuracao.arquivoSenhaAdmin,
    configuracao.arquivoSenhaCoordenacao,
    configuracao.arquivoGoogle,
    configuracao.configRclone,
    configuracao.configDropbox,
    configuracao.arquivoTokenDropbox,
    ...["BACKUP_RCLONE_CONFIG", "BACKUP_GPG_CHAVE_PUBLICA", "BACKUP_AGE_DESTINATARIOS"].map(
      caminhoDoAmbiente,
    ),
    ambiente.get("BACKUP_AMBIENTE_ARQUIVO") ?? process.env.BACKUP_AMBIENTE_ARQUIVO,
  ].filter(Boolean);
  const saidaCoincide = (destino, caminho) => {
    const canonico = caminhoProtegido(path.resolve(caminho));
    if (destino.canonico === canonico) return true;
    if (!destino.info) return false;
    try {
      return mesmoInode(destino.info, fs.statSync(canonico, INFO_SAIDA));
    } catch (erro) {
      if (["ENOTDIR", "EACCES", "EPERM"].includes(erro.code)) return false;
      throw erro;
    }
  };
  return (destino) => {
    const { flag, absoluto, canonico } = destino;
    const salvaConfigPadrao = flag === "--salvar-config" && absoluto === configPadrao;
    if (
      areas.some(
        (dir, i) =>
          !(salvaConfigPadrao && dir === configDir) &&
          (dentroDe(absoluto, path.resolve(dir)) || dentroDe(canonico, reservadas[i])),
      ) ||
      arquivos.some((arquivo) => saidaCoincide(destino, arquivo)) ||
      (!salvaConfigPadrao && saidaCoincide(destino, configPadrao))
    ) {
      throw erroDestino(flag, "coincide com um recurso gerenciado ou uma entrada");
    }
  };
}

function prepararSaidas(opcoes, raiz, configuracao = PADROES, estadoResultado) {
  opcoes.saidas = new Map();
  opcoes.revalidarSaidas = () => {};
  const flags = ["--salvar-config", "--relatorio", "--arquivo-log"].filter((flag) =>
    opcoes.valores.has(flag),
  );
  if (!flags.length) return;
  raiz = path.resolve(raiz ?? "/");
  if (opcoes.booleanas.has("--modo-teste")) exigirRaizDeTeste(raiz);
  const configPadrao = sobRaiz(raiz, CAMINHO_CONFIG_PADRAO);
  const consultarProtecao = () =>
    protecaoSaidas(opcoes, raiz, configPadrao, configuracao, estadoResultado);
  let conferirRecursos;
  const novos = [];
  for (const flag of flags) {
    try {
      const absoluto = path.resolve(opcoes.valores.get(flag) ?? configPadrao);
      const pai = fs.realpathSync(path.dirname(absoluto));
      const infoPai = fs.statSync(pai, INFO_SAIDA);
      if (!infoPai?.isDirectory()) throw erroDestino(flag, "exige um diretório pai existente");
      const canonico = path.join(pai, path.basename(absoluto));
      const info = fs.lstatSync(canonico, INFO_SAIDA);
      if (info && !arquivoExclusivo(info)) {
        throw erroDestino(
          flag,
          "precisa ser um arquivo regular não compartilhado e sem link simbólico",
        );
      }
      const destino = { flag, absoluto, pai, infoPai, canonico, info };
      conferirRecursos ??= consultarProtecao();
      conferirRecursos(destino);
      if (novos.some((outro) => canonico === outro.canonico || mesmoInode(info, outro.info))) {
        throw erroDestino(flag, "coincide com outra saída");
      }
      destino.revalidar = () => {
        consultarProtecao()(destino);
        conferirAlvo(destino);
      };
      novos.push(destino);
    } catch (erro) {
      if (erro instanceof ErroInstalador) throw erro;
      throw erroDestino(flag, "não pôde ser validado; confira o caminho e o diretório pai", erro);
    }
  }
  opcoes.saidas = new Map(novos.map((destino) => [destino.flag, destino]));
  opcoes.revalidarSaidas = () => {
    for (const destino of opcoes.saidas.values()) destino.revalidar();
  };
}

function conferirAlvo(destino) {
  try {
    const paiApresentado = path.dirname(destino.absoluto);
    const paiResolvido = fs.realpathSync(paiApresentado);
    const paiAtual = fs.statSync(destino.pai, INFO_SAIDA);
    if (
      paiResolvido !== destino.pai ||
      !mesmoInode(destino.infoPai, paiAtual) ||
      !mesmoInode(destino.infoPai, fs.statSync(paiApresentado, INFO_SAIDA))
    ) {
      throw erroDestino(destino.flag, "mudou após a validação");
    }
    const atual = fs.lstatSync(destino.canonico, INFO_SAIDA);
    if (
      destino.info ? !arquivoExclusivo(atual) || !mesmoInode(destino.info, atual) : Boolean(atual)
    ) {
      throw erroDestino(destino.flag, "mudou após a validação");
    }
  } catch (erro) {
    if (erro instanceof ErroInstalador) throw erro;
    throw erroDestino(destino.flag, "mudou após a validação", erro);
  }
}

function abrirPaiValidado(destino) {
  let fdPai;
  try {
    const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW } = fs.constants;
    const paiAtual = fs.statSync(destino.pai, INFO_SAIDA);
    if (!mesmoInode(destino.infoPai, paiAtual)) {
      throw erroDestino(destino.flag, "mudou após a validação");
    }
    fdPai = fs.openSync(destino.pai, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
    if (
      !mesmoInode(destino.infoPai, fs.fstatSync(fdPai, INFO_SAIDA)) ||
      !mesmoInode(destino.infoPai, fs.statSync(destino.pai, INFO_SAIDA))
    ) {
      throw erroDestino(destino.flag, "mudou após a validação");
    }
    return fdPai;
  } catch (erro) {
    if (fdPai !== undefined) fs.closeSync(fdPai);
    if (erro instanceof ErroInstalador) throw erro;
    throw erroDestino(destino.flag, "mudou após a validação", erro);
  }
}

function escreverArquivo(destino, conteudo) {
  let fdPai;
  try {
    destino.revalidar();
    fdPai = abrirPaiValidado(destino);
    const arquivo = `/proc/self/fd/${fdPai}/${path.basename(destino.canonico)}`;
    const atual = fs.lstatSync(arquivo, INFO_SAIDA);
    if (
      destino.info ? !arquivoExclusivo(atual) || !mesmoInode(destino.info, atual) : Boolean(atual)
    ) {
      throw erroDestino(destino.flag, "mudou após a validação");
    }
    const { O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
    const criar = destino.info ? 0 : O_CREAT | O_EXCL;
    const descritor = fs.openSync(arquivo, O_WRONLY | O_NOFOLLOW | O_NONBLOCK | criar, 0o600);
    try {
      const aberto = fs.fstatSync(descritor, INFO_SAIDA);
      if (!arquivoExclusivo(aberto) || (destino.info && !mesmoInode(destino.info, aberto))) {
        throw erroDestino(destino.flag, "mudou após a validação");
      }
      fs.fchmodSync(descritor, 0o600);
      fs.ftruncateSync(descritor, 0);
      fs.writeFileSync(descritor, conteudo, "utf8");
      fs.fsyncSync(descritor);
    } finally {
      fs.closeSync(descritor);
    }
  } catch (erro) {
    if (erro instanceof ErroInstalador) throw erro;
    throw erroDestino(destino.flag, "não pôde ser gravado com segurança", erro);
  } finally {
    if (fdPai !== undefined) fs.closeSync(fdPai);
  }
}

function emitir(documento, opcoes, io) {
  let relatorio = null;
  try {
    const escritas = [];
    if (opcoes.saidas.has("--relatorio")) {
      const destino = opcoes.saidas.get("--relatorio");
      relatorio = destino.absoluto;
      documento.relatorio = relatorio;
      const conteudo = relatorio.toLowerCase().endsWith(".json")
        ? `${JSON.stringify(redigirObjeto(documento), null, 2)}\n`
        : formatarHumano(documento);
      escritas.push({ destino, conteudo });
    }
    if (opcoes.saidas.has("--arquivo-log")) {
      const conteudo = redigir(
        `${agoraPadrao()} comando=${documento.comando} ok=${documento.ok} codigo=${
          documento.codigo ?? ""
        } distro=${documento.distro} tier=${documento.tier} avisos=${
          documento.avisos.length
        } erros=${documento.erros.length}\n`,
      );
      escritas.push({ destino: opcoes.saidas.get("--arquivo-log"), conteudo });
    }
    for (const { destino } of escritas) destino.revalidar();
    for (const { destino, conteudo } of escritas) escreverArquivo(destino, conteudo);
  } catch (erro) {
    if (erro instanceof ErroInstalador) {
      documento.relatorio = null;
      documento.ok = false;
      documento.codigo = erro.codigo;
      documento.erros.push(erroObjeto(erro));
      if (opcoes.booleanas.has("--json")) {
        io.stdout.write(`${JSON.stringify(redigirObjeto(documento), null, 2)}\n`);
      } else {
        io.stderr.write(`${erro.codigo}: ${redigir(erro.message)}\n`);
      }
      return erro.saida;
    }
    throw erro;
  }
  if (opcoes.booleanas.has("--json")) {
    io.stdout.write(`${JSON.stringify(redigirObjeto(documento), null, 2)}\n`);
  } else if (documento.comando === "versao") {
    io.stdout.write(`${formatarVersaoHumana(documento)}\n`);
  } else {
    io.stdout.write(formatarHumano(documento));
  }
  if (
    documento.comando === "situacao" &&
    documento.codigo &&
    !["E_DOCKER", "E_VALIDACAO", "E_USO"].includes(documento.codigo)
  ) {
    return 0;
  }
  return documento.ok ? 0 : codigoSaida(documento.codigo);
}

function determinarComando(opcoes) {
  const primeiro = opcoes.operandos[0];
  if (primeiro === "canal") {
    if (opcoes.booleanas.has("--planejar") && opcoes.booleanas.has("--aplicar")) {
      throw erroUso("As opções --planejar e --aplicar são mutuamente exclusivas.", {
        documentacao: `${DOCUMENTACAO}#troca-de-canal`,
      });
    }
    const subcomando = opcoes.operandos[1];
    if (subcomando !== "mostrar" && subcomando !== "definir") {
      throw erroUso("O comando canal exige mostrar ou definir.", {
        dica: "Use canal mostrar ou canal definir.",
      });
    }
    return `canal ${subcomando}`;
  }
  if (primeiro === "executor" || primeiro === "manutencao" || primeiro === "agendador") {
    if (opcoes.booleanas.has("--planejar") || opcoes.booleanas.has("--aplicar")) {
      throw erroUso(
        `O comando ${primeiro} não aceita --planejar nem --aplicar; use --simular ou --sim.`,
        {
          dica: "Esses comandos não executam o pipeline completo de instalação.",
          documentacao: `${DOCUMENTACAO}#executor`,
        },
      );
    }
  }
  if (opcoes.booleanas.has("--planejar") && opcoes.booleanas.has("--aplicar")) {
    throw erroUso("As opções --planejar e --aplicar são mutuamente exclusivas.");
  }
  if (opcoes.booleanas.has("--planejar")) return "planejar";
  if (opcoes.booleanas.has("--aplicar")) return "aplicar";
  if (!primeiro) {
    if (opcoes.booleanas.has("--autoteste")) return "aplicar";
    if (opcoes.booleanas.has("--simular")) return "planejar";
    throw erroUso(
      "Comando ausente. Use planejar, aplicar, situacao, diagnosticar, atualizar, backup, restaurar, desinstalar, executor, canal, versao ou esquema.",
    );
  }
  if (!COMANDOS_CONHECIDOS.has(primeiro)) {
    throw erroUso("Comando desconhecido.");
  }
  if (!COMANDOS_DISPONIVEIS.has(primeiro)) {
    throw erroUso(`O comando ${primeiro} ainda não está disponível nesta versão.`);
  }
  return primeiro === "manutencao" ? "executor" : primeiro;
}

function comandoParaErro(argv) {
  if (argv.includes("--versao") || argv.includes("--version") || argv.includes("versao")) {
    return "versao";
  }
  if (argv.includes("esquema")) return "esquema";
  if (argv.includes("situacao")) return "situacao";
  if (argv.includes("diagnosticar")) return "diagnosticar";
  if (argv.includes("executor") || argv.includes("manutencao")) return "executor";
  if (argv.includes("agendador")) return "agendador";
  if (argv.includes("--aplicar") || argv.includes("aplicar")) return "aplicar";
  if (argv.includes("atualizar")) return "atualizar";
  if (argv.includes("backup")) return "backup";
  if (argv.includes("restaurar")) return "restaurar";
  if (argv.includes("desinstalar")) return "desinstalar";
  if (argv.includes("canal")) {
    return argv.includes("definir") ? "canal definir" : "canal mostrar";
  }
  return "planejar";
}

function textoAjuda() {
  return [
    "FrequenciApp - instalador auto-hospedado",
    "",
    "Uso:",
    "  ./instalar.sh <comando> [opcoes]",
    "",
    "Comandos:",
    "  planejar      Lê o host e mostra o plano, sem alterar o sistema",
    "  aplicar       Executa o plano com trava, estado e retomada",
    "  situacao      Mostra containers, saúde, versão, backup, timers e disco",
    "  diagnosticar  Verifica dependências, portas, DNS, TLS, banco e backup",
    "  atualizar     Atualiza por tag estável ou pela main, com backup",
    "  backup        Executa e confere um backup do banco no formato legado",
    "  restaurar     Restaura um backup local ou baixado do remoto",
    "  desinstalar   Remove serviços e preserva dados por padrão",
    "  executor      Compila e publica o par versionado do executor de manutenção",
    "  manutencao    Alias de executor",
    "  agendador     Confere ou publica o cron final de uma instalação explicitamente adotada",
    "  canal mostrar Mostra a preferência, a instalação e o controlador",
    "  canal definir Troca o canal, com backup e validação",
    "  versao        Mostra a versão do instalador, do projeto e a detecção básica",
    "  esquema       Mostra o JSON Schema da saída",
    "",
    "Opções gerais:",
    "  --ajuda, -h, --help                 Mostra esta ajuda",
    "  --versao, --version                 Mostra a versão",
    "  --json                              Emite um único documento JSON no stdout",
    "  --nao-interativo, --non-interactive Não faz perguntas",
    "  --sim, --yes                        Confirma ações destrutivas",
    "  --retomar                           Continua da primeira etapa não concluída",
    "  --desde-etapa <etapa>               Recomeça na etapa indicada",
    "  --forcar                            Repete a etapa selecionada",
    "  --forcar-pacotes                    Reinstala pacotes explicitamente",
    "  --nao-iniciar                       Valida a configuração sem subir a pilha",
    "  --pular-saude                       Não espera o health check",
    "  --modo-teste                        Usa caminhos sintéticos de teste",
    "  --autoteste                         Valida CLI, schema, detecção e estado",
    "  --config <arquivo>                  Lê a configuração JSON",
    "  --salvar-config [arquivo]           Grava a configuração efetiva com modo 600",
    "  --relatorio, --report <arquivo>     Grava o relatório com modo 600",
    "  --arquivo-log <arquivo>             Grava o log com modo 600",
    "  --permitir-instavel                 Confirma o uso do canal main",
    "  --permitir-downgrade                Autoriza a descida com backup e confirmação",
    "  --permitir-migracoes                Confirma migrações novas no alvo",
    "  --simular, --dry-run                Não altera o host",
    "  --perfil, --profile <nome>          Perfil de instalação (padrão: simples)",
    "  --proxy <caddy|nginx>               Tipo de proxy (padrão: caddy)",
    "  --proxy-modo <container|sistema>     Quem opera o proxy (padrão: container)",
    "  --proxy-host-porta <porta>          Porta local obrigatória no modo sistema",
    "  --canal, --channel <nome>           Canal de atualização (padrão: release)",
    "  --config-dropbox <arquivo>          Adoção do Dropbox para o banco",
    "  --arquivo-token-dropbox <arquivo>   Token privado do cliente Dropbox",
    "  --operador-controlador <conta>      Conta sem privilégio do controlador",
    "  --adotar-cron-sha256 <hash>          Adota explicitamente o cron legado conferido",
    "  --agendador                       Removido: a agenda é sempre em cron",
    "  --agenda-habilitada <true|false>     Controla a execução periódica da agenda",
    "  --agenda-notificacoes <true|false>   Seleciona a rotina de notificações",
    "  --agenda-planilhas <true|false>      Seleciona a rotina de planilhas",
    "  --agenda-indicadores <true|false>    Seleciona a rotina de indicadores",
    "  --backup-planilhas-habilitado <true|false>  Autoriza o backup separado das planilhas",
    "  --fuso <zona>                       Fuso do host e da aplicação (padrão: America/Fortaleza)",
    "  --habilitar-atualizacoes            Habilita a atualização automática no executor (padrão: não)",
    "  --desabilitar-atualizacoes          Desabilita a atualização automática no executor",
    "  --canal-atualizacao <nome>          Canal da atualização automática: release ou main",
    "  --ref-atualizacao <ref>             Referência da atualização no canal main",
    "  --nao-permitir-migracoes            Revoga a permissão de migrações no executor",
    "  --somente-config                    Publica somente uma configuração nova com o binário ativo",
    "  --migrar-configuracao               Permite realocar env-files, rclone e chave GPG na adoção",
    "  --estagio-cron <transicao|final>    Seleciona o cron; par-ativo é restrito ao laboratório",
    "",
    "Exemplos:",
    "  ./instalar.sh planejar --json --nao-interativo",
    "  sudo ./instalar.sh aplicar --sim --json",
    "  sudo ./instalar.sh aplicar --retomar --sim",
    "  ./instalar.sh situacao --json",
    "  ./instalar.sh diagnosticar --json",
    "  sudo ./instalar.sh atualizar --canal release --tag v1.0.0 --sim",
    "  sudo ./instalar.sh backup --sim --json",
    "  sudo ./instalar.sh restaurar --do-remoto --sim",
    "  sudo ./instalar.sh desinstalar --remover-dados --sim",
    "  sudo ./instalar.sh executor --sim --json",
    "  sudo ./instalar.sh executor --somente-config --habilitar-atualizacoes --sim",
    "  ./instalar.sh canal mostrar --json",
    "  sudo ./instalar.sh canal definir release --tag v1.0.0 --aplicar --sim",
    "  ./instalar.sh versao --json",
    "  ./instalar.sh esquema",
    "",
    "Códigos de saída: 0 sucesso; 2 uso; 3 distro; 4 pré-requisito; 5 permissão;",
    "6 rede; 7 validação; 8 pacotes ou Docker; 9 saúde; 10 backup ou restauração;",
    "78 bloqueio de política; 130 e 143 sinais.",
  ].join("\n");
}

function documentoErro(erro, argv, deps) {
  let deteccao;
  try {
    deteccao = deps.detectarBasico(deps.raiz);
  } catch {
    deteccao = {
      distro: "desconhecida",
      versaoDistro: "",
      codename: "",
      familia: "desconhecida",
      tier: 3,
      arquitetura: "desconhecida",
      gerenciador: "desconhecido",
      iniciador: "desconhecido",
      firewall: "nenhum",
      selinux: "ausente",
      apparmor: "ausente",
    };
  }
  return montarDocumento({
    comando: comandoParaErro(argv),
    configuracao: PADROES,
    estado: null,
    deteccao,
    dryRun:
      comandoParaErro(argv) === "planejar" ||
      argv.includes("--simular") ||
      argv.includes("--dry-run") ||
      (comandoParaErro(argv) === "canal definir" && argv.includes("--planejar")),
    etapas: [],
    avisos: [],
    erros: [erroObjeto(erro)],
    proximos: [],
  });
}

function escreverErro(erro, argv, io, deps) {
  if (argv.includes("--json") || argv.includes("--json=true")) {
    try {
      const documentoFinal = documentoErro(erro, argv, deps);
      io.stdout.write(`${JSON.stringify(redigirObjeto(documentoFinal), null, 2)}\n`);
      return;
    } catch {
      // A falha de emissão cai no texto curto abaixo.
    }
  }
  io.stderr.write(`${erro.codigo}: ${redigir(erro.message)}\n`);
  if (erro.dica) io.stderr.write(`Dica: ${redigir(erro.dica)}\n`);
}

// Executa a CLI e devolve o código de saída sem encerrar o processo.
export function principal(
  argv = process.argv.slice(2),
  io = { stdin: { fd: 0, isTTY: isatty(0) }, stdout: process.stdout, stderr: process.stderr },
  dependencias = {},
) {
  const deps = {
    detectar,
    detectarBasico,
    auditarPacotes,
    lerEstado,
    gravarEstado,
    gravarArquivoAtomico,
    agora: agoraPadrao,
    executar: executarPadrao,
    comandoExiste: null,
    raiz: process.env.INSTALADOR_RAIZ || "/",
    uid: () => (typeof process.getuid === "function" ? process.getuid() : 0),
    usuarioServico: process.env.SERVIDOR_USUARIO || undefined,
    raizRepositorio: undefined,
    esperar: undefined,
    lerDisco,
    memoriaTotal: undefined,
    adquirirTrava: undefined,
    ...dependencias,
  };
  deps.executar = deps.executar ?? executarPadrao;
  deps.comandoExiste = deps.comandoExiste ?? ((nome) => comandoExistePadrao(nome, deps.executar));
  try {
    const opcoes = analisarArgumentos(argv);
    if (opcoes.booleanas.has("--ajuda")) {
      io.stdout.write(`${textoAjuda()}\n`);
      return 0;
    }
    if (opcoes.booleanas.has("--versao")) {
      return processarVersao(opcoes, io, deps);
    }
    if (opcoes.operandos.length === 0 && opcoes.booleanos.size === 0 && opcoes.valores.size === 0) {
      io.stdout.write(`${textoAjuda()}\n`);
      return 0;
    }
    const comando = determinarComando(opcoes);
    if (comando === "planejar") return processarPlanejar(opcoes, io, deps);
    if (comando === "aplicar") return processarAplicar(opcoes, io, deps);
    if (comando === "versao") return processarVersao(opcoes, io, deps);
    if (comando === "esquema") return processarEsquema(opcoes, io, deps);
    if (comando === "situacao") return processarSituacao(opcoes, io, deps);
    if (comando === "diagnosticar") return processarDiagnosticar(opcoes, io, deps);
    if (COMANDOS_OPERACAO.has(comando)) return processarOperacao(comando, opcoes, io, deps, argv);
    if (comando === "canal mostrar" || comando === "canal definir") {
      return processarCanal(opcoes, io, deps);
    }
    throw erroUso("Comando desconhecido.");
  } catch (erro) {
    if (erro instanceof ErroInstalador) {
      escreverErro(erro, argv, io, deps);
      return erro.saida;
    }
    io.stderr.write("Falha interna: não foi possível concluir o comando.\n");
    return 1;
  }
}

const executadoDiretamente =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (executadoDiretamente) {
  process.exitCode = principal();
}
