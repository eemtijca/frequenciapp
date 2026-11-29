// Confere rede e geração a partir do Compose resolvido na entrada padrão.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

const nomeRede = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;
const nomeProjeto = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const idDocker = /^[a-f0-9]{64}$/;

function exigir(condicao, mensagem) {
  if (!condicao) throw new Error(mensagem);
}

function inspecionar(tipo, ref) {
  return JSON.parse(
    execFileSync("docker", [tipo, "inspect", "--format", "{{json .}}", ref], {
      encoding: "utf8",
      timeout: 8000,
      stdio: ["ignore", "pipe", "ignore"],
    }),
  );
}

function conferirRede(nome, projetoGeo, projetoApp) {
  const rede = inspecionar("network", nome);
  exigir(
    rede?.Name === nome &&
      idDocker.test(rede.Id) &&
      rede.Scope === "local" &&
      rede.Driver === "bridge" &&
      rede.Internal === true &&
      rede.EnableIPv6 === false &&
      rede.Options?.["com.docker.network.bridge.gateway_mode_ipv4"] === "isolated",
    "A rede geográfica precisa ser uma bridge interna isolada, sem IPv6.",
  );
  exigir(
    rede.Containers && typeof rede.Containers === "object" && !Array.isArray(rede.Containers),
    "Inventário de membros da rede indisponível.",
  );
  const permitidos = new Set([`${projetoGeo}/proxy`, `${projetoApp}/app`]);
  for (const [id, membro] of Object.entries(rede.Containers)) {
    exigir(idDocker.test(id), "Membro da rede com identidade inválida.");
    const cont = inspecionar("container", id);
    const etiquetas = cont?.Config?.Labels;
    const papel = `${etiquetas?.["com.docker.compose.project"]}/${etiquetas?.["com.docker.compose.service"]}`;
    const anexo = cont?.NetworkSettings?.Networks?.[nome];
    exigir(
      cont?.Id === id &&
        cont.Name === `/${membro?.Name}` &&
        anexo?.NetworkID === rede.Id &&
        etiquetas?.["com.docker.compose.oneoff"] === "False" &&
        permitidos.delete(papel),
      "A rede geográfica contém um membro fora dos dois serviços previstos.",
    );
  }
}

function origemMontada(servico, destino, somenteLeitura) {
  const mounts = servico?.volumes?.filter((v) => v.target === destino);
  const mount = mounts?.[0];
  exigir(
    mounts?.length === 1 &&
      mount.type === "bind" &&
      !!mount.read_only === somenteLeitura &&
      mount.bind?.create_host_path === false &&
      typeof mount.source === "string" &&
      isAbsolute(mount.source),
    "Montagem geográfica incompatível.",
  );
  return mount.source;
}

function conferirGeracao({ osrm, nominatim } = {}) {
  const manifesto = origemMontada(osrm, "/geracao/manifesto.txt", true);
  const caminho = dirname(manifesto);
  const grafo = origemMontada(osrm, "/dados", true);
  const indice = origemMontada(nominatim, "/var/lib/postgresql/16/main", false);
  exigir(
    manifesto === join(caminho, "manifesto.txt") &&
      manifesto === origemMontada(nominatim, "/geracao/manifesto.txt", true) &&
      grafo === join(caminho, "osrm") &&
      indice === join(caminho, "nominatim") &&
      caminho === realpathSync(caminho) &&
      grafo === realpathSync(grafo) &&
      indice === realpathSync(indice),
    "Caminho da geração inválido.",
  );
  for (const servico of [osrm, nominatim]) {
    exigir(
      servico.environment?.GEO_IMAGEM_OSRM === osrm.image &&
        servico.environment?.GEO_IMAGEM_NOMINATIM === nominatim.image,
      "Pins divergentes no Compose resolvido.",
    );
  }
  const conferir = fileURLToPath(
    new URL("../../../infra/servidor/geografia/conferir-manifesto.sh", import.meta.url),
  );
  const resultado = spawnSync(
    "sh",
    [conferir, manifesto, join(grafo, "geografia-geracao"), osrm.image, nominatim.image],
    {
      encoding: "utf8",
      timeout: 5000,
    },
  );
  const erros = {
    3: "Falta o manifesto da geração concluída.",
    4: "Manifesto de geração incompatível.",
    5: "Índice de outra geração ou sem marcador.",
  };
  exigir(
    resultado.status === 0,
    erros[resultado.status] ?? "Não foi possível conferir o manifesto.",
  );
}

try {
  const [app, ...extras] = process.argv.slice(2);
  const modelo = JSON.parse(readFileSync(0, "utf8"));
  const geo = modelo?.name;
  const rede = modelo?.networks?.geografia;
  exigir(
    rede?.external === true &&
      nomeRede.test(rede.name ?? "") &&
      nomeProjeto.test(geo ?? "") &&
      nomeProjeto.test(app ?? "") &&
      geo !== app &&
      !extras.length,
    "Forneça o Compose geográfico resolvido na entrada padrão e o projeto do app como argumento.",
  );
  conferirGeracao(modelo.services);
  conferirRede(rede.name, geo, app);
  process.stdout.write("Rede geográfica conferida.\n");
} catch (erro) {
  const mensagem =
    erro instanceof Error && erro.name === "Error" && !("code" in erro) && !("status" in erro)
      ? erro.message
      : "Não foi possível conferir a rede ou a geração geográfica.";
  process.stderr.write(`${mensagem}\n`);
  process.exitCode = 1;
}
