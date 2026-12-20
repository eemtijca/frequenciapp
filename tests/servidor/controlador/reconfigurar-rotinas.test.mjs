// Exercita a reconfiguração administrativa pública sem Docker, cron ou rede reais.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { fixture } from "./fixture.mjs";

const interromper = path.join(import.meta.dirname, "hooks/interromper-rename.mjs");
const aguardar = path.join(import.meta.dirname, "hooks/aguardar-trava.mjs");

function ambiente(f, extras = {}) {
  return {
    PATH: `${f.bin}:/usr/local/bin:/usr/bin:/bin`,
    HOME: f.raiz,
    TMPDIR: f.raiz,
    ...extras,
  };
}

const seletores = {
  AGENDA_HABILITADA: "false",
  AGENDA_NOTIFICACOES: "false",
  AGENDA_PLANILHAS: "false",
  AGENDA_INDICADORES: "false",
  BACKUP_PLANILHAS_HABILITADO: "false",
};

test("consultas Compose públicas usam o snapshot ativo antes e depois da reconfiguração", () => {
  const f = fixture();
  try {
    const consultar = (...args) => {
      const p = JSON.parse(fs.readFileSync(f.perfil));
      return f.executar("/bin/bash", [`${f.app}/scripts/servidor/compose.sh`, ...args], {
        env: {
          PATH: `${f.bin}:/usr/local/bin:/usr/bin:/bin`,
          HOME: f.raiz,
          TMPDIR: f.raiz,
          APP_DIR: f.app,
          APP_ENV_FILE: `${f.config}/app.env`,
          OPS_ENV_FILE: `${f.config}/ops.env`,
          SERVIDOR_CONFIG_DIR: f.config,
          SERVIDOR_IDENTIDADE_ARQUIVO: `${f.config}/identidade.json`,
          SERVIDOR_AMBIENTE_INJETADO: "true",
          SERVIDOR_CONTROLADOR_PERFIL: f.perfil,
          SERVIDOR_LOCK_DIR: p.locks,
          SERVIDOR_USUARIO: "root",
          COMPOSE_PROJECT_NAME: "sintetico",
          COMPOSE_ARQUIVOS: p.compose.join(":"),
          PROXY_TIPO: "caddy",
          ESTADO_DIR: p.estado,
        },
      });
    };
    for (const reconfigurado of [false, true]) {
      if (reconfigurado) f.ok(comando(f));
      const journal = fs.readdirSync(`${f.prefixo}/dados/journal`);
      const configuracao = f.ok(consultar("config", "--format", "json"));
      assert.match(configuracao.stdout, /"name":"sintetico"/);
      const estado = f.ok(consultar("ps", "-aq"));
      assert.match(estado.stdout, /container-app\ncontainer-db/);
      assert.deepEqual(fs.readdirSync(`${f.prefixo}/dados/journal`), journal);
      const recusado = consultar("up", "-d");
      assert.equal(recusado.error, undefined);
      assert.equal(recusado.signal, null);
      assert.equal(recusado.status, 78);
      assert.match(recusado.stderr, /mutação Compose arbitrária/);
      assert.doesNotMatch(fs.readFileSync(`${f.raiz}/docker.log`, "utf8"), /compose .* up /);
    }
  } finally {
    f.limpar();
  }
});

test("reconfigura seletivamente o perfil adotado e repete sem mover a trava", () => {
  const f = fixture();
  try {
    const antigo = fs.readFileSync(f.perfil);
    const p = JSON.parse(antigo);
    const lock = `${p.locks}/operacoes-${p.alvo}.lock`;
    const inode = fs.statSync(lock).ino;
    const appAntes = fs.readFileSync(`${f.config}/app.env`, "utf8");
    const args = [f.cli, "reconfigurar-rotinas", f.perfil, "--confirmar"];
    const input = JSON.stringify({ seletores, destino: f.raiz });
    f.ok(f.executar(process.execPath, args, { input }));
    assert.equal(fs.statSync(lock).ino, inode);
    assert.equal(
      fs.readFileSync(`${f.config}/app.env`, "utf8"),
      appAntes.replace("export AGENDA_PLANILHAS=true", "export AGENDA_PLANILHAS=false") +
        "AGENDA_HABILITADA=false\nAGENDA_NOTIFICACOES=false\nAGENDA_INDICADORES=false\nBACKUP_PLANILHAS_HABILITADO=false\n",
    );
    assert.doesNotMatch(
      fs.readFileSync(`${f.raiz}/cron.d/frequenciapp`, "utf8"),
      /executar agenda|executar backup-planilhas/,
    );
    assert.match(fs.readFileSync(`${f.raiz}/cron.d/frequenciapp`, "utf8"), /executar backup-banco/);
    f.ok(f.executar(`${f.prefixo}/executar`, ["estado"]));
    const depois = fs.readFileSync(f.perfil);
    f.ok(f.executar(process.execPath, args, { input }));
    assert.deepEqual(fs.readFileSync(f.perfil), depois);
    assert.equal(fs.statSync(lock).ino, inode);
    const obsoleto = f.executar(process.execPath, [
      `${p.snapshot}/scripts/servidor/controlador/cli.mjs`,
      "executar",
      f.perfil,
      "estado",
    ]);
    assert.equal(obsoleto.status, 78);
    assert.match(obsoleto.stderr, /geração|obsolet|adotado/);
  } finally {
    f.limpar();
  }
});

test("a entrada estável carrega após reconfigurar snapshot com validador legado", () => {
  const f = fixture();
  try {
    const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
    const anterior = JSON.parse(fs.readFileSync(f.perfil));
    const manifesto = `${anterior.snapshot}/manifesto.json`;
    const membros = JSON.parse(fs.readFileSync(manifesto));
    const validador = "scripts/servidor/ambiente-seguro.mjs";
    const politica = "scripts/servidor/politica-migracoes-auto.mjs";
    const compat = "scripts/servidor/backup-compat.mjs";
    const horario = "scripts/servidor/controlador/horario-cron.mjs";
    const proxy = "scripts/servidor/proxy-compose.mjs";
    const proxyAtual = fs.readFileSync(new URL(`../../../${proxy}`, import.meta.url));
    const comum = "scripts/servidor/comum.sh";
    const comumAnterior = fs.readFileSync(
      new URL(`./fixtures/predecessores/cf95e360/${comum}`, import.meta.url),
    );
    // Bytes do validador anterior à política, retirados de 89973e7. O CI não leva .git.
    const legado = fs.readFileSync(
      new URL("./fixtures/ambiente-seguro-legado.mjs", import.meta.url),
    );
    f.gravar(`${anterior.snapshot}/${validador}`, legado);
    membros[validador] = hash(legado);
    delete membros[politica];
    fs.rmSync(`${anterior.snapshot}/${politica}`, { force: true });
    delete membros[compat];
    fs.rmSync(`${anterior.snapshot}/${compat}`, { force: true });
    delete membros[horario];
    fs.rmSync(`${anterior.snapshot}/${horario}`, { force: true });
    // O Bash anterior ainda selecionava as camadas sem o resolvedor novo.
    f.gravar(`${anterior.snapshot}/${comum}`, comumAnterior, 0o700);
    membros[comum] = hash(comumAnterior);
    delete membros[proxy];
    fs.rmSync(`${anterior.snapshot}/${proxy}`);
    const manifestoAnterior = JSON.stringify(membros) + "\n";
    f.gravar(manifesto, manifestoAnterior);
    anterior.manifestoSha256 = hash(manifestoAnterior);
    f.gravar(f.perfil, JSON.stringify(anterior));

    fs.rmSync(`${anterior.estado}/formato-backup.json`, { force: true });
    const entrada = `${f.prefixo}/executar`;
    const lockAntes = fs.statSync(`${anterior.locks}/operacoes-${anterior.alvo}.lock`);
    const publicado = JSON.parse(f.ok(comando(f)).stdout);
    const estado = JSON.parse(f.ok(f.executar(entrada, ["estado"])).stdout);
    assert.equal(estado.alvo, anterior.alvo);
    const atual = JSON.parse(fs.readFileSync(f.perfil));
    assert.equal(atual.geracao, publicado.geracao);
    assert.notEqual(atual.snapshot, anterior.snapshot);
    assert.equal(atual.migradorSha256, anterior.migradorSha256);
    assert.deepEqual(
      fs.readFileSync(`${atual.snapshot}/scripts/servidor/atualizar.sh`),
      fs.readFileSync(`${anterior.snapshot}/scripts/servidor/atualizar.sh`),
    );
    const lockDepois = fs.statSync(`${atual.locks}/operacoes-${atual.alvo}.lock`);
    assert.equal(atual.locks, anterior.locks);
    assert.equal(lockDepois.dev, lockAntes.dev);
    assert.equal(lockDepois.ino, lockAntes.ino);
    assert.equal(fs.readFileSync(manifesto, "utf8"), manifestoAnterior);
    assert.deepEqual(fs.readFileSync(`${anterior.snapshot}/${validador}`), legado);
    assert.equal(fs.existsSync(`${anterior.snapshot}/${compat}`), false);
    const manifestoNovo = JSON.parse(fs.readFileSync(`${atual.snapshot}/manifesto.json`, "utf8"));
    assert.equal(fs.existsSync(`${anterior.snapshot}/${horario}`), false);
    assert.equal(manifestoNovo[horario], hash(fs.readFileSync(`${atual.snapshot}/${horario}`)));
    assert.equal(fs.existsSync(`${anterior.snapshot}/${proxy}`), false);
    assert.equal(manifestoNovo[proxy], hash(proxyAtual));
    assert.deepEqual(fs.readFileSync(`${atual.snapshot}/${proxy}`), proxyAtual);
    assert.ok(manifestoNovo[compat]);
    assert.deepEqual(
      fs.readFileSync(`${atual.snapshot}/${compat}`),
      fs.readFileSync(new URL("../../../scripts/servidor/backup-compat.mjs", import.meta.url)),
    );
    const plano = f.ok(f.executar(entrada, ["instalar-rotinas", "--plano"]));
    assert.match(plano.stdout, /backup-banco/);
    assert.equal(fs.existsSync(`${anterior.estado}/formato-backup.json`), false);

    const antes = guardar(f);
    recusa(
      f.executar(process.execPath, [f.cli, "politica-migracoes-auto", f.perfil, "--confirmar"], {
        input: '{"habilitada":true}',
      }),
      /Adote o snapshot com suporte a migrações automáticas/,
    );
    assert.deepEqual(guardar(f), antes);
    assert.deepEqual(fs.readdirSync(`${f.prefixo}/dados/journal`), [publicado.geracao]);
  } finally {
    f.limpar();
  }
});

function comando(f, extras = [], opcoes = {}) {
  return f.executar(
    process.execPath,
    [f.cli, "reconfigurar-rotinas", f.perfil, "--confirmar", ...extras],
    { input: JSON.stringify({ seletores, destino: f.destino }), ...opcoes },
  );
}
function protegidos(f) {
  return [
    f.perfil,
    `${f.config}/app.env`,
    `${f.config}/ops.env`,
    `${f.prefixo}/executar`,
    `${f.destino}/cron.d/frequenciapp`,
    `${f.destino}/logrotate.d/frequenciapp`,
    `${f.prefixo}/dados/rotinas.json`,
    `${f.config}/instalador.json`,
  ];
}
function guardar(f) {
  return protegidos(f).map((n) => (fs.existsSync(n) ? fs.readFileSync(n) : null));
}
function recusa(r, motivo) {
  assert.equal(r.error, undefined);
  assert.equal(r.signal, null);
  assert.equal(r.status, 78, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, motivo);
}

test("reconfiguração recusa snapshot anterior incompatível antes de publicar", () => {
  const f = fixture();
  try {
    const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
    const anterior = JSON.parse(fs.readFileSync(f.perfil));
    const manifesto = `${anterior.snapshot}/manifesto.json`;
    const membros = JSON.parse(fs.readFileSync(manifesto));
    for (const nome of ["scripts/servidor/atualizar.sh", "scripts/servidor/backup-banco.sh"]) {
      const stub = "#!/usr/bin/env bash\n# anterior sem o par do produtor\n";
      f.gravar(`${anterior.snapshot}/${nome}`, stub);
      membros[nome] = hash(stub);
    }
    const manifestoAnterior = JSON.stringify(membros) + "\n";
    f.gravar(manifesto, manifestoAnterior);
    anterior.manifestoSha256 = hash(manifestoAnterior);
    f.gravar(f.perfil, JSON.stringify(anterior));
    fs.rmSync(`${anterior.estado}/formato-backup.json`, { force: true });
    const perfilAntes = fs.readFileSync(f.perfil);
    const antes = guardar(f);
    recusa(comando(f), /incompatível/);
    assert.deepEqual(fs.readFileSync(f.perfil), perfilAntes);
    assert.deepEqual(guardar(f), antes);
    assert.equal(fs.existsSync(`${anterior.estado}/formato-backup.json`), false);
  } finally {
    f.limpar();
  }
});

test("recusa cron alheio, journal incerto e configuração divergente antes de publicar", () => {
  for (const caso of ["cron", "journal", "configuracao", "snapshot", "pin"]) {
    const f = fixture();
    try {
      if (caso === "cron")
        f.gravar(
          `${f.destino}/cron.d/frequenciapp`,
          "# Cron pertencente a outra instalação.\n",
          0o644,
        );
      if (caso === "journal") {
        const id = randomUUID();
        f.gravar(
          `${f.prefixo}/dados/journal/${id}/intencao.json`,
          JSON.stringify({
            versao: 1,
            operacao: id,
            alvo: JSON.parse(fs.readFileSync(f.perfil)).alvo,
            acao: "backup-banco",
          }),
        );
      }
      if (caso === "configuracao")
        fs.appendFileSync(`${f.config}/ops.env`, "OUTRA_CONFIGURACAO=alterada\n");
      if (caso === "snapshot")
        fs.appendFileSync(
          `${JSON.parse(fs.readFileSync(f.perfil)).snapshot}/scripts/servidor/agenda.sh`,
          "# Alteração alheia.\n",
        );
      if (caso === "pin") f.gravar(`${f.prefixo}/dados/pins/${randomUUID()}/pin.json`, "{}\n");
      const antes = guardar(f);
      recusa(comando(f), /Cron|Journal|Configuração|Snapshot|Pin/);
      assert.deepEqual(guardar(f), antes, caso);
    } finally {
      f.limpar();
    }
  }
});

test("adota cron legado somente pelo hash exato informado explicitamente", () => {
  const f = fixture();
  try {
    fs.rmSync(`${f.prefixo}/dados/rotinas.json`);
    const antes = guardar(f);
    recusa(comando(f), /adotar-cron-sha256/);
    recusa(comando(f, ["--adotar-cron-sha256", "0".repeat(64)]), /hash exato/);
    assert.deepEqual(guardar(f), antes);
    const sha = createHash("sha256")
      .update(fs.readFileSync(`${f.destino}/cron.d/frequenciapp`))
      .digest("hex");
    f.ok(comando(f, ["--adotar-cron-sha256", sha]));
    f.ok(f.executar(`${f.prefixo}/executar`, ["estado"]));
  } finally {
    f.limpar();
  }
});

test("não publica com trava concorrente e conserva o inode original", () => {
  const f = fixture();
  const p = JSON.parse(fs.readFileSync(f.perfil));
  const lock = `${p.locks}/operacoes-${p.alvo}.lock`,
    fd = fs.openSync(lock, "r+");
  try {
    const stdio = ["ignore", "pipe", "pipe"];
    while (stdio.length <= fd) stdio.push("ignore");
    stdio[fd] = fd;
    f.ok(spawnSync("/usr/bin/flock", ["-n", String(fd)], { stdio, encoding: "utf8" }));
    const antes = guardar(f),
      inode = fs.statSync(lock).ino;
    recusa(comando(f), /Trava física ocupada/);
    assert.deepEqual(guardar(f), antes);
    assert.equal(fs.statSync(lock).ino, inode);
  } finally {
    fs.closeSync(fd);
    f.limpar();
  }
});

test("recusa confirmação desatualizada sem sobrescrever escolha concorrente", () => {
  const f = fixture();
  try {
    const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
    const arquivos = {
      appEnv: `${f.config}/app.env`,
      opsEnv: `${f.config}/ops.env`,
      config: `${f.config}/instalador.json`,
    };
    const hashes = {
      appEnv: hash(fs.readFileSync(arquivos.appEnv)),
      opsEnv: hash(fs.readFileSync(arquivos.opsEnv)),
      config: fs.existsSync(arquivos.config) ? hash(fs.readFileSync(arquivos.config)) : null,
    };
    const pedido = { seletores, destino: f.destino, hashes };
    const plano = f.ok(
      f.executar(process.execPath, [f.cli, "reconfigurar-rotinas", f.perfil, "--plano"], {
        input: JSON.stringify(pedido),
      }),
    );
    assert.equal(JSON.parse(plano.stdout).plano, true);
    const concorrente = { ...seletores, AGENDA_HABILITADA: "true" };
    f.ok(
      f.executar(process.execPath, [f.cli, "reconfigurar-rotinas", f.perfil, "--confirmar"], {
        input: JSON.stringify({ seletores: concorrente, destino: f.destino }),
      }),
    );
    const antes = guardar(f);
    assert.match(fs.readFileSync(arquivos.appEnv, "utf8"), /AGENDA_HABILITADA=true/);
    recusa(
      f.executar(process.execPath, [f.cli, "reconfigurar-rotinas", f.perfil, "--confirmar"], {
        input: JSON.stringify(pedido),
      }),
      /mudou durante a confirmação/,
    );
    assert.deepEqual(guardar(f), antes);
    assert.match(fs.readFileSync(arquivos.appEnv, "utf8"), /AGENDA_HABILITADA=true/);
  } finally {
    f.limpar();
  }
});

test("retoma cada publicação interrompida apenas de bytes antigos ou novos comprovados", () => {
  for (const indice of [1, 2, 0, 3, 4, 6, 7]) {
    const f = fixture();
    try {
      const alvo = protegidos(f)[indice];
      const p = JSON.parse(fs.readFileSync(f.perfil));
      const lock = `${p.locks}/operacoes-${p.alvo}.lock`,
        inode = fs.statSync(lock).ino;
      const r = f.executar(
        process.execPath,
        ["--import", interromper, f.cli, "reconfigurar-rotinas", f.perfil, "--confirmar"],
        {
          input: JSON.stringify({ seletores, destino: f.destino }),
          env: ambiente(f, { HOOK_ALVO: alvo }),
        },
      );
      assert.equal(r.error, undefined);
      assert.equal(r.signal, "SIGKILL", alvo);
      assert.equal(r.status, null);
      assert.notEqual(
        f.executar(`${f.prefixo}/executar`, ["estado"]).status,
        0,
        "entrada estável não deve autorizar durante crash",
      );
      f.ok(comando(f));
      f.ok(f.executar(`${f.prefixo}/executar`, ["estado"]));
      assert.equal(fs.statSync(lock).ino, inode);
      assert.equal(fs.readdirSync(`${f.prefixo}/dados/journal`).length, 1);
      f.ok(comando(f));
      assert.equal(fs.readdirSync(`${f.prefixo}/dados/journal`).length, 1);
    } finally {
      f.limpar();
    }
  }
});

test("não retoma publicação quando um terceiro valor aparece depois do crash", () => {
  const f = fixture();
  try {
    const r = f.executar(
      process.execPath,
      ["--import", interromper, f.cli, "reconfigurar-rotinas", f.perfil, "--confirmar"],
      {
        input: JSON.stringify({ seletores, destino: f.destino }),
        env: ambiente(f, { HOOK_ALVO: `${f.config}/app.env` }),
      },
    );
    assert.equal(r.signal, "SIGKILL");
    fs.appendFileSync(`${f.config}/app.env`, "OUTRO_VALOR=nao-comprovado\n");
    const antes = guardar(f);
    recusa(comando(f), /antigo ou novo comprovado/);
    assert.deepEqual(guardar(f), antes);
  } finally {
    f.limpar();
  }
});

test("agenda delegada passa seletores novos por exec mesmo sem recriar o aplicativo", () => {
  const f = fixture();
  try {
    f.ok(comando(f));
    fs.writeFileSync(`${f.raiz}/docker.log`, "");
    f.ok(f.executar(`${f.prefixo}/executar`, ["agenda"]));
    const comandos = fs.readFileSync(`${f.raiz}/docker.log`, "utf8").split("\n");
    const agenda = comandos.filter((n) => n.includes("exec -T"));
    assert.equal(agenda.length, 1);
    assert.match(
      agenda[0],
      /-e AGENDA_NOTIFICACOES=false -e AGENDA_PLANILHAS=false -e AGENDA_INDICADORES=false app node scripts\/servidor\/agenda.mjs$/,
    );
    assert.equal(
      comandos.some((n) => /\b(?:up|build|pull|stop|run)\b/.test(n)),
      false,
    );
  } finally {
    f.limpar();
  }
});

test("entrada que leu a geração antiga revalida depois da trava e não dispara agenda", async () => {
  const f = fixture();
  let filho, termino;
  try {
    f.ok(comando(f));
    const p = JSON.parse(fs.readFileSync(f.perfil));
    const pronto = `${f.raiz}/pronto`,
      liberar = `${f.raiz}/liberar`;
    filho = spawn(
      process.execPath,
      [
        "--import",
        aguardar,
        `${p.snapshot}/scripts/servidor/controlador/cli.mjs`,
        "executar",
        f.perfil,
        "agenda",
      ],
      {
        env: ambiente(f, { HOOK_PRONTO: pronto, HOOK_LIBERAR: liberar }),
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stderr = "";
    filho.stdout.resume();
    filho.stderr.on("data", (b) => {
      stderr += b;
    });
    termino = new Promise((resolve, reject) => {
      filho.once("error", reject);
      filho.once("close", (status, signal) => resolve({ status, signal }));
    });
    const fim = Date.now() + 10000;
    while (!fs.existsSync(pronto)) {
      assert.ok(
        Date.now() < fim && filho.exitCode === null,
        "entrada não chegou ao ponto anterior à trava",
      );
      await new Promise((r) => setTimeout(r, 20));
    }
    const novas = { ...seletores, AGENDA_HABILITADA: "true", AGENDA_PLANILHAS: "true" };
    f.ok(comando(f, [], { input: JSON.stringify({ seletores: novas, destino: f.destino }) }));
    fs.writeFileSync(`${f.raiz}/docker.log`, "");
    fs.writeFileSync(liberar, "liberado");
    const r = await termino;
    assert.equal(r.signal, null);
    assert.ok(Number.isInteger(r.status) && r.status !== 0, stderr);
    assert.match(stderr, /Geração obsoleta|não autorizou/);
    assert.doesNotMatch(fs.readFileSync(`${f.raiz}/docker.log`, "utf8"), /exec -T/);
    f.ok(f.executar(`${f.prefixo}/executar`, ["estado"]));
  } finally {
    if (filho && filho.exitCode === null) {
      filho.kill("SIGKILL");
      await termino;
    }
    f.limpar();
  }
});

test("retoma o temporário do cron após interrupção imediatamente antes do rename", () => {
  const f = fixture();
  try {
    const cron = `${f.destino}/cron.d/frequenciapp`;
    const r = f.executar(
      process.execPath,
      ["--import", interromper, f.cli, "reconfigurar-rotinas", f.perfil, "--confirmar"],
      {
        input: JSON.stringify({ seletores, destino: f.destino }),
        env: ambiente(f, { HOOK_ALVO: cron, HOOK_MOMENTO: "antes" }),
      },
    );
    assert.equal(r.error, undefined);
    assert.equal(r.signal, "SIGKILL");
    const temporarios = fs.readdirSync(`${f.destino}/cron.d`).filter((n) => n.endsWith(".tmp"));
    assert.equal(temporarios.length, 1);
    assert.equal(fs.statSync(`${f.destino}/cron.d/${temporarios[0]}`).mode & 0o777, 0o644);
    f.ok(comando(f));
    f.ok(f.executar(`${f.prefixo}/executar`, ["estado"]));
  } finally {
    f.limpar();
  }
});

function marcarFormatoGo(f) {
  const p = JSON.parse(fs.readFileSync(f.perfil));
  f.gravar(
    `${p.estado}/formato-backup.json`,
    JSON.stringify({ versao: 1, formato: "go", binario: `${f.bin}/docker` }) + "\n",
  );
}

test("plano não cria a trava física quando ela ainda não existe", () => {
  const f = fixture();
  try {
    const p = JSON.parse(fs.readFileSync(f.perfil, "utf8"));
    const lock = `${p.locks}/operacoes-${p.alvo}.lock`;
    fs.unlinkSync(lock);
    const plano = f.ok(
      f.executar(process.execPath, [f.cli, "reconfigurar-rotinas", f.perfil, "--plano"], {
        input: JSON.stringify({ seletores, destino: f.raiz }),
      }),
    );
    assert.equal(JSON.parse(plano.stdout).plano, true);
    assert.equal(fs.existsSync(lock), false);
  } finally {
    f.limpar();
  }
});

test("confirmação em formato Go sem cliente efetivo recusa antes de criar geração ou intenção", () => {
  const f = fixture();
  try {
    marcarFormatoGo(f);
    const antes = guardar(f);
    const geracoes = `${f.prefixo}/geracoes`;
    const geracoesAntes = fs.existsSync(geracoes) ? fs.readdirSync(geracoes) : [];
    const journalAntes = fs.readdirSync(`${f.prefixo}/dados/journal`);
    // O plano continua somente leitura: nenhuma sonda e nenhum arquivo novo.
    const plano = f.executar(
      process.execPath,
      [f.cli, "reconfigurar-rotinas", f.perfil, "--plano"],
      {
        input: JSON.stringify({ seletores, destino: f.destino }),
      },
    );
    f.ok(plano);
    assert.equal(JSON.parse(plano.stdout).plano, true);
    assert.deepEqual(guardar(f), antes);
    recusa(comando(f), /systemd efetivo não está acessível/);
    assert.deepEqual(guardar(f), antes);
    assert.deepEqual(fs.existsSync(geracoes) ? fs.readdirSync(geracoes) : [], geracoesAntes);
    assert.deepEqual(fs.readdirSync(`${f.prefixo}/dados/journal`), journalAntes);
  } finally {
    f.limpar();
  }
});

function interromperAntesDoCron(f) {
  const r = f.executar(
    process.execPath,
    ["--import", interromper, f.cli, "reconfigurar-rotinas", f.perfil, "--confirmar"],
    {
      input: JSON.stringify({ seletores, destino: f.destino }),
      env: ambiente(f, { HOOK_ALVO: `${f.prefixo}/executar`, HOOK_MOMENTO: "antes" }),
    },
  );
  assert.equal(r.signal, "SIGKILL", `${r.stdout}\n${r.stderr}`);
  const pasta = fs
    .readdirSync(`${f.prefixo}/dados/journal`)
    .map((n) => `${f.prefixo}/dados/journal/${n}`)
    .find((n) => !fs.existsSync(`${n}/concluida.json`));
  assert.ok(pasta, "intenção pendente não encontrada");
  return { cron: `${f.destino}/cron.d/frequenciapp`, intencao: `${pasta}/intencao.json` };
}

function congelarLinhaGo(f, { cron, intencao }) {
  const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const i = JSON.parse(fs.readFileSync(intencao, "utf8"));
  const registroCron = i.arquivos.find((a) => a.caminho === cron);
  const cronNovo =
    Buffer.from(registroCron.depois, "base64").toString("utf8") +
    "30 2 * * * root /usr/bin/systemctl start --wait frequenciapp-manutencao-backup-entrada.service\n";
  registroCron.depois = Buffer.from(cronNovo).toString("base64");
  registroCron.depoisSha256 = hash(cronNovo);
  const p = JSON.parse(fs.readFileSync(f.perfil));
  const registroRotinas = i.arquivos.find((a) => a.caminho === `${p.dados}/rotinas.json`);
  const rotinas = JSON.parse(Buffer.from(registroRotinas.depois, "base64").toString("utf8"));
  rotinas.cronSha256 = hash(cronNovo);
  const rotinasBytes = Buffer.from(JSON.stringify(rotinas) + "\n");
  registroRotinas.depois = rotinasBytes.toString("base64");
  registroRotinas.depoisSha256 = hash(rotinasBytes);
  f.gravar(intencao, JSON.stringify(i) + "\n");
}

function conferirRecusaDaRetomada(f, intencao, motivo) {
  const intencaoCongelada = fs.readFileSync(intencao);
  const antes = guardar(f);
  const journalAntes = fs.readdirSync(`${f.prefixo}/dados/journal`);
  const geracoesAntes = fs.readdirSync(`${f.prefixo}/geracoes`);
  recusa(comando(f), motivo);
  assert.deepEqual(fs.readFileSync(intencao), intencaoCongelada);
  assert.deepEqual(guardar(f), antes);
  assert.deepEqual(fs.readdirSync(`${f.prefixo}/dados/journal`), journalAntes);
  assert.deepEqual(fs.readdirSync(`${f.prefixo}/geracoes`), geracoesAntes);
  assert.equal(fs.existsSync(path.join(path.dirname(intencao), "concluida.json")), false);
}

test("retomada verifica o cron Go congelado mesmo com backup desabilitado no ambiente", () => {
  const f = fixture({ backupHabilitado: false });
  try {
    const pendente = interromperAntesDoCron(f);
    congelarLinhaGo(f, pendente);
    marcarFormatoGo(f);
    conferirRecusaDaRetomada(f, pendente.intencao, /systemd efetivo não está acessível/);
  } finally {
    f.limpar();
  }
});

test("retomada não publica cron Go congelado com marcador legado ou ausente", (t) => {
  const f = fixture({ backupHabilitado: false });
  t.after(f.limpar);
  const pendente = interromperAntesDoCron(f);
  congelarLinhaGo(f, pendente);
  conferirRecusaDaRetomada(f, pendente.intencao, /cron.*incompatível com o formato vigente/i);
  const { estado } = JSON.parse(fs.readFileSync(f.perfil));
  fs.unlinkSync(`${estado}/formato-backup.json`);
  conferirRecusaDaRetomada(f, pendente.intencao, /cron.*incompatível com o formato vigente/i);
});

test("retomada não publica cron legado congelado com marcador Go", (t) => {
  const f = fixture();
  t.after(f.limpar);
  const { intencao } = interromperAntesDoCron(f);
  marcarFormatoGo(f);
  conferirRecusaDaRetomada(f, intencao, /cron.*incompatível com o formato vigente/i);
});

test("retomada sem backup agendado conclui após mudança de formato sem sondar systemd", (t) => {
  const f = fixture({ backupHabilitado: false });
  t.after(f.limpar);
  const { cron, intencao } = interromperAntesDoCron(f);
  const i = JSON.parse(fs.readFileSync(intencao));
  const esperado = Buffer.from(i.arquivos.find((a) => a.caminho === cron).depois, "base64");
  assert.doesNotMatch(esperado.toString(), /backup-banco|frequenciapp-manutencao-backup-entrada/);
  marcarFormatoGo(f);
  assert.equal(JSON.parse(f.ok(comando(f)).stdout).reconfigurado, true);
  assert.deepEqual(fs.readFileSync(cron), esperado);
  assert.ok(fs.existsSync(path.join(path.dirname(intencao), "concluida.json")));
});

function assertEntradaPura(caminho) {
  const conteudo = fs.readFileSync(caminho, "utf8");
  assert.doesNotMatch(
    conteudo,
    /FA_TESTE_SYSTEMCTL_EFETIVO|SYSTEMCTL_EFETIVO|NOTIFICADOR_CAMINHO|\/tmp\/fake/,
  );
  const linhas = conteudo.split("\n");
  assert.equal(linhas.length, 4, conteudo);
  assert.equal(linhas[0], "#!/bin/sh");
  assert.equal(linhas[1], "# Entrada fixa: não carrega ambiente do chamador.");
  assert.match(
    linhas[2],
    /^exec \/usr\/bin\/env -i PATH=\S+ \S+ \S+\/scripts\/servidor\/controlador\/cli\.mjs executar \S+\/perfil\.json "\$@"$/,
  );
  assert.equal(linhas[3], "");
}

test("marcadores do chamador não entram na entrada gerada na instalação nem na reconfiguração", () => {
  const marcadores = {
    FA_TESTE_SYSTEMCTL_EFETIVO: "true",
    SYSTEMCTL_EFETIVO: "/tmp/fake-systemctl",
    NOTIFICADOR_CAMINHO: "/tmp/fake-notificador",
  };
  const f1 = fixture({ adotar: false });
  try {
    f1.ok(
      f1.executar(
        process.execPath,
        [
          f1.cli,
          "instalar",
          "--fonte",
          f1.app,
          "--app",
          f1.app,
          "--config",
          f1.config,
          "--prefixo",
          f1.prefixo,
          "--operador",
          "nobody",
          "--bin-dir",
          f1.bin,
          "--confirmar",
        ],
        { env: ambiente(f1, marcadores) },
      ),
    );
    assertEntradaPura(`${f1.prefixo}/executar`);
  } finally {
    f1.limpar();
  }
  const f2 = fixture();
  try {
    const novas = { ...seletores, AGENDA_HABILITADA: "true" };
    f2.ok(
      f2.executar(process.execPath, [f2.cli, "reconfigurar-rotinas", f2.perfil, "--confirmar"], {
        input: JSON.stringify({ seletores: novas, destino: f2.destino }),
        env: ambiente(f2, marcadores),
      }),
    );
    assertEntradaPura(`${f2.prefixo}/executar`);
  } finally {
    f2.limpar();
  }
});

test("plano e confirmação recusam geração anterior incompatível sem criar geração", () => {
  const f = fixture();
  try {
    const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
    const anterior = JSON.parse(fs.readFileSync(f.perfil));
    const manifesto = `${anterior.snapshot}/manifesto.json`;
    const membros = JSON.parse(fs.readFileSync(manifesto));
    // Predecessor real de 3ac7b001, conferido pelo manifesto de proveniência.
    const proveniencias = JSON.parse(
      fs.readFileSync(new URL("./fixtures/predecessores/manifesto.json", import.meta.url), "utf8"),
    );
    for (const nome of Object.keys(proveniencias["3ac7b001"])) {
      const bytes = fs.readFileSync(
        new URL(`./fixtures/predecessores/3ac7b001/${nome}`, import.meta.url),
      );
      assert.equal(hash(bytes), proveniencias["3ac7b001"][nome].sha256, nome);
      f.gravar(`${anterior.snapshot}/${nome}`, bytes);
      membros[nome] = hash(bytes);
    }
    const manifestoAnterior = JSON.stringify(membros) + "\n";
    f.gravar(manifesto, manifestoAnterior);
    anterior.manifestoSha256 = hash(manifestoAnterior);
    f.gravar(f.perfil, JSON.stringify(anterior));
    const perfilAntes = fs.readFileSync(f.perfil, "utf8");
    const geracoes = `${f.prefixo}/geracoes`;
    const geracoesAntes = fs.existsSync(geracoes) ? fs.readdirSync(geracoes) : [];
    const journalAntes = fs.readdirSync(`${f.prefixo}/dados/journal`);
    for (const fase of ["--plano", "--confirmar"]) {
      const r = f.executar(process.execPath, [f.cli, "reconfigurar-rotinas", f.perfil, fase], {
        input: JSON.stringify({ seletores, destino: f.destino }),
      });
      assert.notEqual(r.status, 0, r.stdout + r.stderr);
      assert.match(r.stderr, /Geração anterior incompatível/);
      assert.equal(fs.readFileSync(f.perfil, "utf8"), perfilAntes);
      assert.deepEqual(fs.existsSync(geracoes) ? fs.readdirSync(geracoes) : [], geracoesAntes);
      assert.deepEqual(fs.readdirSync(`${f.prefixo}/dados/journal`), journalAntes);
    }
  } finally {
    f.limpar();
  }
});
