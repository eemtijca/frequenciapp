// Confere a leitura dos arquivos de observabilidade montados em contêineres sem privilégio.
import fs from "node:fs";
import path from "node:path";

const ARQUIVOS_VERSIONADOS = [
  ["infra/observabilidade/prometheus/regras.yml", "As regras do Prometheus"],
  ["infra/observabilidade/prometheus/entrypoint.sh", "O entrypoint do Prometheus"],
  ["infra/observabilidade/blackbox/entrypoint.sh", "O entrypoint do blackbox"],
];

const ARQUIVOS_ALERTMANAGER = [
  ["infra/observabilidade/alertmanager/alertmanager.yml", "A configuração do Alertmanager"],
  ["infra/observabilidade/alertmanager/entrypoint.sh", "O entrypoint do Alertmanager"],
];

function valor(ambiente, chave, padrao) {
  const bruto = ambiente instanceof Map ? ambiente.get(chave) : ambiente?.[chave];
  return typeof bruto === "string" && bruto !== "" ? bruto : padrao;
}

function caminhoRelativo(appDir, entrada) {
  return path.isAbsolute(entrada) ? entrada : path.resolve(appDir, entrada);
}

function modoOctal(info) {
  return (info.mode & 0o777).toString(8).padStart(3, "0");
}

function conferirArquivo(caminho, rotulo, problemas) {
  let info;
  try {
    info = fs.lstatSync(caminho);
  } catch {
    problemas.push(`${rotulo} não foi encontrado em ${caminho}`);
    return;
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    problemas.push(`${rotulo} precisa ser um arquivo regular em ${caminho}`);
    return;
  }
  if ((info.mode & 0o004) === 0) {
    problemas.push(
      `${rotulo} em ${caminho} tem modo ${modoOctal(info)} sem leitura para outros; use por exemplo 0644`,
    );
  }
}

function conferirDiretorio(caminho, rotulo, problemas) {
  let info;
  try {
    info = fs.lstatSync(caminho);
  } catch {
    problemas.push(`${rotulo} não foi encontrado em ${caminho}`);
    return;
  }
  if (info.isSymbolicLink() || !info.isDirectory()) {
    problemas.push(`${rotulo} precisa ser um diretório regular em ${caminho}`);
    return;
  }
  if ((info.mode & 0o005) !== 0o005) {
    problemas.push(
      `${rotulo} em ${caminho} tem modo ${modoOctal(info)} sem leitura e travessia para outros; use por exemplo 0755`,
    );
  }
  let entradas;
  try {
    entradas = fs.readdirSync(caminho, { withFileTypes: true });
  } catch {
    problemas.push(`${rotulo} em ${caminho} não pôde ser lido`);
    return;
  }
  for (const entrada of entradas) {
    const filho = path.join(caminho, entrada.name);
    let infoFilho;
    try {
      infoFilho = fs.lstatSync(filho);
    } catch {
      problemas.push(`${rotulo} contém um caminho ilegível em ${filho}`);
      continue;
    }
    if (infoFilho.isSymbolicLink()) {
      problemas.push(`${rotulo} contém um link simbólico em ${filho}`);
    } else if (infoFilho.isDirectory()) {
      conferirDiretorio(filho, rotulo, problemas);
    } else if (infoFilho.isFile()) {
      if ((infoFilho.mode & 0o004) === 0) {
        problemas.push(
          `${rotulo} contém ${filho} com modo ${modoOctal(infoFilho)} sem leitura para outros; use por exemplo 0644`,
        );
      }
    } else {
      problemas.push(`${rotulo} contém um arquivo não regular em ${filho}`);
    }
  }
}

function perfisAtivos(ambiente) {
  let definido = false;
  let bruto = "";
  if (ambiente instanceof Map) {
    definido = ambiente.has("COMPOSE_PROFILES");
    if (definido) bruto = String(ambiente.get("COMPOSE_PROFILES") ?? "");
  } else if (ambiente && typeof ambiente === "object") {
    definido = Object.hasOwn(ambiente, "COMPOSE_PROFILES");
    if (definido) bruto = String(ambiente.COMPOSE_PROFILES ?? "");
  }
  if (!definido) bruto = process.env.COMPOSE_PROFILES ?? "";
  return new Set(
    String(bruto)
      .split(",")
      .map((perfil) => perfil.trim())
      .filter(Boolean),
  );
}

export function conferirLeituraObservabilidade({ appDir, ambiente }) {
  if (valor(ambiente, "OBSERVABILIDADE_HABILITADA", "false").trim() !== "true") {
    return [];
  }
  const problemas = [];
  const prometheusConfig = valor(
    ambiente,
    "PROMETHEUS_CONFIG",
    "./infra/observabilidade/prometheus/prometheus.yml",
  );
  conferirArquivo(
    caminhoRelativo(appDir, prometheusConfig),
    "A configuração do Prometheus",
    problemas,
  );
  const blackboxDir = valor(ambiente, "BLACKBOX_CONFIG_DIR", "./infra/observabilidade/blackbox");
  conferirDiretorio(
    caminhoRelativo(appDir, blackboxDir),
    "O diretório de configuração do blackbox",
    problemas,
  );
  for (const [relativo, rotulo] of ARQUIVOS_VERSIONADOS) {
    conferirArquivo(path.join(appDir, relativo), rotulo, problemas);
  }
  const perfis = perfisAtivos(ambiente);
  if (perfis.has("alertas") || perfis.has("*")) {
    for (const [relativo, rotulo] of ARQUIVOS_ALERTMANAGER) {
      conferirArquivo(path.join(appDir, relativo), rotulo, problemas);
    }
  }
  return problemas;
}
