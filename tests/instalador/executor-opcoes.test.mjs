// Exercita a seleção e a confirmação das opções do executor pela CLI do instalador.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { principal } from "../../scripts/instalador/cli.mjs";

const REVISAO = "0123456789abcdef0123456789abcdef01234567";
const CONFIG_PADRAO = "/etc/frequenciapp/instalador.json";
const ATUALIZACAO_ATIVA = {
  habilitada: true,
  canal: "main",
  release: "v1.2.3",
  referenciaMain: "origin/validada",
  permitirMigracoes: true,
  automacao: "manual",
  imagem: "ghcr.io/exemplo/executor",
};

function escrever(caminho, dados, modo = 0o600) {
  fs.mkdirSync(path.dirname(caminho), { recursive: true, mode: 0o755 });
  fs.writeFileSync(caminho, dados, { mode: modo });
}

function hash(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function preparar(t) {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "frequenciapp-executor-opcoes-"));
  t.after(() => fs.rmSync(raiz, { recursive: true, force: true }));
  const padrao = path.join(raiz, CONFIG_PADRAO);
  const acessosHost = [];
  for (const metodo of ["lstatSync", "readFileSync"]) {
    const original = fs[metodo];
    t.mock.method(fs, metodo, (caminho, ...args) => {
      if (caminho === CONFIG_PADRAO) {
        // O controle na base vê a fixture, nunca a configuração do host.
        acessosHost.push(metodo);
        return original(padrao, ...args);
      }
      return original(caminho, ...args);
    });
  }
  const app = path.join(raiz, "opt/frequenciapp");
  const etc = path.dirname(padrao);
  const estado = path.join(raiz, "var/lib/frequenciapp-manutencao");
  const backup = path.join(raiz, "var/backups/frequenciapp/banco");
  const trava = path.join(estado, "manutencao.lock");
  for (const diretorio of [
    etc,
    estado,
    backup,
    path.dirname(trava),
    path.join(raiz, "var/log/frequenciapp"),
  ]) {
    fs.mkdirSync(diretorio, { recursive: true, mode: 0o700 });
  }
  const appEnv = path.join(etc, "app.env");
  const opsEnv = path.join(etc, "ops.env");
  escrever(appEnv, "POSTGRES_DB=frequencia\nPOSTGRES_USER=frequencia\n");
  escrever(
    opsEnv,
    "ATUALIZAR_HABILITADO=false\nATUALIZAR_MODO=release\nATUALIZAR_REF=origin/legado\n",
  );
  const arquivosCompose = ["compose.yml", "compose.servidor.yml", "compose.servidor-caddy.yml"];
  for (const arquivo of arquivosCompose) escrever(path.join(app, arquivo), "services: {}\n", 0o644);
  const config = {
    esquema: 1,
    diretorioCompose: app,
    arquivosCompose,
    arquivoEnvCompose: appEnv,
    arquivoEnvOperacao: opsEnv,
    projeto: "frequenciapp-teste",
    servicoBanco: "db",
    nomeBanco: "frequencia",
    usuarioBanco: "frequencia",
    usuarioRestauracao: "frequencia_restauracao",
    diretorioBackup: backup,
    diretorioEstado: estado,
    remoto: "",
    arquivoRclone: "",
    caminhoTrava: trava,
    cifra: { tipo: "age", destinatario: "age1teste000000000000000000" },
    atualizacao: ATUALIZACAO_ATIVA,
  };
  const configBytes = `${JSON.stringify(config, null, 2)}\n`;
  // Cabeçalho ELF64 amd64; os subcomandos continuam dublados, sem código executável.
  const binario = Buffer.alloc(64);
  binario.set([0x7f, 0x45, 0x4c, 0x46, 2, 1]);
  binario.writeUInt16LE(62, 18);
  const binarioSha = hash(binario);
  const configSha = hash(configBytes);
  const id = `${REVISAO}-${hash(`${binarioSha}:${configSha}`).slice(0, 16)}`;
  const base = path.join(raiz, "opt/frequenciapp-executor");
  const par = path.join(base, "versoes", id);
  escrever(path.join(par, "frequenciapp-manutencao"), binario, 0o555);
  escrever(path.join(par, "manutencao.json"), configBytes);
  escrever(
    path.join(par, "manifesto.json"),
    JSON.stringify({
      esquema: 1,
      revisao: REVISAO,
      binario: { arquivo: "frequenciapp-manutencao", sha256: binarioSha },
      config: { arquivo: "manutencao.json", sha256: configSha },
    }),
  );
  const atual = path.join(base, "atual");
  fs.symlinkSync(path.join("versoes", id), atual);
  return { raiz, padrao, acessosHost, atual };
}

function rodar(raiz, argv, { tty = false, confirmar = false, respostas = [] } = {}) {
  let stdout = "";
  let stderr = "";
  let perguntas = 0;
  const efeitos = [];
  const codigo = principal(
    argv,
    {
      stdin: {
        isTTY: tty,
        lerLinha() {
          assert.ok(perguntas < respostas.length, "Pergunta inesperada.");
          return respostas[perguntas++];
        },
      },
      stdout: { isTTY: tty, write: (texto) => (stdout += texto) },
      stderr: { write: (texto) => (stderr += texto) },
    },
    {
      raiz,
      detectarBasico: () => ({ arquitetura: "amd64" }),
      lerEstado: () => ({ presente: false, estado: null, avisos: [] }),
      executar: (comando, args) => {
        assert.ok(confirmar, "A prévia não chama processos.");
        if (comando === "docker" && args[0] === "compose" && args.includes("--format")) {
          return {
            status: 0,
            stdout: JSON.stringify({
              name: "frequenciapp-teste",
              services: {
                db: { environment: { POSTGRES_DB: "frequencia", POSTGRES_USER: "frequencia" } },
              },
            }),
          };
        }
        if (comando === "docker" && args[0] === "compose" && args.includes("exec")) {
          assert.deepEqual(args.slice(args.indexOf("exec"), -1), ["exec", "-T", "db", "sh", "-c"]);
          return { status: 0, stdout: "" };
        }
        assert.ok(comando.startsWith(`${raiz}${path.sep}`));
        assert.equal(path.basename(comando), "frequenciapp-manutencao");
        const [subcomando] = args;
        assert.ok(["versao", "validar-config", "situacao", "backup"].includes(subcomando));
        if (subcomando === "backup") assert.ok(args.includes("--simular"));
        efeitos.push(subcomando);
        return {
          status: 0,
          stdout: JSON.stringify({
            esquema: 1,
            ok: true,
            comando: subcomando,
            codigo: 0,
            motivo: "ok",
            mensagem: "Mensagem interna sintética do candidato.",
            dados: {
              revisao: REVISAO,
              comandos: [
                "versao",
                "validar-config",
                "situacao",
                "backup",
                "verificar",
                "restaurar",
              ],
              quantidade: 0,
              simulado: subcomando === "backup",
            },
          }),
          stderr: "Texto interno sintético do candidato.",
        };
      },
      adquirirTravaManutencao: () => {
        assert.ok(confirmar, "A prévia não adquire a trava.");
        efeitos.push("trava");
        return { liberar() {} };
      },
    },
  );
  return { codigo, stdout, stderr, efeitos, perguntas };
}

const PREVIA_JSON = ["executor", "--modo-teste", "--somente-config", "--simular", "--json"];

it("recusa modo teste sem raiz descartável, antes de consultar o par", () => {
  const resultado = rodar("/", PREVIA_JSON);
  assert.equal(resultado.codigo, 2);
  assert.match(resultado.stdout, /raiz descartável diferente de \/\./);
  assert.deepEqual(resultado.efeitos, []);
});

function lerPrevia(resultado) {
  assert.equal(resultado.codigo, 0, resultado.stderr || resultado.stdout);
  const json = JSON.parse(resultado.stdout);
  assert.equal(json.dry_run, true);
  assert.deepEqual(resultado.efeitos, []);
  return json;
}

it("lê o JSON implícito da raiz sintética sem substituir escolhas do par ativo", (t) => {
  const { raiz, padrao, acessosHost } = preparar(t);
  escrever(
    padrao,
    JSON.stringify({
      perfil: "simples",
      habilitarAtualizacoes: false,
      canalAtualizacao: "release",
      refAtualizacao: "origin/padrao",
    }),
  );
  const json = lerPrevia(rodar(raiz, PREVIA_JSON));
  assert.equal(json.perfil, "simples");
  assert.deepEqual(json.etapas[0].detalhes.configuracao.atualizacao, ATUALIZACAO_ATIVA);
  assert.deepEqual(acessosHost, []);
});

it("deixa as flags prevalecerem sobre os campos do arquivo --config", (t) => {
  const { raiz, padrao } = preparar(t);
  escrever(
    padrao,
    JSON.stringify({
      habilitarAtualizacoes: true,
      canalAtualizacao: "release",
      refAtualizacao: "origin/arquivo",
    }),
  );
  const args = [...PREVIA_JSON, "--config", padrao];
  const somenteArquivo = lerPrevia(rodar(raiz, args));
  assert.deepEqual(somenteArquivo.etapas[0].detalhes.configuracao.atualizacao, {
    ...ATUALIZACAO_ATIVA,
    canal: "release",
    referenciaMain: "origin/arquivo",
  });
  const comFlags = lerPrevia(
    rodar(raiz, [
      ...args,
      "--desabilitar-atualizacoes",
      "--canal-atualizacao=main",
      "--permitir-instavel",
    ]),
  );
  assert.deepEqual(comFlags.etapas[0].detalhes.configuracao.atualizacao, {
    ...ATUALIZACAO_ATIVA,
    habilitada: false,
    referenciaMain: "origin/arquivo",
  });
});

it("só permite ao JSON revogar migrações quando o arquivo foi indicado em --config", (t) => {
  const { raiz, padrao } = preparar(t);
  escrever(padrao, '{"permitirMigracoes":false}\n');
  const inicial = lerPrevia(rodar(raiz, PREVIA_JSON));
  assert.equal(inicial.etapas[0].detalhes.configuracao.atualizacao.permitirMigracoes, true);

  const porArquivo = lerPrevia(rodar(raiz, [...PREVIA_JSON, "--config", padrao]));
  assert.deepEqual(porArquivo.etapas[0].detalhes.configuracao.atualizacao, {
    ...ATUALIZACAO_ATIVA,
    permitirMigracoes: false,
  });
});

it("revoga migrações com a flag negativa na prévia e no par publicado", (t) => {
  const { raiz, padrao, atual } = preparar(t);
  escrever(padrao, '{"permitirMigracoes":true}\n');
  const opcoes = ["--config", padrao, "--nao-permitir-migracoes"];
  const porFlag = lerPrevia(rodar(raiz, [...PREVIA_JSON, ...opcoes]));
  assert.deepEqual(porFlag.etapas[0].detalhes.configuracao.atualizacao, {
    ...ATUALIZACAO_ATIVA,
    permitirMigracoes: false,
  });
  const publicada = rodar(
    raiz,
    ["executor", "--modo-teste", "--somente-config", "--sim", "--json", ...opcoes],
    { confirmar: true },
  );
  assert.equal(publicada.codigo, 0, publicada.stderr || publicada.stdout);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(atual, "manutencao.json"), "utf8")),
    porFlag.etapas[0].detalhes.configuracao,
  );
});

it("coleta três escolhas no terminal e confirma a mesma seleção mostrada nas duas prévias", (t) => {
  const { raiz, atual } = preparar(t);
  const alvoInicial = fs.readlinkSync(atual);
  const config = path.join(raiz, "opções d'ensaio.json");
  escrever(config, "{}\n");
  const argv = [
    "manutencao",
    "--modo-teste",
    "--somente-config",
    `--config=${config}`,
    "--ref-atualizacao",
    "origin/escolhida",
  ];
  const previa = rodar(raiz, [...argv, "--dry-run"], {
    tty: true,
    respostas: ["não", "release", ""],
  });
  assert.equal(previa.codigo, 0, previa.stderr || previa.stdout);
  assert.equal(previa.perguntas, 3);
  assert.deepEqual(previa.efeitos, []);
  assert.match(previa.stdout, /Simulação: sim/);
  assert.match(previa.stdout, /Atualizações automáticas: desabilitadas/);
  assert.match(previa.stdout, /Canal de atualização: release/);
  assert.match(previa.stdout, /Migrações automáticas permitidas: sim/);
  assert.match(previa.stdout, /Referência main: origin\/escolhida/);
  const confirmacao = previa.stdout.split("\n").find((linha) => linha.endsWith(" --sim"));
  assert.equal(
    confirmacao,
    String.raw`- INSTALADOR_RAIZ=${raiz} ./instalar.sh manutencao --modo-teste --somente-config '--config=${raiz}/opções d'\''ensaio.json' --ref-atualizacao origin/escolhida --desabilitar-atualizacoes --canal-atualizacao release --sim`,
  );
  assert.equal(fs.readlinkSync(atual), alvoInicial);

  const escolhas = [...argv, "--desabilitar-atualizacoes", "--canal-atualizacao", "release"];
  const previaJson = lerPrevia(rodar(raiz, [...escolhas, "--json", "--simular"], { tty: true }));
  const prevista = previaJson.etapas[0].detalhes.configuracao;
  assert.deepEqual(prevista.atualizacao, {
    ...ATUALIZACAO_ATIVA,
    habilitada: false,
    canal: "release",
    referenciaMain: "origin/escolhida",
  });
  const publicada = rodar(raiz, [...escolhas, "--sim", "--json"], { confirmar: true, tty: true });
  assert.equal(publicada.codigo, 0, publicada.stderr || publicada.stdout);
  assert.equal(publicada.perguntas, 0);
  assert.equal(JSON.parse(publicada.stdout).dry_run, false);
  assert.notEqual(fs.readlinkSync(atual), alvoInicial);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(atual, "manutencao.json"), "utf8")),
    prevista,
  );
  assert.doesNotMatch(publicada.stdout, /Texto interno sintético|Mensagem interna sintética/);
});

it("não pergunta em JSON, modo não interativo, sem TTY ou com --sim", (t) => {
  const { raiz, atual } = preparar(t);
  const alvoInicial = fs.readlinkSync(atual);
  const args = ["executor", "--modo-teste", "--somente-config"];
  for (const [opcoes, tty] of [
    [["--json"], true],
    [["--non-interactive"], true],
    [[], false],
  ]) {
    const resultado = rodar(raiz, [...args, ...opcoes], { tty });
    assert.equal(resultado.codigo, 2, resultado.stderr || resultado.stdout);
    assert.match(resultado.stdout, /confirmação explícita com --sim/);
    assert.equal(resultado.perguntas, 0);
    assert.deepEqual(resultado.efeitos, []);
  }
  const previa = rodar(raiz, [...args, "--sim", "--simular"], { tty: true });
  assert.equal(previa.codigo, 0);
  assert.match(previa.stdout, /Simulação: sim/);
  assert.equal(previa.perguntas, 0);
  assert.deepEqual(previa.efeitos, []);
  assert.equal(fs.readlinkSync(atual), alvoInicial);

  const confirmada = rodar(raiz, [...args, "--sim"], { confirmar: true, tty: true });
  assert.equal(confirmada.codigo, 0, confirmada.stderr || confirmada.stdout);
  assert.match(confirmada.stdout, /Simulação: não/);
  assert.equal(confirmada.perguntas, 0);
});

it("em terminal sem --sim, preserva escolhas explícitas e só faz a prévia", (t) => {
  const { raiz, padrao, atual } = preparar(t);
  const alvo = fs.readlinkSync(atual);
  escrever(padrao, '{"canalAtualizacao":"release"}\n');
  const resultado = rodar(
    raiz,
    [
      "executor",
      "--modo-teste",
      "--somente-config",
      "--config",
      padrao,
      "--desabilitar-atualizacoes",
    ],
    { tty: true, respostas: [""] },
  );
  assert.equal(resultado.codigo, 0, resultado.stderr || resultado.stdout);
  assert.match(resultado.stdout, /Simulação: sim/);
  assert.match(resultado.stdout, /Atualizações automáticas: desabilitadas/);
  assert.match(resultado.stdout, /Canal de atualização: release/);
  assert.equal(resultado.perguntas, 1);
  assert.deepEqual(resultado.efeitos, []);
  assert.equal(fs.readlinkSync(atual), alvo);
});

it("recusa polaridades conflitantes e a escolha explícita de main sem autorização", (t) => {
  const { raiz } = preparar(t);
  for (const flags of [
    ["--habilitar-atualizacoes", "--desabilitar-atualizacoes"],
    ["--nao-permitir-migracoes", "--permitir-migracoes"],
  ]) {
    const resultado = rodar(raiz, [...PREVIA_JSON, ...flags]);
    assert.equal(resultado.codigo, 2);
    assert.match(JSON.parse(resultado.stdout).erros[0].mensagem, /repetida com valores diferentes/);
    assert.deepEqual(resultado.efeitos, []);
  }
  const semAutorizacao = rodar(raiz, [...PREVIA_JSON, "--canal-atualizacao", "main"]);
  assert.equal(semAutorizacao.codigo, 78);
  assert.equal(JSON.parse(semAutorizacao.stdout).codigo, "E_CANAL");
  assert.deepEqual(semAutorizacao.efeitos, []);
});

it("recusa combinar executor ou manutencao com aplicação ou planejamento", (t) => {
  const { raiz, atual } = preparar(t);
  const alvo = fs.readlinkSync(atual);
  for (const comando of ["executor", "manutencao"]) {
    for (const flag of ["--aplicar", "--planejar"]) {
      const resultado = rodar(raiz, [comando, "--modo-teste", "--json", flag]);
      assert.equal(resultado.codigo, 2, resultado.stderr || resultado.stdout);
      const documento = JSON.parse(resultado.stdout);
      assert.equal(documento.comando, "executor");
      assert.equal(documento.codigo, "E_USO");
      assert.match(documento.erros[0].mensagem, /não aceita --planejar nem --aplicar/);
      assert.deepEqual(resultado.efeitos, []);
      assert.deepEqual(resultado.perguntas, 0);
    }
    const previa = lerPrevia(rodar(raiz, [comando, ...PREVIA_JSON.slice(1)]));
    assert.equal(previa.etapas[0].detalhes.somenteConfig, true);
  }
  assert.equal(fs.readlinkSync(atual), alvo);
});

it("aceita --automacao fechada, recusa valor inválido e sobrepõe o arquivo", (t) => {
  const { raiz, padrao, atual } = preparar(t);
  const previa = lerPrevia(rodar(raiz, [...PREVIA_JSON, "--automacao", "completa"]));
  assert.equal(previa.etapas[0].detalhes.configuracao.atualizacao.automacao, "completa");
  const invalida = rodar(raiz, [...PREVIA_JSON, "--automacao", "automatica"]);
  assert.equal(invalida.codigo, 2);
  assert.match(JSON.parse(invalida.stdout).erros[0].mensagem, /Valor inválido para --automacao/);

  escrever(padrao, JSON.stringify({ automacao: "preparo" }));
  const porArquivo = lerPrevia(rodar(raiz, [...PREVIA_JSON, "--config", padrao]));
  assert.equal(porArquivo.etapas[0].detalhes.configuracao.atualizacao.automacao, "preparo");
  const sobrescrito = lerPrevia(
    rodar(raiz, [...PREVIA_JSON, "--config", padrao, "--automacao", "manual"]),
  );
  assert.equal(sobrescrito.etapas[0].detalhes.configuracao.atualizacao.automacao, "manual");
  const publicada = rodar(
    raiz,
    ["executor", "--modo-teste", "--somente-config", "--automacao", "preparo", "--sim", "--json"],
    { confirmar: true },
  );
  assert.equal(publicada.codigo, 0, publicada.stderr || publicada.stdout);
  const par = JSON.parse(fs.readFileSync(path.join(atual, "manutencao.json"), "utf8"));
  assert.equal(par.atualizacao.automacao, "preparo");
  assert.ok(
    JSON.parse(publicada.stdout).avisos.some((aviso) => aviso.codigo === "A_AGENDA_AUTOMACAO"),
  );
});
