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
import {
  exigirContratoProdutorVerificador,
  exigirContratoVerificador,
  extrairConjuntoProduzido,
} from "../../servidor/backup-compat.mjs";
import { validarIdentidadeBanco } from "../../servidor/validar-banco.mjs";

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

function conferirOficial(ctx, recibo, reciboSha256) {
  const script = path.join(ctx.caminhos.appDir, "scripts", "servidor", "backup-banco.sh");
  try {
    exigirContratoVerificador(script);
  } catch (erro) {
    throw falha("E_BACKUP", erro.message, { documentacao: "docs/instalador.md#backup" });
  }
  const conferencia = executarEtapa(
    ctx,
    "bash",
    [script, "--verificar", "--recibo", recibo, "--recibo-sha256", reciboSha256],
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

// Ambiente limpo do libpq para a observação URL, sem URL em argv nem segredo
// fora das variáveis destinadas a ele (mesmo mapeamento do produtor).
function ambientePsqlUrl(ambiente) {
  const mapa = new Map([
    ["host", "PGHOST"],
    ["port", "PGPORT"],
    ["dbname", "PGDATABASE"],
    ["user", "PGUSER"],
    ["sslmode", "PGSSLMODE"],
    ["application_name", "PGAPPNAME"],
    ["connect_timeout", "PGCONNECT_TIMEOUT"],
    ["options", "PGOPTIONS"],
    ["target_session_attrs", "PGTARGETSESSIONATTRS"],
  ]);
  const url = new URL(ambiente.BACKUP_DATABASE_URL || ambiente.DIRECT_URL || "");
  const campos = new Map([
    ["host", decodeURIComponent(url.hostname.replace(/^\[|\]$/g, ""))],
    ["port", url.port || "5432"],
    ["dbname", decodeURIComponent(url.pathname.slice(1))],
  ]);
  if (url.username) campos.set("user", decodeURIComponent(url.username));
  // Mesmo contrato do produtor: password sai dos campos/libpq e vai só para
  // PGPASSWORD; na query, ela prevalece sobre a do userinfo.
  let senha = url.password ? decodeURIComponent(url.password) : "";
  url.search = url.search.replaceAll("+", "%2B");
  for (const [chave, valor] of url.searchParams) {
    if (chave === "schema") continue;
    if (chave === "password") {
      senha = valor;
      continue;
    }
    if (chave === "ssl" && valor === "true") campos.set("sslmode", "require");
    else campos.set(chave, valor);
  }
  const limpo = {
    PATH: ambiente.PATH ?? "",
    HOME: ambiente.HOME ?? "/tmp",
  };
  for (const [chave, valor] of campos) {
    const nome = mapa.get(chave);
    if (!nome || /[\r\n\0]/.test(valor) || valor !== valor.trimEnd()) {
      throw new Error("parâmetro de conexão URL inválido");
    }
    limpo[nome] = valor;
  }
  if (senha) limpo.PGPASSWORD = senha;
  if (!limpo.PGHOST || !limpo.PGDATABASE) throw new Error("conexão URL incompleta");
  return limpo;
}

// Comprova banco e cluster efetivos da conexão URL. A configuração
// interpretada (validarIdentidadeBanco) só fornece o banco esperado; quem
// comprova o cluster conectado é a observação sobre a conexão.
function observarEscopoUrl(ctx, ambiente) {
  const especifico = () =>
    falha(
      "E_BACKUP",
      "Não foi possível comprovar a identidade do banco URL para retomar o backup sem conjunto registrado; confira a conexão somente leitura e repita a retomada.",
      { documentacao: "docs/instalador.md#backup" },
    );
  let esperado;
  let envLimpo;
  try {
    esperado = validarIdentidadeBanco(ambiente).database;
    envLimpo = ambientePsqlUrl(ambiente);
  } catch {
    throw especifico();
  }
  // Banco e cluster numa única sessão, numa resposta estruturada.
  const consulta = executarEtapa(
    ctx,
    "psql",
    [
      "-X",
      "-v",
      "ON_ERROR_STOP=1",
      "-tAc",
      "SELECT json_build_object('banco', current_database(), 'cluster', system_identifier::text)::text FROM pg_control_system();",
    ],
    { timeout: 120000, env: envLimpo, ambienteExclusivo: true },
  );
  let observado;
  try {
    observado = JSON.parse(String(consulta.stdout).trim());
  } catch {
    throw especifico();
  }
  if (
    consulta.status !== 0 ||
    observado?.banco !== esperado ||
    typeof observado?.cluster !== "string" ||
    !/^[1-9][0-9]{0,19}$/.test(observado.cluster)
  )
    throw especifico();
  return { alvo: `url-cluster-${observado.cluster}`, banco: esperado };
}

function verificarRecibo(ctx, produzido = null) {
  const ambiente = ambienteProva(ctx);
  const produzidoEntrada = produzido;
  if (!produzido) {
    const registrado = ctx.estado?.backup?.ultimoRecibo;
    if (typeof registrado === "string" && PADRAO_RECIBO.test(registrado)) {
      produzido = { recibo: registrado };
    }
  }
  // Sem produção nesta tentativa e sem registrado utilizável, o escopo URL
  // é resolvido pela observação da conexão antes de selecionar no catálogo.
  // Com registrado utilizável, a derivação conferida abaixo permanece como está.
  if (ambiente.BACKUP_MODO === "url" && !produzidoEntrada && !produzido) {
    const observado = observarEscopoUrl(ctx, ambiente);
    ambiente.SERVIDOR_ALVO_CHAVE = observado.alvo;
    ambiente.BACKUP_BANCO_VERIFICADO = observado.banco;
  }
  let conferenciaFeita = null;
  if (produzido?.alvo) ambiente.SERVIDOR_ALVO_CHAVE = produzido.alvo;
  if (produzido?.banco) ambiente.BACKUP_BANCO_VERIFICADO = produzido.banco;
  if (ambiente.BACKUP_MODO === "url" && !produzido?.alvo && produzido?.recibo) {
    const caminhoRecibo = path.join(ctx.caminhos.backupBancoDir, produzido.recibo);
    try {
      const reciboSha256 = sha256Arquivo(caminhoRecibo);
      conferirOficial(ctx, produzido.recibo, reciboSha256);
      conferenciaFeita = { recibo: produzido.recibo, reciboSha256 };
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
    (recibo !== produzido.recibo ||
      (produzido.arquivo && arquivo !== produzido.arquivo) ||
      (produzido.sha256 && sha256 !== produzido.sha256) ||
      (produzido.reciboSha256 && dados.reciboSha256 !== produzido.reciboSha256))
  ) {
    throw falha("E_BACKUP", "A prova devolveu conjunto diferente do produzido.", {
      documentacao: "docs/instalador.md#backup",
    });
  }
  if (conferenciaFeita) {
    if (
      recibo !== conferenciaFeita.recibo ||
      dados.reciboSha256 !== conferenciaFeita.reciboSha256
    ) {
      throw falha("E_BACKUP", "A prova devolveu conjunto diferente do confirmado na retomada.", {
        documentacao: "docs/instalador.md#backup",
      });
    }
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
      "O formato Go não está disponível nesta revisão; o produtor Go foi removido e não há fallback. Mantenha o formato legado.",
      {
        documentacao: "docs/instalador.md#backup",
      },
    );
  }
  const conferido = verificarRecibo(ctx, null);
  ctx.backupInfo = conferido;
  return {
    estado: "concluida",
    acoes: [acao("Revalida o primeiro backup já confirmado", null, false)],
    avisos: [],
    detalhes: { semMudancas: true, backup: true, ...conferido },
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
  if (formatoBackup(ctx) === "go") {
    throw falha(
      "E_BACKUP",
      "O formato Go não está disponível nesta revisão; o produtor Go foi removido e não há fallback. Mantenha o formato legado.",
      {
        documentacao: "docs/instalador.md#backup",
      },
    );
  }
  if (ctx.estado?.backup?.verificadoEm && !ctx.forcar) {
    return revalidar(ctx);
  }
  const scriptProdutor = path.join(ctx.caminhos.appDir, "scripts", "servidor", "backup-banco.sh");
  try {
    exigirContratoProdutorVerificador(scriptProdutor);
  } catch (erro) {
    throw falha("E_BACKUP", erro.message, { documentacao: "docs/instalador.md#backup" });
  }
  const resultado = executarEtapa(ctx, "bash", [scriptProdutor], {
    timeout: 3600000,
    env: ambienteBackup(ctx),
  });
  if (resultado.status !== 0) {
    throw falha("E_BACKUP", "O primeiro backup falhou.", {
      dica: "Confira a cifra, a chave pública, o espaço e o destino remoto.",
      documentacao: "docs/instalador.md#backup",
    });
  }
  const produzido = extrairConjuntoProduzido(resultado.stdout);
  if (!produzido) {
    throw falha("E_BACKUP", "O produtor não informou o conjunto produzido nesta execução.", {
      documentacao: "docs/instalador.md#backup",
    });
  }
  const conferido = verificarRecibo(ctx, produzido);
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
