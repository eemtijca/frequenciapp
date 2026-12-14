import fs from "node:fs";
import path from "node:path";

// Modela somente o executável associado ao MainPID informado pelo dublê do systemd.
export function criarDaemonCron(raiz, nome = "cron") {
  const binario = path.join(raiz, "bin", nome);
  const proc = path.join(raiz, "proc/707");
  fs.mkdirSync(path.dirname(binario), { recursive: true });
  fs.writeFileSync(binario, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  fs.mkdirSync(proc, { recursive: true });
  fs.symlinkSync(binario, path.join(proc, "exe"));
}
