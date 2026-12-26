/*
  Warnings:

  - A unique constraint covering the columns `[turma_id,ordem,vigente_desde]` on the table `horarios` will be added. If there are existing duplicate values, this will fail.

*/
-- DropIndex
DROP INDEX "horarios_turma_id_ordem_key";

-- AlterTable
ALTER TABLE "configuracoes" ADD COLUMN     "gerador_para_coordenacao" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "horarios" ADD COLUMN     "vigente_ate" DATE,
ADD COLUMN     "vigente_desde" DATE NOT NULL DEFAULT '0001-01-01 00:00:00 +00:00';

-- CreateTable
CREATE TABLE "planejamentos_semanais" (
    "id" TEXT NOT NULL DEFAULT 'principal',
    "revisao" INTEGER NOT NULL,
    "plano" JSONB NOT NULL,
    "revisao_publicada" INTEGER,
    "inicio_publicado" DATE,
    "atualizado_em" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "planejamentos_semanais_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "horarios_turma_id_ordem_vigente_desde_key" ON "horarios"("turma_id", "ordem", "vigente_desde");
