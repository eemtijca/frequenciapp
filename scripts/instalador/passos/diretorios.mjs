// Etapa de diretórios: cria estado, backup, log e configuração com modo restrito.
import fs from "node:fs";
import path from "node:path";
import { areasDoParAtivo, caminhoTrava } from "../estado.mjs";
import {
  acao,
  avisoEtapa,
  executarEtapa,
  falha,
  garantirDiretorio,
  lerEnv,
  sobRaiz,
} from "./contexto.mjs";

export const id = "diretorios";
export const titulo = "Cria estado, backup, log e configuração com modo restrito";
export const limiteSegundos = 300;

const DIRETORIOS = [
  ["configDir", 0o700, "configuração"],
  ["estadoDir", 0o700, "estado"],
  ["logDir", 0o750, "log"],
  ["backupDir", 0o700, "backup"],
  ["backupBancoDir", 0o700, "backup do banco"],
  ["backupPlanilhasDir", 0o700, "backup das planilhas"],
];

function contem(diretorio, caminho) {
  return caminho === diretorio || caminho.startsWith(`${diretorio.replace(/\/$/, "")}/`);
}

function resolverDestino(caminho) {
  const info = fs.lstatSync(caminho, { throwIfNoEntry: false });
  if (info) return fs.realpathSync(caminho);
  return path.join(resolverDestino(path.dirname(caminho)), path.basename(caminho));
}

function areasDoAmbienteEfetivo(ctx, recusar) {
  const mapa = new Map();
  for (const [caminho, rotulo] of [
    [ctx.caminhos.appEnv, "app.env"],
    [ctx.caminhos.opsEnv, "ops.env"],
  ]) {
    const info = fs.lstatSync(caminho, { throwIfNoEntry: false });
    if (!info) continue;
    if (info.isSymbolicLink() || !info.isFile()) {
      throw recusar(`O arquivo ${rotulo} precisa ser regular para conferir os caminhos da trava.`);
    }
    for (const [chave, valor] of lerEnv(fs.readFileSync(caminho, "utf8")).mapa) {
      mapa.set(chave, valor);
    }
  }
  const areas = [];
  const adicionar = (valor, chave) => {
    if (!valor) return;
    if (!path.isAbsolute(valor) || /[\r\n\u0000]/.test(valor)) {
      throw recusar(`O caminho efetivo de ${chave} precisa ser absoluto e sem controle.`);
    }
    if (
      (chave === "BACKUP_DIR" || chave === "BACKUP_BANCO_DIR") &&
      valor.split("/").includes("..")
    ) {
      throw recusar(
        `O caminho efetivo de ${chave} não pode conter o componente de diretório pai (..).`,
      );
    }
    areas.push(path.normalize(valor));
  };
  for (const chave of [
    "APP_DIR",
    "SERVIDOR_CONFIG_DIR",
    "ESTADO_DIR",
    "LOG_DIR",
    "BACKUP_DIR",
    "BACKUP_BANCO_DIR",
    "BACKUP_PLANILHAS_DIR",
  ]) {
    adicionar(mapa.get(chave), chave);
  }
  const backup = mapa.get("BACKUP_DIR");
  if (!mapa.get("BACKUP_BANCO_DIR") && backup !== undefined) {
    adicionar(`${backup}/banco`, "BACKUP_BANCO_DIR efetivo");
  }
  return areas;
}

export function validarTravaDasRotinas(ctx) {
  const trava = ctx.caminhos.lockDir;
  const recusar = (mensagem) =>
    falha("E_VALIDACAO", mensagem, { documentacao: "docs/instalador.md#trava" });
  if (
    !path.isAbsolute(trava) ||
    path.resolve(trava) !== trava ||
    /[\r\n\u0000]/.test(trava) ||
    !contem(ctx.raiz, trava) ||
    trava === ctx.raiz
  ) {
    throw recusar(
      "O diretório da trava das rotinas precisa ser absoluto e ficar na raiz indicada.",
    );
  }
  const varLock = sobRaiz(ctx.raiz, "/var/lock/frequenciapp");
  const runLock = sobRaiz(ctx.raiz, "/run/lock/frequenciapp");
  const padrao = [varLock, runLock].includes(trava);
  let info;
  let resolvido;
  try {
    info = fs.lstatSync(trava, { throwIfNoEntry: false });
    resolvido = resolverDestino(trava);
  } catch {
    throw recusar("Não foi possível conferir o caminho da trava das rotinas.");
  }
  let areasPar;
  try {
    areasPar = areasDoParAtivo(ctx.raiz);
  } catch {
    throw recusar("O par ativo não pôde ser lido para conferir os caminhos da trava.");
  }
  const protegidos = [
    path.dirname(caminhoTrava(ctx.raiz)),
    sobRaiz(ctx.raiz, "/opt/frequenciapp-executor"),
    sobRaiz(ctx.raiz, "/var/lib/frequenciapp-manutencao"),
    ctx.caminhos.appDir,
    ctx.caminhos.controladorPrefixo,
    ...DIRETORIOS.map(([chave]) => ctx.caminhos[chave]),
    ...areasDoAmbienteEfetivo(ctx, recusar),
    ...areasPar,
  ];
  const protegidosResolvidos = protegidos.filter(Boolean).map((p) => {
    try {
      return resolverDestino(path.resolve(p));
    } catch {
      throw recusar("Não foi possível conferir uma área protegida da trava das rotinas.");
    }
  });
  if (protegidosResolvidos.some((p) => contem(p, resolvido) || contem(resolvido, p))) {
    throw recusar("O destino da trava das rotinas sobrepõe uma árvore sob outra custódia.");
  }
  if (
    (info && !info.isDirectory()) ||
    (resolvido !== trava && !(trava === varLock && resolvido === runLock))
  ) {
    throw recusar("O diretório da trava das rotinas precisa ter caminho canônico.");
  }
  if (!info) {
    if (!padrao) {
      throw recusar(
        "O diretório personalizado da trava precisa ser preparado previamente com modo 0700.",
      );
    }
    return { existe: false };
  }
  if ((info.mode & 0o7777) !== 0o700) {
    throw recusar("O diretório da trava das rotinas precisa ter modo 0700.");
  }
  if (!ctx.modoTeste && ctx.uid === 0) {
    const dono = executarEtapa(ctx, "id", ["-u", "--", ctx.usuarioServico], { timeout: 5000 });
    if (dono.status !== 0 || dono.stdout.trim() !== String(info.uid)) {
      throw recusar("O diretório da trava das rotinas precisa pertencer à conta das rotinas.");
    }
  }
  return { existe: true };
}

export function executar(ctx) {
  const travaRotinas = validarTravaDasRotinas(ctx);
  const acoes = [];
  const criados = [];
  const diretorios = travaRotinas.existe
    ? DIRETORIOS
    : [...DIRETORIOS, ["lockDir", 0o700, "trava"]];
  for (const [chave, modo, rotulo] of diretorios) {
    const caminho = ctx.caminhos[chave];
    let existia = true;
    try {
      fs.lstatSync(caminho);
    } catch {
      existia = false;
    }
    const ajustouModo = garantirDiretorio(caminho, modo);
    if (!existia) {
      criados.push(caminho);
      acoes.push(
        acao(
          `Cria o diretório de ${rotulo} com modo ${modo.toString(8)}`,
          `install -d -m ${modo.toString(8)} ${caminho}`,
          true,
        ),
      );
    } else if (ajustouModo) {
      acoes.push(
        acao(
          `Ajusta o modo do diretório de ${rotulo} para ${modo.toString(8)}`,
          `chmod ${modo.toString(8)} ${caminho}`,
          true,
        ),
      );
    }
  }
  const recibos = `${ctx.caminhos.estadoDir}/recibos`;
  const expurgos = `${ctx.caminhos.estadoDir}/expurgos`;
  const existiaRecibos = fs.existsSync(recibos);
  const existiaExpurgos = fs.existsSync(expurgos);
  const criadosRecibos = garantirDiretorio(recibos, 0o700);
  const criadosExpurgos = garantirDiretorio(expurgos, 0o700);
  if (!existiaRecibos || criadosRecibos) {
    acoes.push(acao("Cria o catálogo de recibos de backup", `install -d -m 700 ${recibos}`, true));
  }
  if (!existiaExpurgos || criadosExpurgos) {
    acoes.push(acao("Cria o journal de expurgos de backup", `install -d -m 700 ${expurgos}`, true));
  }

  const avisos = [];
  if (ctx.uid === 0 && !ctx.modoTeste) {
    const usuario = ctx.usuarioServico;
    const caminhos = [
      ctx.caminhos.configDir,
      ctx.caminhos.estadoDir,
      ctx.caminhos.logDir,
      ctx.caminhos.backupDir,
      recibos,
      expurgos,
    ];
    if (!travaRotinas.existe) caminhos.push(ctx.caminhos.lockDir);
    const resultado = executarEtapa(
      ctx,
      "chown",
      ["-R", `${usuario}:${usuario}`, "--", ...caminhos],
      {
        timeout: 60000,
      },
    );
    if (resultado.status !== 0) {
      throw falha("E_VALIDACAO", "Não foi possível ajustar o proprietário dos diretórios.", {
        dica: "Confira a conta de implantação e a permissão de root.",
        documentacao: "docs/instalador.md#segurança",
        saida: 5,
      });
    }
    acoes.push(
      acao(
        `Ajusta os diretórios para a conta ${usuario}`,
        `chown -R ${usuario}:${usuario} ...`,
        true,
      ),
    );
  } else if (ctx.modoTeste) {
    avisos.push(
      avisoEtapa(
        "A_DIRETORIOS_TESTE",
        "Os diretórios são sintéticos e não receberam proprietário de serviço.",
        "docs/instalador.md#testes-em-docker",
      ),
    );
  }
  if (!acoes.length) {
    acoes.push(acao("Os diretórios de operação já existem com os modos corretos", null, false));
  }
  return {
    estado: "concluida",
    acoes,
    avisos,
    detalhes: {
      semMudancas: acoes.every((item) => !item.altera),
      criados,
      recibos,
      expurgos,
    },
  };
}
