-- Projeta o catálogo dos objetos tocados, sem incluir OIDs locais.
WITH namespace AS (SELECT oid FROM pg_namespace WHERE nspname = @SCHEMA@),
alvos(nome, nova) AS (VALUES ('fila_planilha', false), ('participantes_prova', false),
 ('provas_especificas', false), ('trabalho_eventos', true), ('trabalhos', true)),
retrato AS (
 SELECT nome, nova, c.oid,
  coalesce(c.relkind = 'r' AND c.relpersistence = 'p' AND NOT c.relispartition AND c.reloftype = 0
   AND NOT c.relhasrules AND NOT EXISTS (SELECT FROM pg_inherits WHERE inhparent = c.oid OR inhrelid = c.oid), false) AS comum,
  (SELECT jsonb_agg(jsonb_build_array(a.attname, format_type(a.atttypid,a.atttypmod), a.attnotnull,
   a.attidentity, a.attgenerated, pg_get_expr(d.adbin,d.adrelid)) ORDER BY a.attnum)
   FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
   WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped) AS colunas,
  (SELECT jsonb_agg(jsonb_build_array(k.conname, pg_get_constraintdef(k.oid), k.convalidated) ORDER BY k.conname COLLATE "C")
   FROM pg_constraint k WHERE k.conrelid = c.oid) AS restricoes,
  (SELECT jsonb_agg(jsonb_build_array(pg_get_indexdef(i.indexrelid), i.indisvalid, i.indisready, i.indislive)
    ORDER BY ci.relname COLLATE "C")
   FROM pg_index i JOIN pg_class ci ON ci.oid = i.indexrelid WHERE i.indrelid = c.oid) AS indices
 FROM alvos LEFT JOIN pg_class c ON c.relname = alvos.nome AND c.relnamespace = (SELECT oid FROM namespace)
), enum AS (
 SELECT t.typtype, (SELECT jsonb_agg(e.enumlabel ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid = t.oid) AS rotulos
 FROM pg_type t WHERE t.typname = 'estado_trabalho' AND t.typnamespace = (SELECT oid FROM namespace)
)
SELECT json_build_object(
 'Base', bool_and(CASE WHEN nova THEN oid IS NULL ELSE comum END) AND NOT EXISTS (SELECT FROM enum),
 'Alvo', bool_and(comum) AND (SELECT typtype = 'e' AND rotulos IS NOT NULL FROM enum),
 'SHA256', encode(sha256(convert_to(jsonb_build_array((SELECT rotulos FROM enum),
  jsonb_agg(jsonb_build_array(nome,colunas,restricoes,indices) ORDER BY nome COLLATE "C"))::text, 'UTF8')), 'hex'))
FROM retrato;
