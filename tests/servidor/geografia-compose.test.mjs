// Verifica o Compose resolvido sem iniciar contêineres nem usar a configuração da máquina.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const raiz = fileURLToPath(new URL("../../", import.meta.url));
const geografia = "infra/servidor/geografia/";
const ambiente = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  GEO_REDE: "geografia-qa-dedicada",
  GEO_HOST: "geografia.qa.test",
  GEO_DADOS: "/exemplo/geografia/geracao-qa",
  GEO_CERTIFICADO: "/exemplo/tls/certificado.pem",
  GEO_CHAVE: "/exemplo/tls/chave.pem",
  GEO_CA: "/exemplo/tls/ca.pem",
  POSTGRES_PASSWORD: "sintetico",
  AUTH_SECRET: "apenas-um-segredo-sintetico-para-renderizar",
};

function compor(...arquivos) {
  return JSON.parse(
    execFileSync(
      "docker",
      [
        "compose",
        "--project-directory",
        raiz,
        "--env-file",
        "/dev/null",
        "-p",
        "geografia-modelo-qa",
        ...arquivos.flatMap((arquivo) => ["-f", arquivo]),
        "config",
        "--format",
        "json",
      ],
      { encoding: "utf8", cwd: raiz, env: ambiente },
    ),
  );
}

function conferirRedeExterna(rede) {
  assert.equal(rede.name, ambiente.GEO_REDE);
  assert.equal(rede.external, true);
  assert.deepEqual(rede.ipam ?? {}, {});
  assert.ok(Object.keys(rede).every((chave) => ["name", "external", "ipam"].includes(chave)));
}

test("o modo GitHub não permite um socket arbitrário mesmo com as variáveis do runner", async () => {
  const pasta = mkdtempSync(join(tmpdir(), "geo-"));
  const socket = join(pasta, "engine.sock");
  const marca = join(pasta, "docker-chamado");
  const servidor = createServer();
  try {
    await new Promise((ok, falhar) => servidor.once("error", falhar).listen(socket, ok));
    writeFileSync(join(pasta, "docker"), '#!/bin/sh\nprintf chamado > "$MARCADOR"\nexit 73\n', {
      mode: 0o700,
    });
    const resultado = spawnSync(
      "bash",
      ["tests/servidor/geografia-integracao.sh", "--github-hosted"],
      {
        cwd: raiz,
        env: {
          PATH: `${pasta}:/usr/bin:/bin`,
          MARCADOR: marca,
          GITHUB_ACTIONS: "true",
          RUNNER_ENVIRONMENT: "github-hosted",
          RUNNER_TEMP: pasta,
          GEO_QA_SOCKET: socket,
          GEO_QA_DADOS_DAEMON: "/var/lib/docker",
          GEO_QA_TRABALHO: pasta,
        },
      },
    );
    assert.equal(resultado.status, 1);
    assert.equal(existsSync(marca), false);
  } finally {
    if (servidor.listening) await new Promise((ok) => servidor.close(ok));
    rmSync(pasta, { recursive: true });
  }
});

test("só o app é conectado à rede geográfica e recebe URLs HTTPS quando solicitado", () => {
  const base = compor("compose.yml");
  const opt = compor("compose.yml", `${geografia}compose.app.yml`);
  assert.equal(base.services.app.environment.OSRM_URL, "");
  assert.equal(base.services.app.environment.NOMINATIM_URL, "");
  assert.equal(base.networks.geografia, undefined);
  assert.deepEqual(Object.keys(opt.services), Object.keys(base.services));
  assert.deepEqual(opt.services.db, base.services.db);
  assert.deepEqual(opt.volumes, base.volumes);
  assert.deepEqual(opt.services.app.networks, { ...base.services.app.networks, geografia: null });
  assert.equal(opt.services.app.environment.OSRM_URL, "https://geografia.qa.test:8443/osrm");
  assert.equal(
    opt.services.app.environment.NOMINATIM_URL,
    "https://geografia.qa.test:8443/nominatim",
  );
  assert.equal(opt.services.app.environment.NODE_EXTRA_CA_CERTS, "/run/geografia/ca.pem");
  assert.ok(opt.services.app.volumes.some((v) => v.source === ambiente.GEO_CA && v.read_only));
  conferirRedeExterna(opt.networks.geografia);
});

test("o perfil de QA não publica portas nem muda o banco quando recebe a rede geográfica", () => {
  const perfil = "tests/servidor/geografia/compose.qa.yml";
  const qa = compor("compose.yml", perfil);
  const ligado = compor("compose.yml", perfil, `${geografia}compose.app.yml`);
  assert.deepEqual(qa.services.db, ligado.services.db);
  assert.deepEqual(qa.volumes, ligado.volumes);
  for (const modelo of [qa, ligado]) {
    for (const servico of [modelo.services.app, modelo.services.db]) {
      assert.ok(!servico.network_mode && !servico.ports?.length);
    }
    assert.equal(modelo.networks.interna.internal, true);
    assert.equal(
      modelo.networks.interna.driver_opts["com.docker.network.bridge.gateway_mode_ipv4"],
      "isolated",
    );
  }
  assert.deepEqual(ligado.services.app.networks, { ...qa.services.app.networks, geografia: null });
});

test("a pilha dedicada não publica portas nem põe os motores na rede do consumidor", () => {
  const { networks, services } = compor(`${geografia}compose.yml`);
  assert.deepEqual(Object.keys(services).sort(), ["nominatim", "osrm", "proxy"]);
  assert.equal(networks.motores.internal, true);
  conferirRedeExterna(networks.geografia);
  for (const [nome, s] of Object.entries(services)) {
    assert.match(s.image, /:\S+@sha256:[a-f0-9]{64}$/);
    assert.ok(!s.ports && !s.privileged && !s.network_mode);
    assert.ok(!s.volumes.some((v) => v.source?.includes("docker.sock")));
    assert.deepEqual(
      Object.keys(s.networks).sort(),
      nome === "proxy" ? ["geografia", "motores"] : ["motores"],
    );
    assert.equal(s.logging.driver, "none");
  }
  assert.ok(
    services.osrm.volumes.some((v) => v.source === `${ambiente.GEO_DADOS}/osrm` && v.read_only),
  );
  assert.equal(services.nominatim.volumes[0].source, `${ambiente.GEO_DADOS}/nominatim`);
  for (const servico of [services.osrm, services.nominatim]) {
    const manifesto = servico.volumes.find((v) => v.target === "/geracao/manifesto.txt");
    assert.equal(manifesto?.source, `${ambiente.GEO_DADOS}/manifesto.txt`);
    assert.equal(manifesto?.read_only, true);
    assert.equal(manifesto?.bind.create_host_path, false);
    assert.equal(servico.environment?.GEO_IMAGEM_OSRM, services.osrm.image);
    assert.equal(servico.environment?.GEO_IMAGEM_NOMINATIM, services.nominatim.image);
  }
  assert.ok(services.proxy.networks.geografia.aliases.includes(ambiente.GEO_HOST));
});

test("recusa insumo adulterado e destino existente antes de chamar o Docker", () => {
  const pasta = mkdtempSync(join(tmpdir(), "geografia-contrato-"));
  try {
    const pbf = join(pasta, "fixture.osm.pbf");
    const marcador = join(pasta, "docker-chamado");
    const novo = join(pasta, "geracao-nova");
    const existente = join(pasta, "geracao-existente");
    writeFileSync(pbf, "fixture adulterada\n");
    mkdirSync(existente);
    writeFileSync(join(pasta, "docker"), '#!/bin/sh\nprintf chamado > "$MARCADOR"\nexit 73\n', {
      mode: 0o700,
    });
    writeFileSync(join(pasta, "df"), '#!/bin/sh\nprintf "Avail\\n4294967296\\n"\n', {
      mode: 0o700,
    });
    for (const [destino, mensagem] of [
      [existente, /a geração já existe/i],
      [novo, /sha-256 do pbf diverge/i],
    ]) {
      const resultado = spawnSync(
        "bash",
        [
          "scripts/servidor/geografia/preparar.sh",
          pbf,
          "0".repeat(64),
          "https://qa.test/recorte",
          "2026-01-01",
          destino,
          "2",
          "1",
        ],
        {
          cwd: raiz,
          encoding: "utf8",
          env: { PATH: `${pasta}:/usr/bin:/bin`, MARCADOR: marcador },
        },
      );
      assert.equal(resultado.status, 1);
      assert.match(resultado.stderr, mensagem);
    }
    assert.ok(!existsSync(marcador) && !existsSync(novo));
  } finally {
    rmSync(pasta, { recursive: true });
  }
});

test("exige bridge interna isolada e não aceita membro de outro projeto", () => {
  const pasta = mkdtempSync(join(tmpdir(), "geografia-rede-"));
  const id = "1".repeat(64);
  const membro = "2".repeat(64);
  const rede = {
    Name: ambiente.GEO_REDE,
    Id: id,
    Scope: "local",
    Driver: "bridge",
    Internal: true,
    EnableIPv6: false,
    Options: { "com.docker.network.bridge.gateway_mode_ipv4": "isolated" },
    Containers: { [membro]: { Name: "projeto-geo-proxy-1" } },
  };
  const cont = {
    Id: membro,
    Name: "/projeto-geo-proxy-1",
    Config: {
      Labels: {
        "com.docker.compose.project": "projeto-geo",
        "com.docker.compose.service": "proxy",
        "com.docker.compose.oneoff": "False",
      },
    },
    NetworkSettings: { Networks: { [ambiente.GEO_REDE]: { NetworkID: id } } },
  };
  const modelo = compor(`${geografia}compose.yml`);
  modelo.name = "projeto-geo";
  const { osrm, nominatim } = modelo.services;
  const manifesto = join(pasta, "manifesto.txt");
  for (const servico of [osrm, nominatim]) {
    servico.volumes.find((v) => v.target === "/geracao/manifesto.txt").source = manifesto;
  }
  osrm.volumes.find((v) => v.target === "/dados").source = join(pasta, "osrm");
  nominatim.volumes.find((v) => v.target === "/var/lib/postgresql/16/main").source = join(
    pasta,
    "nominatim",
  );
  try {
    writeFileSync(
      join(pasta, "docker"),
      '#!/bin/sh\ncase "$1" in\nnetwork) printf "%s\\n" "$REDE_TESTE";;\ncontainer) printf "%s\\n" "$CONT_TESTE";;\n*) exit 74;;\nesac\n',
      { mode: 0o700 },
    );
    const verificar = (r, c) =>
      spawnSync(process.execPath, ["scripts/servidor/geografia/verificar.mjs", "projeto-app"], {
        cwd: raiz,
        encoding: "utf8",
        input: JSON.stringify(modelo),
        env: {
          PATH: `${pasta}:/usr/bin:/bin`,
          REDE_TESTE: JSON.stringify(r),
          CONT_TESTE: JSON.stringify(c),
        },
      });
    mkdirSync(join(pasta, "osrm"));
    mkdirSync(join(pasta, "nominatim"));
    const incompleta = verificar(rede, cont);
    assert.equal(incompleta.status, 1);
    assert.match(incompleta.stderr, /Falta o manifesto/);
    const geracao = "11111111-2222-3333-4444-555555555555";
    const descricao = `formato=2\ngeracao=${geracao}\ndata=2026-01-01\norigem=https://qa.test/recorte\nsha256=${"0".repeat(64)}\nperfil=osrm-car-mld\n`;
    const preparar = (imagem, marcador) => {
      writeFileSync(manifesto, `${descricao}osrm=${imagem}\nnominatim=${nominatim.image}\n`);
      writeFileSync(join(pasta, "osrm", "geografia-geracao"), `${marcador}\n`);
    };
    preparar(osrm.image, geracao);
    const valida = verificar(rede, cont);
    assert.equal(valida.status, 0, valida.stderr);
    preparar(osrm.image.replace(/[a-f0-9]{64}$/, "0".repeat(64)), geracao);
    const pinIncompativel = verificar(rede, cont);
    assert.equal(pinIncompativel.status, 1);
    assert.match(pinIncompativel.stderr, /Manifesto de geração incompatível/);
    preparar(osrm.image, "22222222-2222-3333-4444-555555555555");
    const dadosMisturados = verificar(rede, cont);
    assert.equal(dadosMisturados.status, 1);
    assert.match(dadosMisturados.stderr, /Índice de outra geração/);
    preparar(osrm.image, geracao);
    for (const variante of [
      { ...rede, Internal: false },
      { ...rede, Options: {} },
      { ...rede, EnableIPv6: true },
    ]) {
      const resultado = verificar(variante, cont);
      assert.equal(resultado.status, 1);
      assert.match(resultado.stderr, /bridge interna isolada/);
    }
    const intruso = verificar(rede, { ...cont, Config: { Labels: {} } });
    assert.equal(intruso.status, 1);
    assert.match(intruso.stderr, /fora dos dois serviços/);
  } finally {
    rmSync(pasta, { recursive: true });
  }
});
