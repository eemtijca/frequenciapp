// Ponte temporária para o caminho antigo: executa a CLI do módulo próprio no mesmo processo.
// Mantida para cron já instalado fora do contêiner continuar válido durante a transição;
// importar este caminho não executa a rotina nem publica nada.
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { conferirPacote } from "../../backup-planilhas/pacote-backup.mjs";
import { configuracaoBackup, executarBackup } from "../../backup-planilhas/backup-externo.mjs";

export { configuracaoBackup, executarBackup };

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    if (process.argv[2] === "--conferir" && process.argv.length === 4) {
      const arquivo = process.argv[3];
      if ((await lstat(arquivo)).size > 66 * 1024 * 1024) throw new Error("Cópia acima do limite.");
      const manifesto = await conferirPacote(await readFile(arquivo), process.env.BACKUP_CHAVE);
      console.log(JSON.stringify({ ok: true, arquivos: manifesto.arquivos.length }));
    } else if (process.argv.length === 2) {
      console.log(JSON.stringify(await executarBackup(configuracaoBackup())));
    } else {
      throw new Error("Argumentos fora do padrão.");
    }
  } catch {
    console.error(
      "Backup não confirmado. Confira configuração, chave, origem e destino. Cópias anteriores foram preservadas.",
    );
    process.exitCode = 1;
  }
}
