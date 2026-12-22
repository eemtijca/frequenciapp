// Etapa de backup inicial: executa e confere o primeiro conjunto pelo executor Go.
import fs from "node:fs";
import path from "node:path";
import {
  executarCandidato,
  executarParExecutor,
  lerParAtivo,
  verificarExecutorAtivoBackup,
} from "../manutencao-executor.mjs";
import { sincronizarDiretorio } from "../estado.mjs";
import { acao, avisoEtapa, executarEtapa, falha } from "./contexto.mjs";
import { formatoConfigurado, inicializarFormato } from "../formato-backup.mjs";

export const id = "backup-inicial";
export const titulo = "Executa e confere o primeiro backup";
export const limiteSegundos = 3600;

const PADRAO_CONJUNTO_GO = /^frequenciapp-\d{8}T\d{6}Z-[a-f0-9]{8}$/;
const FASES_REMOTAS_GO = new Set(["antes_do_manifesto", "publicacao_incerta", "manifesto_relido"]);
const sha256Valido = (valor) =>
  typeof valor === "string" && valor.length === 64 && /^[a-f0-9]{64}$/.test(valor);

export function revalidar(ctx) {
  return backupComExecutor(ctx, true);
}

function provaDoExecutor(dados) {
  return {
    conjunto: dados?.conjunto,
    manifestoSha256: dados?.manifestoSha256,
    membroSha256:
      Array.isArray(dados?.membros) && dados.membros.length === 1
        ? dados.membros[0]?.sha256
        : undefined,
  };
}

function identificaManifestoGo(prova) {
  return (
    typeof prova.conjunto === "string" &&
    prova.conjunto.match(PADRAO_CONJUNTO_GO)?.[0] === prova.conjunto &&
    sha256Valido(prova.manifestoSha256)
  );
}

function lerReciboGo(caminho) {
  let fd;
  try {
    fd = fs.openSync(
      caminho,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );
  } catch (erro) {
    if (erro.code === "ENOENT") return null;
    throw erro;
  }
  try {
    const info = fs.fstatSync(fd);
    if (
      !info.isFile() ||
      info.size > 4096 ||
      info.nlink !== 1 ||
      info.uid !== process.geteuid() ||
      (info.mode & 0o777) !== 0o600
    ) {
      throw new Error();
    }
    const { conjunto, manifestoSha256, membroSha256 } = JSON.parse(fs.readFileSync(fd, "utf8"));
    // A tentativa anterior pode ter terminado depois do link e antes do fsync.
    fs.fsyncSync(fd);
    sincronizarDiretorio(path.dirname(caminho), { estrita: true });
    return { conjunto, manifestoSha256, membroSha256 };
  } finally {
    fs.closeSync(fd);
  }
}

function executarProdutorGo(ctx, par) {
  // Mesmo ambiente mínimo de executarCandidato, mas preserva o envelope de
  // falha desta invocação; as demais chamadas continuam exigindo status zero.
  const base = ctx.ambienteBase ?? {};
  const argumentos = ["backup", "--config", par.arquivoConfiguracao, "--json"];
  const resultado = executarEtapa(ctx, par.binario, argumentos, {
    timeout: 3600000,
    ambienteExclusivo: true,
    env: {
      PATH:
        base.PATH ??
        process.env.PATH ??
        "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
      HOME: base.HOME ?? process.env.HOME ?? "/tmp",
      TMPDIR: base.TMPDIR ?? process.env.TMPDIR ?? "/tmp",
    },
  });
  let corpo;
  try {
    corpo = JSON.parse(resultado.stdout);
  } catch {
    return null;
  }
  if (
    resultado.erro ||
    corpo?.esquema !== 1 ||
    corpo.comando !== "backup" ||
    ![0, 1, 2, 3, 4].includes(corpo.codigo) ||
    resultado.status !== corpo.codigo ||
    corpo.ok !== (corpo.codigo === 0)
  ) {
    return null;
  }
  return corpo;
}

function backupComExecutor(ctx, apenasRevalidar) {
  const erro = (
    mensagem,
    dica = "Confira o par e o conjunto inicial; o cron não será publicado sem a prova.",
  ) =>
    falha("E_BACKUP", mensagem, {
      documentacao: "docs/instalador.md#backup",
      dica,
    });
  const acoes = [];
  const formato = formatoConfigurado(ctx.caminhos.estadoDir);
  if (formato === "legado") {
    throw erro(
      "Existe um formato de backup anterior; não o substitua pelo caminho de instalação limpa.",
    );
  }
  if (!lerParAtivo(ctx)) {
    if (apenasRevalidar || formato)
      throw erro("Não há par ativo para conferir o primeiro backup Go.");
    const publicado = executarParExecutor({
      ...ctx,
      configuracao: { ...ctx.configuracao, habilitarAtualizacoes: false },
      definidos: new Set([...(ctx.definidos ?? []), "habilitarAtualizacoes"]),
      opcoes: {
        ...ctx.opcoes,
        booleanos: new Map([...(ctx.opcoes?.booleanos ?? []), ["--permitir-migracoes", false]]),
      },
    });
    acoes.push(...publicado.acoes);
  }
  const par = verificarExecutorAtivoBackup(ctx, { exigirAutomatico: true });
  const cronPublicado = ctx.estado?.etapas?.some(
    ({ id, estado, detalhes }) =>
      id === "agendador" && estado === "concluida" && detalhes?.estagioCron === "final",
  );
  if (
    (!cronPublicado || !apenasRevalidar) &&
    (par.configuracao.atualizacao.habilitada !== false ||
      par.configuracao.atualizacao.permitirMigracoes !== false)
  ) {
    throw erro("O primeiro backup Go exige atualização e migrações automáticas desligadas.");
  }
  const recibo = path.join(par.configuracao.diretorioEstado, "backup-inicial.json");
  const executar = (args, timeout) =>
    executarCandidato(
      ctx,
      par.binario,
      [...args, "--config", par.arquivoConfiguracao, "--json"],
      timeout,
    ).dados;
  const conferir = (origem, esperado) => {
    const args = origem === "remoto" ? ["--remoto"] : [];
    const verificado = executar(["verificar", "--conjunto", esperado.conjunto, ...args], 300000);
    const lido = provaDoExecutor(verificado);
    if (
      lido.conjunto !== esperado.conjunto ||
      verificado?.origem !== origem ||
      (origem === "remoto" && verificado.destino !== par.configuracao.remoto) ||
      lido.manifestoSha256 !== esperado.manifestoSha256 ||
      !sha256Valido(lido.membroSha256) ||
      (esperado.membroSha256 !== undefined && lido.membroSha256 !== esperado.membroSha256)
    ) {
      throw erro("A verificação não devolveu o mesmo conjunto produzido pelo executor.");
    }
    return lido;
  };
  let prova;
  let criouBackup = false;
  try {
    prova = lerReciboGo(recibo);
  } catch {
    throw erro("O recibo do primeiro backup Go não é legível ou privado.");
  }
  if (!prova) {
    if (apenasRevalidar || formato) {
      throw erro(
        "O primeiro backup Go está sem recibo; preserve o estado e não produza outro automaticamente.",
      );
    }
    // Depois do marcador, uma tentativa sem prova não pode despachar outro dump.
    inicializarFormato(ctx.caminhos.estadoDir, { binarioGo: par.binario });
    const resposta = executarProdutorGo(ctx, par);
    const produzido = resposta?.dados;
    const falhaRemota =
      Boolean(par.configuracao.remoto) &&
      resposta?.ok === false &&
      [1, 4].includes(resposta.codigo) &&
      resposta.motivo !== "estado_incerto" &&
      produzido?.copiaLocal === true &&
      produzido.etapaRemota === "falhou" &&
      produzido.remotoConfirmado !== true &&
      FASES_REMOTAS_GO.has(produzido.faseRemota) &&
      !Object.hasOwn(produzido, "pendencia");
    if (resposta?.ok !== true && !falhaRemota) {
      throw erro(
        "O primeiro backup Go não devolveu prova conclusiva de um conjunto; preserve o estado e não produza outro automaticamente.",
      );
    }
    prova = provaDoExecutor(produzido);
    if (!identificaManifestoGo(prova))
      throw erro("A prova do primeiro backup Go não identifica conjunto e manifesto.");
    // O Go anterior não devolvia membros na falha remota. O hash do manifesto
    // liga a leitura local ao mesmo conjunto; jamais use o inventário para escolher outro.
    if (falhaRemota && !Object.hasOwn(produzido, "membros")) prova = conferir("local", prova);
    if (!sha256Valido(prova.membroSha256))
      throw erro("A prova do primeiro backup Go não identifica o membro do manifesto.");
    criouBackup = true;
    ctx.gravarArquivoAtomico(recibo, `${JSON.stringify(prova)}\n`, {
      modo: 0o600,
      sobrescrever: false,
      sincronizacaoEstrita: true,
    });
    if (falhaRemota || (par.configuracao.remoto && produzido.remotoConfirmado !== true)) {
      throw erro(
        `O Go preservou o conjunto inicial ${prova.conjunto}, mas sem confirmação remota comprovada.`,
        "Preserve a referência e retome a conferência desse conjunto; não execute outro backup para substituir a tentativa.",
      );
    }
  } else if (formato !== "go") {
    throw erro("O recibo existe, mas o formato de backup Go não está registrado.");
  }
  if (!identificaManifestoGo(prova) || !sha256Valido(prova.membroSha256)) {
    throw erro("A prova do primeiro backup Go não identifica conjunto, manifesto e membro.");
  }
  conferir("local", prova);
  if (par.configuracao.remoto) {
    conferir("remoto", prova);
    // verificar --remoto é somente leitura. Exige também a confirmação já
    // registrada pelo Go para o mesmo ID, destino e hashes, não a mais nova.
    const confirmacoes = executar(["situacao"], 120000)?.confirmacoes;
    if (
      !Array.isArray(confirmacoes) ||
      !confirmacoes.some(
        (c) =>
          c?.nome === prova.conjunto &&
          c.destino === par.configuracao.remoto &&
          c.evidenciaOrigem === "manifesto-local" &&
          c.espelhoLocal === "corresponde" &&
          c.manifestoSha256 === prova.manifestoSha256 &&
          c.membroSha256 === prova.membroSha256,
      )
    ) {
      throw erro(
        `A releitura confere, mas falta confirmação remota correspondente ao conjunto inicial ${prova.conjunto}.`,
        `Depois de revisar o conjunto, o operador pode registrar a cópia com confirmar-remoto --conjunto ${prova.conjunto} --confirmar e retomar.`,
      );
    }
  }
  ctx.backupInfo = {
    recibo: prova.conjunto,
    arquivo: `${prova.conjunto}.json`,
    sha256: prova.manifestoSha256,
    verificadoEm: ctx.agora(),
    remoto: Boolean(par.configuracao.remoto),
  };
  if (criouBackup) {
    acoes.push(acao("Executa e confere o primeiro backup com o executor Go", null, true));
  } else {
    acoes.push(acao("Reconfere o mesmo conjunto do primeiro backup Go", null, false));
  }
  return {
    estado: "concluida",
    acoes,
    avisos: [],
    detalhes: {
      semMudancas: !criouBackup,
      backup: true,
      formato: "go",
      ...prova,
      verificadoEm: ctx.agora(),
    },
  };
}

export function executar(ctx) {
  if (ctx.naoIniciar) {
    return {
      estado: "pulada",
      acoes: [acao("Backup inicial não executado por causa de --nao-iniciar", null, false)],
      avisos: [
        avisoEtapa(
          "A_NAO_INICIAR",
          "O backup inicial não foi executado porque a pilha não foi iniciada.",
          "docs/instalador.md#aplicar",
        ),
      ],
      detalhes: { semMudancas: true, backup: false },
    };
  }
  return backupComExecutor(ctx, false);
}
