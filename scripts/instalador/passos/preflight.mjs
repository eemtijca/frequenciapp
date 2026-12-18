// Etapa de preflight: revalida o plano, o estado e os pré-requisitos antes de mutar o host.
import { erroUso, erroValidacao } from "../json.mjs";
import { acao, avisoEtapa, falha } from "./contexto.mjs";
import { validarConfiguracaoEstatica } from "../validacao.mjs";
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

function verificarPortas(ctx, estadoPresente) {
  if (typeof ctx.comandoExiste !== "function" || !ctx.comandoExiste("ss")) {
    return {
      avisos: [
        avisoEtapa(
          "A_PORTAS",
          "O comando ss não está disponível; as portas 80 e 443 não foram conferidas.",
        ),
      ],
      ocupadas: [],
      verificado: false,
    };
  }
  const resultado = ctx.executar("ss", ["-ltn"], { timeout: 10000 });
  if (resultado.status !== 0) {
    return {
      avisos: [avisoEtapa("A_PORTAS", "Não foi possível conferir as portas 80 e 443.")],
      ocupadas: [],
      verificado: false,
    };
  }
  const texto = String(resultado.stdout ?? "");
  const ocupadas = ["80", "443"].filter((porta) => new RegExp(`[:.]${porta}(?:\\s|$)`).test(texto));
  if (ocupadas.length && !estadoPresente) {
    throw falha(
      "E_REDE",
      `As portas ${ocupadas.join(" e ")} já estão em uso antes da instalação.`,
      {
        dica: "Libere as portas 80 e 443 ou remova o serviço que as ocupa.",
        documentacao: "docs/instalador.md#aplicar",
      },
    );
  }
  return { avisos: [], ocupadas, verificado: true };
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
  const portas = verificarPortas(ctx, estadoResultado.presente);
  avisos.push(...portas.avisos);
  acoes.push(
    acao("Revalida distribuição, arquitetura, gerenciador e iniciador", null, false),
    acao("Confere o estado durável e recusa divergência", null, false),
    acao("Confere espaço em disco, memória e portas públicas", null, false),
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
      discoLivreGiB: disco?.livreGiB ?? null,
      modoTeste: Boolean(ctx.modoTeste),
      retomada: Boolean(ctx.retomar),
      desdeEtapa: ctx.desdeEtapa ?? null,
    },
  };
}
