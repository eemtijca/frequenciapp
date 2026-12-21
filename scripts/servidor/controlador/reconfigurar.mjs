// Publica seletores e cron sob a mesma trava, com geração revogada e replay durável restrito.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import {
  exigir,
  protegido,
  perfil,
  json,
  hash,
  exclusivo,
  sincronizar,
  lerAmbiente,
  verificarJournal,
  verificarPin,
  retomadaRotinas,
  atualizarSeletores,
  atualizarPoliticaMigracoes,
  configuracaoRotinas,
} from "./contrato.mjs";
import { gerarRotinas, verificarBackupDoCron } from "./cron.mjs";

const aqui = import.meta.dirname;
const serializar = (valor) => Buffer.from(JSON.stringify(valor) + "\n");
const existe = (nome) => Boolean(fs.lstatSync(nome, { throwIfNoEntry: false }));
function ler(nome, privado = false) {
  protegido(nome, "arquivo", privado);
  return fs.readFileSync(nome);
}
function integridade(p, operacao = "") {
  verificarJournal(p, operacao);
  protegido(`${p.dados}/pins`, "diretorio", true);
  for (const n of fs.readdirSync(`${p.dados}/pins`)) verificarPin(p, n);
  exigir(
    !existe(`${p.estado}/atualizacao-em-andamento.json`),
    "Atualização em andamento bloqueia reconfiguração.",
  );
}
function conferirIdentidade(p) {
  const env = lerAmbiente(p);
  env.COMPOSE_ARQUIVOS = p.compose.join(":");
  const r = spawnSync(
    "/bin/bash",
    [
      "--noprofile",
      "--norc",
      "-c",
      'set -Eeuo pipefail; . "$1"; montar_compose; conferir_identidade conferir; [ "$SERVIDOR_ALVO_CHAVE" = "$2" ]',
      "identidade",
      `${p.snapshot}/scripts/servidor/comum.sh`,
      p.alvo,
    ],
    { env, encoding: "utf8" },
  );
  exigir(
    !r.error && !r.signal && r.status === 0,
    "Identidade Compose efetiva não confere; reconfiguração recusada.",
  );
}
function reconhecer(p, destino, adotar) {
  protegido(destino, "diretorio");
  for (const n of ["cron.d", "logrotate.d"]) protegido(`${destino}/${n}`, "diretorio");
  const cron = ler(`${destino}/cron.d/frequenciapp`),
    logrotate = ler(`${destino}/logrotate.d/frequenciapp`);
  if (existe(`${p.dados}/rotinas.json`)) {
    const r = json(`${p.dados}/rotinas.json`);
    exigir(
      r.versao === 1 &&
        r.alvo === p.alvo &&
        r.destino === destino &&
        r.cronSha256 === hash(cron) &&
        r.logrotateSha256 === hash(logrotate),
      "Cron ou logrotate não correspondem ao recibo adotado.",
    );
  } else {
    const previsto = gerarRotinas(p);
    exigir(adotar === hash(cron), "Cron legado exige --adotar-cron-sha256 com o hash exato.");
    exigir(logrotate.equals(Buffer.from(previsto.logrotate)), "Logrotate legado não reconhecido.");
  }
  return { cron, logrotate };
}
// A geração anterior só é reconfigurável se conservar o contrato do par
// produzido. A verificação é somente leitura e vale para plano e confirmação.
function exigirSnapshotCompativel(p) {
  const lerSnapshot = (nome) => {
    try {
      return fs.readFileSync(`${p.snapshot}/${nome}`, "utf8");
    } catch {
      return "";
    }
  };
  exigir(
    lerSnapshot("scripts/servidor/atualizar.sh").includes("extrair-produzido") &&
      lerSnapshot("scripts/servidor/backup-banco.sh").includes("BACKUP_PRODUZIDO_JSON"),
    "Geração anterior incompatível com o contrato do produtor; atualize a instalação antes de reconfigurar.",
  );
}

function gerarSnapshot(p, operacao, atualizarControlador = true) {
  const base = `${p.prefixo}/geracoes`;
  if (!existe(base)) {
    fs.mkdirSync(base, { mode: 0o700 });
    sincronizar(p.prefixo);
  }
  protegido(base, "diretorio", true);
  const snapshot = `${base}/${operacao}`;
  fs.mkdirSync(snapshot, { mode: 0o700 });
  sincronizar(base);
  const membros = json(`${p.snapshot}/manifesto.json`),
    manifesto = {};
  // A CLI, o validador e o resolvedor de proxy evoluem juntos.
  // Os demais scripts operacionais continuam fixados pelo snapshot adotado.
  const atualizados = new Map();
  if (atualizarControlador) {
    for (const nome of [
      "cli.mjs",
      "contrato.mjs",
      "cron.mjs",
      "horario-cron.mjs",
      "trancar.sh",
      "retencao.sh",
      "reconfigurar.mjs",
    ])
      atualizados.set(`scripts/servidor/controlador/${nome}`, `${aqui}/${nome}`);
    atualizados.set(
      "scripts/servidor/ambiente-seguro.mjs",
      `${path.dirname(aqui)}/ambiente-seguro.mjs`,
    );
    atualizados.set(
      "scripts/servidor/backup-compat.mjs",
      `${path.dirname(aqui)}/backup-compat.mjs`,
    );
    atualizados.set(
      "scripts/servidor/proxy-compose.mjs",
      `${path.dirname(aqui)}/proxy-compose.mjs`,
    );
  }
  for (const nome of new Set([...Object.keys(membros), ...atualizados.keys()])) {
    const origem = atualizados.get(nome) ?? `${p.snapshot}/${nome}`;
    const bytes = ler(origem);
    const dir = path.dirname(`${snapshot}/${nome}`);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    exclusivo(`${snapshot}/${nome}`, bytes);
    if (nome.endsWith(".sh")) {
      fs.chmodSync(`${snapshot}/${nome}`, 0o700);
      sincronizar(`${snapshot}/${nome}`);
    }
    manifesto[nome] = hash(bytes);
  }
  exclusivo(`${snapshot}/manifesto.json`, manifesto);

  if (atualizarControlador) {
    const sonda = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        [
          "await import(process.env.FA_CLI_URL);",
          "const cron = await import(process.env.FA_CRON_URL);",
          "const compat = await import(process.env.FA_COMPAT_URL);",
          'if (typeof cron.gerarRotinas !== "function" || typeof compat.formatoConfigurado !== "function") process.exit(1);',
        ].join("\n"),
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          FA_CLI_URL: pathToFileURL(`${snapshot}/scripts/servidor/controlador/cli.mjs`).href,
          FA_CRON_URL: pathToFileURL(`${snapshot}/scripts/servidor/controlador/cron.mjs`).href,
          FA_COMPAT_URL: pathToFileURL(`${snapshot}/scripts/servidor/backup-compat.mjs`).href,
        },
        timeout: 30000,
      },
    );
    exigir(
      !sonda.error && !sonda.signal && sonda.status === 0,
      "Geração nova não carrega suas dependências; reconfiguração recusada.",
    );
  }
  // Sincroniza também os pais criados recursivamente antes de referenciar a geração.
  const sincronizarArvore = (dir) => {
    for (const n of fs.readdirSync(dir))
      if (fs.lstatSync(`${dir}/${n}`).isDirectory()) sincronizarArvore(`${dir}/${n}`);
    sincronizar(dir);
  };
  sincronizarArvore(snapshot);
  sincronizar(base);
  return { snapshot, manifestoSha256: hash(ler(`${snapshot}/manifesto.json`, true)) };
}
function entrada(p) {
  return Buffer.from(
    `#!/bin/sh\n# Entrada fixa: não carrega ambiente do chamador.\nexec /usr/bin/env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin ${p.node} ${p.snapshot}/scripts/servidor/controlador/cli.mjs executar ${p.prefixo}/perfil.json "$@"\n`,
  );
}
function registro(caminho, depois, modo) {
  const antes = existe(caminho) ? ler(caminho, modo === 0o600) : null;
  return {
    caminho,
    modo,
    antes: antes?.toString("base64") ?? null,
    antesSha256: antes ? hash(antes) : null,
    depois: depois.toString("base64"),
    depoisSha256: hash(depois),
  };
}
function publicar(a, operacao) {
  const bytes = Buffer.from(a.depois, "base64");
  if (existe(a.caminho) && ler(a.caminho, a.modo === 0o600).equals(bytes)) {
    sincronizar(a.caminho);
    sincronizar(path.dirname(a.caminho));
    return;
  }
  const temporario = `${a.caminho}.rotinas-${operacao}.tmp`;
  if (existe(temporario))
    exigir(
      ler(temporario, a.modo === 0o600).equals(bytes),
      "Temporário não corresponde à publicação comprovada.",
    );
  else exclusivo(temporario, bytes);
  fs.chmodSync(temporario, a.modo);
  sincronizar(temporario);
  fs.renameSync(temporario, a.caminho);
  sincronizar(path.dirname(a.caminho));
  exigir(ler(a.caminho, a.modo === 0o600).equals(bytes), "Publicação não conferida.");
}
function opcoes(args) {
  let plano = false,
    confirmar = false,
    adotar = null;
  const vistas = new Set();
  while (args.length) {
    const n = args.shift();
    exigir(!vistas.has(n), "Opção repetida.");
    vistas.add(n);
    if (n === "--plano") plano = true;
    else if (n === "--confirmar") confirmar = true;
    else if (n === "--adotar-cron-sha256") adotar = args.shift();
    else throw new Error("Opção de reconfiguração desconhecida.");
  }
  exigir(plano !== confirmar, "Escolher --plano ou --confirmar.");
  exigir(adotar === null || /^[a-f0-9]{64}$/.test(adotar), "Hash de adoção do cron inválido.");
  return { plano, adotar };
}
function pedidoAdministrativo() {
  exigir(process.getuid() === 0, "Reconfiguração exige entrada administrativa.");
  const raw = fs.readFileSync(0);
  exigir(raw.length <= 65536, "Pedido de reconfiguração excede o limite.");
  return JSON.parse(raw);
}

export function reconfigurarRotinas(arquivo, args) {
  const { plano, adotar } = opcoes([...args]);
  const pedido = pedidoAdministrativo();
  exigir(
    pedido && Object.keys(pedido).every((n) => ["seletores", "destino", "hashes"].includes(n)),
    "Pedido de reconfiguração contém campos desconhecidos.",
  );
  if (Object.hasOwn(pedido, "hashes")) {
    const hashes = pedido.hashes;
    const hexadecimal = (valor) => typeof valor === "string" && /^[a-f0-9]{64}$/.test(valor);
    exigir(
      hashes &&
        typeof hashes === "object" &&
        !Array.isArray(hashes) &&
        Object.keys(hashes).sort().join(",") === "appEnv,config,opsEnv" &&
        hexadecimal(hashes.appEnv) &&
        hexadecimal(hashes.opsEnv) &&
        (hashes.config === null || hexadecimal(hashes.config)),
      "Hashes do pedido de reconfiguração inválidos.",
    );
  }
  atualizarSeletores(Buffer.alloc(0), pedido.seletores);
  const destino = pedido.destino ?? "/etc";
  let retomada = retomadaRotinas(arquivo);
  let p = retomada?.p ?? perfil(arquivo);
  integridade(p, retomada?.operacao);
  conferirIdentidade(p);
  if (retomada)
    exigir(
      retomada.i.destino === destino &&
        JSON.stringify(retomada.i.seletores) === JSON.stringify(pedido.seletores),
      "Retomada exige as mesmas escolhas da intenção durável.",
    );
  else reconhecer(p, destino, adotar);
  const executar = () => {
    const anterior = p;
    // Nenhum dado pré-trava confere autoridade depois de adquiri-la.
    retomada = retomadaRotinas(arquivo);
    p = retomada?.p ?? perfil(arquivo);
    exigir(p.alvo === anterior.alvo && p.locks === anterior.locks, "Autoridade da trava mudou.");
    integridade(p, retomada?.operacao);
    conferirIdentidade(p);
    let rotinas;
    if (retomada)
      exigir(
        retomada.i.destino === destino &&
          JSON.stringify(retomada.i.seletores) === JSON.stringify(pedido.seletores),
        "Retomada exige as mesmas escolhas da intenção durável.",
      );
    else rotinas = reconhecer(p, destino, adotar);
    const appAntes = ler(p.appEnv, true);
    const opsAntes = ler(p.opsEnv, true);
    const configCaminho = `${p.config}/instalador.json`;
    const configAntes = existe(configCaminho) ? ler(configCaminho, true) : null;
    if (!plano && !retomada && pedido.hashes) {
      exigir(
        hash(appAntes) === pedido.hashes.appEnv &&
          hash(opsAntes) === pedido.hashes.opsEnv &&
          (configAntes === null ? null : hash(configAntes)) === pedido.hashes.config,
        "A configuração de rotinas mudou durante a confirmação; refaça a prévia.",
      );
    }
    const app = atualizarSeletores(appAntes, pedido.seletores),
      ops = atualizarSeletores(opsAntes, pedido.seletores);
    const desejado = gerarRotinas(p, { ...lerAmbiente(p), ...pedido.seletores });
    const configDepois = configuracaoRotinas(configAntes, pedido.seletores);
    const semMudancas =
      !retomada &&
      p.versao === 2 &&
      app.equals(appAntes) &&
      ops.equals(opsAntes) &&
      configAntes?.equals(configDepois) &&
      rotinas.cron.equals(Buffer.from(desejado.cron)) &&
      rotinas.logrotate.equals(Buffer.from(desejado.logrotate));
    exigirSnapshotCompativel(p);
    if (plano || semMudancas) {
      console.log(
        JSON.stringify({
          plano,
          semMudancas,
          retomada: Boolean(retomada),
          seletores: pedido.seletores,
          cronSha256: hash(Buffer.from(desejado.cron)),
        }),
      );
      return;
    }
    // A retomada publica a intenção, não o cron renderizado com o estado atual.
    const cronDestino = `${destino}/cron.d/frequenciapp`;
    const cronAPublicar = retomada
      ? Buffer.from(
          retomada.i.arquivos.find((a) => a.caminho === cronDestino).depois,
          "base64",
        ).toString("utf8")
      : desejado.cron;
    verificarBackupDoCron(p, cronAPublicar);
    if (!retomada) {
      const operacao = randomUUID();
      const geracao = gerarSnapshot(p, operacao);
      const q = {
        ...p,
        versao: 2,
        snapshot: geracao.snapshot,
        compose: p.compose.map((n) => geracao.snapshot + n.slice(p.snapshot.length)),
        manifestoSha256: geracao.manifestoSha256,
        appEnvSha256: hash(app),
        opsEnvSha256: hash(ops),
        geracao: operacao,
      };
      const arquivos = [
        registro(p.appEnv, app, 0o600),
        registro(p.opsEnv, ops, 0o600),
        registro(arquivo, serializar(q), 0o600),
        registro(`${p.prefixo}/executar`, entrada(q), 0o700),
        registro(cronDestino, Buffer.from(cronAPublicar), 0o644),
        registro(`${destino}/logrotate.d/frequenciapp`, Buffer.from(desejado.logrotate), 0o644),
        registro(configCaminho, configDepois, 0o600),
        registro(
          `${p.dados}/rotinas.json`,
          serializar({
            versao: 1,
            alvo: p.alvo,
            destino,
            cronSha256: hash(Buffer.from(desejado.cron)),
            logrotateSha256: hash(Buffer.from(desejado.logrotate)),
          }),
          0o600,
        ),
      ];
      const pasta = `${p.dados}/journal/${operacao}`;
      fs.mkdirSync(pasta, { mode: 0o700 });
      sincronizar(`${p.dados}/journal`);
      exclusivo(`${pasta}/intencao.json`, {
        versao: 1,
        operacao,
        alvo: p.alvo,
        acao: "reconfigurar-rotinas",
        snapshot: p.manifestoSha256,
        em: new Date().toISOString(),
        destino,
        seletores: pedido.seletores,
        arquivos,
      });
      retomada = retomadaRotinas(arquivo);
    }
    concluirTransicao(arquivo, retomada);
    console.log(
      JSON.stringify({
        reconfigurado: true,
        semMudancas: false,
        geracao: retomada.operacao,
        seletores: pedido.seletores,
      }),
    );
  };
  if (plano) return executar();
  comTrava(p, executar);
}

function comTrava(p, executar) {
  const lock = `${p.locks}/operacoes-${p.alvo}.lock`;
  if (existe(lock)) protegido(lock, "arquivo", true);
  const fd = fs.openSync(
    lock,
    fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW,
    0o600,
  );
  const stdio = ["ignore", "pipe", "pipe"];
  while (stdio.length <= fd) stdio.push("ignore");
  stdio[fd] = fd;
  try {
    const r = spawnSync("/usr/bin/flock", ["-n", String(fd)], { stdio });
    exigir(
      !r.error && !r.signal && r.status === 0,
      "Trava física ocupada; reconfiguração recusada.",
    );
    const s = fs.fstatSync(fd),
      atual = protegido(lock, "arquivo", true);
    exigir(s.dev === atual.dev && s.ino === atual.ino, "Trava física mudou.");
    return executar();
  } finally {
    fs.closeSync(fd);
  }
}

function concluirTransicao(arquivo, retomada) {
  for (const a of retomada.i.arquivos) {
    retomadaRotinas(arquivo, retomada.i.acao);
    publicar(a, retomada.operacao);
  }
  const q = perfil(arquivo);
  integridade(q, retomada.operacao);
  conferirIdentidade(q);
  exclusivo(`${retomada.pasta}/concluida.json`, {
    versao: 1,
    operacao: retomada.operacao,
    alvo: q.alvo,
    intencaoSha256: hash(ler(`${retomada.pasta}/intencao.json`, true)),
    em: new Date().toISOString(),
    status: 0,
  });
  verificarJournal(q);
}

// Entrada administrativa distinta: nenhuma opção de rotina, cron ou sudo delegado.
export function alterarPoliticaMigracoes(arquivo, args) {
  const { plano, adotar } = opcoes([...args]);
  const pedido = pedidoAdministrativo();
  exigir(
    adotar === null &&
      pedido &&
      Object.keys(pedido).length === 1 &&
      typeof pedido.habilitada === "boolean",
    "Informe somente habilitada como booleano.",
  );
  const acao = "politica-migracoes-auto";
  const retomar = () => retomadaRotinas(arquivo, acao);
  const anterior = retomar()?.p ?? perfil(arquivo);
  comTrava(anterior, () => {
    let retomada = retomar();
    const p = retomada?.p ?? perfil(arquivo);
    exigir(p.alvo === anterior.alvo && p.locks === anterior.locks, "Autoridade da trava mudou.");
    integridade(p, retomada?.operacao);
    conferirIdentidade(p);
    if (pedido.habilitada) {
      const membros = json(`${p.snapshot}/manifesto.json`);
      exigir(
        Object.hasOwn(membros, "scripts/servidor/politica-migracoes-auto.mjs"),
        "Adote o snapshot com suporte a migrações automáticas antes de habilitar.",
      );
    }
    if (retomada)
      exigir(
        retomada.i.habilitada === pedido.habilitada,
        "Retomada exige a mesma política comprovada.",
      );
    const opsAntes = ler(p.opsEnv, true);
    const ops = atualizarPoliticaMigracoes(ler(p.appEnv, true), opsAntes, pedido.habilitada);
    const semMudancas = !retomada && ops.equals(opsAntes);
    if (plano || semMudancas) {
      console.log(
        JSON.stringify({
          plano,
          semMudancas,
          retomada: Boolean(retomada),
          habilitada: pedido.habilitada,
        }),
      );
      return;
    }
    if (!retomada) {
      const operacao = randomUUID();
      // Sem a guarda de contrato: esta geração preserva os scripts
      // operacionais anteriores (atualizarControlador=false) e não publica
      // nenhuma geração dependente do contrato novo do produtor.
      const geracao = gerarSnapshot(p, operacao, false);
      const q = {
        ...p,
        versao: 2,
        snapshot: geracao.snapshot,
        compose: p.compose.map((n) => geracao.snapshot + n.slice(p.snapshot.length)),
        manifestoSha256: geracao.manifestoSha256,
        opsEnvSha256: hash(ops),
        geracao: operacao,
      };
      const pasta = `${p.dados}/journal/${operacao}`;
      fs.mkdirSync(pasta, { mode: 0o700 });
      sincronizar(`${p.dados}/journal`);
      exclusivo(`${pasta}/intencao.json`, {
        versao: 1,
        operacao,
        alvo: p.alvo,
        acao,
        snapshot: p.manifestoSha256,
        em: new Date().toISOString(),
        habilitada: pedido.habilitada,
        arquivos: [
          registro(p.opsEnv, ops, 0o600),
          registro(arquivo, serializar(q), 0o600),
          registro(`${p.prefixo}/executar`, entrada(q), 0o700),
        ],
      });
      retomada = retomar();
    }
    concluirTransicao(arquivo, retomada);
    console.log(
      JSON.stringify({
        habilitada: pedido.habilitada,
        geracao: retomada.operacao,
        semMudancas: false,
      }),
    );
  });
}
