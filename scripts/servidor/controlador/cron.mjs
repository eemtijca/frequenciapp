// Gera cron e logrotate apenas para a entrada fixa do perfil adotado.
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { exigir, protegido, exclusivo, lerAmbiente, sincronizar, hash } from "./contrato.mjs";
import { formatoConfigurado } from "../backup-compat.mjs";
import { normalizarHorarioCron } from "./horario-cron.mjs";

const CLIENTE_EFETIVO_CRON = "/usr/bin/systemctl";
const UNIDADE_ENTRADA_BACKUP = "frequenciapp-manutencao-backup-entrada.service";
const COMANDO_BACKUP_GO = `${CLIENTE_EFETIVO_CRON} start --wait ${UNIDADE_ENTRADA_BACKUP}`;
const ACAO_BACKUP_LEGADO = "backup-banco";

export function gerarRotinas(p, e = lerAmbiente(p)) {
  const entrada = `${p.prefixo}/executar`;
  const horario = (nome, padrao) => {
    const valor = normalizarHorarioCron(e[nome] ?? padrao);
    exigir(valor !== null, `Horário cron inválido para ${nome}.`);
    return valor;
  };
  const fuso = e.CRON_TZ || e.TZ_APP || "America/Fortaleza";
  exigir(/^[a-zA-Z0-9_+/-]+$/.test(fuso), "Fuso inválido.");
  // A adoção exige conferência explícita do fuso do daemon ou suporte CRON_TZ.
  exigir(
    e.CRON_TZ ? e.CRON_SUPORTA_TZ === "true" : (e.CRON_FUSO_SISTEMA ?? "") === fuso,
    "Confirmar CRON_FUSO_SISTEMA igual a TZ_APP ou CRON_SUPORTA_TZ=true para CRON_TZ.",
  );
  exigir(!e.MAILTO || /^[a-zA-Z0-9@._+,-]+$/.test(e.MAILTO), "MAILTO inválido.");
  const linhas = [
    "# Rotinas estáveis do controlador FrequenciApp.",
    "SHELL=/bin/bash",
    `PATH=${p.path}`,
    `MAILTO=${e.MAILTO ?? ""}`,
  ];
  if (e.CRON_TZ) linhas.push(`CRON_TZ=${fuso}`);
  const adicionar = (flag, padrao, quando, agenda, acao, log) => {
    const valor = e[flag] ?? padrao;
    exigir(["true", "false"].includes(valor), "Habilitação cron inválida.");
    if (valor === "true")
      linhas.push(`${horario(quando, agenda)} root ${entrada} ${acao} >>${p.logs}/${log}.log 2>&1`);
  };
  adicionar("AGENDA_HABILITADA", "true", "AGENDA_HORARIO", "*/5 * * * *", "agenda", "agenda");
  if (formatoConfigurado(p.estado) === "go") {
    // Em formato Go, o cron chama a entrada candidata; o produtor legado
    // nunca é agendado pela entrada estável.
    const valor = e.BACKUP_HABILITADO ?? "true";
    exigir(["true", "false"].includes(valor), "Habilitação cron inválida.");
    if (valor === "true")
      linhas.push(
        `${horario("BACKUP_HORARIO", "30 2 * * *")} root ${COMANDO_BACKUP_GO} >>${p.logs}/backup.log 2>&1`,
      );
  } else {
    adicionar(
      "BACKUP_HABILITADO",
      "true",
      "BACKUP_HORARIO",
      "30 2 * * *",
      ACAO_BACKUP_LEGADO,
      "backup",
    );
  }
  adicionar(
    "BACKUP_PLANILHAS_HABILITADO",
    "true",
    "BACKUP_PLANILHAS_HORARIO",
    "0 3 * * *",
    "backup-planilhas",
    "backup-planilhas",
  );
  adicionar(
    "ATUALIZAR_HABILITADO",
    "false",
    "ATUALIZAR_HORARIO",
    "30 4 * * *",
    "atualizar --agendado",
    "atualizacao",
  );
  if (
    (e.PROXY_MODO || "container") === "container" &&
    e.PROXY_TIPO === "nginx" &&
    (e.TLS_MODO ?? "acme") === "acme"
  )
    linhas.push(
      `${horario("CERTBOT_RENOVAR_HORARIO", "15 2 * * *")} root ${entrada} renovar-certificado >>${p.logs}/certificado.log 2>&1`,
    );
  return {
    cron: linhas.join("\n") + "\n",
    logrotate: `# Logs das entradas estáveis.\n${p.logs}/*.log {\n    weekly\n    rotate 12\n    compress\n    delaycompress\n    missingok\n    notifempty\n    copytruncate\n}\n`,
  };
}

export function verificarBackupDoCron(p, cron, deps = {}) {
  const comandoLegado = `${p.prefixo}/executar ${ACAO_BACKUP_LEGADO}`;
  const produtores = [];
  const corresponde = (linha, comando) => linha === comando || linha?.startsWith(`${comando} `);
  // Reconhece comandos das linhas geradas pelo controlador, não texto em comentários ou variáveis.
  for (const linha of cron.split("\n")) {
    if (linha.trimStart().startsWith("#")) continue;
    const campos = linha.match(/^\s*(\S+(?:[ \t]+\S+){4})[ \t]+root[ \t]+(.+)$/);
    if (!campos) continue;
    const [, horario, comando] = campos;
    const produtor = corresponde(comando, COMANDO_BACKUP_GO)
      ? "go"
      : corresponde(comando, comandoLegado)
        ? "legado"
        : null;
    if (!produtor) continue;
    exigir(
      normalizarHorarioCron(horario) !== null,
      "Horário do cron de backup inválido; nada foi gravado.",
    );
    produtores.push(produtor);
  }
  if (produtores.length === 0) return;
  const formato = formatoConfigurado(p.estado) || "legado";
  exigir(
    produtores.length === 1 && produtores[0] === formato,
    "Cron de backup incompatível com o formato vigente; reconciliação administrativa necessária, nada foi gravado.",
  );
  if (formato === "go") verificarPrecondicoesBackupGo(deps);
}

// A confirmação em formato Go só publica o cron candidato com as mesmas
// pré-condições do caminho direto: systemd efetivo acessível, unidades
// candidatas e instância do notificador carregadas, executável provisionado
// e timers concorrentes comprovadamente parados e não habilitados.
function verificarPrecondicoesBackupGo(deps) {
  const executar =
    deps.executar ||
    ((argumentos) =>
      spawnSync(CLIENTE_EFETIVO_CRON, argumentos, {
        env: { LC_ALL: "C" },
        encoding: "utf8",
        timeout: 10000,
      }));
  const sonda = executar(["show-environment"]);
  exigir(
    sonda.status === 0,
    "O systemd efetivo não está acessível para confirmar o cron Go; nada foi gravado.",
  );
  const mostrar = (nome, propriedades) => {
    const resultado = executar(["show", nome, `--property=${propriedades}`, "--value"]);
    exigir(
      resultado.status === 0,
      `Não foi possível comprovar a unidade ${nome} no systemd efetivo; nada foi gravado.`,
    );
    return String(resultado.stdout ?? "")
      .trim()
      .split("\n")
      .map((linha) => linha.trim())
      .filter(Boolean);
  };
  for (const nome of [UNIDADE_ENTRADA_BACKUP, "frequenciapp-manutencao-backup.service"]) {
    const [carga] = mostrar(nome, "LoadState");
    exigir(
      carga === "loaded",
      `A unidade ${nome} não está carregada no systemd efetivo; nada foi gravado.`,
    );
  }
  const instancia = "frequenciapp-falha@frequenciapp-manutencao-backup.service";
  const [cargaFalha, fragmento] = mostrar(instancia, "LoadState,FragmentPath");
  exigir(
    cargaFalha === "loaded" && fragmento === "/etc/systemd/system/frequenciapp-falha@.service",
    "A instância do notificador não está carregada do fragmento gerenciado; nada foi gravado.",
  );
  const notificador = deps.notificadorCaminho || "/usr/local/libexec/frequenciapp/notificar-falha";
  const info = fs.lstatSync(notificador, { throwIfNoEntry: false });
  exigir(
    info?.isFile() && !info.isSymbolicLink() && (info.mode & 0o111) !== 0,
    "O executável do notificador não está provisionado; nada foi gravado.",
  );
  for (const nome of ["frequenciapp-backup-banco.timer", "frequenciapp-manutencao-backup.timer"]) {
    const [carga, atividade] = mostrar(nome, "LoadState,ActiveState");
    exigir(
      ["inactive", "failed"].includes(atividade) && (carga === "loaded" || carga === "not-found"),
      `O timer ${nome} continua ativo ou não pôde ser comprovado parado; nada foi gravado.`,
    );
    if (carga === "loaded") {
      const habilitado = executar(["is-enabled", nome]);
      const texto = String(habilitado.stdout ?? "").trim();
      exigir(
        ["disabled", "static", "masked"].includes(texto),
        `O timer ${nome} continua habilitado; nada foi gravado.`,
      );
    }
  }
}

export function instalarRotinas(p, args) {
  let plano = false,
    confirmar = false,
    destino = "/etc";
  while (args.length) {
    const n = args.shift();
    if (n === "--plano") plano = true;
    else if (n === "--confirmar") confirmar = true;
    else if (n === "--destino") destino = args.shift();
    else throw new Error("Opção de cron desconhecida.");
  }
  exigir(plano !== confirmar, "Escolher --plano ou --confirmar.");
  protegido(destino, "diretorio");
  const { cron, logrotate } = gerarRotinas(p);
  if (plano) {
    process.stdout.write(cron);
    return;
  }
  verificarBackupDoCron(p, cron);
  for (const sub of ["cron.d", "logrotate.d"]) {
    if (!fs.existsSync(`${destino}/${sub}`)) {
      fs.mkdirSync(`${destino}/${sub}`, { mode: 0o755 });
      sincronizar(destino);
    }
    protegido(`${destino}/${sub}`, "diretorio");
  }
  // Não substituir agendamento antigo implicitamente, inclusive na adoção inicial.
  exclusivo(`${destino}/cron.d/frequenciapp`, Buffer.from(cron));
  exclusivo(`${destino}/logrotate.d/frequenciapp`, Buffer.from(logrotate));
  exclusivo(`${p.dados}/rotinas.json`, {
    versao: 1,
    alvo: p.alvo,
    destino,
    cronSha256: hash(Buffer.from(cron)),
    logrotateSha256: hash(Buffer.from(logrotate)),
  });
  for (const sub of ["cron.d", "logrotate.d"]) {
    fs.chmodSync(`${destino}/${sub}/frequenciapp`, 0o644);
    sincronizar(`${destino}/${sub}/frequenciapp`);
    sincronizar(`${destino}/${sub}`);
  }
  console.log("Cron e logrotate instalados; nenhum serviço foi recarregado.");
}
