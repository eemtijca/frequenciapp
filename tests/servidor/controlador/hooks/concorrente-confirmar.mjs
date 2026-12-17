// Executa uma reconfiguração concorrente antes da confirmação do instalador.
import cp from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

const perfil = process.env.HOOK_PERFIL;
const destino = process.env.HOOK_DESTINO;
if (!perfil || !destino) throw new Error("HOOK_PERFIL e HOOK_DESTINO são obrigatórios.");

const original = cp.spawnSync;
let intervencao = true;
cp.spawnSync = (comando, argumentos, opcoes = {}) => {
  const administracao =
    Array.isArray(argumentos) &&
    argumentos.some((item) => String(item).endsWith("reconfigurar-rotinas")) &&
    argumentos.includes("--confirmar");
  if (administracao && intervencao && !opcoes.env?.HOOK_FILHO) {
    intervencao = false;
    const concorrente = {
      AGENDA_HABILITADA: "true",
      AGENDA_NOTIFICACOES: "true",
      AGENDA_PLANILHAS: "false",
      AGENDA_INDICADORES: "true",
      BACKUP_PLANILHAS_HABILITADO: "false",
    };
    const resposta = original(process.execPath, argumentos, {
      ...opcoes,
      input: JSON.stringify({ seletores: concorrente, destino }),
      env: { ...(opcoes.env ?? process.env), HOOK_FILHO: "1" },
    });
    if (resposta.error || resposta.signal || resposta.status !== 0) {
      throw new Error(
        `A reconfiguração concorrente falhou: ${resposta.stderr?.toString?.() ?? resposta.status}`,
      );
    }
  }
  return original(comando, argumentos, opcoes);
};
syncBuiltinESMExports();
