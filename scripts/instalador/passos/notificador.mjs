// Compila e provisiona o notificador Go fora do checkout operacional.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { executarEtapa, falha, garantirDiretorio, sobRaiz } from "./contexto.mjs";

export const CAMINHO_NOTIFICADOR = "/usr/local/libexec/frequenciapp/notificar-falha";

function erroNotificador(mensagem, dica) {
  return falha("E_VALIDACAO", mensagem, { dica, documentacao: "docs/instalador.md#agendador" });
}

export function versaoGoCompativel(valor) {
  const versao = /^go version go1\.26\.(\d+) linux\/(amd64|arm64)$/.exec(String(valor).trim());
  return Boolean(versao && Number(versao[1]) >= 11);
}

function verificarCaminho(ctx, destino) {
  const uid = process.geteuid();
  const partes = CAMINHO_NOTIFICADOR.split("/").filter(Boolean).slice(0, -1);
  let diretorio = sobRaiz(ctx.raiz, "/");
  try {
    for (const [indice, parte] of partes.entries()) {
      diretorio = path.join(diretorio, parte);
      const info = fs.lstatSync(diretorio, { throwIfNoEntry: false });
      if (!info) {
        garantirDiretorio(diretorio, 0o755);
        continue;
      }
      if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== uid) {
        throw erroNotificador("O caminho de instalação do notificador não é protegido.");
      }
      // Ancestrais compartilhados não são reparados: alterar /usr/local pode
      // afetar outros programas. Só o diretório dedicado do notificador pode
      // ser corrigido de 0700/0750 para 0755.
      if ((info.mode & 0o777) !== 0o755) {
        if (indice !== partes.length - 1) {
          throw erroNotificador("O caminho de instalação do notificador não é protegido.");
        }
        garantirDiretorio(diretorio, 0o755);
      }
    }
    const existente = fs.lstatSync(destino, { throwIfNoEntry: false });
    if (existente && (!existente.isFile() || existente.uid !== uid || existente.nlink !== 1)) {
      throw erroNotificador(
        "O binário existente do notificador não é um arquivo regular protegido.",
      );
    }
    return existente;
  } catch (erro) {
    if (erro?.codigo === "E_VALIDACAO") throw erro;
    throw erroNotificador(
      "Não foi possível preparar o caminho do notificador.",
      "Confira permissões, links simbólicos e o espaço em disco.",
    );
  }
}

export function compilarNotificador(ctx, raizInstalador) {
  const temporario = fs.mkdtempSync(path.join(os.tmpdir(), "frequenciapp-notificador-"));
  try {
    const opcoes = {
      ambienteExclusivo: true,
      env: {
        PATH: ctx.ambienteBase?.PATH ?? "",
        HOME: temporario,
        GOCACHE: path.join(temporario, "cache"),
        TMPDIR: temporario,
        CGO_ENABLED: "0",
        GOENV: "off",
        GOPROXY: "off",
        GOSUMDB: "off",
        GOTOOLCHAIN: "local",
        GOWORK: "off",
      },
    };
    const versao = executarEtapa(ctx, "go", ["version"], { ...opcoes, timeout: 15000 });
    if (versao.status !== 0 || !versaoGoCompativel(versao.stdout)) {
      throw erroNotificador(
        "O agendador systemd exige o SDK Go 1.26.11 ou mais novo dentro de 1.26.",
        "Disponibilize o SDK compatível ou escolha --agendador cron.",
      );
    }
    const saida = path.join(temporario, "notificar-falha");
    const resultado = executarEtapa(
      ctx,
      "go",
      [
        "-C",
        path.join(raizInstalador, "infra/servidor/manutencao"),
        "build",
        "-trimpath",
        "-buildvcs=false",
        "-o",
        saida,
        "./cmd/frequenciapp-notificar-falha",
      ],
      { ...opcoes, timeout: 240000 },
    );
    const gerado = fs.lstatSync(saida, { throwIfNoEntry: false });
    if (
      resultado.status !== 0 ||
      !gerado?.isFile() ||
      gerado.size === 0 ||
      !(gerado.mode & 0o100)
    ) {
      throw erroNotificador(
        "Não foi possível compilar o notificador Go; o agendador não foi alterado.",
      );
    }
    return fs.readFileSync(saida);
  } catch (erro) {
    if (erro?.codigo === "E_VALIDACAO") throw erro;
    throw erroNotificador(
      "Não foi possível preparar o notificador.",
      "Confira o SDK, as permissões e o espaço em disco.",
    );
  } finally {
    fs.rmSync(temporario, { recursive: true, force: true });
  }
}

export function provisionarNotificador(ctx, conteudo) {
  const destino = sobRaiz(ctx.raiz, CAMINHO_NOTIFICADOR);
  try {
    const existente = verificarCaminho(ctx, destino);
    if (
      existente &&
      (existente.mode & 0o7777) === 0o755 &&
      fs.readFileSync(destino).equals(conteudo)
    ) {
      return false;
    }
    ctx.gravarArquivoAtomico(destino, conteudo, { modo: 0o755 });
    return true;
  } catch (erro) {
    if (erro?.codigo === "E_VALIDACAO") throw erro;
    throw erroNotificador(
      "Não foi possível gravar o notificador.",
      "Confira as permissões e o espaço em disco.",
    );
  }
}
