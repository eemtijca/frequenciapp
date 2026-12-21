// Etapa de preflight: revalida o plano, o estado e os pré-requisitos antes de mutar o host.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validarConteudoAmbiente } from "../../servidor/ambiente-seguro.mjs";
import { resolverProxyDoAmbiente } from "../../servidor/proxy-compose.mjs";
import { erroUso, erroValidacao } from "../json.mjs";
import { acao, avisoEtapa, executarEtapa, falha, lerEnv, sobRaiz } from "./contexto.mjs";
import { validarConfiguracaoEstatica } from "../validacao.mjs";
import { resolverProxy } from "../configuracao-proxy.mjs";
import {
  estagioCronDeclarado,
  resolverRetomadaCron,
  validarCompatibilidadeEtapas,
  validarPreflightAgendador,
  verificarPrecondicoesDaTroca,
  verificarRuntimeCron,
} from "./agendador.mjs";
import { iniciadorCron, observarCron, servicosCron } from "./cron-host.mjs";
import { validarTravaDasRotinas } from "./diretorios.mjs";
import { lerTextoRotinas, validarModoProxyPersistido } from "./ambiente.mjs";
import {
  AMBIENTE_DOCKER_PROXY,
  conferirSelecaoDockerProxy,
  executarDockerProxy,
  exigirVersaoEngineProxy,
  observarVersaoEngineProxy,
  usaDockerLocal,
  verificarDockerDaRetomada,
} from "./docker.mjs";

export const id = "preflight";
export const titulo = "Confere distro, arquitetura, dependências, estado e portas";
export const limiteSegundos = 300;

function estadoDivergente(estado, configuracao) {
  if (!estado) return null;
  const campos = ["perfil", "canal", "tag", "commit", "imagem", "digest"];
  for (const campo of campos) {
    const desejado = String(configuracao[campo] ?? "");
    const atual = String(estado[campo] ?? "");
    if (desejado && atual && desejado !== atual) {
      return `O estado registra ${campo}=${atual}, diferente do plano ${desejado}.`;
    }
  }
  const origemAtual = estado.origem?.diretorioFonte;
  const origemDesejada = configuracao.diretorioFonte;
  if (origemAtual && origemDesejada && origemAtual !== origemDesejada) {
    return "O diretório de origem diverge do estado da instalação.";
  }
  return null;
}

function pacotesVaiRodar(ctx) {
  const ordem = ctx.ordemEtapas ?? [];
  const indicePacotes = ordem.indexOf("pacotes");
  if (indicePacotes < 0) return false;
  if (ctx.desdeEtapa) return ordem.indexOf(ctx.desdeEtapa) <= indicePacotes;
  if (ctx.retomar) {
    const etapa = ctx.estadoResultado?.estado?.etapas?.find((item) => item.id === "pacotes");
    return !(etapa && ["concluida", "pulada"].includes(etapa.estado));
  }
  return true;
}

function erroDaemonCron(mensagem, dica) {
  return falha("E_VALIDACAO", mensagem, {
    dica,
    documentacao: "docs/instalador.md#agendador",
  });
}

function verificarDaemonCron(ctx) {
  if (typeof ctx.comandoExiste !== "function" || typeof ctx.executar !== "function") return null;
  const iniciador = iniciadorCron(ctx);
  if (!ctx.comandoExiste("crontab") || !servicosCron(ctx).length) {
    if (pacotesVaiRodar(ctx) && iniciador) return iniciador;
    throw erroDaemonCron(
      "O daemon de cron não está instalado e a retomada não passa pela etapa de pacotes.",
      "Rode o aplicar completo para instalar o pacote de cron ou instale-o manualmente antes de retomar.",
    );
  }
  const observacao = observarCron(ctx, iniciador);
  if (observacao.estado === "ativo") return iniciador;
  if (observacao.motivo === "executavel") {
    throw erroDaemonCron(
      "O executável do daemon de cron ativo não pôde ser identificado.",
      "Confira o executável em uso pelo processo principal da unidade de cron.",
    );
  }
  if (observacao.estado !== "inativo") {
    throw erroDaemonCron(
      observacao.estado === "ambiguo"
        ? "Há mais de uma instância de cron ativa."
        : "O estado do daemon de cron é inconclusivo.",
      "Confira o serviço de cron no iniciador efetivo antes de repetir.",
    );
  }
  if (iniciador === "systemd") {
    throw erroDaemonCron(
      "O daemon de cron está instalado, mas nenhum serviço correspondente está ativo.",
      "Ative o serviço de cron do host (cron, crond ou cronie) antes de repetir o comando.",
    );
  }
  if (iniciador === "openrc") {
    throw erroDaemonCron(
      "O daemon de cron está instalado, mas nenhum serviço correspondente está iniciado no OpenRC.",
      "Inicie o serviço com rc-service <serviço> start antes de repetir o comando.",
    );
  }
  throw erroDaemonCron(
    "Não foi possível comprovar que o daemon de cron está ativo pelo iniciador do host.",
    "Use um host com systemd ativo ou OpenRC com rc-service, ou ative o daemon antes de repetir.",
  );
}

const DOC_PROXY = "docs/auto-hospedagem.md#proxy-do-host";
const RAIZ_MODELOS = fileURLToPath(new URL("../../..", import.meta.url));

function erroLista(mensagem) {
  return falha("E_VALIDACAO", mensagem, {
    dica: "Confira os arquivos de ambiente e a lista COMPOSE_ARQUIVOS.",
    documentacao: DOC_PROXY,
  });
}

function lerAmbienteCompose({ caminhos }, prepararAmbiente) {
  const textoApp = lerTextoRotinas(caminhos.appEnv, "app.env");
  const textoOps = lerTextoRotinas(caminhos.opsEnv, "ops.env");
  try {
    validarConteudoAmbiente(textoApp, "app.env");
    validarConteudoAmbiente(textoOps, "ops.env");
  } catch (erro) {
    throw erroLista(erro.message);
  }
  const { mapa: app } = lerEnv(textoApp);
  const { mapa: ops } = lerEnv(textoOps);
  const ambiente = Object.fromEntries([...app, ...ops]);
  // O app.env é carregado primeiro e pode redirecionar a leitura do ops.env.
  if (
    (app.has("OPS_ENV_FILE") && app.get("OPS_ENV_FILE") !== caminhos.opsEnv) ||
    (!prepararAmbiente &&
      ((ambiente.APP_ENV_FILE ?? caminhos.appEnv) !== caminhos.appEnv ||
        (ambiente.OPS_ENV_FILE ?? caminhos.opsEnv) !== caminhos.opsEnv))
  ) {
    throw erroLista("Os arquivos de ambiente não podem redirecionar APP_ENV_FILE ou OPS_ENV_FILE.");
  }
  if (prepararAmbiente) {
    ambiente.APP_DIR = caminhos.appDir;
    const atual = ops.get("OBSERVABILIDADE_HABILITADA");
    // A etapa ambiente escreve a flag mesmo quando ela ainda não existe no ops.env.
    ambiente.OBSERVABILIDADE_HABILITADA = atual?.trim() ? atual : String(!textoApp && !textoOps);
  }
  return ambiente;
}

export function resolverListaProxy(ctx, proxy, { prepararAmbiente = true } = {}) {
  const { caminhos, configuracao } = ctx;
  if (!caminhos?.appEnv || !caminhos.opsEnv) return proxy;
  validarModoProxyPersistido(ctx);
  const ambiente = lerAmbienteCompose(ctx, prepararAmbiente);
  if (!prepararAmbiente) {
    let efetivo;
    try {
      efetivo = resolverProxyDoAmbiente(ambiente);
    } catch (erro) {
      throw erroLista(erro.message);
    }
    if (
      efetivo.modo !== proxy.modo ||
      efetivo.porta !== proxy.porta ||
      efetivo.tipo !== proxy.tipo
    ) {
      throw erroLista("A configuração do proxy diverge dos arquivos de ambiente efetivos.");
    }
  }
  if (usaDockerLocal(ctx)) {
    conferirSelecaoDockerProxy(process.env);
    conferirSelecaoDockerProxy(ambiente);
    if (Object.hasOwn(ambiente, "PATH") || Object.hasOwn(ambiente, "HOME")) {
      throw erroLista(
        "PATH e HOME não podem mudar o cliente Docker quando o daemon local é exigido.",
      );
    }
  }
  const checkout = path.resolve(caminhos.appDir);
  const diretorioLiteral = ambiente.COMPOSE_DIR || (ambiente.APP_DIR ?? checkout);
  if (!diretorioLiteral) throw erroLista("O diretório efetivo do Compose está vazio.");
  const diretorio = path.resolve(diretorioLiteral);
  const exigeCheckout =
    ["controlador", "completo"].includes(configuracao.perfil) ||
    configuracao.estagioCron === "final";
  if (exigeCheckout && diretorio !== checkout) {
    throw erroLista("O diretório do Compose precisa ficar no checkout da instalação.");
  }
  const explicita = Boolean(ambiente.COMPOSE_ARQUIVOS);
  let raiz;
  try {
    raiz = fs.realpathSync.native(diretorio);
  } catch (erro) {
    // A seleção padrão pode ser prevista antes de a etapa fonte criar o checkout.
    if (erro.code !== "ENOENT" || explicita || !prepararAmbiente || diretorio !== checkout) {
      throw erroLista("Não foi possível confirmar o diretório efetivo do Compose.");
    }
  }
  if (raiz && exigeCheckout && raiz !== checkout)
    throw erroLista("O checkout precisa ser canônico.");
  raiz ??= RAIZ_MODELOS;
  const resultado = spawnSync(
    "/bin/bash",
    [
      "-c",
      '. "$1"; log() { printf "%s\\n" "$*"; }; listar_compose_em "$2"',
      "compose",
      path.join(RAIZ_MODELOS, "scripts/servidor/comum.sh"),
      raiz,
    ],
    {
      env: {
        PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ""}`,
        PROXY_TIPO: proxy.tipo,
        PROXY_MODO: proxy.modo,
        PROXY_HOST_PORTA: proxy.ambiente.PROXY_HOST_PORTA,
        PROXY_HTTP_PORTA: String(configuracao.portaHttp ?? 80),
        PROXY_HTTPS_PORTA: String(configuracao.portaHttps ?? 443),
        COMPOSE_ARQUIVOS: ambiente.COMPOSE_ARQUIVOS ?? "",
        OBSERVABILIDADE_HABILITADA: ambiente.OBSERVABILIDADE_HABILITADA ?? "",
        FILA_HABILITADA: ambiente.FILA_HABILITADA ?? "",
      },
      encoding: "utf8",
      timeout: 10000,
    },
  );
  if (resultado.status !== 0) {
    throw erroLista(
      resultado.stderr?.trim() || "Não foi possível conferir a lista efetiva do Compose.",
    );
  }
  const lista = resultado.stdout.replace(/\n$/, "").split("\n");
  const arquivosCompose = lista.map((arquivo) => {
    if (!path.isAbsolute(arquivo)) throw erroLista("Lista efetiva de arquivos Compose inválida.");
    const relativo = path.relative(raiz, arquivo);
    const externo = relativo === ".." || relativo.startsWith(`..${path.sep}`);
    if (externo && exigeCheckout) {
      throw erroLista("Os arquivos Compose precisam ficar dentro do checkout.");
    }
    if (explicita && !fs.statSync(arquivo, { throwIfNoEntry: false })?.isFile()) {
      throw erroLista("Um arquivo da lista COMPOSE_ARQUIVOS não é um arquivo regular existente.");
    }
    return externo ? arquivo : relativo;
  });
  return { ...proxy, arquivosCompose };
}

function conflitoProxy(mensagem, dica) {
  return falha("E_REDE", mensagem, { dica, documentacao: DOC_PROXY });
}

function escutas(resultado, protocolo) {
  return String(resultado.stdout ?? "")
    .split("\n")
    .flatMap((linha) => {
      const local = linha.trim().split(/\s+/)[3];
      const bind = /^(.*):(\d+)$/.exec(local ?? "");
      if (!bind) return [];
      const processos = [...linha.matchAll(/\("([^"]+)",pid=(\d+)/g)].map(([, nome, pid]) => ({
        nome,
        pid,
      }));
      return [
        { ip: bind[1].replace(/^\[|\]$/g, ""), porta: Number(bind[2]), protocolo, processos },
      ];
    });
}

function dockerPorProvisionar(ctx) {
  const docker = ctx.deteccao?.docker;
  if (
    docker?.presente ||
    (docker?.daemon && docker.daemon !== "ausente") ||
    ctx.comandoExiste?.("docker") !== false
  )
    return false;
  const raiz = ctx.raiz ?? ctx.caminhos?.raiz ?? "/";
  try {
    const caminhos = ["/run/docker.sock", "/var/run/docker.sock"].map((p) => sobRaiz(raiz, p));
    if (ctx.caminhos?.identidade) caminhos.push(ctx.caminhos.identidade);
    return !caminhos.some((p) => fs.lstatSync(p, { throwIfNoEntry: false }));
  } catch {
    return false;
  }
}

// O Docker pode reservar portas sem docker-proxy nem uma escuta visível no ss.
function portasPublicadas(executar) {
  const ids = executar(["ps", "--no-trunc", "--quiet"]);
  if (ids.status !== 0 || ids.erro || ids.error || typeof ids.stdout !== "string") return null;
  const ativos = ids.stdout.trim().split(/\s+/).filter(Boolean);
  if (!ativos.length) return [];
  if (!ativos.every((id) => /^[0-9a-f]{64}$/.test(id))) return null;
  const formato =
    '[{{json .State.Running}},{{json (index .Config.Labels "com.docker.compose.project")}},' +
    '{{json (index .Config.Labels "com.docker.compose.project.working_dir")}},' +
    '{{json (index .Config.Labels "com.docker.compose.service")}},{{json .NetworkSettings.Ports}}]';
  const inspecao = executar(["inspect", "--format", formato, ...ativos]);
  if (inspecao.status !== 0 || inspecao.erro || inspecao.error) return null;
  try {
    const linhas = inspecao.stdout.trim().split("\n");
    if (linhas.length !== ativos.length) return null;
    return linhas.flatMap((linha) => {
      const dados = JSON.parse(linha);
      if (
        !Array.isArray(dados) ||
        dados.length !== 5 ||
        typeof dados[0] !== "boolean" ||
        (dados[4] !== null && (typeof dados[4] !== "object" || Array.isArray(dados[4])))
      ) {
        throw new Error("Inventário de portas inválido.");
      }
      const [rodando, projeto, diretorio, servico, portas] = dados;
      if (rodando !== true) return [];
      return Object.entries(portas ?? {}).flatMap(([destino, publicacoes]) => {
        const [alvo, protocolo] = destino.split("/");
        return (publicacoes ?? []).map(({ HostIp: ip, HostPort: porta }) => {
          if (typeof ip !== "string" || !/^[1-9]\d{0,4}$/.test(porta) || Number(porta) > 65535) {
            throw new Error("Publicação de porta inválida.");
          }
          return {
            projeto,
            diretorio,
            servico,
            ip,
            porta: Number(porta),
            alvo: Number(alvo),
            protocolo,
          };
        });
      });
    });
  } catch {
    return null;
  }
}

function pidProxyOpenrc(ctx, tipo) {
  const raiz = ctx.raiz ?? ctx.caminhos?.raiz ?? "/";
  const pids = new Set();
  for (const caminho of [
    `/run/openrc/options/${tipo}/child_pid`,
    `/run/${tipo}/${tipo}.pid`,
    `/run/${tipo}.pid`,
  ]) {
    try {
      const arquivo = sobRaiz(raiz, caminho);
      const info = fs.lstatSync(arquivo, { throwIfNoEntry: false });
      if (!info) continue;
      if (!info.isFile() || (info.mode & 0o022) !== 0 || info.size > 32) return null;
      const pid = fs.readFileSync(arquivo, "utf8").trim();
      if (!/^[1-9]\d*$/.test(pid)) return null;
      pids.add(pid);
    } catch {
      return null;
    }
  }
  return pids.size === 1 ? [...pids][0] : null;
}

function observarProxyNativo(ctx, publicas) {
  const tipo = publicas[0]?.processos[0]?.nome;
  if (!["caddy", "nginx"].includes(tipo)) return null;
  if (
    !publicas.every(
      ({ processos }) => processos.length && processos.every(({ nome }) => nome === tipo),
    )
  )
    return null;
  const iniciador = ctx.deteccao?.iniciador;
  let pid;
  if (iniciador === "systemd" && ctx.comandoExiste("systemctl")) {
    const unidade = ctx.executar(
      "systemctl",
      ["show", "--property=ActiveState,MainPID", `${tipo}.service`],
      { timeout: 10000 },
    );
    if (unidade.status === 0 && !unidade.erro && !unidade.error) {
      if (/^ActiveState=(?:inactive|failed)$/m.test(unidade.stdout))
        return { tipo, estado: "inativo" };
      if (/^ActiveState=active$/m.test(unidade.stdout)) {
        pid = /^MainPID=([1-9]\d*)$/m.exec(unidade.stdout)?.[1];
      }
    }
  } else if (iniciador === "openrc" && ctx.comandoExiste("rc-service")) {
    const servico = executarEtapa(ctx, "rc-service", [tipo, "status"], {
      env: { PATH: ctx.ambienteBase?.PATH ?? process.env.PATH, LC_ALL: "C" },
      timeout: 10000,
    });
    if (!servico.erro && !servico.stderr) {
      const estados = [...servico.stdout.matchAll(/^[ \t]*(?:\*[ \t]*)?status: ([a-z]+)[ \t]*$/gm)];
      if (estados.length === 1) {
        const estado = estados[0][1];
        if (
          (servico.status === 3 && estado === "stopped") ||
          (servico.status === 16 && estado === "inactive")
        )
          return { tipo, estado: "inativo" };
        if (servico.status === 0 && estado === "started") pid = pidProxyOpenrc(ctx, tipo);
      }
    }
  }
  const vinculado = pid && publicas.every(({ processos }) => processos.some((p) => p.pid === pid));
  return { tipo, estado: vinculado ? "ativo" : "inconclusivo" };
}

function escutasDoDocker(escutasPorta, publicacoes) {
  return escutasPorta.every(
    (escuta) =>
      escuta.processos.length > 0 &&
      escuta.processos.every(({ nome }) => nome === "docker-proxy") &&
      publicacoes.some(
        (bind) =>
          escuta.porta === bind.porta &&
          escuta.protocolo === bind.protocolo &&
          (escuta.ip === bind.ip || (escuta.ip === "*" && ["0.0.0.0", "::"].includes(bind.ip))),
      ),
  );
}

export function verificarPortasProxy(
  ctx,
  {
    estadoPresente,
    exigir = false,
    permitirProvisionamento = !exigir,
    proxy = resolverProxy(ctx.configuracao),
  } = {},
) {
  const inconclusivo = () => {
    const mensagem =
      "Não foi possível conferir as escutas do host e as portas publicadas pelo Docker.";
    if (exigir && (proxy.modo === "sistema" || ctx.comandoExiste?.("ss"))) {
      throw conflitoProxy(
        mensagem,
        "Confira o comando ss e o acesso ao daemon Docker antes de aplicar.",
      );
    }
    return {
      avisos: [avisoEtapa("A_PORTAS", mensagem, DOC_PROXY)],
      ocupadas: [],
      verificado: false,
    };
  };
  if (!ctx.comandoExiste?.("ss")) return inconclusivo();
  const tcp = ctx.executar("ss", ["-H", "-ltnp"], { timeout: 10000 });
  const udp = ctx.executar("ss", ["-H", "-lunp"], { timeout: 10000 });
  if ([tcp, udp].some((r) => r.status !== 0 || r.erro || r.error || typeof r.stdout !== "string")) {
    return inconclusivo();
  }
  const locais = [...escutas(tcp, "tcp"), ...escutas(udp, "udp")];
  const sistema = proxy.modo === "sistema";
  const pendente = sistema && permitirProvisionamento && dockerPorProvisionar(ctx);
  let publicacoes = [];
  if (sistema && !pendente) {
    const versao = observarVersaoEngineProxy(ctx);
    if (!versao && !exigir) return inconclusivo();
    exigirVersaoEngineProxy(versao);
    publicacoes = portasPublicadas((args) => executarDockerProxy(ctx, args, 10000));
  } else if (!sistema && ctx.deteccao?.docker?.daemon === "ativo") {
    publicacoes = portasPublicadas((args) =>
      usaDockerLocal(ctx)
        ? executarDockerProxy(ctx, args, 10000)
        : ctx.executar("docker", args, { timeout: 10000 }),
    );
  }
  if (publicacoes === null) return inconclusivo();
  const http = Number(ctx.configuracao.portaHttp ?? 80);
  const https = Number(ctx.configuracao.portaHttps ?? 443);
  const publica = ({ porta, protocolo }) =>
    (protocolo === "tcp" && [http, https].includes(porta)) ||
    (protocolo === "udp" &&
      porta === https &&
      (proxy.tipo === "caddy" || proxy.modo === "sistema"));
  const escutasPublicas = locais.filter(publica);
  const bindsPublicos = publicacoes.filter(publica);
  const ocupadas = [
    ...new Set([...escutasPublicas, ...bindsPublicos].map(({ porta }) => String(porta))),
  ];
  const proprio = (bind, servico) =>
    estadoPresente &&
    bind.projeto === ctx.caminhos.projetoCompose &&
    bind.diretorio === ctx.caminhos.appDir &&
    bind.servico === servico;
  const observacao = bindsPublicos.length ? null : observarProxyNativo(ctx, escutasPublicas);
  const nativo = observacao?.estado === "ativo" ? observacao.tipo : null;

  if (proxy.modo === "container") {
    if (
      ocupadas.length &&
      !(
        bindsPublicos.every((bind) => proprio(bind, proxy.tipo)) &&
        escutasDoDocker(escutasPublicas, bindsPublicos)
      )
    ) {
      throw conflitoProxy(
        `As portas ${ocupadas.join(" e ")} já estão em uso por outro serviço ou o dono não foi confirmado.`,
        nativo
          ? `O ${nativo} do host está ativo. Se ele gerencia o domínio, revise o vhost e escolha --proxy ${nativo} --proxy-modo sistema explicitamente.`
          : "Confira os donos das escutas. O instalador não libera portas nem troca de modo.",
      );
    }
    return { avisos: [], ocupadas, verificado: true };
  }

  const local = ({ porta, protocolo }) => porta === proxy.porta && protocolo === "tcp";
  const escutasApp = locais.filter(local);
  const bindsApp = publicacoes.filter(local);
  if (
    bindsApp.length > 1 ||
    !bindsApp.every(
      (bind) => proprio(bind, "app") && bind.ip === "127.0.0.1" && bind.alvo === 3000,
    ) ||
    !escutasDoDocker(escutasApp, bindsApp)
  ) {
    throw conflitoProxy(
      `A porta local ${proxy.porta} está ocupada ou o dono do bind não foi confirmado.`,
      "Escolha uma porta livre ou confira o bind do app da instalação, sem parar outros serviços.",
    );
  }
  if (ocupadas.length && nativo !== proxy.tipo) {
    const dica =
      observacao?.estado === "inativo"
        ? `O iniciador informa o serviço ${observacao.tipo} como inativo. Confira o dono das escutas.`
        : observacao?.estado === "inconclusivo"
          ? `A associação da escuta ao serviço ${observacao.tipo} é inconclusiva. Confira o estado e o PID no iniciador.`
          : "Confirme o serviço e o dono das portas. O instalador não encerra processos nem assume o proxy.";
    throw conflitoProxy(`As escutas públicas não confirmam somente o ${proxy.tipo} do host.`, dica);
  }
  const mensagem = nativo
    ? `O ${nativo} do host está ativo. Confirme o domínio, o vhost e o TLS com o responsável pela borda.`
    : "Não há proxy em escuta nas portas públicas informadas. O responsável pela borda configura e ativa o vhost separadamente.";
  return {
    avisos: [
      avisoEtapa("A_PROXY_SISTEMA", mensagem, DOC_PROXY),
      ...(pendente
        ? [
            avisoEtapa(
              "A_DOCKER_PROXY_PENDENTE",
              "O Docker ainda não está instalado. A versão e as portas publicadas serão conferidas antes da subida.",
              DOC_PROXY,
            ),
          ]
        : []),
    ],
    ocupadas,
    verificado: !pendente,
  };
}

export function validarEstagioAplicacao(ctx) {
  if (estagioCronDeclarado(ctx) === "par-ativo") {
    throw erroValidacao("O estágio par-ativo é exclusivo da etapa direta em laboratório.", {
      dica: "O aplicar e a retomada usam transicao ou final; remova par-ativo também de um instalador.json anterior.",
      documentacao: "docs/instalador.md#agendador",
    });
  }
}

export function validarPedido(ctx) {
  validarEstagioAplicacao(ctx);
  const configuracao = ctx.configuracao;
  const avisos = [];
  const validacao = validarConfiguracaoEstatica(configuracao, {
    permitirInstavel: ctx.permitirInstavel,
    modoTeste: ctx.modoTeste,
  });
  avisos.push(...validacao.avisos);
  if (validacao.bloqueios.length) {
    throw validacao.bloqueios[0].erro;
  }

  if (ctx.modoTeste && ctx.raiz === "/") {
    throw erroUso("O modo de teste exige um diretório de raiz isolado.", {
      dica: "Defina INSTALADOR_RAIZ para um diretório sintético.",
      documentacao: "docs/instalador.md#testes-em-docker",
    });
  }
  if (!ctx.sim && !ctx.modoTeste) {
    throw erroUso("O aplicar altera o sistema e exige confirmação explícita.", {
      dica: "Repita o comando com --sim.",
      documentacao: "docs/instalador.md#aplicar",
    });
  }
  if (!ctx.modoTeste && ctx.uid !== 0) {
    throw erroValidacao("O aplicar exige root ou uma conta com sudo.", {
      dica: "Repita o comando com sudo.",
      documentacao: "docs/instalador.md#segurança",
      saida: 5,
    });
  }
  return avisos;
}

export function executar(ctx, { incluiAgendador = true, inicio = 0 } = {}) {
  const configuracao = ctx.configuracao;
  const deteccao = ctx.deteccao;
  const estadoResultado = ctx.estadoResultado ?? { presente: false, estado: null, avisos: [] };
  const acoes = [];
  const avisos = [...(estadoResultado.avisos ?? []), ...validarPedido(ctx)];
  const retomada = resolverRetomadaCron(ctx, inicio);
  inicio = retomada.inicio;
  validarTravaDasRotinas(ctx);
  if (deteccao.tier === 3) {
    throw falha("E_DISTRO", `A distribuição ${deteccao.distro} não é suportada.`, {
      dica: "Use uma distribuição Tier 1 ou Tier 2 da matriz do instalador.",
      documentacao: "docs/instalador.md#tiers",
    });
  }
  if (deteccao.gerenciador === "apk") {
    throw falha(
      "E_VALIDACAO",
      "O Alpine usa o dcron, que não lê /etc/cron.d no formato com coluna de usuário exigido pelo FrequenciApp.",
      {
        dica: "Use uma distribuição com daemon de cron compatível com o formato de sistema em /etc/cron.d.",
        documentacao: "docs/instalador.md#agendador",
      },
    );
  }
  if (deteccao.gerenciador === "desconhecido") {
    throw falha("E_PACOTE", "Nenhum gerenciador de pacotes reconhecido foi encontrado.", {
      dica: "Confira a instalação do apt, dnf, pacman, zypper ou apk.",
      documentacao: "docs/instalador.md#auditoria-de-pacotes",
    });
  }

  const divergencia = estadoDivergente(estadoResultado.estado, configuracao);
  if (divergencia) {
    throw erroValidacao(divergencia, {
      dica: "Use atualizar ou refaça o plano com os mesmos valores do estado.",
      documentacao: "docs/instalador.md#estado-durável",
    });
  }
  if (ctx.estadoInvalido) {
    throw erroValidacao("O estado da instalação está corrompido e não pode ser reutilizado.", {
      dica: "Restaure o estado a partir do backup ou refaça a instalação em diretório limpo.",
      documentacao: "docs/instalador.md#estado-durável",
    });
  }
  if (ctx.desdeEtapa && !ctx.ordemEtapas.includes(ctx.desdeEtapa)) {
    throw erroUso(`A etapa ${ctx.desdeEtapa} não existe no perfil ${configuracao.perfil}.`, {
      dica: "Use uma etapa da ordem do perfil escolhido.",
      documentacao: "docs/instalador.md#aplicar",
    });
  }
  if (ctx.desdeEtapa && estadoResultado.presente) {
    const indice = ctx.ordemEtapas.indexOf(ctx.desdeEtapa);
    for (const etapaAnterior of ctx.ordemEtapas.slice(0, indice)) {
      const registrada = estadoResultado.estado.etapas.find((item) => item.id === etapaAnterior);
      if (!registrada || !["concluida", "pulada"].includes(registrada.estado)) {
        throw erroValidacao(
          `A etapa anterior ${etapaAnterior} não está concluída no estado da instalação.`,
          {
            dica: "Execute o aplicar completo antes de retomar a partir de uma etapa.",
            documentacao: "docs/instalador.md#retomada",
          },
        );
      }
    }
  }
  if (ctx.forcar && ctx.estadoInvalido) {
    throw erroValidacao("O --forcar não transforma estado incerto em estado válido.", {
      documentacao: "docs/instalador.md#retomada",
    });
  }

  if (incluiAgendador && !["controlador", "completo"].includes(configuracao.perfil)) {
    const estagio = estagioCronDeclarado(ctx);
    const ordem = Array.isArray(ctx.ordemEtapas) ? ctx.ordemEtapas : [];
    const indiceAmbiente = ordem.indexOf("ambiente");
    verificarPrecondicoesDaTroca(ctx, estagio, {
      ambienteVaiExecutar: indiceAmbiente >= 0 && inicio <= indiceAmbiente,
    });
    validarPreflightAgendador(ctx, { inicio });
    verificarDaemonCron(ctx);
    verificarRuntimeCron(ctx);
  }
  validarCompatibilidadeEtapas(ctx, inicio);
  verificarDockerDaRetomada(ctx);

  const disco = ctx.lerDisco(ctx.raiz);
  if (disco && disco.livreBytes < 2 * 1024 ** 3) {
    throw erroValidacao(`O disco tem apenas ${disco.livreGiB} GiB livres.`, {
      dica: "Libere espaço antes de aplicar a instalação.",
      documentacao: "docs/instalador.md#estado-durável",
    });
  }
  if (ctx.memoriaTotal() < 2 * 1024 ** 3) {
    avisos.push(
      avisoEtapa(
        "A_MEMORIA",
        `O host tem ${(ctx.memoriaTotal() / 1024 ** 3).toFixed(1)} GiB de memória.`,
      ),
    );
  }
  const proxy = resolverListaProxy(ctx, resolverProxy(configuracao), {
    prepararAmbiente: inicio <= ctx.ordemEtapas.indexOf("ambiente"),
  });
  const portas = verificarPortasProxy(ctx, {
    estadoPresente: estadoResultado.presente,
    exigir: true,
    permitirProvisionamento: inicio <= ctx.ordemEtapas.indexOf("docker"),
    proxy,
  });
  if (usaDockerLocal(ctx)) ctx.ambienteBase = { ...ctx.ambienteBase, ...AMBIENTE_DOCKER_PROXY };
  avisos.push(...portas.avisos);
  acoes.push(
    acao("Revalida distribuição, arquitetura, gerenciador e iniciador", null, false),
    acao("Confere o estado durável e recusa divergência", null, false),
    acao("Confere espaço em disco, memória e escutas do proxy", null, false),
    acao("Confere a confirmação, o perfil, o canal e os pré-requisitos de backup", null, false),
  );

  return {
    estado: "concluida",
    acoes,
    avisos,
    retomada,
    detalhes: {
      tier: deteccao.tier,
      gerenciador: deteccao.gerenciador,
      iniciador: deteccao.iniciador,
      estadoPresente: Boolean(estadoResultado.presente),
      portasOcupadas: portas.ocupadas,
      proxy,
      ...(ctx.backupInicialExecutor ? { backupInicialExecutor: true } : {}),
      discoLivreGiB: disco?.livreGiB ?? null,
      modoTeste: Boolean(ctx.modoTeste),
      retomada: Boolean(ctx.retomar),
      desdeEtapa: ctx.desdeEtapa ?? null,
    },
  };
}
