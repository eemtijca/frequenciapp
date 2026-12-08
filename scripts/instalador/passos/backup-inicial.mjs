// Etapa de backup inicial: executa, verifica o recibo e grava o ponteiro do último backup.
import fs from "node:fs";
import path from "node:path";
import {
  acao,
  ambienteBackup,
  avisoEtapa,
  executarEtapa,
  falha,
  lerEnv,
  sha256Arquivo,
} from "./contexto.mjs";

export const id = "backup-inicial";
export const titulo = "Executa e confere o primeiro backup";
export const limiteSegundos = 3600;

const PADRAO_RECIBO = /^frequenciapp-\d{8}T\d{6}Z-[a-f0-9]{8}\.confirmado\.json$/;

function ambienteProva(ctx) {
  const app = lerEnv(fs.readFileSync(ctx.caminhos.appEnv, "utf8")).mapa;
  const ops = lerEnv(fs.readFileSync(ctx.caminhos.opsEnv, "utf8")).mapa;
  const mapa = new Map([...app, ...ops]);
  let identidade = {};
  try {
    identidade = JSON.parse(fs.readFileSync(ctx.caminhos.identidade, "utf8"));
  } catch {
    // A prova abaixo recusa a ausência de identidade.
  }
  return {
    ...(ctx.ambienteBase ?? {}),
    ...Object.fromEntries(mapa),
    ...ambienteBackup(ctx),
    SERVIDOR_ALVO_CHAVE: mapa.get("SERVIDOR_ALVO_CHAVE") || identidade.trava || "",
    BACKUP_BANCO_VERIFICADO:
      mapa.get("BACKUP_BANCO_VERIFICADO") || mapa.get("POSTGRES_DB") || "frequencia",
    DATABASE_SCHEMA: mapa.get("DATABASE_SCHEMA") || "public",
    ESTADO_DIR: ctx.caminhos.estadoDir,
    BACKUP_BANCO_DIR: ctx.caminhos.backupBancoDir,
  };
}

function formatoBackup(ctx) {
  try {
    return JSON.parse(
      fs.readFileSync(path.join(ctx.caminhos.estadoDir, "formato-backup.json"), "utf8"),
    ).formato;
  } catch {
    return "";
  }
}

function lerPonteiroProduzido(ctx, obrigatorio = false) {
  const caminho = path.join(ctx.caminhos.estadoDir, "ultimo-backup.json");
  let dados;
  try {
    dados = JSON.parse(fs.readFileSync(caminho, "utf8"));
  } catch {
    if (obrigatorio)
      throw falha("E_BACKUP", "O produtor não informou o conjunto produzido nesta execução.", {
        documentacao: "docs/instalador.md#backup",
      });
    return null;
  }
  if (
    typeof dados.recibo !== "string" ||
    !PADRAO_RECIBO.test(dados.recibo) ||
    typeof dados.arquivo !== "string" ||
    path.basename(dados.arquivo) !== dados.arquivo ||
    !/^[a-f0-9]{64}$/.test(dados.sha256 ?? "")
  ) {
    if (obrigatorio)
      throw falha("E_BACKUP", "O produtor não informou o conjunto produzido nesta execução.", {
        documentacao: "docs/instalador.md#backup",
      });
    return null;
  }
  return dados;
}

function conferirOficial(ctx, recibo, reciboSha256) {
  const conferencia = executarEtapa(
    ctx,
    "bash",
    [
      path.join(ctx.caminhos.appDir, "scripts", "servidor", "backup-banco.sh"),
      "--verificar",
      "--recibo",
      recibo,
      "--recibo-sha256",
      reciboSha256,
    ],
    { timeout: 120000, env: ambienteBackup(ctx) },
  );
  if (conferencia.status !== 0) {
    const detalhe = String(conferencia.stderr ?? "").trim();
    throw falha("E_BACKUP", "O recibo do backup não passou na conferência de integridade.", {
      dica: detalhe
        ? `A conferência oficial recusou o conjunto: ${detalhe}`
        : "Preserve os artefatos e revise o catálogo de recibos.",
      documentacao: "docs/instalador.md#backup",
    });
  }
}

function verificarRecibo(ctx, exigirProduzido = false) {
  const ambiente = ambienteProva(ctx);
  const produzido = lerPonteiroProduzido(ctx, exigirProduzido);
  let conferenciaFeita = false;
  if (typeof produzido?.alvo === "string" && produzido.alvo) {
    ambiente.SERVIDOR_ALVO_CHAVE = produzido.alvo;
  }
  if (typeof produzido?.banco === "string" && produzido.banco) {
    ambiente.BACKUP_BANCO_VERIFICADO = produzido.banco;
  }
  if (ambiente.BACKUP_MODO === "url" && !(typeof produzido?.alvo === "string" && produzido.alvo)) {
    const bruto = (() => {
      try {
        return JSON.parse(
          fs.readFileSync(path.join(ctx.caminhos.estadoDir, "ultimo-backup.json"), "utf8"),
        );
      } catch {
        return null;
      }
    })();
    if (typeof bruto?.recibo === "string" && PADRAO_RECIBO.test(bruto.recibo)) {
      const caminhoRecibo = path.join(ctx.caminhos.backupBancoDir, bruto.recibo);
      try {
        const reciboSha256 = sha256Arquivo(caminhoRecibo);
        conferirOficial(ctx, bruto.recibo, reciboSha256);
        conferenciaFeita = true;
        const escopo = JSON.parse(fs.readFileSync(caminhoRecibo, "utf8")).escopo;
        if (typeof escopo?.alvo === "string" && escopo.alvo)
          ambiente.SERVIDOR_ALVO_CHAVE = escopo.alvo;
        if (typeof escopo?.banco === "string" && escopo.banco)
          ambiente.BACKUP_BANCO_VERIFICADO = escopo.banco;
      } catch (erro) {
        if (erro instanceof Error && erro.codigo === "E_BACKUP") throw erro;
        // A prova abaixo recusa a ausência de identidade.
      }
    }
  }
  const argumentos = [
    path.join(ctx.caminhos.appDir, "scripts", "servidor", "backup-compat.mjs"),
    "provar",
    "--legado",
  ];
  if (produzido) argumentos.push("--conjunto", produzido.recibo.replace(/\.confirmado\.json$/, ""));
  const prova = executarEtapa(ctx, "node", argumentos, { timeout: 120000, env: ambiente });
  if (prova.status !== 0) {
    const detalhe = String(prova.stderr ?? "").trim();
    throw falha(
      "E_BACKUP",
      "O backup não passou na prova de checksum, integridade e formato configurado.",
      {
        dica: detalhe
          ? `A prova recusou o conjunto: ${detalhe}`
          : "Confira o formato de backup, o catálogo de recibos e os artefatos locais.",
        documentacao: "docs/instalador.md#backup",
      },
    );
  }
  let dados;
  try {
    dados = JSON.parse(String(prova.stdout ?? ""));
  } catch {
    throw falha("E_BACKUP", "A prova do backup não produziu JSON válido.", {
      documentacao: "docs/instalador.md#backup",
    });
  }
  const recibo = String(dados.recibo ?? "");
  const arquivo = String(dados.arquivo ?? "");
  const sha256 = String(dados.sha256 ?? "");
  if (
    produzido &&
    (recibo !== produzido.recibo || arquivo !== produzido.arquivo || sha256 !== produzido.sha256)
  ) {
    throw falha("E_BACKUP", "A prova devolveu conjunto diferente do produzido.", {
      documentacao: "docs/instalador.md#backup",
    });
  }
  if (
    !PADRAO_RECIBO.test(recibo) ||
    !arquivo ||
    path.basename(arquivo) !== arquivo ||
    !/^[a-f0-9]{64}$/.test(sha256)
  ) {
    throw falha("E_BACKUP", "A prova do backup não informa recibo, arquivo e checksum válidos.", {
      documentacao: "docs/instalador.md#backup",
    });
  }
  if (!conferenciaFeita) conferirOficial(ctx, recibo, String(dados.reciboSha256 ?? ""));
  return {
    recibo,
    arquivo,
    sha256,
    verificadoEm: ctx.agora(),
    remoto: Boolean(ambiente.BACKUP_REMOTO),
  };
}

export function revalidar(ctx) {
  if (formatoBackup(ctx) === "go") {
    throw falha(
      "E_BACKUP",
      "O instalador ainda não produz o formato Go; mantenha o formato legado.",
      {
        documentacao: "docs/instalador.md#backup",
      },
    );
  }
  const conferido = verificarRecibo(ctx, false);
  ctx.backupInfo = conferido;
  return {
    estado: "concluida",
    acoes: [acao("Revalida o primeiro backup já confirmado", null, false)],
    avisos: [],
    detalhes: { semMudancas: true, backup: true, ...conferido },
  };
}

export function executar(ctx) {
  if (formatoBackup(ctx) === "go") {
    throw falha(
      "E_BACKUP",
      "O instalador ainda não produz o formato Go; mantenha o formato legado.",
      {
        documentacao: "docs/instalador.md#backup",
      },
    );
  }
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
  if (ctx.estado?.backup?.verificadoEm && !ctx.forcar) {
    return revalidar(ctx);
  }
  const resultado = executarEtapa(
    ctx,
    "bash",
    [path.join(ctx.caminhos.appDir, "scripts", "servidor", "backup-banco.sh")],
    { timeout: 3600000, env: ambienteBackup(ctx) },
  );
  if (resultado.status !== 0) {
    throw falha("E_BACKUP", "O primeiro backup falhou.", {
      dica: "Confira a cifra, a chave pública, o espaço e o destino remoto.",
      documentacao: "docs/instalador.md#backup",
    });
  }
  const conferido = verificarRecibo(ctx, true);
  ctx.backupInfo = conferido;
  return {
    estado: "concluida",
    acoes: [
      acao("Executa o primeiro backup do banco", "scripts/servidor/backup-banco.sh", true),
      acao("Confere o recibo, o checksum e o ponteiro do backup", null, false),
    ],
    avisos: [],
    detalhes: {
      semMudancas: false,
      backup: true,
      recibo: conferido.recibo,
      arquivo: conferido.arquivo,
      sha256: conferido.sha256,
      verificadoEm: conferido.verificadoEm,
      remoto: conferido.remoto,
    },
  };
}
