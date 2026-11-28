-- Deduplicação durável da agenda: uma produção por tipo e janela, mesmo após conclusão.
CREATE UNIQUE INDEX "trabalhos_agenda_uk"
  ON "trabalhos" ("tipo", "chave_idempotencia")
  WHERE "origem" = 'agenda';

-- O preparo mensal reordena abas da mesma planilha compartilhada.
-- Enquanto houver um preparo aberto, nenhum outro pode ser criado.
CREATE UNIQUE INDEX "trabalhos_mensal_aberto_uk"
  ON "trabalhos" ("tipo")
  WHERE "tipo" = 'PLANILHA_MENSAL_PREPARAR'
    AND "estado" IN ('PENDENTE', 'DISPONIVEL', 'EM_EXECUCAO', 'AGUARDANDO', 'CONFERENCIA');
