// Preserva a entrada histórica da imagem e delega a agenda exclusivamente a Go.
import { spawnSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { fileURLToPath } from "node:url";

const binario = fileURLToPath(new URL("../../bin/frequenciapp-agenda", import.meta.url));
try {
  accessSync(binario, constants.X_OK);
  if (typeof process.execve === "function") {
    // Substitui o processo para preservar o código de saída e a entrega de sinais.
    process.execve(binario, [binario], process.env);
  }
  // Node anterior a 22.15 não possui process.execve; o cron só precisa do código.
  const resultado = spawnSync(binario, [], { stdio: "inherit", env: process.env });
  if (resultado.error) throw resultado.error;
  process.exitCode = resultado.status ?? 1;
} catch {
  console.error("[agenda] não foi possível executar a agenda Go na imagem.");
  process.exitCode = 1;
}
