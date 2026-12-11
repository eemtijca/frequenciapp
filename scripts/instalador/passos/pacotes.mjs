// Etapa de pacotes: instala apenas o que falta ou está abaixo da versão mínima.
import { comandoInstalacao } from "../pacotes.mjs";
import { acao, avisoEtapa, comRetentativas, falha, executarEtapa } from "./contexto.mjs";

export const id = "pacotes";
export const titulo = "Instala os pacotes e utilitários que faltam";
export const limiteSegundos = 1800;

const BASE = new Set([
  "bash",
  "curl",
  "ca-certificates",
  "git",
  "jq",
  "openssl",
  "tar",
  "gzip",
  "flock",
  "sha256sum",
  "cron",
  "strings",
]);

function pacotesNecessarios(ctx) {
  const necessarios = new Set(BASE);
  if (ctx.configuracao.criptografia === "age") necessarios.add("age");
  else necessarios.add("gpg");
  if (ctx.configuracao.destino || ctx.configuracao.configRclone) necessarios.add("rclone");
  return necessarios;
}

function reauditar(ctx) {
  if (typeof ctx.auditarPacotes === "function") {
    return ctx.auditarPacotes({
      familia: ctx.deteccao.familia,
      gerenciador: ctx.deteccao.gerenciador,
      executar: ctx.executar,
      comandoExiste: ctx.comandoExiste,
    });
  }
  return ctx.auditoria;
}

function argumentosInstalacao(gerenciador, nomes, reinstalar) {
  if (gerenciador === "apt") {
    return [
      "install",
      "-y",
      "--no-install-recommends",
      ...(reinstalar ? ["--reinstall"] : []),
      ...nomes,
    ];
  }
  if (gerenciador === "dnf") {
    return [reinstalar ? "reinstall" : "install", "-y", ...nomes];
  }
  if (gerenciador === "pacman") {
    return ["-S", "--needed", "--noconfirm", ...nomes];
  }
  if (gerenciador === "zypper") {
    return [
      "--non-interactive",
      reinstalar ? "install" : "install",
      "--no-recommends",
      "--auto-agree-with-licenses",
      ...nomes,
    ];
  }
  if (gerenciador === "apk") {
    return ["add", "--no-cache", ...nomes];
  }
  return null;
}

function binarioGerenciador(gerenciador) {
  return (
    {
      apt: "apt-get",
      dnf: "dnf",
      pacman: "pacman",
      zypper: "zypper",
      apk: "apk",
    }[gerenciador] ?? null
  );
}

function atualizarIndice(ctx, gerenciador) {
  if (gerenciador === "apt") {
    const resultado = executarEtapa(ctx, "apt-get", ["update", "-qq"], {
      timeout: 600000,
      env: { DEBIAN_FRONTEND: "noninteractive" },
    });
    return resultado.status === 0;
  }
  if (gerenciador === "zypper") {
    const resultado = executarEtapa(ctx, "zypper", ["--non-interactive", "refresh"], {
      timeout: 600000,
    });
    return resultado.status === 0;
  }
  if (gerenciador === "pacman") {
    const resultado = executarEtapa(ctx, "pacman", ["-Sy"], { timeout: 600000 });
    return resultado.status === 0;
  }
  return true;
}

function servicoCronAtivo(ctx, servico) {
  const resultado = executarEtapa(ctx, "systemctl", ["is-active", servico], { timeout: 10000 });
  return resultado.status === 0 && String(resultado.stdout ?? "").trim() === "active";
}

// Logo após instalar o pacote de cron, o serviço correspondente precisa estar
// ativo antes de qualquer etapa posterior tocar a pilha. Sem systemd em
// execução, o caminho é o OpenRC via rc-service.
function garantirDaemonCronAtivo(ctx) {
  if (typeof ctx.comandoExiste !== "function") return;
  const servicos = [];
  if (ctx.comandoExiste("cron")) servicos.push("cron");
  if (ctx.comandoExiste("crond")) servicos.push("cronie", "crond");
  const erro = () =>
    falha(
      "E_VALIDACAO",
      "O pacote de cron foi instalado, mas nenhum serviço correspondente ficou ativo.",
      {
        dica: "Ative o serviço de cron do host (cron, crond ou cronie) antes de repetir o comando.",
        documentacao: "docs/instalador.md#agendador",
      },
    );
  if (!servicos.length) throw erro();
  if (ctx.comandoExiste("systemctl")) {
    const sonda = executarEtapa(ctx, "systemctl", ["show-environment"], { timeout: 10000 });
    if (sonda.status === 0) {
      for (const servico of servicos) {
        if (servicoCronAtivo(ctx, servico)) return;
        const ativacao = executarEtapa(ctx, "systemctl", ["enable", "--now", servico], {
          timeout: 60000,
        });
        if (ativacao.status === 0 && servicoCronAtivo(ctx, servico)) return;
      }
      throw erro();
    }
  }
  if (ctx.comandoExiste("rc-service")) {
    const iniciado = (servico) => {
      const resultado = executarEtapa(ctx, "rc-service", [servico, "status"], { timeout: 10000 });
      return String(resultado.stdout ?? "").includes("started");
    };
    for (const servico of servicos) {
      if (iniciado(servico)) return;
      const ativacao = executarEtapa(ctx, "rc-service", [servico, "start"], { timeout: 60000 });
      if (ativacao.status === 0 && iniciado(servico)) return;
    }
    throw erro();
  }
  throw erro();
}

export function executar(ctx) {
  const auditoria = reauditar(ctx);
  if (!auditoria) {
    throw falha("E_PACOTE", "A auditoria de pacotes não pôde ser concluída.", {
      dica: "Confira o gerenciador de pacotes e repita o aplicar.",
      documentacao: "docs/instalador.md#auditoria-de-pacotes",
    });
  }
  const necessarios = pacotesNecessarios(ctx);
  const selecionados = auditoria.pacotes.filter(
    (pacote) => necessarios.has(pacote.pacote) && !["docker", "compose"].includes(pacote.pacote),
  );
  const forcar = Boolean(ctx.forcarPacotes);
  const instalar = selecionados.filter(
    (pacote) => forcar || pacote.acao === "instalar" || pacote.acao === "atualizar",
  );
  const acoes = [];
  const avisos = [...(auditoria.avisos ?? [])];
  if (!instalar.length) {
    acoes.push(acao("Nenhum pacote obrigatório precisa ser instalado ou atualizado", null, false));
    return {
      estado: "concluida",
      acoes,
      avisos,
      detalhes: {
        semMudancas: true,
        gerenciador: auditoria.gerenciador,
        resumo: auditoria.resumo,
      },
    };
  }

  const gerenciador = auditoria.gerenciador;
  const binario = binarioGerenciador(gerenciador);
  const argumentos = argumentosInstalacao(
    gerenciador,
    instalar.map((pacote) => pacote.nome),
    forcar,
  );
  if (!binario || !argumentos) {
    throw falha("E_PACOTE", "O gerenciador de pacotes não é suportado pelo aplicar.", {
      dica: "Use uma distribuição Tier 1 ou Tier 2 da matriz do instalador.",
      documentacao: "docs/instalador.md#distribuições-e-repositórios",
    });
  }
  acoes.push(
    acao(
      `Atualiza o índice do ${gerenciador} antes de instalar`,
      gerenciador === "apt"
        ? "apt-get update -qq"
        : gerenciador === "zypper"
          ? "zypper --non-interactive refresh"
          : gerenciador === "pacman"
            ? "pacman -Sy"
            : null,
      true,
    ),
  );
  for (const pacote of instalar) {
    acoes.push(
      acao(`Instala o pacote ${pacote.nome}`, comandoInstalacao(gerenciador, [pacote.nome]), true),
    );
  }

  const atualizou = comRetentativas(ctx, () => atualizarIndice(ctx, gerenciador));
  if (!atualizou) {
    throw falha("E_PACOTE", "Falha ao atualizar o índice do gerenciador de pacotes.", {
      dica: "Confira a rede e o repositório da distribuição.",
      documentacao: "docs/instalador.md#auditoria-de-pacotes",
    });
  }
  const resultado = comRetentativas(ctx, () =>
    executarEtapa(ctx, binario, argumentos, {
      timeout: 1800000,
      env: gerenciador === "apt" ? { DEBIAN_FRONTEND: "noninteractive" } : {},
    }),
  );
  if (!resultado || resultado.status !== 0) {
    throw falha("E_PACOTE", "Falha ao instalar os pacotes obrigatórios.", {
      dica: "Confira a saída do gerenciador, a rede e o espaço em disco.",
      documentacao: "docs/instalador.md#auditoria-de-pacotes",
    });
  }
  if (instalar.some((pacote) => pacote.pacote === "cron")) {
    garantirDaemonCronAtivo(ctx);
  }
  if (forcar) {
    avisos.push(
      avisoEtapa(
        "A_PACOTES_FORCADOS",
        "A reinstalação explícita de pacotes foi solicitada com --forcar-pacotes.",
        "docs/instalador.md#auditoria-de-pacotes",
      ),
    );
  }
  return {
    estado: "concluida",
    acoes,
    avisos,
    detalhes: {
      semMudancas: false,
      gerenciador,
      instalados: instalar.map((pacote) => pacote.nome),
      resumo: auditoria.resumo,
    },
  };
}
