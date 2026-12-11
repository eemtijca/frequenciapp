// Resolve o mesmo iniciador e serviço de cron antes de provisionar ou publicar a agenda.
import fs from "node:fs";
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

export function consultarServicoCron(ctx, iniciador, servico) {
  if (iniciador === "systemd") {
    const resultado = executarEtapa(ctx, SYSTEMCTL_EFETIVO, ["is-active", servico], {
      timeout: 10000,
    });
    return resultado.status === 0 && resultado.stdout.trim() === "active";
  }
  if (iniciador === "openrc") {
    const resultado = executarEtapa(ctx, "rc-service", [servico, "status"], { timeout: 10000 });
    return resultado.status === 0 && /^\s*(?:\*\s*)?status:\s*started\s*$/m.test(resultado.stdout);
  }
  return false;
}

export function servicosCronAtivos(ctx, iniciador) {
  if (!iniciador) return [];
  // A instância carregada pode continuar ativa mesmo fora do PATH atual.
  return ["cron", "cronie", "crond"].filter((servico) =>
    consultarServicoCron(ctx, iniciador, servico),
  );
}

export function metadadosCronValidos(info, raiz) {
  const dono = raiz === "/" ? 0 : process.getuid();
  return info?.isFile() && info.uid === dono && (info.mode & 0o7777) === 0o644;
}
