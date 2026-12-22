// Testa o estado durável: schema, modo 600, escrita atômica, corrupção e trava.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  adquirirTravaInstalador,
  caminhoEstado,
  caminhoTrava,
  estadoInicial,
  gravarArquivoAtomico,
  gravarEstado,
  lerEstado,
} from "../../scripts/instalador/estado.mjs";
import { ErroInstalador } from "../../scripts/instalador/json.mjs";
import { caminhosOperacao } from "../../scripts/instalador/passos/contexto.mjs";

const DIRETORIOS = [];

function temporario() {
  const diretorio = fs.mkdtempSync(path.join(os.tmpdir(), "frequenciapp-estado-"));
  DIRETORIOS.push(diretorio);
  return diretorio;
}

function capturarErro(funcao) {
  try {
    funcao();
  } catch (erro) {
    return erro;
  }
  assert.fail("a operação deveria falhar");
}

after(() => {
  for (const diretorio of DIRETORIOS) {
    fs.rmSync(diretorio, { recursive: true, force: true });
  }
});

describe("estado inicial e leitura", () => {
  it("monta o schema e os campos do contrato", () => {
    const estado = estadoInicial({
      configuracao: { perfil: "simples", canal: "release", tag: "v1.0.0" },
      agora: "2026-11-11T12:00:00Z",
    });
    assert.equal(estado.schema, "frequenciapp.instalacao/1");
    assert.equal(estado.perfil, "simples");
    assert.equal(estado.canal, "release");
    assert.equal(estado.tag, "v1.0.0");
    assert.equal(estado.instaladoEm, "2026-11-11T12:00:00Z");
    assert.equal("controlador" in estado, false);
    assert.deepEqual(estado.backup, { ultimoRecibo: null, verificadoEm: null });
    assert.equal(estado.origem.diretorioFonte, "/opt/frequenciapp");
  });

  it("devolve ausência sem criar arquivo", () => {
    const diretorio = temporario();
    const resultado = lerEstado({ caminho: path.join(diretorio, "instalacao.json") });
    assert.equal(resultado.presente, false);
    assert.equal(resultado.estado, null);
    assert.deepEqual(resultado.avisos, []);
  });

  it("lê e remove o campo inerte de controlador em estado anterior", () => {
    const diretorio = temporario();
    const caminho = path.join(diretorio, "var/lib/frequenciapp/instalacao.json");
    const estado = estadoInicial({
      configuracao: { perfil: "simples", canal: "release", tag: "v1.0.0" },
      agora: "2026-11-11T12:00:00Z",
    });
    fs.mkdirSync(path.dirname(caminho), { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      caminho,
      JSON.stringify({
        ...estado,
        controlador: { adotado: false, migradorSha256: null, readocaoPendente: false },
      }),
      { mode: 0o600 },
    );
    const lido = lerEstado({ caminho });
    assert.equal(lido.presente, true);
    assert.equal("controlador" in lido.estado, false);
    gravarEstado(lido.estado, { caminho });
    assert.equal("controlador" in JSON.parse(fs.readFileSync(caminho, "utf8")), false);
  });

  it("resolve o caminho dentro da raiz de teste", () => {
    const diretorio = temporario();
    assert.equal(
      caminhoEstado(diretorio),
      path.join(diretorio, "var/lib/frequenciapp/instalacao.json"),
    );
  });
});

describe("escrita atômica", () => {
  it("grava modo 600 e lê de forma idempotente", () => {
    const diretorio = temporario();
    const caminho = path.join(diretorio, "var/lib/frequenciapp/instalacao.json");
    const estado = estadoInicial({
      configuracao: { perfil: "simples", canal: "release", tag: "v1.0.0" },
      agora: "2026-11-11T12:00:00Z",
    });
    gravarEstado(estado, { caminho });
    assert.equal(fs.statSync(caminho).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(caminho)).mode & 0o777, 0o700);
    const primeira = lerEstado({ caminho });
    const segunda = lerEstado({ caminho });
    assert.equal(primeira.presente, true);
    assert.deepEqual(primeira.estado, segunda.estado);
    assert.deepEqual(
      fs.readdirSync(path.dirname(caminho)),
      ["instalacao.json"],
      "não pode restar arquivo temporário",
    );
  });

  it("não deixa temporário quando a gravação falha", () => {
    const diretorio = temporario();
    const caminho = path.join(diretorio, "var/lib/frequenciapp/instalacao.json");
    const estado = estadoInicial({ agora: "2026-11-11T12:00:00Z" });
    const original = fs.renameSync;
    fs.renameSync = () => {
      throw new Error("falha simulada");
    };
    try {
      assert.throws(() => gravarEstado(estado, { caminho }));
    } finally {
      fs.renameSync = original;
    }
    assert.deepEqual(fs.readdirSync(path.dirname(caminho)), []);
  });

  it("propaga erro de sincronização no modo estrito e tolera no modo padrão", (t) => {
    const diretorio = temporario();
    const original = fs.fsyncSync;
    t.mock.method(fs, "fsyncSync", (descritor) => {
      const info = fs.fstatSync(descritor);
      if (info.isDirectory()) {
        throw Object.assign(new Error("falha sintética de fsync"), { code: "EINVAL" });
      }
      return original(descritor);
    });
    assert.throws(
      () =>
        gravarArquivoAtomico(path.join(diretorio, "estrito.json"), "{}\n", {
          sincronizacaoEstrita: true,
        }),
      /falha sintética de fsync/,
    );
    assert.doesNotThrow(() => gravarArquivoAtomico(path.join(diretorio, "padrao.json"), "{}\n"));
  });

  it("avisa quando o estado tem permissão mais ampla que 600", () => {
    const diretorio = temporario();
    const caminho = path.join(diretorio, "instalacao.json");
    const estado = estadoInicial({ agora: "2026-11-11T12:00:00Z" });
    fs.writeFileSync(caminho, JSON.stringify(estado), { mode: 0o644 });
    fs.chmodSync(caminho, 0o644);
    const resultado = lerEstado({ caminho });
    assert.ok(resultado.avisos.some((item) => item.codigo === "A_ESTADO_PERMISSAO"));
  });
});

describe("estado corrompido e segredo", () => {
  it("recusa JSON inválido com E_VALIDACAO", () => {
    const diretorio = temporario();
    const caminho = path.join(diretorio, "instalacao.json");
    fs.writeFileSync(caminho, "{ invalido", "utf8");
    const erro = capturarErro(() => lerEstado({ caminho }));
    assert.ok(erro instanceof ErroInstalador);
    assert.equal(erro.codigo, "E_VALIDACAO");
  });

  it("recusa schema divergente com E_VALIDACAO", () => {
    const diretorio = temporario();
    const caminho = path.join(diretorio, "instalacao.json");
    fs.writeFileSync(
      caminho,
      JSON.stringify({ schema: "frequenciapp.instalacao/2", perfil: "simples" }),
      "utf8",
    );
    const erro = capturarErro(() => lerEstado({ caminho }));
    assert.equal(erro.codigo, "E_VALIDACAO");
  });

  it("recusa chave desconhecida no estado", () => {
    const diretorio = temporario();
    const caminho = path.join(diretorio, "instalacao.json");
    const estado = estadoInicial({ agora: "2026-11-11T12:00:00Z" });
    fs.writeFileSync(caminho, JSON.stringify({ ...estado, segredo: "valor" }), "utf8");
    const erro = capturarErro(() => lerEstado({ caminho }));
    assert.equal(erro.codigo, "E_VALIDACAO");
  });

  it("recusa tag fora do formato do contrato", () => {
    const diretorio = temporario();
    const caminho = path.join(diretorio, "instalacao.json");
    const estado = estadoInicial({ agora: "2026-11-11T12:00:00Z" });
    fs.writeFileSync(caminho, JSON.stringify({ ...estado, tag: "1.0.0" }), "utf8");
    const erro = capturarErro(() => lerEstado({ caminho }));
    assert.equal(erro.codigo, "E_VALIDACAO");
  });

  it("recusa segredo no estado", () => {
    const diretorio = temporario();
    const caminho = path.join(diretorio, "instalacao.json");
    const estado = estadoInicial({ agora: "2026-11-11T12:00:00Z" });
    estado.origem.repositorio = "postgresql://aluno:segredo@db:5432/frequencia";
    const erro = capturarErro(() => gravarEstado(estado, { caminho }));
    assert.equal(erro.codigo, "E_VALIDACAO");
    assert.equal(fs.existsSync(caminho), false);
  });
});

describe("trava local", () => {
  it("mantém a trava de produção única e permite seletor apenas em raiz sintética", (t) => {
    const raiz = temporario();
    const anterior = process.env.INSTALADOR_LOCK_DIR;
    const selecionada = path.join(raiz, "trava");
    process.env.INSTALADOR_LOCK_DIR = selecionada;
    t.after(() => {
      if (anterior === undefined) delete process.env.INSTALADOR_LOCK_DIR;
      else process.env.INSTALADOR_LOCK_DIR = anterior;
    });
    assert.equal(caminhoTrava("/"), "/run/frequenciapp-instalador/instalador.lock");
    assert.equal(caminhoTrava(raiz), path.join(selecionada, "instalador.lock"));
  });

  it("retém a mesma trava física do instalador até o fim da operação", () => {
    const raiz = temporario();
    const anterior = process.env.INSTALADOR_LOCK_DIR;
    delete process.env.INSTALADOR_LOCK_DIR;
    let trava;
    try {
      const caminhos = caminhosOperacao(raiz);
      const arquivo = caminhoTrava(raiz);
      trava = adquirirTravaInstalador({ raiz, caminhos }, {});
      const info = fs.statSync(arquivo);
      assert.equal(info.mode & 0o777, 0o600);
      assert.equal(fs.existsSync(caminhos.lockDir), false);
      assert.equal(spawnSync("flock", ["-n", arquivo, "true"]).status, 1);
      trava.liberar();
      trava = null;
      assert.equal(spawnSync("flock", ["-n", arquivo, "true"]).status, 0);
      assert.equal(fs.statSync(arquivo).ino, info.ino);
    } finally {
      trava?.liberar();
      if (anterior !== undefined) process.env.INSTALADOR_LOCK_DIR = anterior;
    }
  });

  it("recusa diretório ou arquivo de trava incompatível sem corrigir metadados", () => {
    const raiz = temporario();
    const anterior = process.env.INSTALADOR_LOCK_DIR;
    const diretorio = path.join(raiz, "trava");
    process.env.INSTALADOR_LOCK_DIR = diretorio;
    try {
      const ctx = { raiz, caminhos: caminhosOperacao(raiz) };
      fs.mkdirSync(diretorio, { mode: 0o700 });
      fs.chmodSync(diretorio, 0o770);
      const antesDiretorio = fs.statSync(diretorio);
      assert.throws(
        () => adquirirTravaInstalador(ctx, {}),
        /diretório da trava do instalador não está sob custódia privada/,
      );
      assert.equal(fs.statSync(diretorio).mode, antesDiretorio.mode);
      assert.equal(fs.statSync(diretorio).ino, antesDiretorio.ino);

      fs.chmodSync(diretorio, 0o700);
      const arquivo = path.join(diretorio, "instalador.lock");
      fs.writeFileSync(arquivo, "trava sintética\n", { mode: 0o600 });
      fs.chmodSync(arquivo, 0o644);
      const antesArquivo = fs.statSync(arquivo);
      assert.throws(() => adquirirTravaInstalador(ctx, {}), /modo 0600/);
      assert.equal(fs.statSync(arquivo).mode, antesArquivo.mode);
      assert.equal(fs.statSync(arquivo).ino, antesArquivo.ino);
      assert.equal(fs.readFileSync(arquivo, "utf8"), "trava sintética\n");
    } finally {
      if (anterior === undefined) delete process.env.INSTALADOR_LOCK_DIR;
      else process.env.INSTALADOR_LOCK_DIR = anterior;
    }
  });

  it("filho local conserva a trava depois da morte do instalador", async (t) => {
    const raiz = temporario();
    const travaDir = path.join(raiz, "trava-instalador");
    const marcador = path.join(raiz, "filho-ativo");
    const script = path.join(raiz, "filho.mjs");
    const estadoUrl = new URL("../../scripts/instalador/estado.mjs", import.meta.url).href;
    const contextoUrl = new URL("../../scripts/instalador/passos/contexto.mjs", import.meta.url)
      .href;
    fs.writeFileSync(
      script,
      `import { spawnSync } from "node:child_process";
import { adquirirTravaInstalador } from ${JSON.stringify(estadoUrl)};
import { caminhosOperacao } from ${JSON.stringify(contextoUrl)};
const [raiz, marcador] = process.argv.slice(2);
const ctx = {
  raiz,
  caminhos: caminhosOperacao(raiz),
  executar: (comando, args, opcoes = {}) => spawnSync(comando, args, { encoding: "utf8", ...opcoes }),
};
const trava = adquirirTravaInstalador(ctx, {});
ctx.executar("sh", ["-c", \`printf ativo > "\${marcador}"; sleep 3\`], { timeout: 10000 });
trava.liberar();
`,
    );
    const filho = spawn(process.execPath, [script, raiz, marcador], {
      env: { ...process.env, INSTALADOR_LOCK_DIR: travaDir },
      stdio: "ignore",
    });
    t.after(() => {
      if (filho.exitCode === null) filho.kill("SIGKILL");
    });
    let limite = Date.now() + 3000;
    while (!fs.existsSync(marcador) && Date.now() < limite) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(fs.existsSync(marcador), true);
    const trava = path.join(travaDir, "instalador.lock");
    assert.equal(spawnSync("flock", ["-n", trava, "true"]).status, 1);
    filho.kill("SIGKILL");
    await once(filho, "exit");
    assert.equal(spawnSync("flock", ["-n", trava, "true"]).status, 1);
    limite = Date.now() + 5000;
    while (spawnSync("flock", ["-n", trava, "true"]).status !== 0 && Date.now() < limite) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(spawnSync("flock", ["-n", trava, "true"]).status, 0);
  });
});
