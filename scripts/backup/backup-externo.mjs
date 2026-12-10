// Ponte temporária para o caminho antigo: delega a CLI ao módulo próprio em backup-planilhas/.
// Mantida para cron já instalado fora do contêiner continuar válido durante a transição.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const destino = fileURLToPath(
  new URL("../../backup-planilhas/backup-externo.mjs", import.meta.url),
);
const resultado = spawnSync(process.execPath, [destino, ...process.argv.slice(2)], {
  stdio: "inherit",
});
process.exitCode = resultado.status ?? 1;
