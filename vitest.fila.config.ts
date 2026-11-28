// Configuração do ensaio de integração da fila com PostgreSQL e Redis exclusivos da rodada.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const raiz = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/integracao/fila/**/*.test.ts"],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 60_000,
    globalSetup: [path.resolve(raiz, "tests/integracao/fila/global-setup.ts")],
  },
  resolve: {
    alias: {
      "@": path.resolve(raiz, "src"),
    },
  },
});
