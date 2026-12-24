-- CreateTable
CREATE TABLE "periodos_letivos" (
    "ano" INTEGER NOT NULL,
    "inicio" DATE NOT NULL,
    "fim" DATE NOT NULL,
    "criado_em" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "periodos_letivos_pkey" PRIMARY KEY ("ano")
);
