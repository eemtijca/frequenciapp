// Estado durável do instalador: leitura idempotente, validação e escrita atômica com trava.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { ErroInstalador, SCHEMA_ESTADO, erroValidacao } from "./json.mjs";
import { contemSegredo } from "./redigir.mjs";

export const CAMINHO_ESTADO = "/var/lib/frequenciapp/instalacao.json";
export const CAMINHO_TRAVA = "/run/frequenciapp-instalador/instalador.lock";

const LIMITE_ESTADO = 1024 * 1024;
const PERFIS = new Set(["simples", "controlador", "dropbox", "completo"]);
const CANAIS = new Set(["release", "main"]);
const ESTADOS_ETAPA = new Set([
  "pendente",
  "executando",
  "concluida",
  "pulada",
  "falhou",
  "bloqueada",
]);
const CHAVES_ESTADO = new Set([
  "schema",
  "instaladoEm",
  "atualizadoEm",
  "perfil",
  "canal",
  "tag",
  "commit",
  "imagem",
  "digest",
  "migradorSha256",
  "etapas",
  "controlador",
  "backup",
  "origem",
]);

// Resolve o caminho do estado, opcionalmente dentro de uma raiz de teste.
export function caminhoEstado(raiz = "/") {
  if (!raiz || raiz === "/") return CAMINHO_ESTADO;
  return path.join(raiz, "var/lib/frequenciapp/instalacao.json");
}

// Resolve o caminho do estado do atualizador, opcionalmente dentro de uma raiz de teste.
export function caminhoEstadoAtualizador(raiz = "/") {
  if (!raiz || raiz === "/") return "/var/lib/frequenciapp/estado.json";
  return path.join(raiz, "var/lib/frequenciapp/estado.json");
}

// Lê o estado.json do atualizar.sh sem interpretar segredo e sem falhar na leitura.
export function lerEstadoAtualizador(opcoes = {}) {
  const caminho = opcoes.caminho ?? caminhoEstadoAtualizador(opcoes.raiz ?? "/");
  let informacao;
  try {
    informacao = fs.lstatSync(caminho);
  } catch (erro) {
    if (erro.code === "ENOENT") return { presente: false, estado: null, caminho, erro: null };
    return { presente: false, estado: null, caminho, erro: "Não foi possível consultar o estado." };
  }
  if (informacao.isSymbolicLink() || !informacao.isFile() || informacao.size > LIMITE_ESTADO) {
    return {
      presente: true,
      estado: null,
      caminho,
      erro: "O estado do atualizador precisa ser um arquivo regular de até 1 MiB.",
    };
  }
  let dados;
  try {
    dados = JSON.parse(fs.readFileSync(caminho, "utf8"));
  } catch {
    return {
      presente: true,
      estado: null,
      caminho,
      erro: "O estado do atualizador está corrompido.",
    };
  }
  if (!dados || typeof dados !== "object" || Array.isArray(dados)) {
    return {
      presente: true,
      estado: null,
      caminho,
      erro: "O estado do atualizador não contém um objeto JSON.",
    };
  }
  const textos = ["modo", "ref", "commit", "imagem", "imagemBackup", "atualizadoEm"];
  for (const campo of textos) {
    if (dados[campo] !== undefined && dados[campo] !== null && typeof dados[campo] !== "string") {
      return {
        presente: true,
        estado: null,
        caminho,
        erro: "O estado do atualizador tem um campo de tipo inválido.",
      };
    }
  }
  if (dados.modo !== undefined && !["auto", "release", "main"].includes(dados.modo)) {
    return {
      presente: true,
      estado: null,
      caminho,
      erro: "O estado do atualizador tem um modo inválido.",
    };
  }
  return {
    presente: true,
    estado: {
      modo: dados.modo ?? "",
      ref: dados.ref ?? "",
      commit: dados.commit ?? "",
      imagem: dados.imagem ?? "",
      imagemBackup: dados.imagemBackup ?? "",
      atualizadoEm: dados.atualizadoEm ?? "",
    },
    caminho,
    erro: null,
  };
}

// A trava do instalador não pertence à árvore entregue à conta das rotinas.
export function caminhoTrava(raiz = "/") {
  raiz = path.resolve(raiz);
  if (raiz === "/") return CAMINHO_TRAVA;
  const dir = process.env.INSTALADOR_LOCK_DIR || path.join(raiz, path.dirname(CAMINHO_TRAVA));
  return path.resolve(dir, path.basename(CAMINHO_TRAVA));
}

function falhaEstado(mensagem, opcoes = {}) {
  return erroValidacao(mensagem, {
    dica: "Restaure o estado a partir do backup ou refaça a instalação em diretório limpo.",
    documentacao: "docs/instalador.md#estado-durável",
    ...opcoes,
  });
}

function exigirTexto(valor, campo) {
  if (typeof valor !== "string") throw falhaEstado(`O campo ${campo} do estado é inválido.`);
}

function validarEtapas(etapas) {
  if (!Array.isArray(etapas)) throw falhaEstado("O campo etapas do estado é inválido.");
  for (const etapa of etapas) {
    if (!etapa || typeof etapa !== "object" || Array.isArray(etapa)) {
      throw falhaEstado("Uma etapa do estado é inválida.");
    }
    if (typeof etapa.id !== "string" || !etapa.id) {
      throw falhaEstado("Uma etapa do estado não tem identificador.");
    }
    if (!ESTADOS_ETAPA.has(etapa.estado)) {
      throw falhaEstado("Uma etapa do estado tem situação inválida.");
    }
  }
}

function normalizarControlador(valor) {
  if (valor === undefined) {
    return { adotado: false, migradorSha256: null, readocaoPendente: false };
  }
  if (!valor || typeof valor !== "object" || Array.isArray(valor)) {
    throw falhaEstado("O campo controlador do estado é inválido.");
  }
  if (typeof valor.adotado !== "boolean") {
    throw falhaEstado("O campo controlador.adotado do estado é inválido.");
  }
  if (typeof valor.readocaoPendente !== "boolean") {
    throw falhaEstado("O campo controlador.readocaoPendente do estado é inválido.");
  }
  if (valor.migradorSha256 !== null && typeof valor.migradorSha256 !== "string") {
    throw falhaEstado("O campo controlador.migradorSha256 do estado é inválido.");
  }
  if (typeof valor.migradorSha256 === "string" && !/^[a-f0-9]{64}$/.test(valor.migradorSha256)) {
    throw falhaEstado("O campo controlador.migradorSha256 do estado é inválido.");
  }
  return {
    adotado: valor.adotado,
    migradorSha256: valor.migradorSha256 ?? null,
    readocaoPendente: valor.readocaoPendente,
  };
}

function normalizarBackup(valor) {
  if (valor === undefined) return { ultimoRecibo: null, verificadoEm: null };
  if (!valor || typeof valor !== "object" || Array.isArray(valor)) {
    throw falhaEstado("O campo backup do estado é inválido.");
  }
  if (valor.ultimoRecibo !== null && typeof valor.ultimoRecibo !== "string") {
    throw falhaEstado("O campo backup.ultimoRecibo do estado é inválido.");
  }
  if (valor.verificadoEm !== null && typeof valor.verificadoEm !== "string") {
    throw falhaEstado("O campo backup.verificadoEm do estado é inválido.");
  }
  return {
    ultimoRecibo: valor.ultimoRecibo ?? null,
    verificadoEm: valor.verificadoEm ?? null,
  };
}

function normalizarOrigem(valor) {
  if (valor === undefined) {
    return {
      repositorio: "https://github.com/eemtijca/frequenciapp",
      diretorioFonte: "/opt/frequenciapp",
    };
  }
  if (!valor || typeof valor !== "object" || Array.isArray(valor)) {
    throw falhaEstado("O campo origem do estado é inválido.");
  }
  if (typeof valor.repositorio !== "string" || typeof valor.diretorioFonte !== "string") {
    throw falhaEstado("Os campos de origem do estado são inválidos.");
  }
  return { repositorio: valor.repositorio, diretorioFonte: valor.diretorioFonte };
}

// Valida e normaliza o documento de estado lido do disco.
export function normalizarEstado(dados) {
  if (!dados || typeof dados !== "object" || Array.isArray(dados)) {
    throw falhaEstado("O estado da instalação não contém um objeto JSON.");
  }
  for (const chave of Object.keys(dados)) {
    if (!CHAVES_ESTADO.has(chave)) {
      throw falhaEstado("O estado da instalação contém uma chave desconhecida.");
    }
  }
  if (dados.schema !== SCHEMA_ESTADO) {
    throw falhaEstado("O estado da instalação não segue o schema esperado.");
  }
  if (!PERFIS.has(dados.perfil)) throw falhaEstado("O campo perfil do estado é inválido.");
  if (!CANAIS.has(dados.canal)) throw falhaEstado("O campo canal do estado é inválido.");
  exigirTexto(dados.tag, "tag");
  exigirTexto(dados.commit, "commit");
  exigirTexto(dados.imagem, "imagem");
  exigirTexto(dados.digest, "digest");
  if (dados.tag && !/^v\d+\.\d+\.\d+$/.test(dados.tag)) {
    throw falhaEstado("O campo tag do estado é inválido.");
  }
  if (dados.commit && !/^[a-f0-9]{7,64}$/.test(dados.commit)) {
    throw falhaEstado("O campo commit do estado é inválido.");
  }
  if (dados.digest && !/^sha256:[a-f0-9]{64}$/.test(dados.digest)) {
    throw falhaEstado("O campo digest do estado é inválido.");
  }
  if (dados.instaladoEm !== undefined && dados.instaladoEm !== null) {
    exigirTexto(dados.instaladoEm, "instaladoEm");
  }
  if (dados.atualizadoEm !== undefined && dados.atualizadoEm !== null) {
    exigirTexto(dados.atualizadoEm, "atualizadoEm");
  }
  if (dados.migradorSha256 !== undefined && dados.migradorSha256 !== null) {
    if (typeof dados.migradorSha256 !== "string" || !/^[a-f0-9]{64}$/.test(dados.migradorSha256)) {
      throw falhaEstado("O campo migradorSha256 do estado é inválido.");
    }
  }
  if (dados.etapas !== undefined) validarEtapas(dados.etapas);
  const estado = {
    schema: SCHEMA_ESTADO,
    instaladoEm: dados.instaladoEm ?? null,
    atualizadoEm: dados.atualizadoEm ?? null,
    perfil: dados.perfil,
    canal: dados.canal,
    tag: dados.tag,
    commit: dados.commit,
    imagem: dados.imagem,
    digest: dados.digest,
    migradorSha256: dados.migradorSha256 ?? null,
    etapas: dados.etapas ?? [],
    controlador: normalizarControlador(dados.controlador),
    backup: normalizarBackup(dados.backup),
    origem: normalizarOrigem(dados.origem),
  };
  if (contemSegredo(estado)) {
    throw falhaEstado("O estado da instalação contém um valor que não pode ser gravado.");
  }
  return estado;
}

// Monta o estado inicial de uma instalação nova.
export function estadoInicial(opcoes = {}) {
  const configuracao = opcoes.configuracao ?? {};
  const agora = typeof opcoes.agora === "function" ? opcoes.agora() : opcoes.agora;
  return {
    schema: SCHEMA_ESTADO,
    instaladoEm: agora ?? new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    atualizadoEm: agora ?? new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    perfil: configuracao.perfil ?? "simples",
    canal: configuracao.canal ?? "release",
    tag: configuracao.tag ?? "",
    commit: configuracao.commit ?? "",
    imagem: configuracao.imagem ?? "",
    digest: configuracao.digest ?? "",
    migradorSha256: null,
    etapas: [],
    controlador: { adotado: false, migradorSha256: null, readocaoPendente: false },
    backup: { ultimoRecibo: null, verificadoEm: null },
    origem: {
      repositorio: "https://github.com/eemtijca/frequenciapp",
      diretorioFonte: configuracao.diretorioFonte || "/opt/frequenciapp",
    },
  };
}

// Lê o estado do disco e devolve ausência, avisos e documento normalizado.
export function lerEstado(opcoes = {}) {
  const caminho = opcoes.caminho ?? caminhoEstado(opcoes.raiz ?? "/");
  const avisos = [];
  let informacao;
  try {
    informacao = fs.lstatSync(caminho);
  } catch (erro) {
    if (erro.code === "ENOENT") return { presente: false, estado: null, caminho, avisos };
    if (erro.code === "EACCES") {
      throw falhaEstado("Não foi possível ler o estado da instalação.", { saida: 5 });
    }
    throw falhaEstado("Não foi possível consultar o estado da instalação.");
  }
  if (informacao.isSymbolicLink() || !informacao.isFile()) {
    throw falhaEstado("O estado da instalação precisa ser um arquivo regular.");
  }
  if (informacao.size > LIMITE_ESTADO) {
    throw falhaEstado("O estado da instalação excede o limite de 1 MiB.");
  }
  if ((informacao.mode & 0o077) !== 0) {
    avisos.push({
      codigo: "A_ESTADO_PERMISSAO",
      mensagem: "O estado da instalação tem permissão mais ampla que 600.",
      documentacao: "docs/instalador.md#estado-durável",
    });
  }
  let dados;
  try {
    dados = JSON.parse(fs.readFileSync(caminho, "utf8"));
  } catch {
    throw falhaEstado("O estado da instalação está corrompido.");
  }
  return {
    presente: true,
    estado: normalizarEstado(dados),
    caminho,
    avisos,
  };
}

function garantirDiretorio(diretorio, modo) {
  if (diretorio === "." || diretorio === "") return;
  try {
    fs.mkdirSync(diretorio, { recursive: true, mode: modo });
    fs.chmodSync(diretorio, modo);
  } catch (erro) {
    if (erro.code === "EACCES" || erro.code === "EPERM") {
      throw erroValidacao("Sem permissão para preparar o diretório do instalador.", {
        dica: "Execute o comando com a conta de implantação ou com sudo.",
        documentacao: "docs/instalador.md#trava",
        saida: 5,
      });
    }
    throw erroValidacao("Não foi possível preparar o diretório do instalador.", {
      documentacao: "docs/instalador.md#trava",
    });
  }
}

function removerTemporario(caminho) {
  try {
    fs.unlinkSync(caminho);
  } catch {
    // O temporário pode não ter sido criado.
  }
}

export function sincronizarDiretorio(diretorio, { estrita = false } = {}) {
  const descritor = fs.openSync(diretorio, "r");
  try {
    fs.fsyncSync(descritor);
  } catch (erro) {
    if (estrita || !["EINVAL", "ENOTSUP", "EBADF"].includes(erro.code)) throw erro;
  } finally {
    fs.closeSync(descritor);
  }
}

// Grava um arquivo com temporário, fsync, rename e fsync do diretório.
export function gravarArquivoAtomico(caminho, conteudo, opcoes = {}) {
  const modo = opcoes.modo ?? 0o600;
  const diretorio = path.dirname(caminho);
  const temporario = path.join(
    diretorio,
    `.${path.basename(caminho)}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`,
  );
  let descritor = null;
  let criado = false;
  try {
    descritor = fs.openSync(temporario, "wx", modo);
    criado = true;
    fs.writeFileSync(descritor, conteudo, "utf8");
    fs.fchmodSync(descritor, modo);
    fs.fsyncSync(descritor);
    fs.closeSync(descritor);
    descritor = null;
    opcoes.antesDePublicar?.();
    if (opcoes.sobrescrever === false) {
      fs.linkSync(temporario, caminho);
      fs.unlinkSync(temporario);
    } else {
      fs.renameSync(temporario, caminho);
    }
    criado = false;
    sincronizarDiretorio(diretorio, { estrita: opcoes.sincronizacaoEstrita });
  } catch (erro) {
    if (descritor !== null) {
      try {
        fs.closeSync(descritor);
      } catch {}
    }
    if (criado) removerTemporario(temporario);
    throw erro;
  }
  return caminho;
}

// Grava o estado normalizado com modo 600 e escrita atômica.
export function gravarEstado(estado, opcoes = {}) {
  const caminho = opcoes.caminho ?? caminhoEstado(opcoes.raiz ?? "/");
  if (contemSegredo(estado)) {
    throw falhaEstado("O estado da instalação contém um valor que não pode ser gravado.");
  }
  const normalizado = normalizarEstado({ ...estado, schema: SCHEMA_ESTADO });
  const conteudo = `${JSON.stringify(normalizado, null, 2)}\n`;
  garantirDiretorio(path.dirname(caminho), 0o700);
  let gravado;
  try {
    gravado = gravarArquivoAtomico(caminho, conteudo, { modo: 0o600 });
  } catch (erro) {
    if (erro instanceof ErroInstalador) throw erro;
    throw falhaEstado("Não foi possível gravar o estado da instalação.", {
      dica: "Confira o espaço em disco e a permissão do diretório de estado.",
    });
  }
  const informacao = fs.statSync(gravado);
  if ((informacao.mode & 0o777) !== 0o600) {
    throw falhaEstado("O estado da instalação não ficou com modo 600.");
  }
  if (typeof process.getuid === "function" && informacao.uid !== process.getuid()) {
    throw falhaEstado("O estado da instalação não ficou com o proprietário esperado.");
  }
  return gravado;
}

function primeiroPid(texto) {
  for (const parte of String(texto ?? "").split(/\s+/)) {
    if (/^\d+$/.test(parte) && Number(parte) > 0) return parte;
  }
  return null;
}

function lerPidTrava(caminhoTrava, descritor) {
  try {
    const buffer = Buffer.alloc(4096);
    const lidos = fs.readSync(descritor, buffer, 0, buffer.length, 0);
    const exato = primeiroPid(buffer.toString("utf8", 0, lidos));
    if (exato) return exato;
  } catch {}
  for (const [comando, argumentos] of [
    ["lsof", ["-t", caminhoTrava]],
    ["fuser", [caminhoTrava]],
  ]) {
    try {
      const resultado = spawnSync(comando, argumentos, {
        encoding: "utf8",
        timeout: 2000,
        maxBuffer: 64 * 1024,
        windowsHide: true,
      });
      if (resultado.status === 0 || resultado.status === 1) {
        const pid = primeiroPid(`${resultado.stdout ?? ""}\n${resultado.stderr ?? ""}`);
        if (pid) return pid;
      }
    } catch {}
  }
  return null;
}

function erroTrava(mensagem, opcoes = {}) {
  return erroValidacao(mensagem, { documentacao: "docs/instalador.md#trava", ...opcoes });
}

function prepararDiretorioTrava(arquivo, uid) {
  const diretorio = path.dirname(arquivo);
  if (diretorio === "/" || arquivo !== path.resolve(arquivo)) {
    throw erroTrava("O diretório da trava do instalador precisa ser absoluto e privado.");
  }
  let atual = "/";
  for (const parte of diretorio.slice(1).split(path.sep)) {
    atual = path.join(atual, parte);
    let info = fs.lstatSync(atual, { throwIfNoEntry: false });
    if (!info) {
      try {
        fs.mkdirSync(atual, { mode: 0o700 });
      } catch (erro) {
        if (erro.code !== "EEXIST") throw erro;
      }
      info = fs.lstatSync(atual);
    }
    const modo = info.mode & 0o7777;
    // Pais públicos como /tmp são admissíveis só com sticky bit e dono confiável.
    if (
      !info.isDirectory() ||
      (info.uid !== 0 && info.uid !== uid) ||
      ((modo & 0o022) !== 0 && (modo & 0o1000) === 0) ||
      (atual === diretorio && (modo !== 0o700 || info.uid !== uid))
    ) {
      throw erroTrava("O diretório da trava do instalador não está sob custódia privada.");
    }
  }
}

function abrirTravaProtegida(arquivo) {
  const uid = process.geteuid();
  const valido = (info) =>
    info?.isFile() &&
    info.uid === BigInt(uid) &&
    info.nlink === 1n &&
    (info.mode & 0o7777n) === 0o600n;
  const recusa = () =>
    erroTrava("A trava do instalador precisa ser um arquivo regular, exclusivo e privado.");
  let descritor;
  try {
    prepararDiretorioTrava(arquivo, uid);
    const anterior = fs.lstatSync(arquivo, { bigint: true, throwIfNoEntry: false });
    if (anterior && !valido(anterior)) throw recusa();
    const { O_CREAT, O_RDWR, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
    descritor = fs.openSync(arquivo, O_CREAT | O_RDWR | O_NOFOLLOW | O_NONBLOCK, 0o600);
    const verificar = () => {
      const aberto = fs.fstatSync(descritor, { bigint: true });
      const atual = fs.lstatSync(arquivo, { bigint: true, throwIfNoEntry: false });
      if (
        !valido(aberto) ||
        !valido(atual) ||
        aberto.dev !== atual.dev ||
        aberto.ino !== atual.ino
      ) {
        throw recusa();
      }
    };
    verificar();
    return { descritor, verificar, liberar: () => fs.closeSync(descritor) };
  } catch (erro) {
    if (descritor !== undefined) fs.closeSync(descritor);
    if (erro instanceof ErroInstalador) throw erro;
    throw erroTrava("Não foi possível abrir a trava do instalador.", {
      ...(erro.code === "EACCES" || erro.code === "EPERM" ? { saida: 5 } : {}),
    });
  }
}

function areasDoParAtivo(raiz) {
  const arquivo = path.join(
    path.resolve(raiz),
    "opt/frequenciapp-executor",
    "atual",
    "manutencao.json",
  );
  let info;
  try {
    info = fs.lstatSync(arquivo);
  } catch (erro) {
    if (erro.code === "ENOENT" || erro.code === "ENOTDIR") return [];
    throw erroTrava("Não foi possível consultar os diretórios do par ativo.");
  }
  if (info.isSymbolicLink() || !info.isFile() || info.size > 1024 * 1024) {
    throw erroTrava("O par ativo não pôde ser lido para conferir as áreas protegidas.");
  }
  let dados;
  try {
    dados = JSON.parse(fs.readFileSync(arquivo, "utf8"));
  } catch {
    throw erroTrava("O par ativo não pôde ser lido para conferir as áreas protegidas.");
  }
  if (!dados || typeof dados !== "object" || Array.isArray(dados)) {
    throw erroTrava("O par ativo não pôde ser lido para conferir as áreas protegidas.");
  }
  const areas = [];
  for (const campo of ["diretorioBackup", "diretorioEstado"]) {
    const valor = dados[campo];
    if (valor === undefined) continue;
    if (typeof valor !== "string" || !path.isAbsolute(valor) || /[\r\n\u0000]/.test(valor)) {
      throw erroTrava("O par ativo não pôde ser lido para conferir as áreas protegidas.");
    }
    areas.push(valor);
  }
  return areas;
}

// Retém o descritor que recebeu flock, sem confiar em descritores do chamador.
export function adquirirTravaInstalador(ctx, deps) {
  const raiz = ctx.raiz ?? "/";
  const arquivo = caminhoTrava(raiz);
  const diretorio = path.dirname(arquivo);
  const areas = [
    ctx.caminhos.lockDir,
    ctx.caminhos.appDir,
    ctx.caminhos.configDir,
    ctx.caminhos.estadoDir,
    ctx.caminhos.logDir,
    ctx.caminhos.backupDir,
    ctx.caminhos.controladorPrefixo,
    path.join(raiz, "opt/frequenciapp-executor"),
    path.join(raiz, "var/lib/frequenciapp-manutencao"),
    ...areasDoParAtivo(raiz),
  ];
  for (const caminho of areas.filter(Boolean)) {
    let alvo = path.resolve(caminho);
    try {
      alvo = fs.realpathSync(alvo);
    } catch (erro) {
      if (erro.code !== "ENOENT")
        throw erroTrava("Não foi possível identificar os diretórios de operação.");
    }
    if (alvo === "/" || diretorio === alvo || diretorio.startsWith(`${alvo}${path.sep}`)) {
      throw erroTrava(
        "O diretório da trava do instalador precisa ficar fora dos diretórios das rotinas.",
      );
    }
  }
  if (deps.adquirirTrava) {
    const trava = deps.adquirirTrava(diretorio);
    try {
      ctx.opcoes?.revalidarSaidas?.();
    } catch (erro) {
      trava?.liberar?.();
      throw erro;
    }
    return compartilharTravaComFilhos(ctx, trava);
  }
  const trava = abrirTravaProtegida(arquivo);
  try {
    const resultado = spawnSync("flock", ["-w", "30", "-x", "3"], {
      stdio: ["ignore", "ignore", "ignore", trava.descritor],
      timeout: 40000,
    });
    verificarFlock(resultado, arquivo, trava.descritor);
    if (resultado.status !== 0) throw erroTrava("Não foi possível adquirir a trava do instalador.");
    trava.verificar();
    const anterior = ctx.estadoResultado;
    if (anterior?.caminho === ctx.caminhos.estado && !anterior.erro) {
      const atual = lerEstado({ caminho: ctx.caminhos.estado });
      if (
        anterior.presente !== atual.presente ||
        JSON.stringify(anterior.estado) !== JSON.stringify(atual.estado)
      ) {
        throw erroTrava(
          "O estado da instalação mudou durante a espera pela trava; repita o comando.",
        );
      }
    }
    ctx.opcoes?.revalidarSaidas?.();
    return compartilharTravaComFilhos(ctx, trava);
  } catch (erro) {
    trava.liberar();
    throw erro;
  }
}

// O filho local herda a mesma descrição aberta. Não estima o término de ações no daemon.
function compartilharTravaComFilhos(ctx, trava) {
  if (trava?.descritor === undefined || typeof ctx.executar !== "function") return trava;
  const executar = ctx.executar;
  ctx.executar = (comando, argumentos, opcoes) => {
    trava.verificar();
    return executar(comando, argumentos, {
      ...opcoes,
      stdio: ["pipe", "pipe", "pipe", trava.descritor],
    });
  };
  return trava;
}

function verificarFlock(resultado, arquivo, descritor) {
  if (resultado.error?.code === "ENOENT") {
    throw erroTrava("O utilitário flock não foi encontrado.", {
      dica: "Instale util-linux e repita o comando.",
      saida: 4,
    });
  }
  if (resultado.status === 1) {
    const pid = lerPidTrava(arquivo, descritor);
    const detalhe = pid ? ` Processo detentor: ${pid}.` : "";
    throw erroTrava(`A trava do instalador está ocupada por outro processo.${detalhe}`, {
      dica: "Aguarde a operação em andamento e repita o comando.",
    });
  }
}

export const CONSTANTES = {
  SCHEMA_ESTADO,
  CAMINHO_ESTADO,
  CAMINHO_TRAVA,
  LIMITE_ESTADO,
};
