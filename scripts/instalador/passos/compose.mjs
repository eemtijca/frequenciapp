// Etapa de Compose: valida a configuração, sobe a pilha e adota a identidade.
import fs from "node:fs";
import path from "node:path";
import { acao, avisoEtapa, executarEtapa, falha, lerEnv } from "./contexto.mjs";
import { estagioCronDeclarado } from "./agendador.mjs";

export const id = "compose";
export const titulo = "Monta, valida e sobe a pilha";
export const limiteSegundos = 1800;

function script(ctx, nome) {
  return path.join(ctx.caminhos.appDir, "scripts", "servidor", nome);
}

function compose(ctx, argumentos, opcoes = {}) {
  return executarEtapa(ctx, "bash", [script(ctx, "compose.sh"), ...argumentos], {
    timeout: opcoes.timeout ?? 1800000,
  });
}

function lerServicos(texto) {
  const servicos = [];
  const bruto = String(texto ?? "").trim();
  if (!bruto) return servicos;
  if (bruto.startsWith("[")) {
    try {
      const lista = JSON.parse(bruto);
      if (Array.isArray(lista)) return lista;
    } catch {
      return servicos;
    }
  }
  for (const linha of bruto.split(/\r?\n/)) {
    if (!linha.trim()) continue;
    try {
      servicos.push(JSON.parse(linha));
    } catch {
      // Linhas que não são JSON são ignoradas.
    }
  }
  return servicos;
}

function pilhaSaudavel(ctx) {
  const resultado = compose(ctx, ["ps", "--format", "json"], { timeout: 60000 });
  if (resultado.status !== 0) return { saudavel: false, servicos: [] };
  const servicos = lerServicos(resultado.stdout);
  const porServico = new Map(servicos.map((item) => [item.Service ?? item.service, item]));
  const app = porServico.get("app");
  const banco = porServico.get("db");
  const proxy = porServico.get(ctx.configuracao.proxy);
  const emExecucao = (item) => item && /running/i.test(String(item.State ?? item.Status ?? ""));
  const saudavel =
    Boolean(app && banco && proxy) &&
    emExecucao(app) &&
    emExecucao(banco) &&
    emExecucao(proxy) &&
    /healthy/i.test(String(app.Health ?? ""));
  return { saudavel, servicos };
}

function hashProxy(ctx) {
  const servico = ctx.configuracao.proxy;
  const resultado = compose(ctx, ["config", "--hash", servico], { timeout: 120000 });
  const combinacao = new RegExp(`^${servico} ([a-f0-9]{64})$`).exec(resultado.stdout.trim());
  if (resultado.status !== 0 || !combinacao) {
    throw falha("E_COMPOSE", "Não foi possível conferir a configuração efetiva do proxy.", {
      dica: "Confira o Compose e os arquivos de ambiente antes de retomar.",
      documentacao: "docs/instalador.md#retomada",
    });
  }
  return combinacao[1];
}

function proxyConferido(ctx, servicos, hash) {
  const proxies = servicos.filter((item) => item.Service === ctx.configuracao.proxy);
  return (
    proxies.length === 1 &&
    proxies.every(
      (item) =>
        item.Project === ctx.caminhos.projetoCompose &&
        String(item.Labels ?? "")
          .split(",")
          .includes(`com.docker.compose.config-hash=${hash}`),
    )
  );
}

function conferirIdentidade(ctx, adotar) {
  const argumentos = adotar ? ["--adotar", "--confirmar"] : ["--conferir"];
  const resultado = executarEtapa(ctx, "bash", [script(ctx, "identidade.sh"), ...argumentos], {
    timeout: 120000,
  });
  return resultado.status === 0;
}

function ajustarProprietarioIdentidade(ctx) {
  if (ctx.uid !== 0 || ctx.modoTeste) return false;
  const usuario = ctx.usuarioServico;
  const uid = executarEtapa(ctx, "id", ["-u", usuario], { timeout: 10000 });
  const gid = executarEtapa(ctx, "id", ["-g", usuario], { timeout: 10000 });
  if (uid.status !== 0 || gid.status !== 0) return false;
  const numeroUid = Number(String(uid.stdout).trim());
  const numeroGid = Number(String(gid.stdout).trim());
  if (!Number.isFinite(numeroUid) || !Number.isFinite(numeroGid)) return false;
  const informacao = fs.statSync(ctx.caminhos.identidade);
  if (informacao.uid === numeroUid && informacao.gid === numeroGid) return false;
  const resultado = executarEtapa(
    ctx,
    "chown",
    [`${numeroUid}:${numeroGid}`, ctx.caminhos.identidade],
    { timeout: 30000 },
  );
  if (resultado.status !== 0) {
    throw falha("E_VALIDACAO", "Não foi possível ajustar o proprietário da identidade.", {
      dica: "Confira a conta de implantação e a permissão de root.",
      documentacao: "docs/instalador.md#segurança",
      saida: 5,
    });
  }
  return true;
}

function servicoAppEfetivo(ctx) {
  const ambiente = new Map();
  for (const caminho of [ctx.caminhos.appEnv, ctx.caminhos.opsEnv]) {
    try {
      for (const [chave, valor] of lerEnv(fs.readFileSync(caminho, "utf8")).mapa) {
        ambiente.set(chave, valor);
      }
    } catch {
      // A ausência do arquivo será recusada pela validação renderizada abaixo.
    }
  }
  const servico = ambiente.get("SERVIDOR_SERVICO_APP") || "app";
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(servico)) {
    throw falha(
      "E_VALIDACAO",
      "O nome do serviço da aplicação nos arquivos de ambiente é inválido.",
      {
        dica: "Corrija SERVIDOR_SERVICO_APP no ops.env antes de repetir.",
        documentacao: "docs/instalador.md#agendador",
      },
    );
  }
  return servico;
}

function conferirMigracaoNaPartidaFinal(ctx) {
  const servico = servicoAppEfetivo(ctx);
  const resultado = compose(ctx, ["config", "--format", "json"], { timeout: 120000 });
  let modelo = null;
  if (resultado.status === 0) {
    try {
      modelo = JSON.parse(resultado.stdout);
    } catch {
      modelo = null;
    }
  }
  if (!modelo || typeof modelo !== "object" || Array.isArray(modelo)) {
    throw falha(
      "E_COMPOSE",
      "Não foi possível ler a configuração renderizada do Compose para o estágio final.",
      {
        dica: "Confira app.env, ops.env e os arquivos Compose do checkout.",
        documentacao: "docs/instalador.md#aplicar",
      },
    );
  }
  const servicos = modelo.services;
  const ambiente =
    servicos && typeof servicos === "object" && !Array.isArray(servicos)
      ? servicos[servico]?.environment
      : null;
  const valor =
    ambiente && typeof ambiente === "object" && Object.hasOwn(ambiente, "MIGRAR_NA_PARTIDA")
      ? ambiente.MIGRAR_NA_PARTIDA
      : null;
  if (typeof valor !== "string" || valor !== "false") {
    throw falha(
      "E_VALIDACAO",
      `O Compose efetivo exige MIGRAR_NA_PARTIDA=false no serviço ${servico} antes de recriar a aplicação.`,
      {
        dica: "Reconcilie app.env e ops.env para que o serviço da aplicação não migre na partida.",
        documentacao: "docs/instalador.md#agendador",
      },
    );
  }
}

export function executar(ctx) {
  const acoes = [];
  const avisos = [];
  if (estagioCronDeclarado(ctx) === "final") {
    conferirMigracaoNaPartidaFinal(ctx);
  }
  const validacao = compose(ctx, ["config", "--quiet"], { timeout: 120000 });
  if (validacao.status !== 0) {
    throw falha("E_COMPOSE", "A configuração do Compose não é válida.", {
      dica: "Confira app.env, ops.env e os arquivos Compose do checkout.",
      documentacao: "docs/instalador.md#aplicar",
    });
  }
  acoes.push(acao("Valida a configuração do Compose", "docker compose config --quiet", false));
  if (ctx.naoIniciar) {
    avisos.push(
      avisoEtapa(
        "A_NAO_INICIAR",
        "A pilha não foi iniciada por causa de --nao-iniciar; a configuração foi validada.",
        "docs/instalador.md#aplicar",
      ),
    );
    return {
      estado: "concluida",
      acoes,
      avisos,
      detalhes: { semMudancas: true, pilhaIniciada: false, identidadeAdotada: false },
    };
  }
  const antes = pilhaSaudavel(ctx);
  let iniciou = false;
  if (!antes.saudavel || ctx.forcar) {
    const resultado = compose(ctx, ["up", "-d", "--remove-orphans"], { timeout: 1800000 });
    if (resultado.status !== 0) {
      throw falha("E_COMPOSE", "Não foi possível subir a pilha do Compose.", {
        dica: "Confira o log dos containers, a imagem e o banco.",
        documentacao: "docs/instalador.md#aplicar",
      });
    }
    iniciou = true;
    acoes.push(acao("Sobe a pilha com o Compose", "docker compose up -d --remove-orphans", true));
  } else {
    // A saúde e o ops.env não comprovam o mount nem o ambiente do container existente.
    const hash = hashProxy(ctx);
    if (!proxyConferido(ctx, antes.servicos, hash)) {
      const argumentos = ["up", "-d", "--no-deps", ctx.configuracao.proxy];
      const resultado = compose(ctx, argumentos);
      if (resultado.status !== 0 || !proxyConferido(ctx, pilhaSaudavel(ctx).servicos, hash)) {
        throw falha("E_COMPOSE", "Não foi possível reconciliar a configuração do proxy.", {
          dica: "Confira o container do proxy e retome a etapa compose.",
          documentacao: "docs/instalador.md#retomada",
        });
      }
      iniciou = true;
      acoes.push(
        acao(
          "Reconcilia somente o proxy com o Compose",
          `docker compose ${argumentos.join(" ")}`,
          true,
        ),
      );
    } else {
      acoes.push(acao("A pilha está saudável e o proxy já está atualizado", null, false));
    }
  }
  const identidadeExiste = fs.existsSync(ctx.caminhos.identidade);
  let identidadeAdotada = false;
  if (!identidadeExiste) {
    if (!conferirIdentidade(ctx, true)) {
      throw falha("E_COMPOSE", "Não foi possível adotar a identidade operacional da pilha.", {
        dica: "Confira os containers, volumes e labels do projeto.",
        documentacao: "docs/instalador.md#aplicar",
      });
    }
    identidadeAdotada = true;
    acoes.push(
      acao("Adota a identidade operacional da pilha", "identidade.sh --adotar --confirmar", true),
    );
    if (ajustarProprietarioIdentidade(ctx)) {
      acoes.push(
        acao(
          `Ajusta a identidade para a conta ${ctx.usuarioServico}`,
          `chown ${ctx.usuarioServico}:${ctx.usuarioServico} identidade.json`,
          true,
        ),
      );
    }
  } else if (!conferirIdentidade(ctx, false)) {
    throw falha("E_VALIDACAO", "A identidade operacional da pilha divergiu do registro.", {
      dica: "Revise containers, volumes e labels antes de continuar.",
      documentacao: "docs/instalador.md#aplicar",
    });
  } else {
    if (ajustarProprietarioIdentidade(ctx)) {
      acoes.push(
        acao(
          `Ajusta a identidade para a conta ${ctx.usuarioServico}`,
          `chown ${ctx.usuarioServico}:${ctx.usuarioServico} identidade.json`,
          true,
        ),
      );
    }
    acoes.push(acao("A identidade operacional já está conferida", null, false));
  }
  return {
    estado: "concluida",
    acoes,
    avisos,
    detalhes: {
      semMudancas: !iniciou && !identidadeAdotada,
      pilhaIniciada: true,
      identidadeAdotada,
      projeto: ctx.caminhos.projetoCompose,
    },
  };
}
