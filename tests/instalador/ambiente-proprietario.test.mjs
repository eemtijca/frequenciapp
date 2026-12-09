// Confere a troca de proprietário do marcador de formato para a conta de serviço.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { ajustarProprietario } from "../../scripts/instalador/passos/ambiente.mjs";

const DIRETORIOS = [];
after(() => {
  for (const diretorio of DIRETORIOS) fs.rmSync(diretorio, { recursive: true, force: true });
});

test("marcador criado pelo instalador é entregue à conta de serviço", () => {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "frequenciapp-formato-"));
  DIRETORIOS.push(raiz);
  const arquivo = path.join(raiz, "formato-backup.json");
  fs.writeFileSync(arquivo, '{"versao":1,"formato":"legado"}\n', { mode: 0o600 });
  const chamadas = [];
  const ctx = {
    modoTeste: false,
    uid: 0,
    usuarioServico: "frequenciapp",
    executar(comando, argumentos) {
      chamadas.push([comando, ...argumentos]);
      if (comando === "id") return { status: 0, stdout: "4242\n", stderr: "" };
      if (comando === "chown") return { status: 0, stdout: "", stderr: "" };
      return { status: 1, stdout: "", stderr: "" };
    },
  };
  assert.equal(ajustarProprietario(ctx, arquivo), true);
  assert.deepEqual(chamadas, [
    ["id", "-u", "frequenciapp"],
    ["id", "-g", "frequenciapp"],
    ["chown", "4242:4242", arquivo],
  ]);
});

test("marcador já pertencente à conta de serviço não recebe chown", () => {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "frequenciapp-formato-"));
  DIRETORIOS.push(raiz);
  const arquivo = path.join(raiz, "formato-backup.json");
  fs.writeFileSync(arquivo, '{"versao":1,"formato":"legado"}\n', { mode: 0o600 });
  const info = fs.statSync(arquivo);
  const ctx = {
    modoTeste: false,
    uid: 0,
    usuarioServico: "frequenciapp",
    executar(comando, argumentos) {
      assert.equal(comando, "id");
      return {
        status: 0,
        stdout: `${argumentos[0] === "-u" ? info.uid : info.gid}\n`,
        stderr: "",
      };
    },
  };
  assert.equal(ajustarProprietario(ctx, arquivo), false);
});
