// Comandos de operação do instalador: desinstalar, executor e agendador de adoção.
import fs from "node:fs";
import path from "node:path";
import { executarParExecutor, lerParAtivo } from "./manutencao-executor.mjs";
import { conferirRotinasLegadas, prepararAlvoAdocao } from "./adocao-manutencao.mjs";
import { executar as publicarAgendador } from "./passos/agendador.mjs";
import { ErroInstalador, aviso, erroObjeto, erroUso, erroValidacao } from "./json.mjs";
import { DOCUMENTACAO, agoraPadrao, deduplicarAvisos, montarDocumento } from "./plano.mjs";
import { adquirirTravaInstalador, gravarArquivoAtomico } from "./estado.mjs";
import { USUARIO_PADRAO, acao, caminhosOperacao, falha, sobRaiz } from "./passos/contexto.mjs";

export const COMANDOS_OPERACAO = new Set(["desinstalar", "executor", "agendador"]);
const CAMINHOS_PROTEGIDOS = new Set([
  "/",
  "/bin",
  "/boot",
  "/dev",
  "/etc",
  "/etc/cron.d",
  "/etc/logrotate.d",
  "/etc/systemd",
  "/etc/systemd/system",
  "/home",
  "/lib",
  "/lib64",
  "/media",
  "/mnt",
  "/opt",
  "/proc",
  "/root",
  "/run",
  "/sbin",
  "/srv",
  "/sys",
  "/tmp",
  "/usr",
  "/var",
  "/var/backups",
  "/var/lib",
  "/var/lock",
  "/var/log",
  "/var/run",
]);

function limiteMilissegundos(valor, padrao) {
  const combinacao = /^(\d+)([smh]?)$/.exec(String(valor ?? ""));
  if (!combinacao) return padrao;
  const numero = Number(combinacao[1]);
  const multiplicador = { s: 1000, m: 60000, h: 3600000 }[combinacao[2]] ?? 1000;
  return Math.max(1000, numero * multiplicador);
}

function mapaAmbiente(valor) {
  if (!valor) return {};
  if (valor instanceof Map) return Object.fromEntries(valor);
  if (typeof valor === "object" && !Array.isArray(valor)) return { ...valor };
  return {};
}

function prepararContexto(
  deps,
  configuracao,
  estadoResultado,
  deteccao,
  opcoes,
  raizInformada,
  dados = {},
) {
  const modoTeste = Boolean(opcoes.booleanas.has("--modo-teste"));
  const raiz = modoTeste
    ? path.resolve(raizInformada || deps.raiz || process.env.INSTALADOR_RAIZ || "/")
    : "/";
  const estado = estadoResultado?.estado ?? null;
  const diretorioFonte =
    estado?.origem?.diretorioFonte || configuracao.diretorioFonte || "/opt/frequenciapp";
  const adocao = opcoes.adocaoManutencao;
  const alvo = adocao ? prepararAlvoAdocao({ raiz, configuracao, modoTeste }, adocao) : null;
  const caminhos =
    alvo?.caminhos ?? caminhosOperacao(raiz, { ...configuracao, diretorioFonte }, modoTeste);
  const ambiente = mapaAmbiente(deps.ambiente);
  const ambienteBase = {
    ...process.env,
    PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ""}`,
    HOME: process.env.HOME ?? "/tmp",
    TMPDIR: process.env.TMPDIR ?? "/tmp",
    ...(deps.ambienteBase ?? {}),
    ...ambiente,
    APP_DIR: caminhos.appDir,
    APP_ENV_FILE: caminhos.appEnv,
    OPS_ENV_FILE: caminhos.opsEnv,
    SERVIDOR_CONFIG_DIR: caminhos.configDir,
    ESTADO_DIR: caminhos.estadoDir,
    LOG_DIR: caminhos.logDir,
    BACKUP_DIR: caminhos.backupDir,
    BACKUP_BANCO_DIR: caminhos.backupBancoDir,
    SERVIDOR_LOCK_DIR: caminhos.lockDir,
    SERVIDOR_USUARIO: alvo?.usuarioServico ?? deps.usuarioServico ?? USUARIO_PADRAO,
    COMPOSE_PROJECT_NAME: caminhos.projetoCompose,
    SERVIDOR_IDENTIDADE_ARQUIVO: caminhos.identidade,
  };
  return {
    deps,
    raiz,
    configuracao: alvo?.configuracao ?? configuracao,
    adocao,
    autoridadeAdocao: alvo?.autoridadeAdocao,
    definidos: dados.definidos ?? new Set(),
    deteccao,
    estadoResultado,
    estado,
    caminhos,
    usuarioServico: ambienteBase.SERVIDOR_USUARIO,
    gravarArquivoAtomico: deps.gravarArquivoAtomico ?? gravarArquivoAtomico,
    opcoes,
    modoTeste,
    comandoExiste: deps.comandoExiste,
    sim: Boolean(opcoes.booleanos.get("--sim")),
    simular: Boolean(opcoes.booleanos.get("--simular")),
    forcar: Boolean(opcoes.booleanos.get("--forcar")),
    uid: typeof deps.uid === "function" ? deps.uid() : Number(deps.uid ?? 0),
    executar:
      typeof deps.executar === "function"
        ? deps.executar
        : () => ({ status: 127, stdout: "", stderr: "", erro: "ENOENT" }),
    agora: typeof deps.agora === "function" ? deps.agora : agoraPadrao,
    ambienteBase,
    ambiente,
  };
}

function etapaOperacao(id, estado, inicio, fim, codigo, acoes, avisos, detalhes) {
  return {
    id,
    estado,
    inicio,
    fim,
    codigo,
    acoes,
    avisos,
    detalhes: detalhes ?? {},
  };
}

function avisosDoEstado(ctx) {
  const avisos = [...(ctx.estadoResultado?.avisos ?? [])];
  if (ctx.estadoResultado?.erro) {
    avisos.push(
      aviso(
        "A_ESTADO_INVALIDO",
        "O estado da instalação não pôde ser lido; o comando usou a configuração disponível.",
        `${DOCUMENTACAO}#estado-durável`,
      ),
    );
  }
  return avisos;
}

function documentoOperacao(ctx, comando, dryRun, etapas, avisos, proximos, erros = []) {
  return montarDocumento({
    comando,
    configuracao: ctx.configuracao,
    estado: ctx.estado,
    deteccao: ctx.deteccao,
    dryRun,
    etapas,
    avisos: deduplicarAvisos(avisos),
    erros,
    proximos,
  });
}

function documentoFalha(ctx, comando, erro, opcoes, avisosBase) {
  const agora = ctx.agora();
  return documentoOperacao(
    ctx,
    comando,
    Boolean(opcoes.booleanos.get("--simular")),
    [
      etapaOperacao(comando, "falhou", agora, agora, erro.codigo, [], [], {
        falha: erro.codigo,
      }),
    ],
    avisosBase,
    ["sudo ./instalar.sh diagnosticar --json --nao-interativo"],
    [erroObjeto(erro)],
  );
}

function exigirConfirmacao(ctx, comando) {
  if (ctx.simular || ctx.sim || (ctx.modoTeste && !["executor", "agendador"].includes(comando)))
    return;
  throw erroUso(`O comando ${comando} exige confirmação explícita com --sim.`, {
    dica:
      comando === "executor"
        ? "Revise com --simular antes de repetir com as mesmas opções e --sim."
        : "Revise a operação e repita com --sim.",
    documentacao: `${DOCUMENTACAO}#${comando}`,
  });
}

function exigirRoot(ctx, comando) {
  if (ctx.modoTeste || ctx.simular) return;
  if (ctx.uid === 0) return;
  throw erroValidacao(`O comando ${comando} exige root ou a conta de implantação com sudo.`, {
    dica: "Execute o comando com sudo.",
    documentacao: `${DOCUMENTACAO}#${comando}`,
    saida: 5,
  });
}

function validarOperandos(opcoes, comando) {
  if (opcoes.operandos.length > 1) {
    throw erroUso(`O comando ${comando} não aceita argumentos posicionais.`, {
      dica: "Use apenas as opções documentadas.",
      documentacao: `${DOCUMENTACAO}#${comando}`,
    });
  }
}

function executarSeguro(ctx, comando, argumentos, opcoes = {}) {
  if (typeof ctx.executar !== "function") {
    return { status: 127, stdout: "", stderr: "", erro: "ENOENT" };
  }
  try {
    const resultado = ctx.executar(comando, argumentos, opcoes);
    if (resultado && typeof resultado === "object") return resultado;
    return { status: 1, stdout: "", stderr: "", erro: null };
  } catch {
    return { status: 1, stdout: "", stderr: "", erro: "falha" };
  }
}

function listarUnidadesSystemd(ctx) {
  const diretorio = sobRaiz(ctx.raiz, "/etc/systemd/system");
  let entradas;
  try {
    entradas = fs.readdirSync(diretorio, { withFileTypes: true });
  } catch (erro) {
    if (erro.code === "ENOENT") return [];
    throw falha("E_VALIDACAO", "Não foi possível listar as units do systemd.", {
      dica: "Confira a permissão de /etc/systemd/system.",
      documentacao: `${DOCUMENTACAO}#desinstalar`,
    });
  }
  return entradas
    .filter((entrada) => entrada.name.startsWith("frequenciapp-"))
    .map((entrada) => entrada.name)
    .sort();
}

function removerArquivo(ctx, caminho, rotulo, acoes) {
  let informacao;
  try {
    informacao = fs.lstatSync(caminho);
  } catch (erro) {
    if (erro.code === "ENOENT") return false;
    throw falha("E_VALIDACAO", `Não foi possível consultar ${rotulo}.`, {
      dica: "Confira a permissão do caminho.",
      documentacao: `${DOCUMENTACAO}#desinstalar`,
    });
  }
  if (informacao.isDirectory()) {
    throw falha("E_VALIDACAO", `O caminho de ${rotulo} não é um arquivo.`, {
      dica: "Revise o caminho antes de repetir a desinstalação.",
      documentacao: `${DOCUMENTACAO}#desinstalar`,
    });
  }
  if (ctx.simular) {
    acoes.push(acao(`Removeria ${rotulo} em ${caminho}`, null, true));
    return true;
  }
  try {
    fs.rmSync(caminho, { force: true });
  } catch {
    throw falha("E_VALIDACAO", `Não foi possível remover ${rotulo}.`, {
      dica: "Confira a permissão do caminho.",
      documentacao: `${DOCUMENTACAO}#desinstalar`,
    });
  }
  acoes.push(acao(`Remove ${rotulo} em ${caminho}`, null, true));
  return true;
}

function validarRemocao(raiz, caminho, rotulo) {
  const raizResolvida = path.resolve(raiz || "/");
  const alvo = path.resolve(caminho);
  const relativo = path.relative(raizResolvida, alvo);
  const segmentos = relativo ? relativo.split(path.sep).filter(Boolean) : [];
  const foraDaRaiz =
    !relativo ||
    relativo === ".." ||
    relativo.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativo);
  if (foraDaRaiz || segmentos.length < 2 || CAMINHOS_PROTEGIDOS.has(alvo)) {
    throw erroValidacao(`O caminho de ${rotulo} não pode ser removido.`, {
      dica: "Confira --diretorio-fonte e a raiz efetiva antes de repetir.",
      documentacao: `${DOCUMENTACAO}#desinstalar`,
    });
  }
  return alvo;
}

function alvosDeDados(ctx) {
  return [
    { rotulo: "configuração", caminho: ctx.caminhos.configDir },
    { rotulo: "estado", caminho: ctx.caminhos.estadoDir },
    { rotulo: "backup", caminho: ctx.caminhos.backupDir },
    { rotulo: "checkout", caminho: ctx.caminhos.appDir },
  ];
}

function removerCaminhoDados(ctx, caminho, rotulo, acoes) {
  const alvo = validarRemocao(ctx.raiz, caminho, rotulo);
  let informacao;
  try {
    informacao = fs.lstatSync(alvo);
  } catch (erro) {
    if (erro.code === "ENOENT") return;
    throw falha("E_VALIDACAO", `Não foi possível consultar ${rotulo}.`, {
      dica: "Confira a permissão do caminho.",
      documentacao: `${DOCUMENTACAO}#desinstalar`,
    });
  }
  if (ctx.simular) {
    acoes.push(acao(`Removeria ${rotulo} em ${alvo}`, null, true));
    return;
  }
  try {
    fs.rmSync(alvo, { recursive: informacao.isDirectory(), force: true });
  } catch {
    throw falha("E_VALIDACAO", `Não foi possível remover ${rotulo}.`, {
      dica: "Confira a permissão do caminho.",
      documentacao: `${DOCUMENTACAO}#desinstalar`,
    });
  }
  acoes.push(acao(`Remove ${rotulo} em ${alvo}`, null, true));
}

function removerContainers(ctx, removerDados, acoes, avisos) {
  if (ctx.simular) {
    acoes.push(
      acao(
        removerDados
          ? "Removeria containers, redes e volumes do projeto Compose"
          : "Removeria containers e redes do projeto Compose",
        null,
        true,
      ),
    );
    return;
  }
  const argumentos = ["compose", "-p", ctx.caminhos.projetoCompose, "down", "--remove-orphans"];
  if (removerDados) argumentos.push("-v");
  const opcoes = {
    timeout: limiteMilissegundos(ctx.configuracao.tempoLimite, 600000),
    env: ctx.ambienteBase,
  };
  if (fs.existsSync(ctx.caminhos.appDir)) opcoes.cwd = ctx.caminhos.appDir;
  const resultado = executarSeguro(ctx, "docker", argumentos, opcoes);
  if (resultado.status === 0) {
    acoes.push(
      acao(
        removerDados
          ? "Remove containers, redes e volumes do projeto Compose"
          : "Remove containers e redes do projeto Compose",
        null,
        true,
      ),
    );
    return;
  }
  avisos.push(
    aviso(
      "A_DOCKER_REMOCAO",
      "O Docker não confirmou a remoção dos containers; confira o projeto Compose.",
      `${DOCUMENTACAO}#desinstalar`,
    ),
  );
}

function executarDesinstalacao(ctx, avisosBase) {
  const removerDados = Boolean(ctx.opcoes.booleanos.get("--remover-dados"));
  if (ctx.modoTeste && path.resolve(ctx.raiz) === path.parse(path.resolve(ctx.raiz)).root) {
    throw erroValidacao("O modo de teste exige uma raiz sintética para desinstalar.", {
      dica: "Defina INSTALADOR_RAIZ ou a raiz de teste antes de repetir.",
      documentacao: `${DOCUMENTACAO}#desinstalar`,
    });
  }

  const alvos = alvosDeDados(ctx);
  if (removerDados) {
    for (const alvo of alvos) validarRemocao(ctx.raiz, alvo.caminho, alvo.rotulo);
  }
  const inicio = ctx.agora();
  const acoes = [];
  const avisos = [...avisosBase];
  const unidades = listarUnidadesSystemd(ctx);
  const unidadesValidas = unidades.filter((unidade) => /\.(service|timer)$/.test(unidade));
  if (!ctx.simular && unidadesValidas.length) {
    for (const unidade of unidadesValidas) {
      executarSeguro(ctx, "systemctl", ["stop", unidade], {
        timeout: 60000,
        env: ctx.ambienteBase,
      });
      executarSeguro(ctx, "systemctl", ["disable", unidade], {
        timeout: 60000,
        env: ctx.ambienteBase,
      });
    }
    acoes.push(acao("Para e desativa as units do FrequenciApp", "systemctl stop/disable", true));
  }
  for (const unidade of unidades) {
    removerArquivo(
      ctx,
      path.join(sobRaiz(ctx.raiz, "/etc/systemd/system"), unidade),
      `a unidade ${unidade}`,
      acoes,
    );
  }
  if (!ctx.simular) {
    const recarga = executarSeguro(ctx, "systemctl", ["daemon-reload"], {
      timeout: 60000,
      env: ctx.ambienteBase,
    });
    acoes.push(acao("Recarrega a configuração do systemd", "systemctl daemon-reload", true));
    if (unidadesValidas.length && recarga.status !== 0) {
      avisos.push(
        aviso(
          "A_SYSTEMD_RECARGA",
          "O systemd não confirmou a recarga após a remoção das units.",
          `${DOCUMENTACAO}#desinstalar`,
        ),
      );
    }
  }
  removerArquivo(ctx, ctx.caminhos.cronFrequenciapp, "o cron do FrequenciApp", acoes);
  removerArquivo(
    ctx,
    sobRaiz(ctx.raiz, "/etc/logrotate.d/frequenciapp"),
    "o logrotate do FrequenciApp",
    acoes,
  );
  removerContainers(ctx, removerDados, acoes, avisos);
  if (removerDados) {
    for (const alvo of alvos) removerCaminhoDados(ctx, alvo.caminho, alvo.rotulo, acoes);
    avisos.push(
      aviso(
        "A_DADOS_REMOVIDOS",
        "Os dados locais e o checkout foram removidos; a ação não é reversível.",
        `${DOCUMENTACAO}#desinstalar`,
      ),
    );
  } else {
    avisos.push(
      aviso(
        "A_DADOS_PRESERVADOS",
        "Os dados locais e o checkout foram preservados.",
        `${DOCUMENTACAO}#desinstalar`,
      ),
    );
  }
  const fim = ctx.agora();
  if (acoes.length === 0) {
    acoes.push(
      acao("Confere que os serviços e containers do FrequenciApp já estão ausentes", null, false),
    );
  }
  return documentoOperacao(
    ctx,
    "desinstalar",
    ctx.simular,
    [
      etapaOperacao("desinstalar", "concluida", inicio, fim, null, acoes, [], {
        removerDados,
        preservados: removerDados ? [] : ["configuração", "estado", "backup", "checkout"],
        unidades,
        projeto: ctx.caminhos.projetoCompose,
        simulado: ctx.simular,
      }),
    ],
    avisos,
    removerDados
      ? ["Remova os backups remotos fora do servidor, se necessário."]
      : ["Os dados foram preservados; use --remover-dados --sim para apagar os dados locais."],
  );
}

function executarExecutor(ctx, avisosBase, proximo) {
  if (
    ctx.definidos instanceof Set &&
    ctx.definidos.has("canalAtualizacao") &&
    ctx.configuracao.canalAtualizacao === "main" &&
    !ctx.opcoes.booleanos.get("--permitir-instavel")
  ) {
    throw falha("E_CANAL", "O canal de atualização main exige confirmação explícita.", {
      dica: "Repita o comando com --permitir-instavel.",
      documentacao: `${DOCUMENTACAO}#executor`,
    });
  }
  const inicio = ctx.agora();
  let automacaoAnterior = "manual";
  try {
    automacaoAnterior = lerParAtivo(ctx)?.configuracao?.atualizacao?.automacao ?? "manual";
  } catch {
    // O publicador examina o par anterior e relata a falha correspondente.
  }
  let resultado;
  try {
    resultado = executarParExecutor(ctx, {
      somenteConfig: Boolean(ctx.opcoes.booleanas.has("--somente-config")),
      migrarConfiguracao: Boolean(ctx.opcoes.booleanas.has("--migrar-configuracao")),
    });
  } catch (erro) {
    if (erro instanceof ErroInstalador) throw erro;
    throw falha("E_VALIDACAO", "Não foi possível publicar o par versionado do executor.", {
      dica: "Confira o espaço em disco, a permissão dos diretórios e o estado do host.",
      documentacao: `${DOCUMENTACAO}#executor`,
    });
  }
  const fim = ctx.agora();
  const avisos = [...avisosBase, ...(resultado.avisos ?? [])];
  const automacaoNova = resultado.detalhes?.configuracao?.atualizacao?.automacao ?? "manual";
  if (automacaoNova !== automacaoAnterior) {
    avisos.push(
      aviso(
        "A_AGENDA_AUTOMACAO",
        "A política de automação mudou; reconcile a agenda com a etapa agendador de aplicar ou com o comando agendador na adoção.",
        `${DOCUMENTACAO}#agendador`,
      ),
    );
  }
  const detalhes = { ...(resultado.detalhes ?? {}) };
  const proximos = ctx.simular
    ? [proximo ?? "Repita o comando original com as escolhas da prévia e --sim, sem --simular."]
    : [
        ...(proximo ? [proximo] : []),
        ...(ctx.modoTeste ? [] : ["sudo ./instalar.sh situacao --json"]),
      ];
  return documentoOperacao(
    ctx,
    "executor",
    ctx.simular,
    [
      etapaOperacao(
        "executor",
        "concluida",
        inicio,
        fim,
        null,
        resultado.acoes ?? [],
        [],
        detalhes,
      ),
    ],
    avisos,
    proximos,
  );
}

function executarAgendadorAdocao(ctx, avisosBase) {
  if (
    !ctx.adocao ||
    ctx.configuracao.perfil !== "simples" ||
    ctx.configuracao.estagioCron !== "final"
  ) {
    throw erroUso("O cron final exige alvo explícito no perfil simples.");
  }
  const inicio = ctx.agora();
  conferirRotinasLegadas(ctx);
  const resultado = publicarAgendador(ctx);
  return documentoOperacao(
    ctx,
    "agendador",
    ctx.simular,
    [
      etapaOperacao(
        "agendador",
        resultado.estado,
        inicio,
        ctx.agora(),
        null,
        resultado.acoes,
        resultado.avisos,
        resultado.detalhes,
      ),
    ],
    avisosBase,
    [],
  );
}

// Executa um comando de operação e devolve o documento do contrato.
export function executarOperacao(opcoes, deps, dados) {
  const comandoBruto = opcoes.operandos[0];
  const comando = comandoBruto === "manutencao" ? "executor" : comandoBruto;
  const configuracao = dados.configuracao ?? {};
  const estadoResultado = dados.estadoResultado ?? {
    presente: false,
    estado: null,
    avisos: [],
    erro: null,
  };
  const ctx = prepararContexto(
    deps,
    configuracao,
    estadoResultado,
    dados.deteccao,
    opcoes,
    dados.raiz,
    dados,
  );
  const avisosBase = [...(dados.avisosConfig ?? []), ...avisosDoEstado(ctx)];
  let trava;
  try {
    let documento;
    try {
      if (!COMANDOS_OPERACAO.has(comando)) {
        throw erroUso("Comando de operação desconhecido.");
      }
      validarOperandos(opcoes, comando);
      if (comando !== "desinstalar") {
        exigirConfirmacao(ctx, comando);
      } else if (ctx.opcoes.booleanos.get("--remover-dados") && !ctx.sim) {
        throw erroUso("A remoção de dados exige confirmação explícita com --sim.", {
          dica: "Revise a instalação e repita com --remover-dados --sim.",
          documentacao: `${DOCUMENTACAO}#desinstalar`,
        });
      }
      exigirRoot(ctx, comando);
      if (!ctx.simular) {
        const par = ctx.adocao ? lerParAtivo(ctx) : null;
        trava = adquirirTravaInstalador(ctx, deps, par);
      }
      if (comando === "executor")
        documento = executarExecutor(ctx, avisosBase, dados.proximoExecutor);
      else if (comando === "agendador") documento = executarAgendadorAdocao(ctx, avisosBase);
      else documento = executarDesinstalacao(ctx, avisosBase);
    } catch (erro) {
      if (!(erro instanceof ErroInstalador)) throw erro;
      documento = documentoFalha(ctx, comando, erro, opcoes, avisosBase);
    }
    return typeof dados.emitir === "function" ? dados.emitir(documento) : documento;
  } finally {
    trava?.liberar();
  }
}
