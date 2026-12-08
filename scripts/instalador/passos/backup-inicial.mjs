// Etapa de backup inicial: executa, verifica o recibo e grava o ponteiro do último backup.
import fs from "node:fs";
import path from "node:path";
import { acao, ambienteBackup, avisoEtapa, executarEtapa, falha, lerEnv } from "./contexto.mjs";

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

function verificarRecibo(ctx) {
  const ambiente = ambienteProva(ctx);
  const argumentos = [
    path.join(ctx.caminhos.appDir, "scripts", "servidor", "backup-compat.mjs"),
    "provar",
    "--legado",
  ];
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
    !PADRAO_RECIBO.test(recibo) ||
    !arquivo ||
    path.basename(arquivo) !== arquivo ||
    !/^[a-f0-9]{64}$/.test(sha256)
  ) {
    throw falha("E_BACKUP", "A prova do backup não informa recibo, arquivo e checksum válidos.", {
      documentacao: "docs/instalador.md#backup",
    });
  }
  if (dados.formato === "legado") {
    const conferencia = executarEtapa(
      ctx,
      "bash",
      [
        path.join(ctx.caminhos.appDir, "scripts", "servidor", "backup-banco.sh"),
        "--verificar",
        "--recibo",
        recibo,
        "--recibo-sha256",
        String(dados.reciboSha256 ?? ""),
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
  return {
    recibo,
    arquivo,
    sha256,
    verificadoEm: ctx.agora(),
    remoto: Boolean(ambiente.BACKUP_REMOTO),
  };
}

// Confere o conjunto atual sem produzir outro dump, inclusive nas retomadas posteriores.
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
  const conferido = verificarRecibo(ctx);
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
  const conferido = verificarRecibo(ctx);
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
