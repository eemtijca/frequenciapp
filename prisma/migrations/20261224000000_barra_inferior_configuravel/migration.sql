-- Botões configuráveis da barra inferior móvel por classe de usuário.
-- Nulo usa o conjunto padrão de cada papel.
ALTER TABLE "configuracoes"
  ADD COLUMN "barra_inferior" JSONB;
