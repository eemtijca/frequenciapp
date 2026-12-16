// Confere destinos auxiliares e a configuração gravada pela CLI em raiz sintética.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../../scripts/instalador/cli.mjs", import.meta.url));
const TAG = "v1.0.0";
const PLANO = [
  "planejar",
  "--tag",
  TAG,
  "--dominio",
  "frequencia.teste",
  "--email-acme",
  "acme@escola.teste",
  "--email-admin",
  "direcao@escola.teste",
  "--destinatario-gpg",
  "A".repeat(40),
];

function cenario(t) {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "frequenciapp-saidas-"));
  t.after(() => fs.rmSync(raiz, { recursive: true, force: true }));
  const alvo = (nome) => path.join(raiz, nome);
  const gravar = (nome, texto, modo = 0o600) => {
    const caminho = alvo(nome);
    fs.mkdirSync(path.dirname(caminho), { recursive: true, mode: 0o700 });
    fs.writeFileSync(caminho, texto, { mode: modo });
    return caminho;
  };
  gravar("etc/os-release", "ID=ubuntu\nVERSION_ID=26.04\n");
  const marcador = alvo("operacao-iniciada");
  gravar("opt/frequenciapp/scripts/servidor/atualizar.sh", 'printf "iniciou\\n" > "$MARCADOR"\n');
  const executar = (argumentos, env = {}) => {
    const resultado = spawnSync(process.execPath, [CLI, ...argumentos, "--modo-teste", "--json"], {
      cwd: raiz,
      env: {
        PATH: "/usr/bin:/bin",
        HOME: raiz,
        TMPDIR: raiz,
        INSTALADOR_RAIZ: raiz,
        TZ: "America/Fortaleza",
        MARCADOR: marcador,
        ...env,
      },
      encoding: "utf8",
      timeout: 10000,
    });
    assert.ifError(resultado.error);
    return resultado;
  };
  return { alvo, gravar, executar, marcador };
}

function recusado(resultado, motivo = /destino|saída/i) {
  assert.notEqual(resultado.status, 0, resultado.stdout);
  const documento = JSON.parse(resultado.stdout);
  assert.equal(documento.ok, false);
  assert.match(documento.erros[0].mensagem, motivo);
}

function publicarParSintetico(alvo, gravar) {
  const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const base = "opt/frequenciapp-executor";
  const revisao = "a".repeat(40);
  const binario = "arquivo sintético não executado\n";
  const config = JSON.stringify({
    esquema: 1,
    diretorioCompose: alvo("par-compose"),
    arquivosCompose: ["compose.yml"],
    arquivoEnvCompose: alvo("par-insumos/app.env"),
    arquivoEnvOperacao: alvo("par-insumos/ops.env"),
    projeto: "fixture",
    servicoBanco: "db",
    nomeBanco: "fixture",
    usuarioBanco: "fixture",
    usuarioRestauracao: "",
    diretorioBackup: alvo("par-backups"),
    diretorioEstado: alvo("par-estado"),
    caminhoTrava: alvo("par-estado/manutencao.lock"),
    remoto: "",
    arquivoRclone: "",
    cifra: { tipo: "age", destinatario: "age1sintetico" },
    atualizacao: {
      habilitada: false,
      canal: "release",
      release: "ultima",
      referenciaMain: "main",
      permitirMigracoes: false,
      imagem: "exemplo/fixture",
    },
  });
  const versao = `versoes/${revisao}-${hash(`${hash(binario)}:${hash(config)}`).slice(0, 16)}`;
  gravar(`${base}/${versao}/frequenciapp-manutencao`, binario, 0o500);
  gravar(`${base}/${versao}/manutencao.json`, config);
  gravar(
    `${base}/${versao}/manifesto.json`,
    JSON.stringify({
      esquema: 1,
      revisao,
      binario: { arquivo: "frequenciapp-manutencao", sha256: hash(binario) },
      config: { arquivo: "manutencao.json", sha256: hash(config) },
    }),
  );
  const atual = alvo(`${base}/atual`);
  fs.symlinkSync(versao, atual);
  return atual;
}

for (const [recurso, flag, nome, alias] of [
  ["cron", "--report", "etc/cron.d/frequenciapp", "etc-alias/cron.d/frequenciapp"],
  ["par", "--arquivo-log", "opt/frequenciapp-executor/versoes/fixture/manifesto.json"],
  ["ambiente", "--arquivo-log", "etc/frequenciapp/ops.env"],
  ["estado", "--relatorio", "var/lib/frequenciapp-manutencao/tentativa-pendente.json"],
  ["trava", "--relatorio", "run/frequenciapp-instalador/instalador.lock"],
]) {
  it(`recusa saída sobre ${recurso} antes de iniciar a operação`, (t) => {
    const { alvo, gravar, executar, marcador } = cenario(t);
    const anterior = "# conteúdo sintético\n";
    const caminho = gravar(nome, anterior);
    if (alias) fs.symlinkSync(alvo("etc"), alvo("etc-alias"));
    recusado(executar(["atualizar", "--tag", TAG, "--sim", flag, alvo(alias ?? nome)]));
    assert.equal(fs.existsSync(marcador), false);
    assert.equal(fs.readFileSync(caminho, "utf8"), anterior);
  });
}

it("recusa arquivo compartilhado sem iniciar a operação", (t) => {
  const { alvo, gravar, executar, marcador } = cenario(t);
  const atual = ["atualizar", "--tag", TAG, "--sim"];
  const cron = gravar("etc/cron.d/frequenciapp", "cron sintético\n");
  const compartilhado = alvo("saida.json");
  fs.linkSync(cron, compartilhado);
  recusado(executar([...atual, "--relatorio", compartilhado]));
  assert.equal(fs.existsSync(marcador), false);
  assert.equal(fs.readFileSync(cron, "utf8"), "cron sintético\n");
});

it("recusa relatório e log coincidentes pelo pai canônico", (t) => {
  const { alvo, gravar, executar, marcador } = cenario(t);
  const atual = ["atualizar", "--tag", TAG, "--sim"];
  const saida = gravar("externo/relatorio.json", "relatório anterior\n");
  fs.symlinkSync(alvo("externo"), alvo("alias"));
  recusado(
    executar([...atual, "--relatorio", saida, "--arquivo-log", alvo("alias/relatorio.json")]),
  );
  assert.equal(fs.existsSync(marcador), false);
  assert.equal(fs.readFileSync(saida, "utf8"), "relatório anterior\n");
});

it("recusa uma saída sobre o diretório de backup efetivo registrado no ambiente", (t) => {
  const { alvo, gravar, executar, marcador } = cenario(t);
  const conteudo = "catálogo sintético\n";
  const catalogo = gravar("acervo/banco/catalogo.json", conteudo);
  gravar("etc/frequenciapp/app.env", `BACKUP_DIR=${alvo("acervo-padrao")}\n`);
  gravar("etc/frequenciapp/ops.env", `BACKUP_BANCO_DIR=${alvo("acervo/banco")}\n`);
  const resultado = executar(["atualizar", "--tag", TAG, "--sim", "--relatorio", catalogo]);
  recusado(resultado);
  assert.equal(fs.existsSync(marcador), false);
  assert.equal(fs.readFileSync(catalogo, "utf8"), conteudo);
});

it("protege o arquivo de ambiente efetivo lido pelo backup legado", (t) => {
  const { gravar, executar, marcador } = cenario(t);
  const ambiente = gravar("externo/ambiente.env", "# ambiente sintético\n");
  gravar("etc/frequenciapp/ops.env", `BACKUP_AMBIENTE_ARQUIVO=${ambiente}\n`);
  recusado(
    executar(["atualizar", "--tag", TAG, "--sim", "--arquivo-log", ambiente]),
    /coincide com um recurso gerenciado ou uma entrada/,
  );
  assert.equal(fs.existsSync(marcador), false);
  assert.equal(fs.readFileSync(ambiente, "utf8"), "# ambiente sintético\n");
});

for (const nome of [
  "par-backups/catalogo.json",
  "par-compose/compose.yml",
  "par-insumos/app.env",
]) {
  it(`protege o caminho efetivo ${nome} do par ativo antes da operação`, (t) => {
    const { alvo, gravar, executar, marcador } = cenario(t);
    publicarParSintetico(alvo, gravar);
    const arquivo = gravar(nome, "entrada sintética\n");
    recusado(
      executar(["atualizar", "--tag", TAG, "--sim", "--relatorio", arquivo]),
      /coincide com um recurso gerenciado ou uma entrada/,
    );
    assert.equal(fs.existsSync(marcador), false);
    assert.equal(fs.readFileSync(arquivo, "utf8"), "entrada sintética\n");
  });
}

for (const diretorio of ["par-backups", "par-estado"]) {
  it(`recusa trava dentro do diretório efetivo ${diretorio} do par`, (t) => {
    const { alvo, gravar, executar, marcador } = cenario(t);
    publicarParSintetico(alvo, gravar);
    const entrada = gravar(`${diretorio}/entrada.json`, "entrada sintética\n");
    const resultado = executar(["atualizar", "--tag", TAG, "--sim"], {
      INSTALADOR_LOCK_DIR: alvo(diretorio),
    });
    assert.notEqual(resultado.status, 0, resultado.stdout);
    const documento = JSON.parse(resultado.stdout);
    assert.equal(documento.codigo, "E_VALIDACAO");
    assert.match(documento.erros[0].mensagem, /trava do instalador.*fora/);
    assert.equal(fs.existsSync(marcador), false);
    assert.equal(fs.readFileSync(entrada, "utf8"), "entrada sintética\n");
  });
}

it("revalida o par ativo antes de publicar a saída", (t) => {
  const { alvo, gravar, executar, marcador } = cenario(t);
  const atual = publicarParSintetico(alvo, gravar);
  const preparado = `${atual}.preparado`;
  fs.renameSync(atual, preparado);
  const arquivo = gravar("par-insumos/app.env", "entrada sintética\n");
  gravar(
    "opt/frequenciapp/scripts/servidor/atualizar.sh",
    'printf "iniciou\\n" > "$MARCADOR"\nmv "$PREPARADO" "$ATUAL"\n',
  );
  recusado(
    executar(["atualizar", "--tag", TAG, "--sim", "--relatorio", arquivo], {
      PREPARADO: preparado,
      ATUAL: atual,
    }),
    /coincide com um recurso gerenciado ou uma entrada/,
  );
  assert.equal(fs.readFileSync(marcador, "utf8"), "iniciou\n");
  assert.equal(fs.readFileSync(arquivo, "utf8"), "entrada sintética\n");

  const relatorio = alvo("relatorio-livre.json");
  const permitido = executar(["esquema", "--relatorio", relatorio]);
  assert.equal(permitido.status, 0, permitido.stdout + permitido.stderr);
  assert.equal(fs.readFileSync(relatorio, "utf8"), permitido.stdout);
});

it("recusa relatório válido com log inválido sem iniciar a operação nem gravar saída", (t) => {
  const { gravar, executar, marcador } = cenario(t);
  const relatorio = gravar("saida/relatorio.json", "relatório anterior\n");
  const cron = gravar("etc/cron.d/frequenciapp", "cron sintético\n");
  recusado(
    executar(["atualizar", "--tag", TAG, "--sim", "--relatorio", relatorio, "--arquivo-log", cron]),
    /coincide com um recurso gerenciado/,
  );
  assert.equal(fs.existsSync(marcador), false);
  assert.equal(fs.readFileSync(relatorio, "utf8"), "relatório anterior\n");
  assert.equal(fs.readFileSync(cron, "utf8"), "cron sintético\n");
});

it("não grava relatório quando o log é invalidado antes da emissão", (t) => {
  const { alvo, gravar, executar, marcador } = cenario(t);
  const relatorio = gravar("relatorio.json", "relatório anterior\n");
  const log = alvo("saida.log");
  gravar(
    "opt/frequenciapp/scripts/servidor/atualizar.sh",
    'printf "iniciou\\n" > "$MARCADOR"\nrm -f "$LOG_ALVO"\nmkdir "$LOG_ALVO"\n',
  );
  recusado(
    executar(["atualizar", "--tag", TAG, "--sim", "--relatorio", relatorio, "--arquivo-log", log], {
      LOG_ALVO: log,
    }),
  );
  assert.equal(fs.readFileSync(marcador, "utf8"), "iniciou\n");
  assert.equal(fs.readFileSync(relatorio, "utf8"), "relatório anterior\n");
  assert.equal(fs.statSync(log).isDirectory(), true);
});

it("recusa saída inédita quando o pai é substituído durante a operação", (t) => {
  const { alvo, gravar, executar, marcador } = cenario(t);
  const pai = alvo("saida");
  fs.mkdirSync(pai, { mode: 0o700 });
  const relatorio = path.join(pai, "relatorio.json");
  gravar(
    "opt/frequenciapp/scripts/servidor/atualizar.sh",
    'printf "iniciou\\n" > "$MARCADOR"\nmv "$PAI" "$PAI.antigo"\nmkdir "$PAI"\n',
  );
  recusado(
    executar(["atualizar", "--tag", TAG, "--sim", "--relatorio", relatorio], { PAI: pai }),
    /mudou após a validação/,
  );
  assert.equal(fs.readFileSync(marcador, "utf8"), "iniciou\n");
  assert.equal(fs.existsSync(path.join(`${pai}.antigo`, "relatorio.json")), false);
  assert.equal(fs.existsSync(path.join(pai, "relatorio.json")), false);
});

it("recusa saída quando o link do pai apresentado muda para outro diretório intacto", (t) => {
  const { alvo, gravar, executar, marcador } = cenario(t);
  const primeiro = alvo("externo-primeiro");
  const segundo = alvo("externo-segundo");
  fs.mkdirSync(primeiro, { mode: 0o700 });
  fs.mkdirSync(segundo, { mode: 0o700 });
  const alias = alvo("alias");
  fs.symlinkSync(primeiro, alias);
  const relatorio = path.join(alias, "relatorio.json");
  gravar(
    "opt/frequenciapp/scripts/servidor/atualizar.sh",
    'printf "iniciou\\n" > "$MARCADOR"\nrm "$ALIAS"\nln -s "$DESTINO" "$ALIAS"\n',
  );
  recusado(
    executar(["atualizar", "--tag", TAG, "--sim", "--relatorio", relatorio], {
      ALIAS: alias,
      DESTINO: segundo,
    }),
    /mudou após a validação/,
  );
  assert.equal(fs.readFileSync(marcador, "utf8"), "iniciou\n");
  assert.equal(fs.existsSync(path.join(primeiro, "relatorio.json")), false);
  assert.equal(fs.existsSync(path.join(segundo, "relatorio.json")), false);
});

it("não trunca um relatório substituído durante a operação local", (t) => {
  const { alvo, gravar, executar, marcador } = cenario(t);
  const relatorio = gravar("relatorio.json", "relatório anterior\n");
  gravar(
    "opt/frequenciapp/scripts/servidor/atualizar.sh",
    'printf "iniciou\\n" > "$MARCADOR"\nprintf "arquivo novo\\n" > novo.json\nmv novo.json relatorio.json\n',
  );
  recusado(executar(["atualizar", "--tag", TAG, "--sim", "--relatorio", relatorio]));
  assert.equal(fs.readFileSync(marcador, "utf8"), "iniciou\n");
  assert.equal(fs.readFileSync(alvo("relatorio.json"), "utf8"), "arquivo novo\n");
});

it("preserva as saídas normais do esquema fora das áreas gerenciadas e sem trava", (t) => {
  const { alvo, gravar, executar } = cenario(t);
  gravar("saida/anterior.json", "relatório anterior mais comprido\n");
  fs.symlinkSync(alvo("saida"), alvo("alias"));
  const relatorio = alvo("alias/anterior.json");
  const log = alvo("saida/instalador.log");
  const resultado = executar(["esquema", "--relatorio", relatorio, "--arquivo-log", log]);
  assert.equal(resultado.status, 0, resultado.stderr);
  assert.equal(fs.readFileSync(relatorio, "utf8"), resultado.stdout);
  assert.match(fs.readFileSync(log, "utf8"), /comando=esquema ok=true/);
  assert.equal(fs.statSync(relatorio).mode & 0o777, 0o600);
  assert.equal(fs.statSync(log).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(alvo("run/frequenciapp-instalador")), false);
});

it("não grava par-ativo na configuração salva pelo plano", (t) => {
  const { alvo, executar } = cenario(t);
  const destino = alvo("config-exportada.json");
  const resultado = executar(
    [...PLANO, "--estagio-cron", "par-ativo", "--salvar-config", destino],
    {
      INSTALADOR_LOCK_DIR: alvo("trava"),
    },
  );
  assert.equal(resultado.status, 0, resultado.stdout + resultado.stderr);
  const configuracao = JSON.parse(fs.readFileSync(destino, "utf8"));
  assert.equal(configuracao.tag, TAG);
  assert.notEqual(configuracao.estagioCron, "par-ativo");
});

it("salva a configuração e usa a trava padrão somente dentro da raiz de teste", (t) => {
  const { alvo, gravar, executar } = cenario(t);
  gravar("etc/frequenciapp/.fixture", "diretório reservado\n");
  const resultado = executar([...PLANO, "--salvar-config"]);
  assert.equal(resultado.status, 0, resultado.stdout + resultado.stderr);
  assert.equal(JSON.parse(fs.readFileSync(alvo("etc/frequenciapp/instalador.json"))).tag, TAG);
  assert.equal(
    fs.statSync(alvo("run/frequenciapp-instalador/instalador.lock")).mode & 0o777,
    0o600,
  );
  const regravado = executar([...PLANO, "--salvar-config", "--forcar"]);
  assert.equal(regravado.status, 0, regravado.stdout + regravado.stderr);
});

it("--forcar não autoriza salvar sobre o arquivo explícito de entrada", (t) => {
  const { alvo, gravar, executar } = cenario(t);
  const conteudo = '{"perfil":"simples"}\n';
  const entrada = gravar("entradas/config.json", conteudo);
  fs.symlinkSync(alvo("entradas"), alvo("config-alias"));
  recusado(
    executar([
      ...PLANO,
      "--config",
      entrada,
      "--salvar-config",
      alvo("config-alias/config.json"),
      "--forcar",
    ]),
    /coincide com um recurso gerenciado ou uma entrada/,
  );
  assert.equal(fs.readFileSync(entrada, "utf8"), conteudo);
  assert.equal(fs.existsSync(alvo("run/frequenciapp-instalador")), false);
});

it("--forcar não autoriza salvar configuração sobre o inode da trava", (t) => {
  const { alvo, gravar, executar } = cenario(t);
  const trava = gravar("trava/instalador.lock", "trava sintética\n");
  const anterior = fs.statSync(trava, { bigint: true });
  fs.symlinkSync(alvo("trava"), alvo("alias"));
  recusado(
    executar([...PLANO, "--salvar-config", alvo("alias/instalador.lock"), "--forcar"], {
      INSTALADOR_LOCK_DIR: alvo("trava"),
    }),
  );
  assert.equal(fs.statSync(trava, { bigint: true }).ino, anterior.ino);
  assert.equal(fs.readFileSync(trava, "utf8"), "trava sintética\n");
});
