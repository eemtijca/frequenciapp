// Resolve o modo de proxy e sua camada Compose sem consultar ou alterar o host.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const CAMADA_PROXY_HOST = "compose.servidor-proxy-host.yml";
const CAMADA_SERVIDOR = "compose.servidor.yml";
const PONTES_LOOPBACK = Object.freeze({
  "prometheus-ui": 9090,
  "grafana-ui": 3000,
});

export function portaProxyValida(valor) {
  const texto = String(valor ?? "");
  return /^[1-9][0-9]{0,4}$/.test(texto) && Number(texto) <= 65535;
}

export function resolverProxyCompose({
  proxy,
  proxyModo,
  proxyHostPorta,
  portaHttp,
  portaHttps,
} = {}) {
  const tipo = proxy || "caddy";
  const modo = proxyModo || "container";
  if (!["caddy", "nginx"].includes(tipo)) {
    const rotulo = /^[a-z-]{1,24}$/.test(tipo) ? `: ${tipo}` : "";
    throw new Error(`PROXY_TIPO inválido${rotulo}. Use caddy ou nginx.`);
  }
  if (!["container", "sistema"].includes(modo)) {
    throw new Error("PROXY_MODO inválido. Use container ou sistema.");
  }
  if (modo === "sistema" && !portaProxyValida(proxyHostPorta)) {
    throw new Error("PROXY_HOST_PORTA exige uma porta decimal de 1 a 65535 no modo sistema.");
  }
  if (
    modo === "sistema" &&
    [Number(portaHttp || 80), Number(portaHttps || 443)].includes(Number(proxyHostPorta))
  ) {
    throw new Error("PROXY_HOST_PORTA não pode coincidir com uma porta pública do proxy.");
  }
  if (modo === "container" && proxyHostPorta != null && proxyHostPorta !== "") {
    throw new Error("PROXY_HOST_PORTA só pode ser definida no modo sistema.");
  }
  const camada = modo === "sistema" ? CAMADA_PROXY_HOST : `compose.servidor-${tipo}.yml`;
  return {
    tipo,
    modo,
    porta: modo === "sistema" ? Number(proxyHostPorta) : null,
    arquivosCompose: ["compose.yml", CAMADA_SERVIDOR, camada],
  };
}

export function resolverProxyDoAmbiente(env) {
  // Uma lista legada explícita não deriva sobreposição de PROXY_TIPO.
  const explicitoLegado =
    env.COMPOSE_ARQUIVOS && (!env.PROXY_MODO || env.PROXY_MODO === "container");
  return resolverProxyCompose({
    proxy:
      explicitoLegado && !["caddy", "nginx"].includes(env.PROXY_TIPO) ? undefined : env.PROXY_TIPO,
    proxyModo: env.PROXY_MODO,
    proxyHostPorta: env.PROXY_HOST_PORTA,
    portaHttp: env.PROXY_HTTP_PORTA,
    portaHttps: env.PROXY_HTTPS_PORTA,
  });
}

export const AMBIENTE_DOCKER_PROXY = Object.freeze({
  DOCKER_HOST: "unix:///var/run/docker.sock",
  DOCKER_CONTEXT: "default",
});

export function validarSelecaoDockerProxy(ambiente) {
  if (
    Object.entries(AMBIENTE_DOCKER_PROXY).some(
      ([chave, esperado]) => Object.hasOwn(ambiente, chave) && ambiente[chave] !== esperado,
    ) ||
    ambiente.DOCKER_CONFIG
  ) {
    throw new Error("Esta operação exige o daemon local, sem outro host ou contexto Docker.");
  }
}

export function lerVersaoServidorDocker(valor) {
  const texto = String(valor ?? "").trim();
  return /^\d{1,4}\.\d+\.\d+(?:[+~-][a-zA-Z0-9.+~:-]+)?$/.test(texto) ? texto : "";
}

export function validarVersaoEngineProxy(valor) {
  const versao = lerVersaoServidorDocker(valor);
  if (!versao || /[-~](?:alpha|beta|rc|dev)(?:\b|\d)/i.test(versao)) {
    throw new Error("Não foi possível confirmar a versão do Docker Engine local.");
  }
  if (Number.parseInt(versao, 10) < 28) {
    throw new Error(`Docker Engine ${versao} está abaixo da versão mínima 28 no modo sistema.`);
  }
}

export function validarArquivosProxy(proxy, lista, raiz) {
  const nomes = lista.map((arquivo) => path.basename(arquivo));
  if (proxy.modo !== "sistema") {
    if (nomes.includes(CAMADA_PROXY_HOST)) {
      throw new Error(`${CAMADA_PROXY_HOST} exige PROXY_MODO=sistema.`);
    }
    return;
  }
  if (nomes.some((nome) => /^compose\.servidor-(caddy|nginx)\.yml$/.test(nome))) {
    throw new Error("O modo sistema não admite a camada do Caddy ou Nginx em contêiner.");
  }
  const arquivos = lista.map((arquivo) => path.resolve(raiz, arquivo));
  const indices = proxy.arquivosCompose.map((nome) => nomes.indexOf(nome));
  if (
    indices.some(
      (i, posicao) =>
        i < 0 || i !== nomes.lastIndexOf(nomes[i]) || (posicao > 0 && i <= indices[posicao - 1]),
    ) ||
    new Set(indices.map((i) => path.dirname(arquivos[i]))).size !== 1
  ) {
    throw new Error(`O modo sistema exige esta ordem: ${proxy.arquivosCompose.join(", ")}.`);
  }
}

function bindLoopback(portas, destino, publicada) {
  if (!Array.isArray(portas) || portas.length !== 1) return false;
  const [bind] = portas;
  return (
    bind?.host_ip === "127.0.0.1" &&
    bind.target === destino &&
    bind.protocol === "tcp" &&
    portaProxyValida(bind.published) &&
    (publicada === undefined || Number(bind.published) === publicada)
  );
}

export function validarModeloProxy(modelo, proxy, { app = "app", db = "db" } = {}) {
  if (proxy.modo !== "sistema") return;
  const servicos = modelo?.services;
  if (!servicos?.[app] || !servicos?.[db]) {
    throw new Error("O Compose do servidor precisa conter os serviços do aplicativo e do banco.");
  }
  if (["caddy", "nginx", "certbot"].some((nome) => Object.hasOwn(servicos, nome))) {
    throw new Error("O modo sistema não admite serviços de proxy ou Certbot em contêiner.");
  }
  if (servicos[app].network_mode || !bindLoopback(servicos[app].ports, 3000, proxy.porta)) {
    throw new Error(`O aplicativo deve publicar apenas 127.0.0.1:${proxy.porta} para 3000/TCP.`);
  }
  if (servicos[db].ports?.length || servicos[db].network_mode) {
    throw new Error("O banco não pode publicar portas nem usar rede do host.");
  }
  for (const [nome, servico] of Object.entries(servicos)) {
    if (nome === app || nome === db) continue;
    if (servico.network_mode === "host") {
      throw new Error("Nenhum serviço do Compose pode usar a rede do host no modo sistema.");
    }
    const destino = Object.hasOwn(PONTES_LOOPBACK, nome) ? PONTES_LOOPBACK[nome] : null;
    if (
      servico.ports?.length &&
      (destino === null ||
        !bindLoopback(servico.ports, destino) ||
        Number(servico.ports[0].published) === proxy.porta)
    ) {
      throw new Error(
        "Apenas os painéis do Prometheus e do Grafana podem ter outra publicação no loopback.",
      );
    }
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [comando, primeiro, ...restantes] = process.argv.slice(2);
  try {
    const proxy = resolverProxyDoAmbiente(process.env);
    if (comando === "camadas") {
      process.stdout.write(`${proxy.arquivosCompose.join("\n")}\n`);
    } else if (comando === "conferir-lista") {
      validarArquivosProxy(proxy, restantes, primeiro);
    } else if (comando === "conferir-selecao-docker") {
      validarSelecaoDockerProxy(process.env);
    } else if (comando === "conferir-versao-engine") {
      validarVersaoEngineProxy(primeiro);
    } else if (comando === "conferir-modelo") {
      let modelo;
      try {
        modelo = JSON.parse(fs.readFileSync(0, "utf8"));
      } catch {
        throw new Error("Não foi possível ler o modelo Compose renderizado.");
      }
      validarModeloProxy(modelo, proxy, { app: primeiro, db: restantes[0] });
    } else {
      throw new Error("Operação de proxy Compose desconhecida.");
    }
  } catch (erro) {
    console.error(erro.message);
    process.exitCode = 1;
  }
}
