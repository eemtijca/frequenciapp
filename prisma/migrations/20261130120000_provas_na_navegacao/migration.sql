-- A área de provas específicas começa oculta na navegação. A administração liga quando precisar.
ALTER TABLE "configuracoes"
  ADD COLUMN "provas_na_navegacao" BOOLEAN NOT NULL DEFAULT false;
