// Fornece uma prova normalizada de backup legado ou Go sem ler o ponteiro como autoridade.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { validarRecibo, conferirArtefatos } from "./recibos.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const FORMATO = /^(legado|go)$/;
const BASE = /^frequenciapp-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{8}$/;
const LIMITE_MEMBRO_REMOTO_MB_PADRAO = 65536;

function falhar(mensagem) {
  const erro = new Error(mensagem);
  erro.codigo = "backup_invalido";
  throw erro;
}

function diretorioProtegido(dir) {
  const s = fs.lstatSync(dir);
  if (s.isSymbolicLink() || !s.isDirectory() || (s.mode & 0o022) !== 0) {
    falhar("Diretório de backup permite escrita por outro ator.");
  }
  return s;
}

function privado(arquivo, tipo = "arquivo") {
  let s;
  try {
    s = fs.lstatSync(arquivo);
  } catch {
    falhar(`Formato de backup ausente: ${arquivo}`);
  }
  if (
    s.isSymbolicLink() ||
    (tipo === "arquivo" ? !s.isFile() : !s.isDirectory()) ||
    (s.uid !== process.getuid() && process.getuid() !== 0) ||
    (s.mode & 0o077) !== 0
  ) {
    falhar("Formato de backup precisa ser arquivo privado do usuário.");
  }
  return s;
}

function lerFormato(estadoDir) {
  const arquivo = path.join(estadoDir, "formato-backup.json");
  let bytes;
  try {
    privado(arquivo);
    bytes = fs.readFileSync(arquivo);
  } catch {
    falhar(`Formato de backup ausente: ${arquivo}`);
  }
  let dados;
  try {
    dados = JSON.parse(bytes);
  } catch {
    falhar("Formato de backup não é JSON válido.");
  }
  if (
    !dados ||
    typeof dados !== "object" ||
    Array.isArray(dados) ||
    dados.versao !== 1 ||
    typeof dados.formato !== "string" ||
    !FORMATO.test(dados.formato)
  ) {
    falhar("Formato de backup ausente, desconhecido ou divergente.");
  }
  if (dados.formato === "go") validarBinarioGo(dados.binario);
  return dados;
}

function validarBinarioGo(caminho) {
  if (typeof caminho !== "string" || !path.isAbsolute(caminho) || path.basename(caminho) === "") {
    falhar("Formato Go exige o binário absoluto da CLI.");
  }
  const bin = fs.lstatSync(caminho, { throwIfNoEntry: false });
  if (!bin || bin.isSymbolicLink() || !bin.isFile() || (bin.mode & 0o111) === 0) {
    falhar("Binário da CLI de manutenção indisponível.");
  }
}

function escopoDoAmbiente(ambiente = process.env) {
  let alvo = ambiente.SERVIDOR_ALVO_CHAVE;
  if (!alvo && ambiente.SERVIDOR_IDENTIDADE_ARQUIVO) {
    try {
      alvo = JSON.parse(fs.readFileSync(ambiente.SERVIDOR_IDENTIDADE_ARQUIVO, "utf8")).trava;
    } catch {
      // A recusa abaixo cobre a identidade ausente ou ilegível.
    }
  }
  const banco = ambiente.BACKUP_BANCO_VERIFICADO || ambiente.POSTGRES_DB;
  const schema = ambiente.DATABASE_SCHEMA ?? "public";
  const remoto = ambiente.BACKUP_REMOTO ?? "";
  if (typeof alvo !== "string" || !alvo || !banco || !schema) {
    falhar("Escopo do backup não foi informado.");
  }
  return { alvo, banco, schema, remoto };
}

function pertence(recibo, escopo) {
  return (
    recibo.escopo.tipo === "schema" &&
    recibo.escopo.alvo === escopo.alvo &&
    recibo.escopo.banco === escopo.banco &&
    recibo.escopo.schema === escopo.schema &&
    recibo.remoto === escopo.remoto
  );
}

function hashArquivo(arquivo) {
  const resultado = spawnSync("sha256sum", [arquivo], {
    encoding: "utf8",
    maxBuffer: 1024,
  });
  if (resultado.error || resultado.status !== 0) {
    falhar("Não foi possível calcular o hash remoto.");
  }
  const encontrado = /^([a-f0-9]{64})\s/.exec(resultado.stdout ?? "");
  if (!encontrado) falhar("Hash remoto inválido.");
  return encontrado[1];
}

function prazoRemoto(ambiente) {
  const segundos = String(ambiente.BACKUP_TIMEOUT_DUMP_SEGUNDOS ?? "3600");
  if (!/^[1-9][0-9]{0,4}$/.test(segundos) || Number(segundos) > 86400) {
    falhar("Prazo remoto inválido.");
  }
  return Number(segundos);
}

function limiteRemoto(ambiente) {
  const mb = Number(ambiente.BACKUP_LIMITE_MEMBRO_REMOTO_MB ?? LIMITE_MEMBRO_REMOTO_MB_PADRAO);
  if (!Number.isSafeInteger(mb) || mb < 1 || mb > 1024 * 1024) {
    falhar("Limite remoto inválido.");
  }
  return mb * 1024 * 1024;
}

function metadadoRemoto(origem, env, prazo) {
  const resultado = spawnSync("rclone", ["lsjson", "--stat", "--", origem], {
    env,
    encoding: "utf8",
    maxBuffer: 64 * 1024,
    timeout: prazo * 1000,
    killSignal: "SIGKILL",
  });
  if (resultado.error || resultado.signal || resultado.status !== 0) {
    falhar("Objeto remoto do backup ausente ou inacessível.");
  }
  let item;
  try {
    item = JSON.parse(resultado.stdout);
  } catch {
    falhar("Metadado remoto do backup inválido.");
  }
  if (
    item?.IsDir !== false ||
    typeof item.Name !== "string" ||
    !Number.isSafeInteger(item.Size) ||
    item.Size < 0
  ) {
    falhar("Tipo ou nome do objeto remoto divergente.");
  }
  return item;
}

function conferirRemotoLegado(r, bytes, escopo, ambiente) {
  if (!escopo.remoto) return false;
  const config = ambiente.BACKUP_RCLONE_CONFIG;
  if (!config) falhar("Destino remoto declarado sem configuração do transporte.");
  const info = fs.lstatSync(config, { throwIfNoEntry: false });
  if (!info || info.isSymbolicLink() || !info.isFile() || (info.mode & 0o037) !== 0) {
    falhar("Configuração do transporte remoto precisa ser arquivo privado.");
  }
  const temporario = fs.mkdtempSync(path.join(os.tmpdir(), "frequenciapp-prova-"));
  try {
    fs.chmodSync(temporario, 0o700);
    const copia = path.join(temporario, "rclone.conf");
    fs.copyFileSync(config, copia);
    fs.chmodSync(copia, 0o600);
    const env = {
      PATH: ambiente.PATH ?? process.env.PATH ?? "/usr/bin:/bin",
      HOME: temporario,
      TMPDIR: temporario,
      RCLONE_CONFIG: copia,
    };
    if (ambiente.RCLONE_CONFIG_PASS) env.RCLONE_CONFIG_PASS = ambiente.RCLONE_CONFIG_PASS;
    const membros = [
      ...r.artefatos.map((a) => ({ nome: a.nome, sha256: a.sha256 })),
      { nome: `${r.base}.confirmado.json`, sha256: hash(bytes) },
    ];
    const prazo = prazoRemoto(ambiente);
    const limite = limiteRemoto(ambiente);
    for (const membro of membros) {
      const destino = path.join(temporario, "artefato");
      const origem = `${escopo.remoto.replace(/\/+$/, "")}/${membro.nome}`;
      const item = metadadoRemoto(origem, env, prazo);
      if (item.Name !== membro.nome) {
        falhar("Nome do objeto remoto divergente.");
      }
      if (item.Size > limite) {
        falhar("A cópia remota do backup excede o limite configurado.");
      }
      const resultado = spawnSync(
        "bash",
        [
          "--noprofile",
          "--norc",
          "-c",
          'set -o pipefail; timeout -k 10 "$4" rclone cat -- "$1" | head -c "$2" > "$3"',
          "prova-remota",
          origem,
          String(item.Size + 1),
          destino,
          String(prazo),
        ],
        {
          env,
          encoding: "utf8",
          maxBuffer: 64 * 1024,
          timeout: (prazo + 10) * 1000,
          killSignal: "SIGKILL",
        },
      );
      const baixado = fs.lstatSync(destino, { throwIfNoEntry: false });
      if (baixado && baixado.isFile() && baixado.size > item.Size) {
        falhar("A cópia remota cresceu durante a leitura.");
      }
      if (resultado.error || resultado.signal || resultado.status !== 0) {
        falhar("Não foi possível conferir a cópia remota do backup.");
      }
      if (!baixado || !baixado.isFile() || hashArquivo(destino) !== membro.sha256) {
        falhar("A cópia remota do backup diverge do hash local.");
      }
      fs.rmSync(destino, { force: true });
    }
  } finally {
    fs.rmSync(temporario, { recursive: true, force: true });
  }
  return true;
}

function provaLegado(estadoDir, backupDir, escopo, ambiente, verificarRemoto, conjunto) {
  const catalogo = path.join(estadoDir, "recibos");
  try {
    diretorioProtegido(catalogo);
  } catch {
    falhar("Catálogo de recibos legado ausente ou inseguro.");
  }
  const recibos = [];
  for (const nome of fs.readdirSync(catalogo).filter((n) => n.endsWith(".confirmado.json"))) {
    const arquivo = path.join(catalogo, nome);
    const s = fs.lstatSync(arquivo);
    if (!s.isFile() || s.isSymbolicLink() || (s.mode & 0o077) !== 0) {
      falhar("Recibo legado não é arquivo privado.");
    }
    let r;
    let bytes;
    try {
      bytes = fs.readFileSync(arquivo);
      r = validarRecibo(JSON.parse(bytes));
    } catch {
      falhar("Recibo legado inválido.");
    }
    if (nome !== `${r.base}.confirmado.json` || !pertence(r, escopo)) continue;
    if (conjunto && r.base !== conjunto) continue;
    recibos.push({ r, bytes });
  }
  if (recibos.length === 0) {
    falhar(
      conjunto
        ? "Conjunto legado solicitado ausente no escopo."
        : "Nenhum conjunto legado confirmado no escopo.",
    );
  }
  recibos.sort((a, b) => b.r.em.localeCompare(a.r.em) || b.r.base.localeCompare(a.r.base));
  const { r, bytes } = recibos[0];
  if (conjunto && r.base !== conjunto) falhar("Conjunto legado solicitado divergente.");
  const nomeRecibo = `${r.base}.confirmado.json`;
  const local = path.join(backupDir, nomeRecibo);
  const localStat = fs.lstatSync(local, { throwIfNoEntry: false });
  if (!localStat || !localStat.isFile() || !fs.readFileSync(local).equals(bytes)) {
    falhar("Recibo legado selecionado diverge do catálogo.");
  }
  try {
    conferirArtefatos(backupDir, r);
  } catch {
    falhar("Artefato do conjunto legado selecionado ausente ou divergente.");
  }
  const dump = r.artefatos.find((a) => a.nome === `${r.base}.dump.${r.criptografia}`);
  if (!dump) falhar("Conjunto legado sem dump.");
  const remoto = verificarRemoto
    ? conferirRemotoLegado(r, bytes, escopo, ambiente)
    : r.etapas.remotoVerificado;
  const prova = normalizar("legado", r, bytes, dump, r.em, ambiente, remoto, "");
  prova.remotoRegistrado = r.etapas.remotoVerificado;
  return prova;
}

function provarGo(estadoDir, backupDir, escopo, config, ambiente, verificarRemoto, conjunto) {
  const binario = fs.lstatSync(config.binario);
  const autoridade =
    process.getuid() === 0 && binario.uid !== 0 ? { uid: binario.uid, gid: binario.gid } : {};
  const env = {
    PATH: ambiente.PATH ?? process.env.PATH ?? "/usr/bin:/bin",
    HOME: ambiente.HOME ?? process.env.HOME ?? "/tmp",
    TMPDIR: ambiente.TMPDIR ?? process.env.TMPDIR ?? "/tmp",
    ESTADO_DIR: estadoDir,
    BACKUP_BANCO_DIR: backupDir,
  };
  const lista = spawnSync(config.binario, ["backup", "listar", "--json"], {
    ...autoridade,
    env,
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  });
  if (lista.status !== 0) falhar("CLI Go não listou conjuntos.");
  let envelope;
  try {
    envelope = JSON.parse(lista.stdout);
  } catch {
    falhar("Saída da listagem Go inválida.");
  }
  const conjuntos = envelope?.dados?.conjuntos;
  if (!Array.isArray(conjuntos)) falhar("Listagem Go sem conjuntos.");
  const candidatos = conjuntos
    .filter(
      (c) =>
        typeof c?.conjunto === "string" &&
        BASE.test(c.conjunto) &&
        c.local === "confirmado" &&
        (!escopo.remoto || c.remoto === "confirmado") &&
        (!conjunto || c.conjunto === conjunto),
    )
    .sort(
      (a, b) =>
        String(b.captura_iniciada_em).localeCompare(String(a.captura_iniciada_em)) ||
        String(b.conjunto).localeCompare(String(a.conjunto)),
    );
  if (candidatos.length === 0) {
    falhar(
      conjunto
        ? "Conjunto Go solicitado ausente no escopo."
        : "Nenhum conjunto Go confirmado no escopo.",
    );
  }
  const escolhido = candidatos[0];
  if (conjunto && escolhido.conjunto !== conjunto) falhar("Conjunto Go solicitado divergente.");
  const pasta = escolhido.conjunto;
  const diretorioConjunto = path.join(backupDir, pasta);
  try {
    diretorioProtegido(diretorioConjunto);
  } catch {
    falhar("Conjunto Go ausente ou inseguro.");
  }
  const reciboNome = `${pasta}.confirmado.json`;
  const reciboArquivo = path.join(diretorioConjunto, reciboNome);
  let bytes;
  try {
    bytes = fs.readFileSync(reciboArquivo);
  } catch {
    falhar("Recibo Go ausente no conjunto.");
  }
  if (
    typeof escolhido.reciboSha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(escolhido.reciboSha256) ||
    hash(bytes) !== escolhido.reciboSha256
  ) {
    falhar("Recibo Go diverge do inventário independente.");
  }
  let r;
  try {
    r = validarRecibo(JSON.parse(bytes));
  } catch {
    falhar("Recibo Go inválido.");
  }
  if (
    r.base !== pasta ||
    r.escopo?.tipo !== "schema" ||
    r.escopo.banco !== escopo.banco ||
    r.escopo.schema !== escopo.schema
  ) {
    falhar("Recibo Go fora do escopo.");
  }
  try {
    conferirArtefatos(diretorioConjunto, r);
  } catch {
    falhar("Artefato do conjunto Go selecionado ausente ou divergente.");
  }
  const args = ["backup", "verificar", "--conjunto", escolhido.conjunto];
  if (verificarRemoto && escopo.remoto) args.push("--remoto");
  args.push("--json");
  const verificado = spawnSync(config.binario, args, {
    ...autoridade,
    env,
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  });
  if (verificado.status !== 0) falhar("CLI Go recusou o conjunto.");
  const dump = r.artefatos.find((a) => a.nome === `${r.base}.dump.${r.criptografia}`);
  if (!dump) falhar("Conjunto Go sem dump.");
  const remoto = Boolean(escopo.remoto) && escolhido.remoto === "confirmado";
  const prova = normalizar(
    "go",
    r,
    bytes,
    dump,
    escolhido.captura_iniciada_em ?? r.em,
    ambiente,
    remoto,
    pasta,
  );
  prova.remotoRegistrado = remoto;
  prova.escopo = r.escopo;
  return prova;
}

function normalizar(formato, recibo, bytes, dump, captura, ambiente, remoto, pasta) {
  return {
    versao: 1,
    formato,
    pasta,
    conjunto: recibo.base,
    recibo: `${recibo.base}.confirmado.json`,
    reciboSha256: hash(bytes),
    arquivo: dump.nome,
    sha256: dump.sha256,
    captura,
    em: captura,
    modo: ambiente.BACKUP_MODO ?? process.env.BACKUP_MODO ?? "compose",
    criptografia: recibo.criptografia,
    local: "confirmado",
    remoto,
    verificadoRemoto: remoto,
    escopo: recibo.escopo,
  };
}

export function provar({
  estadoDir,
  backupDir,
  ambiente = process.env,
  escopo = escopoDoAmbiente(ambiente),
  verificarRemoto = true,
  conjunto = "",
  permitirGo = false,
}) {
  diretorioProtegido(estadoDir);
  diretorioProtegido(backupDir);
  const config = lerFormato(estadoDir);
  if (!permitirGo && config.formato === "go") {
    falhar(
      "Formato Go não é aceito por este consumidor legado. Não há fallback; preserve o marcador de formato.",
    );
  }
  return config.formato === "legado"
    ? provaLegado(estadoDir, backupDir, escopo, ambiente, verificarRemoto, conjunto)
    : provarGo(estadoDir, backupDir, escopo, config, ambiente, verificarRemoto, conjunto);
}

export function formatoConfigurado(estadoDir) {
  const arquivo = path.join(estadoDir, "formato-backup.json");
  if (!fs.lstatSync(arquivo, { throwIfNoEntry: false })) return "";
  return lerFormato(estadoDir).formato;
}

export function extrairConjuntoProduzido(saida) {
  const linhas = String(saida ?? "")
    .split("\n")
    .filter((l) => l.startsWith("BACKUP_PRODUZIDO_JSON "));
  if (!linhas.length) return null;
  let dados;
  try {
    dados = JSON.parse(linhas.at(-1).slice("BACKUP_PRODUZIDO_JSON ".length));
  } catch {
    return null;
  }
  if (
    typeof dados?.recibo !== "string" ||
    !/^frequenciapp-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{8}\.confirmado\.json$/.test(dados.recibo) ||
    typeof dados.reciboSha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(dados.reciboSha256) ||
    typeof dados.arquivo !== "string" ||
    !/^frequenciapp-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{8}\.dump\.(gpg|age)$/.test(dados.arquivo) ||
    typeof dados.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(dados.sha256)
  ) {
    return null;
  }
  return {
    recibo: dados.recibo,
    reciboSha256: dados.reciboSha256,
    arquivo: dados.arquivo,
    sha256: dados.sha256,
    alvo: typeof dados.alvo === "string" && dados.alvo ? dados.alvo : "",
    banco: typeof dados.banco === "string" && dados.banco ? dados.banco : "",
    remotoVerificado: dados.remotoVerificado === true,
  };
}

// Sondas de contrato da fonte instalada: distinguem fonte compatível,
// predecessor legível sem o marcador e fonte ilegível. Erro de leitura
// nunca significa compatibilidade.
function sondarMarcador(caminho, marcador) {
  let info;
  try {
    info = fs.lstatSync(caminho);
  } catch {
    return "ilegivel";
  }
  if (info.isSymbolicLink() || !info.isFile()) return "ilegivel";
  try {
    return fs.readFileSync(caminho, "utf8").includes(marcador) ? "suporta" : "incompativel";
  } catch {
    return "ilegivel";
  }
}

export function suporteProdutor(caminho) {
  return sondarMarcador(caminho, "BACKUP_PRODUZIDO_JSON");
}

export function suporteVerificador(caminho) {
  return sondarMarcador(caminho, "--recibo-sha256");
}

function erroContrato(causa, mensagem) {
  const erro = new Error(mensagem);
  erro.causa = causa;
  return erro;
}

const CONTRATO_ILEGIVEL =
  "A fonte instalada do backup está ilegível ou inacessível; preserve os artefatos e diagnostique a instalação antes de repetir.";

export function exigirContratoProdutorVerificador(caminho) {
  const produtor = suporteProdutor(caminho);
  if (produtor === "ilegivel") throw erroContrato("ilegivel", CONTRATO_ILEGIVEL);
  if (produtor === "incompativel")
    throw erroContrato(
      "incompativel",
      "A fonte instalada é anterior ao contrato do conjunto produzido; atualize a instalação a partir da fonte nova antes de repetir.",
    );
  exigirContratoVerificador(caminho);
}

export function exigirContratoVerificador(caminho) {
  const verificador = suporteVerificador(caminho);
  if (verificador === "ilegivel") throw erroContrato("ilegivel", CONTRATO_ILEGIVEL);
  if (verificador === "incompativel")
    throw erroContrato(
      "incompativel",
      "A fonte instalada não suporta a conferência explícita do recibo; atualize a instalação a partir da fonte nova antes de repetir.",
    );
}

function sincronizarCaminho(caminho) {
  const fd = fs.openSync(caminho, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

export function inicializarFormato(estadoDir, { binarioGo } = {}) {
  const go = binarioGo !== undefined;
  if (go) validarBinarioGo(binarioGo);
  const marcador = go
    ? { versao: 1, formato: "go", binario: binarioGo }
    : { versao: 1, formato: "legado" };
  const conferir = () => {
    const atual = lerFormato(estadoDir);
    if (go && (atual.formato !== "go" || atual.binario !== binarioGo)) {
      falhar("O formato existente não corresponde ao par do primeiro backup Go.");
    }
  };
  const existia = fs.existsSync(estadoDir);
  fs.mkdirSync(estadoDir, { recursive: true, mode: 0o700 });
  if (!existia) sincronizarCaminho(path.dirname(estadoDir));
  const arquivo = path.join(estadoDir, "formato-backup.json");
  try {
    conferir();
    // Recém-publicado por outro processo ou pré-existente: só retornar com
    // bytes e entrada duráveis.
    sincronizarCaminho(arquivo);
    sincronizarCaminho(estadoDir);
    return;
  } catch (erro) {
    if (!/ausente/.test(erro.message)) throw erro;
  }
  const temporario = path.join(estadoDir, `.formato-backup.${process.pid}.tmp`);
  let fd;
  try {
    fd = fs.openSync(temporario, "wx", 0o600);
    fs.writeFileSync(fd, JSON.stringify(marcador) + "\n");
    fs.chmodSync(temporario, 0o600);
    if (typeof process.getuid === "function" && process.getuid() === 0) {
      const st = fs.statSync(estadoDir);
      fs.chownSync(temporario, st.uid, st.gid);
    }
    // Bytes, modo e posse estáveis antes de publicar; diretório depois do link.
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    try {
      fs.linkSync(temporario, arquivo);
    } catch (erro) {
      if (erro.code !== "EEXIST") throw erro;
    }
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    try {
      fs.unlinkSync(temporario);
    } catch {}
  }
  sincronizarCaminho(arquivo);
  sincronizarCaminho(estadoDir);
  conferir();
}

// Validação estrita no ponto da intenção: existência não basta. Exige
// marcador legado válido, regular, modo 0600, posse do dono de ESTADO_DIR e
// durabilidade de arquivo+diretório (inclusive recém-publicado por outro
// processo, caso em que a sincronização fecha a janela).
export function exigirMarcadorLegadoDuravel(estadoDir) {
  const arquivo = path.join(estadoDir, "formato-backup.json");
  let infoDir;
  let info;
  try {
    infoDir = fs.lstatSync(estadoDir);
    info = fs.lstatSync(arquivo);
  } catch {
    falhar("Marcador de formato de backup ausente; operação recusada antes da intenção.");
  }
  if (info.isSymbolicLink() || !info.isFile())
    falhar("Marcador de formato de backup precisa ser arquivo regular.");
  if ((info.mode & 0o777) !== 0o600) falhar("Marcador de formato de backup precisa de modo 0600.");
  if (info.uid !== infoDir.uid || info.gid !== infoDir.gid)
    falhar("Marcador de formato de backup precisa pertencer à conta do diretório de estado.");
  const dados = lerFormato(estadoDir);
  if (dados.formato !== "legado")
    falhar(
      "Formato Go não é aceito pelo controlador legado. Não há fallback; preserve o marcador de formato.",
    );
  sincronizarCaminho(arquivo);
  sincronizarCaminho(estadoDir);
  return dados;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [acao, ...opcoes] = process.argv.slice(2);
    if (acao === "extrair-produzido") {
      const dados = extrairConjuntoProduzido(fs.readFileSync(0, "utf8"));
      if (!dados) falhar("Saída do produtor sem conjunto produzido válido.");
      process.stdout.write(JSON.stringify(dados) + "\n");
    } else if (acao === "provar") {
      const estadoDir = process.env.ESTADO_DIR;
      const backupDir = process.env.BACKUP_BANCO_DIR;
      if (!estadoDir || !backupDir) falhar("ESTADO_DIR e BACKUP_BANCO_DIR são obrigatórios.");
      let verificarRemoto = false;
      let conjunto = "";
      for (let i = 0; i < opcoes.length; i += 1) {
        if (opcoes[i] === "--remoto") {
          verificarRemoto = true;
        } else if (opcoes[i] === "--legado") {
          continue;
        } else if (opcoes[i] === "--conjunto") {
          conjunto = opcoes[i + 1] ?? "";
          if (!BASE.test(conjunto)) falhar("Conjunto inválido.");
          i += 1;
        } else {
          falhar(`Opção desconhecida: ${opcoes[i]}`);
        }
      }
      process.stdout.write(
        JSON.stringify(
          provar({ estadoDir, backupDir, verificarRemoto, conjunto, permitirGo: false }),
        ) + "\n",
      );
    } else if (acao === "inicializar") {
      const estadoDir = process.env.ESTADO_DIR;
      if (!estadoDir) falhar("ESTADO_DIR é obrigatório.");
      inicializarFormato(estadoDir);
    } else {
      falhar("Uso: backup-compat.mjs <provar|inicializar>.");
    }
  } catch (erro) {
    process.stderr.write(`[backup-compat] ${erro.message}\n`);
    process.exit(1);
  }
}
