// Resolve a instalação existente declarada pelo operador sem usar os registros padrão.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  caminhosExecutor,
  lerAmbienteInstalacao,
  lerParAtivo,
  validarConfiguracaoManutencao,
} from "./manutencao-executor.mjs";
import { executarEtapa, falha, sobRaiz } from "./passos/contexto.mjs";

const PROJETO = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const USUARIO = /^[a-z_][a-z0-9_-]*\$?$/;
const CHAVES = new Set([
  "diretorioCompose",
  "diretorioConfig",
  "diretorioEstado",
  "projeto",
  "montagemBackup",
]);
const MODOS_AMBIENTE = new Set([0o600, 0o640, 0o400, 0o440]);
const ROTINAS = new Set([
  "agenda.sh",
  "backup-banco.sh",
  "backup-planilhas.sh",
  "atualizar.sh",
  "renovar-certificado.sh",
]);
const COMANDOS_EXECUTOR = new Set(["backup", "atualizar", "confirmar-remoto", "restaurar"]);
const OPERADOR_SHELL = /^[;&|<>()]$/;

function recusar(mensagem) {
  throw falha("E_VALIDACAO", mensagem, {
    dica: "Confira o alvo, os arquivos da instalação existente e a drenagem do legado.",
    documentacao: "docs/instalador.md#adotar-a-manutenção-de-uma-instalação-existente",
  });
}

function caminhoAbsoluto(valor, raiz) {
  if (
    typeof valor !== "string" ||
    !path.isAbsolute(valor) ||
    /[\x00-\x1f\x7f]/.test(valor) ||
    path.resolve(valor) !== valor ||
    valor === raiz ||
    !valor.startsWith(raiz === "/" ? "/" : `${raiz}/`)
  ) {
    recusar("A adoção exige caminhos absolutos, canônicos e dentro da raiz selecionada.");
  }
  return valor;
}

function diretorioReal(valor, raiz) {
  const caminho = caminhoAbsoluto(valor, raiz);
  try {
    if (fs.realpathSync(caminho) === caminho && fs.lstatSync(caminho).isDirectory()) return caminho;
  } catch {
    // O alvo precisa existir; a adoção não cria caminhos de instalação.
  }
  recusar("Um diretório da adoção está ausente, não é regular ou usa link simbólico.");
}

function abrirPrivado(caminho, { uid, limite, modos = new Set([0o600]) }) {
  let fd;
  try {
    if (fs.realpathSync(caminho) !== caminho) recusar("A adoção não aceita links simbólicos.");
    fd = fs.openSync(
      caminho,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );
    const info = fs.fstatSync(fd);
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      !modos.has(info.mode & 0o7777) ||
      info.size > limite ||
      (uid !== undefined && info.uid !== uid)
    ) {
      recusar("O arquivo da adoção não é regular, privado ou da conta esperada.");
    }
    return { texto: fs.readFileSync(fd, "utf8"), info };
  } catch (erro) {
    if (erro?.codigo) throw erro;
    recusar("Não foi possível abrir um arquivo privado da adoção.");
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export function lerDescritorAdocao(dados, caminho, raiz) {
  if (
    !dados ||
    typeof dados !== "object" ||
    Array.isArray(dados) ||
    Object.keys(dados).some((chave) => !CHAVES.has(chave))
  ) {
    recusar("O descritor adocaoManutencao contém campos inválidos.");
  }
  caminhoAbsoluto(caminho, raiz);
  const lido = abrirPrivado(caminho, {
    uid: raiz === "/" ? 0 : process.geteuid(),
    limite: 1024 * 1024,
  });
  const confirmado = JSON.parse(lido.texto).adocaoManutencao;
  if (JSON.stringify(confirmado) !== JSON.stringify(dados)) {
    recusar("O descritor da adoção mudou durante a leitura.");
  }
  if (typeof dados.projeto !== "string" || !PROJETO.test(dados.projeto)) {
    recusar("A adoção exige o nome explícito do projeto Compose.");
  }
  return {
    projeto: dados.projeto,
    diretorioCompose: diretorioReal(dados.diretorioCompose, raiz),
    diretorioConfig: diretorioReal(dados.diretorioConfig, raiz),
    diretorioEstado: diretorioReal(dados.diretorioEstado, raiz),
    montagemBackup: dados.montagemBackup,
  };
}

export function prepararAlvoAdocao(ctx, adocao) {
  const { raiz } = ctx;
  const { projeto, diretorioCompose, diretorioConfig, diretorioEstado } = adocao;
  const diretorios = [diretorioCompose, diretorioConfig, diretorioEstado];
  if (new Set(diretorios).size !== 3) {
    recusar("Checkout, configuração e estado legado precisam ser diretórios distintos.");
  }
  const pastas = diretorios.map((pasta) => {
    const info = fs.lstatSync(diretorioReal(pasta, raiz));
    return [info.dev, info.ino, info.uid];
  });
  const identidade = path.join(diretorioConfig, "identidade.json");
  const appEnv = path.join(diretorioConfig, "app.env");
  const opsEnv = path.join(diretorioConfig, "ops.env");
  const registro = lerIdentidadeDaTravaLegada(identidade, projeto);
  if (pastas[0][2] !== registro.uid) {
    recusar("O dono do checkout diverge do dono da identidade da adoção.");
  }
  const arquivosAmbiente = [appEnv, opsEnv].map((arquivo) => {
    const lido = abrirPrivado(arquivo, { limite: 1024 * 1024, modos: MODOS_AMBIENTE });
    if (![0, registro.uid].includes(lido.info.uid)) {
      recusar("O dono dos env-files não corresponde à conta operacional da adoção.");
    }
    return lido;
  });
  const caminhos = {
    raiz,
    appDir: diretorioCompose,
    configDir: diretorioConfig,
    estadoDir: diretorioEstado,
    estado: path.join(diretorioEstado, "instalacao.json"),
    appEnv,
    opsEnv,
    identidade,
    projetoCompose: projeto,
    cronFrequenciapp: sobRaiz(raiz, `/etc/cron.d/frequenciapp-${projeto}`),
  };
  const env = lerAmbienteInstalacao(
    { ...ctx, adocao, caminhos },
    { app: arquivosAmbiente[0].texto, ops: arquivosAmbiente[1].texto },
  );
  if (env.get("COMPOSE_PROJECT_NAME") !== projeto) {
    recusar("O projeto do ambiente diverge da adoção.");
  }

  const usuarioServico = env.get("SERVIDOR_USUARIO");
  if (!USUARIO.test(usuarioServico ?? ""))
    recusar("Declare a conta operacional em SERVIDOR_USUARIO para a adoção.");
  caminhos.lockDir = diretorioReal(env.get("SERVIDOR_LOCK_DIR"), raiz);
  const backupBancoExplicito = env.get("BACKUP_BANCO_DIR");
  const backupDirExplicito = env.get("BACKUP_DIR");
  if (backupBancoExplicito) {
    caminhos.backupBancoDir = diretorioReal(backupBancoExplicito, raiz);
    caminhos.backupDir = backupDirExplicito
      ? diretorioReal(backupDirExplicito, raiz)
      : caminhos.backupBancoDir;
  } else {
    if (backupDirExplicito === "") {
      recusar(
        "BACKUP_DIR precisa ser um caminho absoluto quando BACKUP_BANCO_DIR não está definido.",
      );
    }
    const backupDir =
      backupDirExplicito === undefined
        ? sobRaiz(raiz, "/var/backups/frequenciapp")
        : backupDirExplicito;
    caminhos.backupDir = diretorioReal(backupDir, raiz);
    caminhos.backupBancoDir = diretorioReal(path.join(caminhos.backupDir, "banco"), raiz);
  }
  caminhos.logDir = caminhoAbsoluto(
    env.get("LOG_DIR") || sobRaiz(raiz, "/var/log/frequenciapp"),
    raiz,
  );
  const configuracao = {
    ...ctx.configuracao,
    diretorioFonte: diretorioCompose,
    fuso: env.get("TZ_APP") || ctx.configuracao.fuso,
    proxy: env.get("PROXY_TIPO") || ctx.configuracao.proxy,
    proxyModo: env.get("PROXY_MODO") || ctx.configuracao.proxyModo,
    tls: env.get("TLS_MODO") || ctx.configuracao.tls,
  };
  const autoridadeAdocao = {
    uid: registro.uid,
    trava: registro.trava,
    pastas,
    fontes: [
      [registro.dev, registro.ino, registro.uid, registro.sha256],
      ...arquivosAmbiente.map(({ texto, info }) => [
        info.dev,
        info.ino,
        info.uid,
        createHash("sha256").update(texto).digest("hex"),
      ]),
    ],
  };
  return { caminhos, usuarioServico, configuracao, autoridadeAdocao };
}

export function reconferirAutoridadeAdocao(ctx) {
  const atual = prepararAlvoAdocao(ctx, ctx.adocao);
  if (JSON.stringify(atual.autoridadeAdocao) !== JSON.stringify(ctx.autoridadeAdocao)) {
    recusar("A identidade ou os env-files do alvo mudaram durante a adoção.");
  }
}

function palavrasCron(linha) {
  const palavras = [];
  for (const palavra of linha.match(/(?:'[^']*'|"[^"]*"|\\.|[^\s'"\\;&|<>()])+|[;&|<>()]/g) ?? []) {
    if (palavra.startsWith("#")) break;
    palavras.push(palavra.replace(/'([^']*)'|"([^"]*)"|\\(.)/g, (_, a, b, c) => a ?? b ?? c));
  }
  return palavras;
}

function parDaReferenciaCron(ctx, caminho, campo) {
  const raizPadrao = caminhosExecutor(ctx.raiz).base;
  const real = fs.realpathSync(caminho);
  const base = path.dirname(path.dirname(path.dirname(real)));
  const sufixo = base.startsWith(`${raizPadrao}-`) ? base.slice(raizPadrao.length + 1) : "";
  if (base !== raizPadrao && !PROJETO.test(sufixo)) throw new Error();
  const adocao = sufixo ? { projeto: sufixo } : undefined;
  const { atualBinario, atualConfig } = caminhosExecutor(ctx.raiz, adocao);
  const par = lerParAtivo({ ...ctx, adocao });
  const atual = campo === "binarioCaminho" ? atualBinario : atualConfig;
  if (par?.[campo] !== real || (caminho !== real && caminho !== atual)) throw new Error();
  return par;
}

function projetoExecutorNoCron(ctx, binario, argumentos) {
  let config;
  let simular = false;
  const posicionais = [];
  for (let i = 0; i < argumentos.length; i++) {
    const palavra = argumentos[i];
    if (OPERADOR_SHELL.test(palavra)) break;
    if (palavra === "--ajuda" || palavra === "-h") return null;
    if (palavra === "--simular") simular = true;
    if (palavra === "--config") config = argumentos[++i] ?? "";
    else if (palavra.startsWith("--config=")) config = palavra.slice("--config=".length);
    else if (
      ["--conjunto", "--origem", "--identidade", "--transacao", "--plano-hash"].includes(palavra)
    )
      i++;
    else if (!palavra.startsWith("-")) posicionais.push(palavra);
  }
  const [comando, subcomando] = posicionais;
  if (
    !COMANDOS_EXECUTOR.has(comando) ||
    (comando === "atualizar" && (!subcomando || subcomando === "plano")) ||
    (comando === "backup" && simular)
  )
    return null;
  try {
    caminhoAbsoluto(binario, ctx.raiz);
    const par = parDaReferenciaCron(ctx, binario, "binarioCaminho");
    if (config === undefined) return validarConfiguracaoManutencao(par.configuracao).projeto;
    caminhoAbsoluto(config, ctx.raiz);
    // --config tem precedência sobre o arquivo junto ao executável real.
    const explicito = parDaReferenciaCron(ctx, config, "configCaminho");
    return validarConfiguracaoManutencao(explicito.configuracao).projeto;
  } catch {
    recusar("Há um disparo do executor cuja configuração ou projeto não pôde ser conferido.");
  }
}

function invocaExecutor(palavras, indice) {
  const anteriores = palavras.slice(0, indice);
  const inicio = anteriores.findLastIndex((palavra) => /^[;&|()]$/.test(palavra)) + 1;
  const prefixo = anteriores.slice(inicio);
  const comando = prefixo.find((palavra) => !/^\w+=/.test(palavra));
  // Uma referência em texto não é um disparo; wrappers não são descartados.
  return !comando || !["echo", "printf"].includes(path.basename(comando));
}

function cronDoAlvo(texto, ctx, cronDeSistema, rotinas) {
  const { caminhos } = ctx;
  const projeto = caminhos.projetoCompose;
  const diretorios = [
    caminhos.appDir,
    caminhos.configDir,
    caminhos.estadoDir,
    caminhosExecutor(caminhos.raiz, { projeto }).base,
  ];
  const corresponde = (valor) =>
    diretorios.some((dir) => valor === dir || valor.startsWith(`${dir}/`));
  const ambiente = new Map();
  const prefixo = /^(?:@\w+|(?:\S+\s+){4}\S+)\s+/;
  for (const linha of String(texto ?? "").split("\n")) {
    const comando = linha.trim();
    if (!comando || comando.startsWith("#")) continue;
    const variavel = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(comando);
    if (variavel) {
      ambiente.set(variavel[1], palavrasCron(variavel[2]).join(" "));
      continue;
    }
    if (!prefixo.test(comando)) continue;
    const palavras = palavrasCron(comando.replace(prefixo, "").split(/(?<!\\)%/, 1)[0]);
    if (cronDeSistema) palavras.shift();
    // O executor fixa o daemon local e passa seu próprio --project-name ao Compose.
    if (
      palavras.some(
        (palavra, i) =>
          path.basename(palavra) === "frequenciapp-manutencao" &&
          invocaExecutor(palavras, i) &&
          projetoExecutorNoCron(ctx, palavra, palavras.slice(i + 1)) === projeto,
      )
    )
      return true;
    if (!palavras.some((palavra) => rotinas.has(path.basename(palavra)))) continue;
    if (
      ambiente.get("COMPOSE_PROJECT_NAME") === projeto ||
      [...ambiente.values()].some(corresponde) ||
      palavras.some((palavra, i) => {
        const valor = /^(?:\w+|--[\w-]+)=(.*)$/.exec(palavra)?.[1] ?? palavra;
        return (
          corresponde(valor) ||
          palavra === `COMPOSE_PROJECT_NAME=${projeto}` ||
          palavra === `--project-name=${projeto}` ||
          (["-p", "--project-name"].includes(palavra) && palavras[i + 1] === projeto)
        );
      })
    )
      return true;
  }
  return false;
}

export function conferirRotinasLegadas(ctx, { volta = false, finalPadrao = false } = {}) {
  const { caminhos, usuarioServico } = ctx;
  const suspender =
    "Suspenda os disparos do executor e outros produtores para este alvo e drene as tarefas antes da volta.";
  const alvo = finalPadrao ? "este projeto Compose" : "o alvo da adoção";
  const produtoresLegados =
    volta || finalPadrao ? new Set(["backup-banco.sh", "atualizar.sh"]) : ROTINAS;
  for (const usuario of new Set(["root", usuarioServico])) {
    const resultado = executarEtapa(ctx, "crontab", ["-u", usuario, "-l"], {
      ambienteExclusivo: true,
      env: { PATH: "/usr/sbin:/usr/bin:/sbin:/bin", LC_ALL: "C" },
      timeout: 5000,
    });
    const semCrontab =
      resultado.status === 1 &&
      String(resultado.stderr ?? "").trim() === `no crontab for ${usuario}`;
    if (resultado.status !== 0 && !semCrontab)
      recusar("Não foi possível conferir o crontab da conta operacional ou de root.");
    if (!semCrontab && cronDoAlvo(resultado.stdout, ctx, false, produtoresLegados))
      recusar(volta ? suspender : `O crontab ainda contém um produtor para ${alvo}.`);
  }
  const pasta = sobRaiz(ctx.raiz, "/etc/cron.d");
  const infoPasta = fs.lstatSync(pasta, { throwIfNoEntry: false });
  if (infoPasta && !infoPasta.isDirectory()) recusar("O diretório de cron do host não é regular.");
  const candidatos = [
    sobRaiz(ctx.raiz, "/etc/crontab"),
    ...(infoPasta
      ? fs
          .readdirSync(pasta)
          .filter((nome) => /^[a-zA-Z0-9_-]+$/.test(nome))
          .map((nome) => path.join(pasta, nome))
      : []),
  ];
  for (const caminho of candidatos) {
    const gerenciado = caminho === caminhos.cronFrequenciapp;
    if (!volta && gerenciado) continue;
    const info = fs.lstatSync(caminho, { throwIfNoEntry: false });
    if (!info) continue;
    if (!info.isFile() || info.size > 1024 * 1024)
      recusar("Um arquivo de cron do host não pôde ser conferido.");
    if (
      cronDoAlvo(
        fs.readFileSync(caminho, "utf8"),
        ctx,
        true,
        gerenciado ? new Set() : produtoresLegados,
      )
    )
      recusar(volta ? suspender : `Outro cron ainda contém um produtor para ${alvo}.`);
  }
}

export function lerIdentidadeDaTravaLegada(caminho, projeto, uid) {
  const { texto, info } = abrirPrivado(caminho, { uid, limite: 64 * 1024 });
  let dados;
  try {
    dados = JSON.parse(texto);
  } catch {
    recusar("A identidade da trava legada é ilegível.");
  }
  if (
    dados?.versao !== 1 ||
    dados.fase !== "adotada" ||
    dados.projeto !== projeto ||
    typeof dados.daemon !== "string" ||
    !dados.daemon ||
    !/^[a-f0-9]{64}$/.test(dados.trava ?? "")
  )
    recusar("A identidade da trava legada não corresponde ao projeto Compose.");
  return {
    uid: info.uid,
    trava: dados.trava,
    dev: info.dev,
    ino: info.ino,
    sha256: createHash("sha256").update(texto).digest("hex"),
  };
}

export function sobTravaLegada(ctx, publicar, autoridade = ctx.autoridadeAdocao) {
  const { caminhos } = ctx;
  const { trava, uid } = autoridade;
  if (ctx.adocao) reconferirAutoridadeAdocao(ctx);
  const arquivo = path.join(caminhos.lockDir, `operacoes-${trava}.lock`);
  let fd;
  try {
    const pasta = fs.lstatSync(caminhos.lockDir, { bigint: true });
    const conferirPasta = () => {
      const atual = fs.lstatSync(caminhos.lockDir, { bigint: true });
      if (
        !atual.isDirectory() ||
        atual.uid !== BigInt(uid) ||
        (atual.mode & 0o7777n) !== 0o700n ||
        atual.dev !== pasta.dev ||
        atual.ino !== pasta.ino ||
        fs.realpathSync(caminhos.lockDir) !== caminhos.lockDir
      )
        recusar("O diretório da trava legada não pertence à autoridade operacional esperada.");
    };
    conferirPasta();
    fd = fs.openSync(
      arquivo,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );
    const verificar = () => {
      conferirPasta();
      const info = fs.fstatSync(fd, { bigint: true });
      const nome = fs.lstatSync(arquivo, { bigint: true });
      if (
        !info.isFile() ||
        info.uid !== BigInt(uid) ||
        info.nlink !== 1n ||
        info.dev !== nome.dev ||
        info.ino !== nome.ino ||
        (info.mode & 0o7777n) !== 0o600n
      )
        recusar("A trava legada não corresponde ao inode esperado.");
    };
    verificar();
    const travaObtida = spawnSync("flock", ["-n", "-x", "3"], {
      env: { PATH: "/usr/sbin:/usr/bin:/sbin:/bin" },
      stdio: ["ignore", "ignore", "ignore", fd],
      timeout: 5000,
    });
    if (travaObtida.status !== 0) recusar("A trava legada está ocupada ou não pôde ser conferida.");
    verificar();
    return publicar(verificar);
  } catch (erro) {
    if (erro?.codigo) throw erro;
    recusar("A trava legada precisa existir e ser conferida antes da troca do cron.");
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
