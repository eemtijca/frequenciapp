// Delega a reconfiguração restrita do perfil adotado antes de qualquer etapa mutante.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { seletoresDasRotinas } from "./passos/ambiente.mjs";
import { acao, executarEtapa, falha } from "./passos/contexto.mjs";

const escolhas = new Set([
  "--agenda-habilitada",
  "--agenda-notificacoes",
  "--agenda-planilhas",
  "--agenda-indicadores",
  "--backup-planilhas-habilitado",
]);
const comuns = new Set([
  "--config",
  "--relatorio",
  "--arquivo-log",
  "--perfil",
  "--adotar-cron-sha256",
]);
const booleanasPermitidas = new Set([
  "--json",
  "--sim",
  "--retomar",
  "--simular",
  "--modo-teste",
  "--nao-interativo",
  "--sem-cor",
  "--silencioso",
  "--verboso",
]);
function recusar(mensagem) {
  throw falha("E_CONTROLADOR", mensagem, {
    dica: "Use apenas escolhas de rotinas; outras mudanças exigem adoção administrativa separada.",
    documentacao: "docs/controlador-manutencao.md",
  });
}
function campoDaFlag(flag) {
  return flag.slice(2).replace(/-([a-z])/g, (_, letra) => letra.toUpperCase());
}
const CAMPOS_SELETORES = [
  ["agendaHabilitada", "--agenda-habilitada"],
  ["agendaNotificacoes", "--agenda-notificacoes"],
  ["agendaPlanilhas", "--agenda-planilhas"],
  ["agendaIndicadores", "--agenda-indicadores"],
  ["backupPlanilhasHabilitado", "--backup-planilhas-habilitado"],
];
function hashBytes(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}
function lerBytesRotinas(caminho, rotulo) {
  try {
    const info = fs.lstatSync(caminho);
    if (info.isSymbolicLink() || !info.isFile()) {
      throw falha("E_VALIDACAO", `O arquivo de ${rotulo} precisa ser um arquivo regular.`, {
        documentacao: "docs/instalador.md#segurança",
      });
    }
    return fs.readFileSync(caminho);
  } catch (erro) {
    if (erro.code === "ENOENT") return Buffer.alloc(0);
    throw erro;
  }
}
function lerConfiguracaoInstalador(caminho) {
  let info;
  try {
    info = fs.lstatSync(caminho, { throwIfNoEntry: false });
  } catch {
    recusar("Não foi possível consultar a configuração do instalador.");
  }
  if (!info) return { bytes: null, dados: {} };
  if (info.isSymbolicLink() || !info.isFile() || info.size > 4 * 1024 * 1024) {
    recusar("A configuração do instalador precisa ser um arquivo regular protegido.");
  }
  let bytes;
  try {
    bytes = fs.readFileSync(caminho);
  } catch {
    recusar("Não foi possível ler a configuração do instalador.");
  }
  let dados;
  try {
    dados = JSON.parse(bytes.toString("utf8"));
  } catch {
    recusar("A configuração do instalador não contém JSON válido.");
  }
  if (!dados || typeof dados !== "object" || Array.isArray(dados)) {
    recusar("A configuração do instalador precisa conter um objeto JSON.");
  }
  return { bytes, dados };
}
function pedidoSeletores(ctx, p) {
  const arquivoConfig = path.join(p.config, "instalador.json");
  const bytesApp = lerBytesRotinas(ctx.caminhos.appEnv, "app.env");
  const bytesOps = lerBytesRotinas(ctx.caminhos.opsEnv, "ops.env");
  const configInstalador = lerConfiguracaoInstalador(arquivoConfig);
  const configuracao = { ...(ctx.configuracao ?? {}) };
  const configInformado = ctx.opcoes?.valores?.get("--config");
  const usaConfigInstalado =
    !configInformado || path.resolve(String(configInformado)) === path.resolve(arquivoConfig);
  if (usaConfigInstalado) {
    for (const [campo, flag] of CAMPOS_SELETORES) {
      if (ctx.opcoes?.origem?.get(flag) === "flag") continue;
      if (!Object.hasOwn(configInstalador.dados, campo)) {
        delete configuracao[campo];
        continue;
      }
      const bruto = configInstalador.dados[campo];
      if (typeof bruto !== "string" && typeof bruto !== "boolean") {
        recusar(`O seletor ${campo} da configuração do instalador precisa ser booleano.`);
      }
      const valor = String(bruto);
      if (!["true", "false"].includes(valor)) {
        recusar(`O seletor ${campo} da configuração do instalador precisa ser true ou false.`);
      }
      configuracao[campo] = valor;
    }
  }
  const rotinas = seletoresDasRotinas(
    bytesApp.toString("utf8"),
    bytesOps.toString("utf8"),
    configuracao,
  );
  const seletores = {
    AGENDA_HABILITADA: String(rotinas.agenda),
    AGENDA_NOTIFICACOES: String(rotinas.notificacoes),
    AGENDA_PLANILHAS: String(rotinas.planilhas),
    AGENDA_INDICADORES: String(rotinas.indicadores),
    BACKUP_PLANILHAS_HABILITADO: String(rotinas.backupPlanilhas),
  };
  return {
    seletores,
    hashes: {
      appEnv: hashBytes(bytesApp),
      opsEnv: hashBytes(bytesOps),
      config: configInstalador.bytes === null ? null : hashBytes(configInstalador.bytes),
    },
  };
}
export function validarReconfiguracaoControlador(ctx, simular = false) {
  if (ctx.estadoInvalido || ctx.estado?.controlador?.readocaoPendente)
    recusar("O estado do controlador exige revisão antes da reconfiguração.");
  const info = fs.lstatSync(ctx.caminhos.controladorPerfil);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 4 * 1024 * 1024)
    recusar("O perfil adotado precisa ser um arquivo regular protegido.");
  const p = JSON.parse(fs.readFileSync(ctx.caminhos.controladorPerfil, "utf8"));
  const caminhoConfig = path.join(p.config, "instalador.json");
  const anterior = fs.existsSync(caminhoConfig)
    ? JSON.parse(fs.readFileSync(caminhoConfig, "utf8"))
    : {};
  for (const [flag, valor] of ctx.opcoes.valores) {
    if (escolhas.has(flag) || comuns.has(flag)) continue;
    const campo = campoDaFlag(flag);
    if (
      ["config", "config-padrao"].includes(ctx.opcoes.origem?.get(flag)) &&
      String(anterior[campo]) === String(valor)
    )
      continue;
    if (flag === "--operador-controlador" && valor === p.operador) continue;
    if (flag === "--canal" && valor === ctx.estado?.canal) continue;
    if (flag === "--diretorio-fonte" && ctx.caminhos.appDir === p.app) continue;
    recusar(`O controlador adotado não permite alterar ${flag} junto das rotinas.`);
  }
  for (const [flag, valor] of ctx.opcoes.booleanos ?? []) {
    if (booleanasPermitidas.has(flag)) continue;
    const campo = campoDaFlag(flag);
    if (
      ["config", "config-padrao"].includes(ctx.opcoes.origem?.get(flag)) &&
      String(anterior[campo]) === String(valor)
    )
      continue;
    recusar(`A opção ${flag} não se aplica à reconfiguração adotada.`);
  }
  for (const flag of ctx.opcoes.booleanas ?? []) {
    if (!booleanasPermitidas.has(flag))
      recusar(`A opção ${flag} não se aplica à reconfiguração adotada.`);
  }
  if (
    p.app !== ctx.caminhos.appDir ||
    p.config !== ctx.caminhos.configDir ||
    p.prefixo !== ctx.caminhos.controladorPrefixo
  )
    recusar("Os caminhos solicitados divergem do perfil adotado.");
  if (!simular && !ctx.sim) recusar("A reconfiguração do controlador exige --sim.");
  return p;
}
export function reconfigurarControlador(ctx, simular = false) {
  const p = validarReconfiguracaoControlador(ctx, simular);
  const { seletores, hashes } = pedidoSeletores(ctx, p);
  const input = JSON.stringify({
    seletores,
    destino: path.dirname(path.dirname(ctx.caminhos.cronFrequenciapp)),
    hashes,
  });
  const argumentos = [
    path.join(ctx.raizRepositorio, "scripts/servidor/controlador/cli.mjs"),
    "reconfigurar-rotinas",
    ctx.caminhos.controladorPerfil,
  ];
  if (ctx.configuracao.adotarCronSha256 !== undefined)
    argumentos.push("--adotar-cron-sha256", ctx.configuracao.adotarCronSha256);
  const executar = (fase) => {
    const r = executarEtapa(ctx, process.execPath, [...argumentos, fase], {
      input,
      timeout: 600000,
    });
    if (r.status !== 0 || r.erro)
      recusar("A reconfiguração das rotinas estáveis do controlador falhou.");
    let dados;
    try {
      dados = JSON.parse(r.stdout);
    } catch {
      recusar("O controlador não confirmou a reconfiguração das rotinas.");
    }
    if (JSON.stringify(dados.seletores) !== JSON.stringify(seletores))
      recusar("Os seletores confirmados divergem do pedido.");
    return dados;
  };
  const plano = executar("--plano");
  let confirmado = plano;
  if (!simular) {
    confirmado = executar("--confirmar");
    if (executar("--plano").semMudancas !== true)
      recusar("As rotinas não conferem depois da publicação.");
  }
  return {
    estado: simular ? "pendente" : "concluida",
    avisos: [],
    acoes: [
      acao(
        "Reconfigura somente os seletores e o cron do controlador sob a trava física",
        null,
        !simular && confirmado.semMudancas !== true,
      ),
    ],
    detalhes: {
      adotado: true,
      migradorSha256: p.migradorSha256,
      prefixo: p.prefixo,
      perfil: ctx.caminhos.controladorPerfil,
      rotinas: "cron",
      seletores,
      semMudancas: confirmado.semMudancas === true,
    },
  };
}
