// Lê e inicializa o marcador de formato de backup usado pelo executor Go.
import fs from "node:fs";
import path from "node:path";

const FORMATO = /^(legado|go)$/;

function falhar(mensagem) {
  const erro = new Error(mensagem);
  erro.codigo = "backup_invalido";
  throw erro;
}

function privado(arquivo) {
  let info;
  try {
    info = fs.lstatSync(arquivo);
  } catch {
    falhar(`Formato de backup ausente: ${arquivo}`);
  }
  if (
    info.isSymbolicLink() ||
    !info.isFile() ||
    (info.uid !== process.getuid() && process.getuid() !== 0) ||
    (info.mode & 0o077) !== 0
  ) {
    falhar("Formato de backup precisa ser arquivo privado do usuário.");
  }
  return info;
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

export function formatoConfigurado(estadoDir) {
  const arquivo = path.join(estadoDir, "formato-backup.json");
  if (!fs.lstatSync(arquivo, { throwIfNoEntry: false })) return "";
  return lerFormato(estadoDir).formato;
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
