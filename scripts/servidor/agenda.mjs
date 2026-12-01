// Preserva a entrada histórica da imagem e delega a agenda exclusivamente a Go.
import { accessSync, constants } from "node:fs";
import { fileURLToPath } from "node:url";

const binario = fileURLToPath(new URL("../../bin/frequenciapp-agenda", import.meta.url));
try {
  accessSync(binario, constants.X_OK);
  // Substitui o processo para preservar o código de saída e a entrega de sinais.
  process.execve(binario, [binario], process.env);
} catch {
  console.error("[agenda] não foi possível executar a agenda Go na imagem.");
  process.exitCode = 1;
}
