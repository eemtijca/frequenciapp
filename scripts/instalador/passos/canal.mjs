// Módulo interno do comando canal: valida alvo, migrações, backup, atualização e ambiente.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lerEstadoAtualizador } from "../estado.mjs";
import {
  extrairConjuntoProduzido,
  formatoConfigurado,
  produtorSuportaPar,
  verificadorSuportaRecibo,
} from "../../servidor/backup-compat.mjs";
import {
  ambienteBackup,
  atualizarEnv,
  executarEtapa,
  falha,
  gravarArquivoPrivado,
  lerEnv,
  sha256Arquivo,
} from "./contexto.mjs";

export const id = "canal";
export const titulo = "Troca o canal de atualização com backup e validação";
export const limiteSegundos = 7200;

const PADRAO_RECIBO = /^frequenciapp-\d{8}T\d{6}Z-[a-f0-9]{8}\.confirmado\.json$/;
const CABECALHO_OPS =
  "# FrequenciApp. Ambiente operacional gerado pelo instalador. Não editar à mão.\n# Este arquivo contém configuração do host e deve permanecer com modo 600.";

function executarGit(ctx, argumentos, timeout = 15000) {
  return executarEtapa(ctx, "git", ["-C", ctx.caminhos.appDir, ...argumentos], { timeout });
}

// Resolve uma tag ou referência segura para o commit completo.
export function resolverCommit(ctx, referencia) {
  if (!referencia || !/^[A-Za-z0-9._/-]+$/.test(referencia) || referencia.startsWith("-")) {
    return "";
  }
  const resultado = executarGit(ctx, ["rev-parse", "--verify", `${referencia}^{commit}`]);
  return resultado.status === 0 ? String(resultado.stdout).trim() : "";
}

// Classifica a relação entre o commit instalado e o commit alvo.
export function classificarAncestralidade(ctx, commitAtual, commitAlvo) {
  if (!commitAtual || !commitAlvo) return "sem-relacao";
  const alvoContemAtual =
    executarGit(ctx, ["merge-base", "--is-ancestor", commitAtual, commitAlvo]).status === 0;
  const atualContemAlvo =
    executarGit(ctx, ["merge-base", "--is-ancestor", commitAlvo, commitAtual]).status === 0;
  if (alvoContemAtual && atualContemAlvo) return "igual";
  if (alvoContemAtual) return "ascendente";
  if (atualContemAlvo) return "descendente";
  return "sem-relacao";
}

// Lista os diretórios de migração de um commit, sem depender do checkout atual.
export function listarMigracoes(ctx, commit) {
  const resultado = executarGit(ctx, [
    "ls-tree",
    "-r",
    "--name-only",
    commit,
    "--",
    "prisma/migrations",
  ]);
  if (resultado.status !== 0) return null;
  const migracoes = new Set();
  for (const linha of String(resultado.stdout).split(/\r?\n/)) {
    const partes = linha.split("/");
    if (partes.length < 3) continue;
    if (partes[0] !== "prisma" || partes[1] !== "migrations") continue;
    if (/^\d+_/.test(partes[2])) migracoes.add(partes[2]);
  }
  return [...migracoes].sort();
}

// Compara as migrações do commit instalado com as do alvo.
export function compararMigracoes(ctx, commitAtual, commitAlvo) {
  const atuais = listarMigracoes(ctx, commitAtual);
  const alvo = listarMigracoes(ctx, commitAlvo);
  if (!atuais || !alvo) {
    throw falha("E_CANAL", "Não foi possível ler as migrações do commit alvo.", {
      dica: "Confira o histórico de migrações e repita a troca de canal.",
      documentacao: "docs/instalador.md#migrações-incompatíveis",
    });
  }
  const removidas = atuais.filter((migracao) => !alvo.includes(migracao));
  const novas = alvo.filter((migracao) => !atuais.includes(migracao));
  return { compativel: removidas.length === 0, removidas, novas };
}

// Calcula o sha256 do migrar.mjs de um commit a partir do blob do Git.
export function hashMigradorCommit(ctx, commit) {
  const conteudo = ctx.lerBlob(commit, "docker/app/migrar.mjs");
  if (!conteudo) return null;
  return crypto.createHash("sha256").update(conteudo).digest("hex");
}

// Lê marcadores de operação incerta que impedem downgrade.
export function lerMarcadoresIncerto(ctx) {
  const motivos = [];
  let estadoIncerto = false;
  let journalIncerto = false;
  const falhaCaminho = path.join(ctx.caminhos.estadoDir, "falha.json");
  try {
    const informacao = fs.lstatSync(falhaCaminho);
    if (!informacao.isSymbolicLink() && informacao.isFile() && informacao.size <= 1024 * 1024) {
      let dados = null;
      try {
        dados = JSON.parse(fs.readFileSync(falhaCaminho, "utf8"));
      } catch {
        dados = null;
      }
      const semMigracao = dados?.migracoesPossivelmenteAplicadas === false;
      if (!semMigracao) {
        estadoIncerto = true;
        motivos.push("Há falha anterior com migração possivelmente aplicada.");
      }
    }
  } catch (erro) {
    if (erro.code !== "ENOENT") {
      estadoIncerto = true;
      motivos.push("Não foi possível ler o marcador de falha anterior.");
    }
  }
  const andamento = path.join(ctx.caminhos.estadoDir, "atualizacao-em-andamento.json");
  if (fs.existsSync(andamento)) {
    journalIncerto = true;
    motivos.push("Há atualização em andamento registrada pelo controlador.");
  }
  const journal = path.join(ctx.caminhos.estadoDir, "journal");
  try {
    for (const nome of fs.readdirSync(journal).slice(0, 64)) {
      if (/incerto/i.test(nome)) {
        journalIncerto = true;
        motivos.push("Há registro incerto no journal do controlador.");
        break;
      }
      const caminho = path.join(journal, nome);
      try {
        const informacao = fs.lstatSync(caminho);
        if (!informacao.isFile() || informacao.size > 64 * 1024) continue;
        const texto = fs.readFileSync(caminho, "utf8");
        if (/"incerto"\s*:\s*true|"estado"\s*:\s*"incerto"/i.test(texto)) {
          journalIncerto = true;
          motivos.push("Há registro incerto no journal do controlador.");
          break;
        }
      } catch {
        // Registro ilegível não é tratado como incerto sem marcador explícito.
      }
    }
  } catch (erro) {
    if (erro.code !== "ENOENT") {
      journalIncerto = true;
      motivos.push("Não foi possível ler o journal do controlador.");
    }
  }
  return { estadoIncerto, journalIncerto, motivos };
}

function lerOps(ctx) {
  try {
    return lerEnv(fs.readFileSync(ctx.caminhos.opsEnv, "utf8")).mapa;
  } catch {
    return new Map();
  }
}

function ambienteProvaCanal(ctx, estadoDir, backupDir) {
  const ops = lerOps(ctx);
  let identidade = {};
  try {
    identidade = JSON.parse(fs.readFileSync(ctx.caminhos.identidade, "utf8"));
  } catch {}
  return {
    ...ambienteBackup(ctx),
    SERVIDOR_ALVO_CHAVE: ops.get("SERVIDOR_ALVO_CHAVE") || identidade.trava || "",
    BACKUP_BANCO_VERIFICADO:
      ops.get("BACKUP_BANCO_VERIFICADO") || ops.get("POSTGRES_DB") || "frequencia",
    DATABASE_SCHEMA: ops.get("DATABASE_SCHEMA") || "public",
    ESTADO_DIR: estadoDir,
    BACKUP_BANCO_DIR: backupDir,
  };
}

function lerReciboSelecionado(ctx, backupDir, nomeRecibo) {
  const caminho = path.join(backupDir, nomeRecibo);
  let recibo;
  try {
    recibo = JSON.parse(fs.readFileSync(caminho, "utf8"));
  } catch {
    throw falha("E_BACKUP", "O recibo do backup selecionado não foi encontrado.", {
      documentacao: "docs/instalador.md#backup",
    });
  }
  const dump = (recibo.artefatos ?? []).find(
    (a) => a.nome === `${recibo.base}.dump.${recibo.criptografia}`,
  );
  if (!dump || recibo.base + ".confirmado.json" !== nomeRecibo) {
    throw falha("E_BACKUP", "O recibo selecionado não informa o dump do conjunto.", {
      documentacao: "docs/instalador.md#backup",
    });
  }
  return {
    recibo: nomeRecibo,
    reciboSha256: sha256Arquivo(caminho),
    arquivo: dump.nome,
    sha256: dump.sha256,
  };
}

function selecionarHistorico(ctx, estadoDir, backupDir) {
  const registrado = ctx.estado?.backup?.ultimoRecibo;
  if (typeof registrado === "string" && PADRAO_RECIBO.test(registrado)) {
    return lerReciboSelecionado(ctx, backupDir, registrado);
  }
  const prova = executarEtapa(
    ctx,
    "node",
    [
      fileURLToPath(new URL("../../servidor/backup-compat.mjs", import.meta.url)),
      "provar",
      "--legado",
    ],
    { timeout: 120000, env: ambienteProvaCanal(ctx, estadoDir, backupDir) },
  );
  if (prova.status !== 0) {
    const detalhe = String(prova.stderr ?? "").trim();
    throw falha("E_BACKUP", "Nenhum conjunto confirmado foi encontrado no catálogo.", {
      dica: detalhe
        ? `A prova recusou o conjunto: ${detalhe}`
        : "Confira o formato de backup, o catálogo de recibos e os artefatos locais.",
      documentacao: "docs/instalador.md#backup",
    });
  }
  let dados;
  try {
    dados = JSON.parse(String(prova.stdout ?? ""));
  } catch {
    throw falha("E_BACKUP", "A prova do backup não produziu JSON válido.", {
      documentacao: "docs/instalador.md#backup",
    });
  }
  return {
    recibo: String(dados.recibo ?? ""),
    reciboSha256: String(dados.reciboSha256 ?? ""),
    arquivo: String(dados.arquivo ?? ""),
    sha256: String(dados.sha256 ?? ""),
  };
}

function conferirReciboBackup(ctx, somenteLeitura = false, produzido = null) {
  const ops = lerOps(ctx);
  const estadoDir = String(ops.get("ESTADO_DIR") ?? "") || ctx.caminhos.estadoDir;
  const backupDir = String(ops.get("BACKUP_BANCO_DIR") ?? "") || ctx.caminhos.backupBancoDir;
  const script = path.join(ctx.caminhos.appDir, "scripts", "servidor", "backup-banco.sh");
  if (!verificadorSuportaRecibo(script)) {
    throw falha(
      "E_BACKUP",
      "A fonte instalada não suporta a conferência explícita do recibo; atualize a instalação a partir da fonte nova antes de repetir.",
      { documentacao: "docs/instalador.md#backup" },
    );
  }
  const selecionado = produzido ?? selecionarHistorico(ctx, estadoDir, backupDir);
  const recibo = String(selecionado.recibo ?? "");
  const arquivo = String(selecionado.arquivo ?? "");
  const sha256 = String(selecionado.sha256 ?? "");
  if (!PADRAO_RECIBO.test(recibo)) {
    throw falha("E_BACKUP", "O recibo do backup não segue o formato confirmado.", {
      documentacao: "docs/instalador.md#backup",
    });
  }
  if (!arquivo || path.basename(arquivo) !== arquivo) {
    throw falha("E_BACKUP", "O conjunto selecionado não informa um arquivo local válido.", {
      documentacao: "docs/instalador.md#backup",
    });
  }
  if (!/^[a-f0-9]{64}$/.test(sha256)) {
    throw falha("E_BACKUP", "O conjunto selecionado não informa um checksum válido.", {
      documentacao: "docs/instalador.md#backup",
    });
  }
  const local = path.join(backupDir, arquivo);
  if (!fs.existsSync(local)) {
    throw falha("E_BACKUP", "O arquivo de backup não foi encontrado no diretório local.", {
      documentacao: "docs/instalador.md#backup",
    });
  }
  if (sha256Arquivo(local) !== sha256) {
    throw falha("E_BACKUP", "O checksum do arquivo de backup não confere.", {
      dica: "Preserve os arquivos e revise o backup antes de continuar.",
      documentacao: "docs/instalador.md#backup",
    });
  }
  const caminhoRecibo = path.join(backupDir, recibo);
  if (!fs.existsSync(caminhoRecibo) && !fs.existsSync(path.join(estadoDir, "recibos", recibo))) {
    throw falha("E_BACKUP", "O arquivo de recibo do backup não foi encontrado.", {
      documentacao: "docs/instalador.md#backup",
    });
  }
  let reciboSha256 = selecionado.reciboSha256;
  try {
    const atual = sha256Arquivo(caminhoRecibo);
    if (!reciboSha256) reciboSha256 = atual;
    else if (atual !== reciboSha256) {
      throw falha("E_BACKUP", "O recibo local diverge do hash selecionado.", {
        documentacao: "docs/instalador.md#backup",
      });
    }
  } catch (erro) {
    if (erro instanceof Error && erro.codigo === "E_BACKUP") throw erro;
    throw falha("E_BACKUP", "O arquivo de recibo do backup não foi encontrado.", {
      documentacao: "docs/instalador.md#backup",
    });
  }
  const argumentos = ["--verificar", "--recibo", recibo, "--recibo-sha256", reciboSha256];
  if (somenteLeitura) argumentos.push("--sem-escrita");
  const conferencia = executarEtapa(ctx, "bash", [script, ...argumentos], {
    timeout: 120000,
    env: ambienteBackup(ctx),
    ambienteExclusivo: true,
  });
  if (conferencia.status !== 0) {
    throw falha("E_BACKUP", "O recibo do backup não passou na conferência de integridade.", {
      dica: "Preserve os artefatos e revise o catálogo de recibos.",
      documentacao: "docs/instalador.md#backup",
    });
  }
  const remoto = String(ops.get("BACKUP_REMOTO") ?? "");
  return {
    recibo,
    reciboSha256,
    arquivo,
    sha256,
    verificadoEm: ctx.agora(),
    remoto: Boolean(remoto),
  };
}

// Confere o último backup confirmado sem executar uma cópia nova.
function exigirFormatoLegado(ctx) {
  if (formatoConfigurado(ctx.caminhos.estadoDir) === "go") {
    throw falha("E_BACKUP", "A troca de canal legada ainda não aceita conjunto Go.", {
      dica: "Use o comando Go documentado para backup e restauração antes de trocar o canal.",
      documentacao: "docs/instalador.md#backup",
    });
  }
}

export function conferirBackupExistente(ctx) {
  exigirFormatoLegado(ctx);
  return conferirReciboBackup(ctx, true);
}

// Executa um backup novo e confirma o recibo antes da troca de canal.
export function executarBackupConfirmado(ctx) {
  exigirFormatoLegado(ctx);
  const script = path.join(ctx.caminhos.appDir, "scripts", "servidor", "backup-banco.sh");
  if (!produtorSuportaPar(script)) {
    throw falha(
      "E_BACKUP",
      "A fonte instalada é anterior ao contrato do conjunto produzido; atualize a instalação a partir da fonte nova antes de repetir a troca.",
      { documentacao: "docs/instalador.md#backup" },
    );
  }
  const resultado = executarEtapa(ctx, "bash", [script], { timeout: 3600000 });
  if (resultado.status !== 0) {
    throw falha("E_BACKUP", "O backup anterior à troca de canal falhou.", {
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
  return conferirReciboBackup(ctx, false, produzido);
}

// Delega a atualização ao atualizar.sh no modo do canal e confere o estado gravado.
export function delegarAtualizacao(ctx, alvo) {
  const script = path.join(ctx.caminhos.appDir, "scripts", "servidor", "atualizar.sh");
  const argumentos = [script, "--modo", alvo.canal];
  if (alvo.permitirMigracoes) argumentos.push("--permitir-migracoes");
  const resultado = executarEtapa(ctx, "bash", argumentos, {
    timeout: 7200000,
    env: {
      INSTALADOR_ALVO_COMMIT: alvo.commit,
      INSTALADOR_ALVO_TAG: alvo.tag,
      INSTALADOR_ALVO_IMAGEM: alvo.imagem,
      INSTALADOR_ALVO_IMAGEM_BACKUP: alvo.imagemBackup,
    },
  });
  if (resultado.status !== 0) {
    throw falha("E_CANAL", "A atualização do canal não terminou com sucesso.", {
      dica: "Confira o log do atualizar.sh, a saúde e o estado antes de repetir.",
      documentacao: "docs/instalador.md#troca-de-canal",
    });
  }
  const estadoAtualizador = lerEstadoAtualizador({ raiz: ctx.raiz });
  if (!estadoAtualizador.presente || !estadoAtualizador.estado) {
    throw falha("E_CANAL", "O atualizador terminou sem gravar um estado válido.", {
      dica: "Confira o estado em /var/lib/frequenciapp/estado.json.",
      documentacao: "docs/instalador.md#troca-de-canal",
    });
  }
  if (estadoAtualizador.estado.commit !== alvo.commit) {
    throw falha("E_CANAL", "O atualizador aplicou um commit diferente do alvo escolhido.", {
      dica: "Confira a tag estável disponível e repita a troca com a tag aplicada.",
      documentacao: "docs/instalador.md#troca-de-canal",
    });
  }
  if (alvo.canal === "release" && estadoAtualizador.estado.modo !== "release") {
    throw falha("E_CANAL", "O atualizador registrou um modo diferente do canal escolhido.", {
      dica: "Confira o modo do atualizar.sh e o estado gravado.",
      documentacao: "docs/instalador.md#troca-de-canal",
    });
  }
  return estadoAtualizador.estado;
}

// Atualiza as chaves gerenciadas do ops.env depois de uma troca aplicada.
export function atualizarOpsEnv(ctx, alvo) {
  let existente;
  try {
    existente = fs.readFileSync(ctx.caminhos.opsEnv, "utf8");
  } catch {
    throw falha("E_VALIDACAO", "O arquivo ops.env da instalação não foi encontrado.", {
      dica: "Execute o aplicar do perfil antes de trocar o canal.",
      documentacao: "docs/instalador.md#estado-durável",
    });
  }
  const desejado = new Map([
    ["ATUALIZAR_MODO", alvo.canal],
    ["ATUALIZAR_REF", "origin/main"],
    ["ATUALIZAR_PERMITIR_MIGRACOES", "false"],
    ["APP_IMAGEM", `${alvo.imagem}@${alvo.digest}`],
  ]);
  const resultado = atualizarEnv(existente, desejado, CABECALHO_OPS);
  if (resultado.alterou) {
    gravarArquivoPrivado(ctx.caminhos.opsEnv, resultado.texto, ctx.gravarArquivoAtomico);
  }
  return { alterou: resultado.alterou, caminho: ctx.caminhos.opsEnv };
}
