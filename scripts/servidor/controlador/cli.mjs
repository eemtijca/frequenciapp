// Instala e executa operações de um snapshot protegido, com journal e pins físicos.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { verificarCapacidadeRclone } from "../dropbox-estado.mjs";
import { politicaMigracoesAuto } from "../ambiente-seguro.mjs";
import { resolverProxyDoAmbiente } from "../proxy-compose.mjs";

import {
  exigir,
  protegido,
  json,
  hash,
  sincronizar,
  exclusivo,
  operador,
  perfil,
  lerAmbiente,
  verificarEstadoLegado,
  verificarCheckout,
  verificarJournal,
  verificarPin,
  exigirEvidenciaMigracoesAuto,
  lerAprovacaoMigracoesAuto,
  verificarRecusaMigracoesAuto,
  CODIGO_ABORTO_MIGRACOES_AUTO,
  autorizar,
} from "./contrato.mjs";

const aqui = path.dirname(fileURLToPath(import.meta.url));
const pathSistema = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
function mkdir(nome) {
  fs.mkdirSync(nome, { mode: 0o700 });
  sincronizar(path.dirname(nome));
}
function resultado(r, mensagem) {
  exigir(!r.error && !r.signal && r.status === 0, mensagem);
  return r.stdout;
}
function comando(bin, args, env, fd = false) {
  return spawnSync(bin, args, {
    env,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    stdio: fd
      ? ["ignore", "pipe", "pipe", "ignore", "ignore", "ignore", "ignore", "ignore", "ignore", 9]
      : undefined,
  });
}
function shell(p, env, codigo, args = [], fd = false) {
  return comando(
    "/bin/bash",
    [
      "--noprofile",
      "--norc",
      "-c",
      'set -Eeuo pipefail; . "$1"; shift; ' + codigo,
      "operacao",
      `${p.snapshot}/scripts/servidor/comum.sh`,
      ...args,
    ],
    env,
    fd,
  );
}
function opcoes(args) {
  const o = {};
  while (args.length) {
    const n = args.shift();
    exigir(
      [
        "--fonte",
        "--app",
        "--config",
        "--prefixo",
        "--operador",
        "--bin-dir",
        "--plano",
        "--confirmar",
      ].includes(n),
      "Opção de instalação desconhecida.",
    );
    exigir(!Object.hasOwn(o, n), "Opção repetida.");
    o[n] = ["--plano", "--confirmar"].includes(n) ? true : args.shift();
  }
  exigir(Boolean(o["--plano"]) !== Boolean(o["--confirmar"]), "Escolher --plano ou --confirmar.");
  return o;
}
function inventariar(raiz, relativo, arquivos, ignorar = new Set()) {
  if (ignorar.has(relativo)) return;
  const nome = path.join(raiz, relativo),
    s = protegido(nome, fs.lstatSync(nome).isDirectory() ? "diretorio" : "arquivo");
  if (s.isDirectory())
    for (const n of fs.readdirSync(nome).sort())
      inventariar(raiz, path.join(relativo, n), arquivos, ignorar);
  else arquivos[relativo] = fs.readFileSync(nome);
}
function mesmoArquivo(a, b) {
  try {
    return fs.realpathSync(a) === fs.realpathSync(b);
  } catch {
    return path.resolve(a) === path.resolve(b);
  }
}
// Usa a mesma resolução do comum.sh para não manter duas listas divergentes.
function resolverCompose(fonte, p, env) {
  const r = spawnSync(
    "/bin/bash",
    [
      "--noprofile",
      "--norc",
      "-c",
      'set -Eeuo pipefail; . "$1"; listar_compose_em "$2"',
      "compose",
      `${fonte}/scripts/servidor/comum.sh`,
      p.app,
    ],
    {
      env: { ...env, APP_DIR: p.app },
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  exigir(
    !r.error && !r.signal && r.status === 0,
    (r.stderr ?? "").trim() || "Não foi possível resolver a lista Compose efetiva.",
  );
  const lista = r.stdout
    .split("\n")
    .map((n) => n.trim())
    .filter(Boolean);
  exigir(
    lista.length > 0 && lista.every((n) => path.isAbsolute(n)),
    "Lista Compose efetiva inválida.",
  );
  return lista;
}
// Copia o overlay, as configurações da observabilidade e o que o proxy usa.
function copiarConfiguracoes(p, env, composes, arquivos) {
  const overlay = `${p.app}/compose.observabilidade.yml`;
  if (fs.existsSync(overlay)) {
    protegido(overlay);
    arquivos["compose.observabilidade.yml"] = fs.readFileSync(overlay);
  }
  const nomes = new Set(composes.map((n) => path.basename(n)));
  const overlayNaLista = composes.some((n) => mesmoArquivo(n, overlay));
  const infra = `${p.app}/infra/observabilidade`;
  if (fs.existsSync(infra)) inventariar(p.app, "infra/observabilidade", arquivos);
  else
    exigir(
      env.OBSERVABILIDADE_HABILITADA !== "true" && !overlayNaLista,
      "Configuração de observabilidade não encontrada no checkout.",
    );
  if (overlayNaLista) {
    for (const chave of ["PROMETHEUS_CONFIG", "BLACKBOX_CONFIG_DIR"]) {
      if (!env[chave]) continue;
      const relativo = path.relative(p.app, path.resolve(p.app, env[chave]));
      exigir(
        !path.isAbsolute(env[chave]) && relativo && !relativo.startsWith(".."),
        `${chave} precisa apontar para um caminho relativo dentro do checkout no perfil adotado.`,
      );
      inventariar(p.app, relativo, arquivos);
    }
  }
  if (nomes.has("compose.servidor-caddy.yml")) {
    const relativo = env.CADDYFILE || "infra/servidor/Caddyfile";
    exigir(
      !path.isAbsolute(relativo),
      "CADDYFILE absoluto não é copiado para o snapshot; usar caminho relativo ao checkout.",
    );
    const absoluto = path.resolve(p.app, relativo);
    exigir(
      absoluto.startsWith(`${p.app}/`),
      "CADDYFILE precisa ficar dentro do checkout para entrar no snapshot.",
    );
    exigir(fs.existsSync(absoluto), `Arquivo do Caddy não encontrado: ${relativo}`);
    protegido(absoluto);
    arquivos[path.relative(p.app, absoluto)] = fs.readFileSync(absoluto);
  }
  if (nomes.has("compose.servidor-nginx.yml")) {
    const nginx = `${p.app}/infra/servidor/nginx`;
    exigir(fs.existsSync(nginx), "Diretório do Nginx não encontrado no checkout.");
    inventariar(
      p.app,
      "infra/servidor/nginx",
      arquivos,
      new Set(["infra/servidor/nginx/certificados"]),
    );
  }
}
function validarOperadorEConfig(p) {
  operador(p.operador);
  protegido(p.app, "diretorio");
  protegido(p.config, "diretorio", true);
  for (const n of ["appEnv", "opsEnv", "identidade"]) protegido(p[n], "arquivo", true);
  const i = json(p.identidade);
  exigir(
    i.fase === "adotada" && /^[a-f0-9]{64}$/.test(i.trava),
    "Perfil Compose requer identidade explicitamente adotada.",
  );
  p.alvo = i.trava;
  p.projeto = i.projeto;
  p.identidadeSha256 = hash(fs.readFileSync(p.identidade));
  p.appEnvSha256 = hash(fs.readFileSync(p.appEnv));
  p.opsEnvSha256 = hash(fs.readFileSync(p.opsEnv));
}
async function instalar(args) {
  exigir(process.getuid() === 0, "A instalação requer root.");
  const o = opcoes([...args]);
  const fonte = o["--fonte"],
    prefixo = o["--prefixo"] ?? "/opt/frequenciapp-controlador";
  exigir(
    typeof fonte === "string" &&
      typeof o["--app"] === "string" &&
      typeof o["--config"] === "string",
    "Informar --fonte, --app e --config.",
  );
  exigir(!fs.existsSync(prefixo), "Prefixo já existe; não sobrescrever controlador ou journal.");
  protegido(path.dirname(prefixo), "diretorio");
  const p = {
    versao: 1,
    tipo: "compose-host",
    prefixo,
    app: o["--app"],
    config: o["--config"],
    operador: o["--operador"],
    dados: `${prefixo}/dados`,
    snapshot: `${prefixo}/snapshot`,
    path: pathSistema,
    node: process.execPath,
  };
  for (const n of [fonte, p.app, p.config, prefixo])
    exigir(
      path.isAbsolute(n) && path.resolve(n) === n && !/[\s'"%]/.test(n),
      "Caminhos canônicos sem espaços ou metacaracteres são exigidos neste perfil.",
    );
  exigir(
    !p.app.startsWith(prefixo + "/") &&
      !prefixo.startsWith(p.app + "/") &&
      !fonte.startsWith(prefixo + "/"),
    "Snapshot e dados precisam estar fora do checkout.",
  );
  if (o["--bin-dir"]) {
    protegido(o["--bin-dir"], "diretorio");
    for (const n of fs.readdirSync(o["--bin-dir"])) protegido(`${o["--bin-dir"]}/${n}`);
    p.path = `${o["--bin-dir"]}:${p.path}`;
  }
  p.appEnv = `${p.config}/app.env`;
  p.opsEnv = `${p.config}/ops.env`;
  p.identidade = `${p.config}/identidade.json`;
  for (const n of ["estado", "backups", "logs", "locks"]) p[n] = `${p.dados}/${n}`;
  validarOperadorEConfig(p);
  const arquivos = {};
  inventariar(fonte, "scripts/servidor", arquivos);
  inventariar(fonte, "src/infra/schema-postgres.mjs", arquivos);
  inventariar(fonte, "docker/app/migrar.mjs", arquivos);
  for (const n of ["cli.mjs", "contrato.mjs", "trancar.sh"])
    exigir(arquivos[`scripts/servidor/controlador/${n}`], "Fonte operacional incompleta.");
  // O instalador também funciona quando chamado de uma cópia revisada dos scripts.
  p.migradorSha256 = hash(arquivos["docker/app/migrar.mjs"]);
  const env = lerAmbiente(p, true);
  const { normalizarHorarioCron } = await import("./horario-cron.mjs");
  for (const chave of [
    "AGENDA_HORARIO",
    "BACKUP_HORARIO",
    "BACKUP_PLANILHAS_HORARIO",
    "ATUALIZAR_HORARIO",
    "CERTBOT_RENOVAR_HORARIO",
  ]) {
    exigir(
      env[chave] === undefined || normalizarHorarioCron(env[chave]) !== null,
      `Horário cron inválido para ${chave}; nenhuma adoção foi aplicada.`,
    );
  }
  verificarEstadoLegado(p);
  verificarCheckout(p);
  exigir(
    (env.BACKUP_MODO ?? "compose") === "compose" &&
      !env.DATABASE_URL &&
      !env.DIRECT_URL &&
      !env.BACKUP_DATABASE_URL,
    "Primeiro perfil aceita apenas banco interno Compose sem conexões URL paralelas.",
  );
  const composes = resolverCompose(fonte, p, env);
  const overlay = `${p.app}/compose.observabilidade.yml`;
  if (env.OBSERVABILIDADE_HABILITADA === "true")
    exigir(
      composes.some((n) => mesmoArquivo(n, overlay)),
      "OBSERVABILIDADE_HABILITADA=true exige compose.observabilidade.yml na lista Compose efetiva.",
    );
  for (const original of composes) {
    exigir(fs.existsSync(original), `Arquivo Compose não encontrado: ${original}`);
    protegido(original);
  }
  copiarConfiguracoes(p, env, composes, arquivos);
  const proxy = resolverProxyDoAmbiente(env);
  p.compose = composes.map((n, i) => {
    const nome = path.basename(n);
    // As três camadas do host mantêm os nomes para conferir ordem e exclusividade no snapshot.
    const destino =
      proxy.modo === "sistema" && proxy.arquivosCompose.includes(nome) ? nome : `compose/${i}.yml`;
    arquivos[destino] = fs.readFileSync(n);
    return `${p.snapshot}/${destino}`;
  });
  // A captura somente leitura precisa conferir a identidade atual antes de qualquer instalação.
  const pre = { ...p, snapshot: fonte };
  const conferencia = shell(
    pre,
    {
      ...env,
      TMPDIR: process.env.TMPDIR ?? "/tmp",
      APP_DIR: p.app,
      COMPOSE_DIR: p.app,
      SERVIDOR_SCRIPTS_DIR: `${fonte}/scripts/servidor`,
      COMPOSE_ARQUIVOS: composes.join(":"),
    },
    'montar_compose; conferir_identidade conferir; [ "$SERVIDOR_ALVO_CHAVE" = "$1" ]',
    [p.alvo],
  );
  exigir(
    conferencia.status === 0,
    "Identidade Compose efetiva não confere; nenhuma instalação aplicada.",
  );
  if (o["--plano"]) {
    console.log(
      JSON.stringify({
        plano: true,
        prefixo,
        app: p.app,
        operador: p.operador,
        alvo: p.alvo,
        snapshotArquivos: Object.keys(arquivos).length,
        cron: "não instalado",
        sudo: "não instalado",
      }),
    );
    return;
  }
  mkdir(prefixo);
  mkdir(p.snapshot);
  mkdir(p.dados);
  for (const n of ["estado", "backups", "logs", "locks", "journal", "pins"])
    mkdir(`${p.dados}/${n}`);
  const manifesto = {};
  for (const [nome, bytes] of Object.entries(arquivos)) {
    fs.mkdirSync(path.dirname(`${p.snapshot}/${nome}`), { recursive: true, mode: 0o700 });
    exclusivo(`${p.snapshot}/${nome}`, bytes);
    if (nome.endsWith(".sh")) {
      fs.chmodSync(`${p.snapshot}/${nome}`, 0o700);
      sincronizar(`${p.snapshot}/${nome}`);
    }
    manifesto[nome] = hash(bytes);
  }
  exclusivo(`${p.snapshot}/manifesto.json`, manifesto);
  p.manifestoSha256 = hash(fs.readFileSync(`${p.snapshot}/manifesto.json`));
  exclusivo(`${prefixo}/perfil.json`, p);
  const entrada = `#!/bin/sh\n# Entrada fixa: não carrega ambiente do chamador.\nexec /usr/bin/env -i PATH=${pathSistema} ${p.node} ${p.snapshot}/scripts/servidor/controlador/cli.mjs executar ${prefixo}/perfil.json "$@"\n`;
  exclusivo(`${prefixo}/executar`, Buffer.from(entrada));
  fs.chmodSync(`${prefixo}/executar`, 0o700);
  sincronizar(`${prefixo}/executar`);
  sincronizar(prefixo);
  perfil(`${prefixo}/perfil.json`);
  verificarJournal(p);
  console.log(
    JSON.stringify({
      instalado: true,
      entrada: `${prefixo}/executar`,
      perfil: `${prefixo}/perfil.json`,
      cron: "não instalado",
      sudo: "não instalado",
    }),
  );
}
function observar(p, env) {
  const ids = resultado(
    shell(p, env, "montar_compose; compose ps -aq", [], true),
    "Não foi possível observar os IDs Compose.",
  )
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  exigir(
    ids.length > 0 && ids.every((id) => /^[a-zA-Z0-9_.-]+$/.test(id)),
    "IDs Compose indisponíveis.",
  );
  const raw = JSON.parse(
    resultado(comando("docker", ["inspect", ...ids], env, true), "Inspeção dos recursos falhou."),
  );
  exigir(Array.isArray(raw) && raw.length === ids.length, "Inspeção incompleta.");
  return raw.map((c) => {
    exigir(
      ids.includes(c.Id) &&
        c.Config?.Labels?.["com.docker.compose.project"] === p.projeto &&
        typeof c.Image === "string" &&
        typeof c.State?.Running === "boolean",
      "Recurso observado sem identidade/estado físico.",
    );
    return {
      id: c.Id,
      imagem: c.Image,
      servico: c.Config.Labels["com.docker.compose.service"],
      executando: c.State.Running,
      saude: c.State.Health?.Status ?? null,
    };
  });
}
async function fixar(p, env, operacao, reciboExplicito, reciboShaExplicito) {
  autorizar(`${p.prefixo}/perfil.json`, "atualizar");
  const raizBackup = `${p.backups}/banco`;
  const { provar } = await import(
    pathToFileURL(`${p.snapshot}/scripts/servidor/backup-compat.mjs`).href
  );
  const prova = provar({
    estadoDir: p.estado,
    backupDir: raizBackup,
    escopo: {
      alvo: p.alvo,
      banco: env.POSTGRES_DB ?? "frequencia",
      schema: env.DATABASE_SCHEMA ?? "public",
      remoto: env.BACKUP_REMOTO ?? "",
    },
    ambiente: env,
    verificarRemoto: false,
    permitirGo: false,
    conjunto: reciboExplicito ? reciboExplicito.replace(/\.confirmado\.json$/, "") : "",
  });
  if (reciboShaExplicito) {
    exigir(
      /^[a-f0-9]{64}$/.test(reciboShaExplicito) && prova.reciboSha256 === reciboShaExplicito,
      "Conjunto fixado diverge do hash validado.",
    );
  }
  const origem = prova.pasta ? `${raizBackup}/${prova.pasta}` : raizBackup;
  const { validarRecibo, conferirArtefatos } = await import(
    pathToFileURL(`${p.snapshot}/scripts/servidor/recibos.mjs`).href
  );
  const recibo = validarRecibo(json(`${origem}/${prova.recibo}`));
  exigir(
    recibo.escopo.alvo === p.alvo &&
      recibo.escopo.banco === (env.POSTGRES_DB ?? "frequencia") &&
      recibo.escopo.schema === (env.DATABASE_SCHEMA ?? "public") &&
      recibo.remoto === (env.BACKUP_REMOTO ?? ""),
    "Recibo não corresponde ao alvo, banco, schema e destino adotados.",
  );
  if (env.BACKUP_REMOTO) exigir(prova.remoto === true, "Backup remoto não confirmado.");
  else
    exigir(env.ATUALIZAR_PERMITIR_BACKUP_LOCAL === "true", "Backup local exige decisão explícita.");
  conferirArtefatos(origem, recibo);
  const pasta = `${p.dados}/pins/${operacao}`;
  mkdir(pasta);
  const arquivos = [];
  for (const n of [...recibo.artefatos.map((a) => a.nome), prova.recibo]) {
    protegido(`${origem}/${n}`, "arquivo", true);
    const bytes = fs.readFileSync(`${origem}/${n}`);
    exclusivo(`${pasta}/${n}`, bytes);
    arquivos.push({ nome: n, sha256: hash(bytes) });
  }
  const ponteiro = `${p.estado}/ultimo-backup.json`;
  if (fs.existsSync(ponteiro)) {
    const bytes = fs.readFileSync(ponteiro);
    exclusivo(`${pasta}/ponteiro.json`, bytes);
    arquivos.push({ nome: "ponteiro.json", sha256: hash(bytes) });
  }
  exclusivo(`${pasta}/pin.json`, {
    versao: 1,
    operacao,
    alvo: p.alvo,
    conjunto: prova.conjunto,
    reciboSha256: prova.reciboSha256,
    arquivos,
  });
  verificarPin(p, operacao);
}

const acoes = {
  atualizar: "atualizar.sh",
  "backup-banco": "backup-banco.sh",
  restaurar: "restaurar.sh",
  "backup-planilhas": "backup-planilhas.sh",
  agenda: "agenda.sh",
  "renovar-certificado": "renovar-certificado.sh",
  retencao: "controlador/retencao.sh",
};
function classificarAtualizacao(opcoes) {
  let ajuda = false,
    simular = false,
    registrar = false,
    agendado = false,
    modo,
    ref;
  for (let i = 0; i < opcoes.length; i++) {
    const n = opcoes[i];
    if (n === "--ajuda" || n === "-h") ajuda = true;
    else if (n === "--simular") simular = true;
    else if (n === "--registrar") registrar = true;
    else if (n === "--agendado") agendado = true;
    else if (n === "--ref") {
      exigir(ref === undefined, "Referência de atualização repetida.");
      ref = opcoes[++i];
      exigir(ref?.length === 40 && !/[^0-9a-f]/.test(ref), "--ref exige um SHA completo.");
    } else if (n === "--modo") {
      modo = opcoes[++i];
      exigir(["auto", "release", "main"].includes(modo), "Modo de atualização inválido.");
    } else
      exigir(
        ["--forcar", "--permitir-migracoes"].includes(n),
        "Opção de atualização desconhecida.",
      );
  }
  exigir(
    ref === undefined || (agendado && modo === "main" && !registrar),
    "--ref só é aceito em atualização agendada com --modo main.",
  );
  exigir(!(simular && registrar), "--simular e --registrar são incompatíveis.");
  const classe = ajuda
    ? "ajuda"
    : simular
      ? "simular"
      : registrar
        ? "registrar-atualizacao"
        : "preparar";
  return { classe, ref };
}
function conferirReferenciaAgendada(p, env, ref) {
  const remoto = env.ATUALIZAR_REMOTO || "origin";
  exigir(
    /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(remoto) && !/[\r\n]/.test(remoto),
    "Remoto de atualização inválido.",
  );
  const revisao = resultado(
    comando(
      "/usr/bin/git",
      [
        "--no-replace-objects",
        "-C",
        p.app,
        "rev-parse",
        "--verify",
        `refs/remotes/${remoto}/main^{commit}`,
      ],
      env,
    ),
    "Não foi possível conferir a main local do remoto configurado.",
  );
  exigir(revisao === `${ref}\n`, "--ref não corresponde à main local do remoto configurado.");
}
function classificarBackupBanco(opcoes) {
  // O parser Bash encerra na primeira ajuda; opção desconhecida anterior recusa.
  for (const opcao of opcoes) {
    if (opcao === "--ajuda" || opcao === "-h") return "ajuda";
    if (opcao !== "--verificar") break;
  }
  return "backup-banco";
}
function iniciarIntencao(p, env, operacao, acao, migracoesAuto = false) {
  const pasta = `${p.dados}/journal/${operacao}`;
  mkdir(pasta);
  exclusivo(`${pasta}/intencao.json`, {
    versao: 1,
    operacao,
    alvo: p.alvo,
    acao,
    snapshot: p.manifestoSha256,
    ...(migracoesAuto ? { migracoesAuto: true } : {}),
    em: new Date().toISOString(),
  });
  exclusivo(`${pasta}/observado-antes.json`, observar(p, env));
}
async function executar(arquivo, args, trancado) {
  const p = perfil(arquivo),
    env = lerAmbiente(p),
    acao = args[0],
    opcoes = args.slice(1);
  // O wrapper público do checkout é só um despachante. Nunca executa código
  // antigo do prefixo nem transfere sua autorização para uma geração obsoleta.
  if (
    !trancado &&
    acao === "instalar-rotinas" &&
    aqui !== `${p.snapshot}/scripts/servidor/controlador` &&
    !aqui.startsWith(`${p.prefixo}/`)
  ) {
    const r = spawnSync(`${p.prefixo}/executar`, args, {
      env: { PATH: pathSistema },
      stdio: "inherit",
    });
    process.exitCode = r.status ?? 1;
    return;
  }
  exigir(aqui === `${p.snapshot}/scripts/servidor/controlador`, "Geração obsoleta do controlador.");
  exigir(
    Object.hasOwn(acoes, acao) || ["estado", "instalar-rotinas"].includes(acao),
    "Operação não permitida; Compose arbitrário não é uma entrada do operador.",
  );
  const atualizacao = acao === "atualizar" ? classificarAtualizacao(opcoes) : null;
  const classe = atualizacao
    ? atualizacao.classe
    : acao === "backup-banco"
      ? classificarBackupBanco(opcoes)
      : acao;
  env.COMPOSE_ARQUIVOS = p.compose.join(":");
  if (!trancado) {
    const r = spawnSync("/bin/bash", [`${aqui}/trancar.sh`, arquivo, ...args], {
      env,
      stdio: "inherit",
    });
    process.exitCode = r.status ?? 1;
    return;
  }
  autorizar(arquivo, acao);
  if (atualizacao?.ref !== undefined) conferirReferenciaAgendada(p, env, atualizacao.ref);
  if (
    env.BACKUP_DROPBOX_CONFIG &&
    (classe === "backup-banco" || (acao === "atualizar" && classe === "preparar"))
  )
    verificarCapacidadeRclone(env);
  if (acao === "instalar-rotinas") {
    const { instalarRotinas } = await import("./cron.mjs");
    return instalarRotinas(p, opcoes);
  }
  if (acao === "estado") {
    console.log(JSON.stringify({ alvo: p.alvo, operacoes: verificarJournal(p), bloqueado: false }));
    return;
  }
  if (
    ["atualizar", "backup-banco", "restaurar"].includes(acao) &&
    !["ajuda", "simular"].includes(classe)
  ) {
    const { formatoConfigurado, inicializarFormato, exigirMarcadorLegadoDuravel } =
      await import("../backup-compat.mjs");
    const formato = formatoConfigurado(p.estado);
    if (formato === "") inicializarFormato(p.estado);
    exigir(
      formato !== "go",
      "Formato Go não é aceito pelo controlador legado. Não há fallback; preserve o marcador de formato.",
    );
    exigirMarcadorLegadoDuravel(p.estado);
  }
  const leitura = ["ajuda", "simular"].includes(classe),
    preparar = classe === "preparar";
  if (leitura) env.SERVIDOR_CONTROLADOR_LEITURA = classe;
  const operacao = leitura ? "" : randomUUID(),
    pasta = `${p.dados}/journal/${operacao}`;
  if (preparar) env.SERVIDOR_CONTROLADOR_PREPARACAO = operacao;
  else if (!leitura) {
    env.SERVIDOR_CONTROLADOR_OPERACAO = operacao;
    env.SERVIDOR_CONTROLADOR_ACAO = classe;
  }
  env.SERVIDOR_ALVO_CHAVE = p.alvo;
  env.SERVIDOR_LOCK_HERDADO = `${p.locks}/operacoes-${p.alvo}.lock`;
  let status = 1,
    sinal = null;
  try {
    if (!leitura && !preparar) iniciarIntencao(p, env, operacao, classe);
    const filho = spawn("/bin/bash", [`${p.snapshot}/scripts/servidor/${acoes[acao]}`, ...opcoes], {
      env,
      stdio: [
        "inherit",
        "inherit",
        "inherit",
        "ignore",
        "ignore",
        "ignore",
        "ignore",
        "ignore",
        "ignore",
        9,
      ],
    });
    // Sinal não prova conclusão do filho ou quiescência do Docker. Não matar nem parar serviços.
    let interrompido = false;
    const sinais = ["SIGINT", "SIGTERM", "SIGHUP"];
    const receber = () => {
      interrompido = true;
    };
    for (const s of sinais) process.on(s, receber);
    try {
      [status, sinal] = await new Promise((resolve, reject) => {
        filho.once("error", reject);
        filho.once("close", (code, signal) => resolve([code, signal]));
      });
    } finally {
      for (const s of sinais) process.off(s, receber);
    }
    // Código interno 10 só classifica no-op enquanto não houve intenção. Não
    // transforma falha de atualização iniciada em sucesso nem fabrica um pin.
    const semMudanca = preparar && status === 10 && !fs.existsSync(pasta);
    if (preparar && status === CODIGO_ABORTO_MIGRACOES_AUTO && !sinal && !interrompido) {
      const intent = json(`${pasta}/intencao.json`);
      const recusaSha256 = verificarRecusaMigracoesAuto(p, operacao, intent);
      const antes = json(`${pasta}/observado-antes.json`);
      const depois = observar(p, env);
      const porId = (a, b) => a.id.localeCompare(b.id);
      exigir(
        JSON.stringify(antes.sort(porId)) === JSON.stringify(depois.sort(porId)),
        "Recursos mudaram após a recusa; estado incerto.",
      );
      exclusivo(`${pasta}/observado-depois.json`, depois);
      exclusivo(`${pasta}/abortada.json`, {
        versao: 1,
        operacao,
        alvo: p.alvo,
        intencaoSha256: hash(fs.readFileSync(`${pasta}/intencao.json`)),
        recusaSha256,
        status,
      });
      verificarJournal(p);
      console.error("[controlador] Lote automático recusado antes da troca.");
      process.exitCode = status;
      return;
    }
    exigir(
      (status === 0 || semMudanca) && !sinal && !interrompido,
      "Filho não concluiu com sucesso confirmado; estado incerto.",
    );
    exigir(
      !preparar || semMudanca || fs.existsSync(pasta),
      "Atualizador não informou aplicação nem no-op.",
    );
    if (!leitura && !semMudanca) {
      const observado = observar(p, env);
      exclusivo(`${pasta}/observado-depois.json`, observado);
      const intent = json(`${pasta}/intencao.json`);
      const aprovacao = lerAprovacaoMigracoesAuto(p, operacao, intent);
      if (preparar) {
        exigir(
          observado.some(
            (c) =>
              c.servico === (env.SERVIDOR_SERVICO_APP ?? "app") &&
              c.executando &&
              c.saude === "healthy" &&
              (!aprovacao || c.imagem === aprovacao.imagem),
          ),
          "Saúde física não confirmada.",
        );
        if (!aprovacao) verificarPin(p, operacao);
      }
      exclusivo(`${pasta}/concluida.json`, {
        versao: 1,
        operacao,
        alvo: p.alvo,
        intencaoSha256: hash(fs.readFileSync(`${pasta}/intencao.json`)),
        ...(aprovacao ? { migracoesAutoSha256: aprovacao.sha256 } : {}),
        em: new Date().toISOString(),
        status: 0,
      });
      if (aprovacao) {
        verificarJournal(p);
        console.log(`[controlador] Atualização automática concluída para ${aprovacao.commit}.`);
      }
    }
    process.exitCode = 0;
  } catch (e) {
    if (!leitura && fs.existsSync(pasta)) {
      let observado;
      try {
        observado = { confirmado: true, recursos: observar(p, env) };
      } catch {
        observado = { confirmado: false };
      }
      try {
        exclusivo(`${pasta}/incerta.json`, {
          versao: 1,
          operacao,
          alvo: p.alvo,
          status,
          sinal,
          observado,
          motivo: "Não foi possível confirmar a conclusão durável. Não é prova de quiescência.",
        });
      } catch {
        try {
          fs.writeFileSync(`${pasta}/incerta.json`, '{"bloqueado":true}\n', {
            flag: "wx",
            mode: 0o600,
          });
        } catch {}
      }
    }
    console.error(
      `[controlador] ${e.message} Nenhum rollback ou parada automática foi autorizado.`,
    );
    process.exitCode = Number.isInteger(status) && status > 0 ? status : 1;
  }
}
async function principal() {
  const [acao, arquivo, ...args] = process.argv.slice(2);
  if (acao === "instalar") return instalar(process.argv.slice(3));
  if (acao === "consultar-compose") {
    exigir(
      ["config", "ps", "images", "version", "logs"].includes(args[0]),
      "Consulta Compose não permitida.",
    );
    const p = perfil(arquivo);
    const env = {
      ...lerAmbiente(p),
      COMPOSE_ARQUIVOS: p.compose.join(":"),
      SERVIDOR_CONTROLADOR_LEITURA: "compose",
    };
    const r = spawnSync("/bin/bash", [`${p.snapshot}/scripts/servidor/compose.sh`, ...args], {
      env,
      stdio: "inherit",
    });
    process.exitCode = r.error ? 78 : (r.status ?? 1);
    return;
  }
  if (acao === "politica-migracoes-auto") {
    const { alterarPoliticaMigracoes } = await import("./reconfigurar.mjs");
    return alterarPoliticaMigracoes(arquivo, args);
  }
  if (acao === "reconfigurar-rotinas") {
    const { reconfigurarRotinas } = await import("./reconfigurar.mjs");
    return reconfigurarRotinas(arquivo, args);
  }
  if (acao === "executar" || acao === "trancado")
    return executar(arquivo, args, acao === "trancado");
  const p = autorizar(arquivo, "atualizar"),
    env = lerAmbiente(p);
  if (acao === "iniciar") {
    const preparacao = process.env.SERVIDOR_CONTROLADOR_PREPARACAO;
    exigir(
      /^[a-f0-9-]{36}$/.test(preparacao ?? "") && !process.env.SERVIDOR_CONTROLADOR_OPERACAO,
      "Preparação de atualização ausente.",
    );
    env.COMPOSE_ARQUIVOS = p.compose.join(":");
    const migracoesAuto = args.length === 1 && args[0] === "--migracoes-auto";
    exigir(args.length === 0 || migracoesAuto, "Argumentos inválidos para iniciar atualização.");
    if (migracoesAuto)
      exigir(
        politicaMigracoesAuto(fs.readFileSync(p.appEnv, "utf8"), fs.readFileSync(p.opsEnv, "utf8")),
        "Política automática não habilitada no ambiente operacional.",
      );
    const { formatoConfigurado, exigirMarcadorLegadoDuravel } =
      await import("../backup-compat.mjs");
    const formatoAtual = formatoConfigurado(p.estado);
    exigir(
      formatoAtual !== "",
      "Marcador de formato de backup ausente; atualização recusada antes da intenção.",
    );
    exigir(
      formatoAtual !== "go",
      "Formato Go não é aceito pelo controlador legado. Não há fallback; preserve o marcador de formato.",
    );
    exigirMarcadorLegadoDuravel(p.estado);
    iniciarIntencao(p, env, preparacao, "atualizar", migracoesAuto);
    return;
  }
  const operacao = process.env.SERVIDOR_CONTROLADOR_OPERACAO;
  exigir(operacao, "Intenção de atualização ausente.");
  if (acao === "fixar") {
    exigir(args.length === 0 || args.length === 2, "Argumentos inválidos para fixar.");
    return fixar(p, env, operacao, args[0], args[1]);
  }
  if (["registrar-migracoes-auto", "abortar-migracoes-auto"].includes(acao)) {
    const pasta = `${p.dados}/journal/${operacao}`;
    const intencao = json(`${pasta}/intencao.json`);
    exigir(
      intencao.acao === "atualizar" &&
        intencao.migracoesAuto === true &&
        ["migracoes-auto", "recusa-migracoes-auto", "concluida", "abortada"].every(
          (nome) => !fs.lstatSync(`${pasta}/${nome}.json`, { throwIfNoEntry: false }),
        ),
      "A operação não está aguardando aprovação ou recusa automática.",
    );
    if (acao === "abortar-migracoes-auto") {
      exigir(args.length === 0, "Argumentos inválidos para recusar o lote automático.");
      exclusivo(`${pasta}/recusa-migracoes-auto.json`, {
        versao: 1,
        alvo: p.alvo,
        operacao,
        intencaoSha256: hash(fs.readFileSync(`${pasta}/intencao.json`)),
      });
      return;
    }
    exigir(args.length === 1, "Argumentos inválidos para registrar o lote automático.");
    const evidencia = JSON.parse(args[0]);
    exigirEvidenciaMigracoesAuto(evidencia);
    verificarPin(p, operacao);
    exclusivo(`${pasta}/migracoes-auto.json`, {
      versao: 1,
      alvo: p.alvo,
      operacao,
      ...evidencia,
      pinSha256: hash(fs.readFileSync(`${p.dados}/pins/${operacao}/pin.json`)),
      em: new Date().toISOString(),
    });
    return;
  }
  if (acao === "validar-fonte") {
    protegido(`${args[0]}/docker/app/migrar.mjs`);
    exigir(
      hash(fs.readFileSync(`${args[0]}/docker/app/migrar.mjs`)) === p.migradorSha256,
      "Migrador alvo diverge do guard aprovado; adoção administrativa necessária.",
    );
    return;
  }
  if (acao === "validar-imagem") {
    const bytes = resultado(
      comando(
        "docker",
        [
          "run",
          "--rm",
          "--network",
          "none",
          "--read-only",
          "--cap-drop",
          "ALL",
          "--user",
          "65534:65534",
          "--entrypoint",
          "/bin/cat",
          args[0],
          "/app/docker/app/migrar.mjs",
        ],
        env,
        true,
      ),
      "Não foi possível ler o guard da imagem isolada.",
    );
    exigir(
      hash(Buffer.from(bytes)) === p.migradorSha256,
      "Imagem não contém o guard de migração aprovado.",
    );
    return;
  }
  throw new Error("Ação interna inválida.");
}
const entrada = process.argv[1];
if (
  entrada &&
  fs.existsSync(entrada) &&
  fs.realpathSync(entrada) === fileURLToPath(import.meta.url)
) {
  principal().catch((e) => {
    console.error(`[controlador] ${e.message}`);
    process.exitCode = 78;
  });
}
