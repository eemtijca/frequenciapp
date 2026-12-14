// Resolve o mesmo iniciador e serviço de cron antes de provisionar ou publicar a agenda.
import fs from "node:fs";
import path from "node:path";
import { executarEtapa, sobRaiz } from "./contexto.mjs";

export const CAMINHO_CRON = "/etc/cron.d/frequenciapp";
export const SYSTEMCTL_EFETIVO = "/usr/bin/systemctl";

export function iniciadorCron(ctx) {
  const existe = (nome) => ctx.comandoExiste?.(nome);
  if (
    existe("systemctl") &&
    executarEtapa(ctx, SYSTEMCTL_EFETIVO, ["show-environment"], { timeout: 10000 }).status === 0
  ) {
    return "systemd";
  }
  // Um gerenciador systemd inacessível não deve ser confundido com sua ausência.
  if (ctx.deteccao?.iniciador === "systemd" && ctx.deteccao.iniciadorOrigem !== "distro")
    return null;
  const raiz = ctx.raiz ?? "/";
  if (
    ["/run/systemd/system", "/run/systemd/private"].some((p) => fs.existsSync(sobRaiz(raiz, p)))
  ) {
    return null;
  }
  try {
    if (fs.readFileSync(sobRaiz(raiz, "/proc/1/comm"), "utf8").trim() === "systemd") return null;
  } catch (erro) {
    if (erro.code !== "ENOENT") throw erro;
  }
  return existe("rc-service") ? "openrc" : null;
}

export function servicosCron(ctx) {
  const servicos = [];
  if (ctx.comandoExiste?.("cron")) servicos.push("cron");
  if (ctx.comandoExiste?.("crond")) servicos.push("cronie", "crond");
  return servicos;
}

function consultarServicoCron(ctx, iniciador, servico) {
  const executar = (comando, args) =>
    executarEtapa(ctx, comando, args, {
      timeout: 10000,
      env: { LC_ALL: "C" },
    });
  if (iniciador === "systemd") {
    const resposta = executar(SYSTEMCTL_EFETIVO, ["is-active", servico]);
    const estado = resposta.stdout.trim();
    if (!resposta.erro && resposta.status === 0 && estado === "active") {
      const processo = executar(SYSTEMCTL_EFETIVO, [
        "show",
        servico,
        "--property=MainPID",
        "--value",
      ]);
      const pid = processo.stdout.trim();
      if (processo.status === 0 && /^[1-9]\d*$/.test(pid)) return { estado: "ativo", pid };
    } else if (
      !resposta.erro &&
      ((resposta.status === 3 && ["inactive", "failed"].includes(estado)) ||
        (resposta.status === 4 && ["inactive", "unknown"].includes(estado)))
    )
      return { estado: "inativo" };
  } else if (iniciador === "openrc") {
    const existe = executar("rc-service", ["--exists", servico]);
    if (existe.status === 1 && !existe.erro && !existe.stdout && !existe.stderr)
      return { estado: "inativo" };
    if (existe.status === 0) {
      const resultado = executar("rc-service", [servico, "status"]);
      if (resultado.status === 0 && /^\s*(?:\*\s*)?status:\s*started\s*$/m.test(resultado.stdout)) {
        return { estado: "ativo" };
      }
      if (
        !resultado.erro &&
        resultado.status !== 0 &&
        /^\s*(?:\*\s*)?status:\s*stopped\s*$/m.test(resultado.stdout)
      ) {
        return { estado: "inativo" };
      }
    }
  }
  return { estado: "inconclusivo", servico };
}

export function observarCron(ctx, iniciador) {
  if (!iniciador) return { estado: "inconclusivo" };
  // Uma instância carregada pode continuar ativa mesmo fora do PATH atual.
  const servicos = ["cron", "cronie", "crond"].map((servico) =>
    consultarServicoCron(ctx, iniciador, servico),
  );
  const inconclusivo = servicos.find(({ estado }) => estado === "inconclusivo");
  if (inconclusivo) return inconclusivo;
  const ativos = servicos.filter(({ estado }) => estado === "ativo");
  if (!ativos.length) return { estado: "inativo" };
  const identidades =
    iniciador === "systemd" ? new Set(ativos.map(({ pid }) => pid)).size : ativos.length;
  if (identidades !== 1) return { estado: "ambiguo" };
  const ativo = ativos[0];
  if (iniciador !== "systemd") return ativo;
  const caminho = sobRaiz(ctx.raiz ?? "/", `/proc/${ativo.pid}/exe`);
  try {
    const info = fs.statSync(caminho);
    const alvo = fs.readlinkSync(caminho).replace(/ \(deleted\)$/, "");
    if (info.isFile() && ["cron", "crond"].includes(path.basename(alvo))) {
      return { ...ativo, binario: { caminho, dev: info.dev, ino: info.ino } };
    }
  } catch {
    // O processo pode ter terminado ou mudado enquanto era observado.
  }
  return { estado: "inconclusivo", motivo: "executavel" };
}

export function metadadosCronValidos(info, raiz) {
  const dono = raiz === "/" ? 0 : process.getuid();
  return info?.isFile() && info.uid === dono && (info.mode & 0o7777) === 0o644;
}
