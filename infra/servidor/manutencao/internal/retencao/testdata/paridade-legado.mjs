// Produz recibos sintéticos pelo módulo legado e executa somente o oráculo de leitura.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [acao, modulo, local, referencia, agora, produtor] = process.argv.slice(2);
const url = pathToFileURL(modulo).href;
if (acao === "planejar") {
  Date.now = () => Number(agora);
  process.argv = [process.execPath, modulo, "planejar-local", local];
  await import(url);
} else if (acao === "preparar") {
  const { criarRecibo } = await import(url);
  const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const gravar = (dir, nome, bytes) => writeFileSync(join(dir, nome), bytes, { mode: 0o600 });
  const casos = [
    ["20260115T000000Z-00000001", "age", { ambiente: true, ordem: true, origem: true }],
    ["20260115T000000Z-00000002", "gpg", {}],
    ["20260115T000000Z-00000000", "gpg", {}],
    ["20260110T000000Z-00000001", "gpg", {}],
    ["20260201T000000Z-00000001", "gpg", {}],
    ["20260227T000000Z-00000001", "age", { parcial: true }],
    ["20260228T000000Z-00000001", "gpg", { schema: "outro" }],
    ["20260226T000000Z-00000001", "gpg", { divergente: true }],
    ["20260115T000000Z-00000003", "gpg", { remotoGrande: true }],
  ];
  for (const [id, cifra, opcoes] of casos) {
    const base = `frequenciapp-${id}`;
    const dump = `${base}.dump.${cifra}`;
    const nomes = opcoes.ambiente ? [dump, `${base}-ambiente.env.${cifra}`] : [dump];
    const dados = (nome) => `bytes sintéticos de ${nome}\n`;
    for (const nome of nomes) {
      const sidecar = `${sha(dados(nome))}  ${nome}\n`;
      gravar(produtor, nome, dados(nome));
      gravar(produtor, `${nome}.sha256`, sidecar);
      if (!opcoes.parcial || nome !== dump) {
        gravar(local, nome, opcoes.divergente ? "outros bytes sintéticos\n" : dados(nome));
      }
      gravar(local, `${nome}.sha256`, sidecar);
    }
    const schema = opcoes.schema ?? process.env.DATABASE_SCHEMA;
    const banco = process.env.BACKUP_BANCO_VERIFICADO;
    const recibo = criarRecibo(produtor, {
      base,
      em: `${id.slice(0, 4)}-${id.slice(4, 6)}-${id.slice(6, 8)}T00:00:00.000Z`,
      alvo: process.env.SERVIDOR_ALVO_CHAVE,
      banco,
      schema,
      criptografia: cifra,
      remoto: opcoes.remotoGrande ? "falso:copias-" + "x".repeat(20000) : process.env.BACKUP_REMOTO,
      verificadoRemoto: false,
      destinatario: cifra === "age" ? "a".repeat(64) : "A".repeat(40),
      ...(opcoes.origem && {
        sha256Produzido: sha(dados(dump)),
        origem: {
          container: "b".repeat(64),
          cluster: "42",
          banco,
          bancoOid: "43",
          schema,
          schemaOid: "44",
          operacao: "a0000000-0000-0000-0000-000000000001",
        },
      }),
    });
    if (opcoes.ordem) recibo.artefatos.reverse();
    const nome = `${base}.confirmado.json`;
    const bytes = JSON.stringify(recibo) + "\n";
    gravar(referencia, nome, bytes);
    gravar(local, nome, bytes);
  }
  gravar(local, "frequenciapp-20260109T000000Z-00000001.dump.gpg", "órfão sintético\n");
  const base = "frequenciapp-20260108T000000Z-00000001";
  mkdirSync(join(local, base), { mode: 0o700 });
  gravar(join(local, base), `${base}.dump.gpg`, "não é filho direto\n");
} else {
  throw new Error("Ação da fixture inválida.");
}
