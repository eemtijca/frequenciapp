// Compila e provisiona o notificador Go fora do checkout operacional.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { executarEtapa, falha, sobRaiz } from "./contexto.mjs";

export const CAMINHO_NOTIFICADOR = "/usr/local/libexec/frequenciapp/notificar-falha";

function erroNotificador(mensagem, dica) {
  return falha("E_VALIDACAO", mensagem, { dica, documentacao: "docs/instalador.md#agendador" });
}

function verificarCaminho(ctx, destino) {
  const uid = process.geteuid();
  const partes = CAMINHO_NOTIFICADOR.split("/").filter(Boolean).slice(0, -1);
  let diretorio = sobRaiz(ctx.raiz, "/");
  for (const parte of partes) {
    diretorio = path.join(diretorio, parte);
    if (!fs.lstatSync(diretorio, { throwIfNoEntry: false }))
      fs.mkdirSync(diretorio, { mode: 0o755 });
    const info = fs.lstatSync(diretorio);
    if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o022) !== 0) {
      throw erroNotificador("O caminho de instalação do notificador não é protegido.");
    }
  }
  const existente = fs.lstatSync(destino, { throwIfNoEntry: false });
  if (existente && (!existente.isFile() || existente.uid !== uid || existente.nlink !== 1)) {
    throw erroNotificador("O binário existente do notificador não é um arquivo regular protegido.");
  }
  return existente;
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
    if (
      versao.status !== 0 ||
      !/^go version go1\.26\.11 linux\/(amd64|arm64)$/.test(versao.stdout.trim())
    ) {
      throw erroNotificador(
        "O agendador systemd exige o SDK Go 1.26.11 para Linux no PATH do instalador.",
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
  } finally {
    fs.rmSync(temporario, { recursive: true, force: true });
  }
}

export function provisionarNotificador(ctx, conteudo) {
  const destino = sobRaiz(ctx.raiz, CAMINHO_NOTIFICADOR);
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
}
