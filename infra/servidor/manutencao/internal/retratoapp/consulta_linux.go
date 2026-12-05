// Fixa as únicas consultas do observador e protege a projeção do histórico.
package retratoapp

const sqlObservacao = `
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT json_build_object(
 'Cluster',i.cluster,'Nome',i.banco,'BancoOID',i.banco_oid,
 'Schema',i.schema,'SchemaOID',i.schema_oid,'InicioMicros',i.inicio,
 'DiretorioDados',i.diretorio,'Porta',i.porta::int) AS identidade,
 coalesce(i.cluster=:'cluster' AND i.banco=:'banco' AND i.banco_oid=:'banco_oid'
 AND i.schema=:'schema' AND i.schema_oid=:'schema_oid' AND i.inicio=:'inicio'
 AND i.diretorio=:'diretorio' AND i.porta=:'porta' AND current_user=:'usuario' AND session_user=:'usuario'
 AND current_setting('server_version_num')::int BETWEEN 170000 AND 179999
 AND current_setting('server_encoding')='UTF8' AND current_setting('transaction_read_only')='on'
 AND inet_server_addr() IS NULL AND NOT pg_is_in_recovery()
 AND EXISTS(SELECT FROM pg_roles WHERE rolname=current_user AND NOT rolsuper AND NOT rolreplication AND NOT rolbypassrls
  AND NOT rolcreaterole AND NOT rolcreatedb)
 AND EXISTS(SELECT FROM pg_class c WHERE c.relnamespace=i.schema_oid::oid AND c.relname='_prisma_migrations'
  AND c.relkind='r' AND c.relpersistence='p' AND NOT c.relispartition AND c.reloftype=0
  AND NOT c.relhasrules AND NOT c.relhastriggers AND NOT c.relforcerowsecurity AND NOT row_security_active(c.oid)
  AND NOT has_table_privilege(c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
  AND NOT EXISTS(SELECT FROM pg_inherits WHERE inhparent=c.oid OR inhrelid=c.oid)
  AND NOT EXISTS(SELECT FROM pg_policy WHERE polrelid=c.oid)
  AND (SELECT count(*)=8 AND bool_and((attname::text,atttypid) IN (
   ('id','varchar'::regtype), ('checksum','varchar'::regtype), ('migration_name','varchar'::regtype),
   ('logs','text'::regtype), ('started_at','timestamptz'::regtype), ('finished_at','timestamptz'::regtype),
   ('rolled_back_at','timestamptz'::regtype), ('applied_steps_count','integer'::regtype)
  ) AND attgenerated='' AND attidentity='') FROM pg_attribute WHERE attrelid=c.oid AND attnum>0 AND NOT attisdropped)
 ), false) AS valida
FROM (
 SELECT (SELECT system_identifier::text FROM pg_control_system()) AS cluster,
  current_database() AS banco,(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS banco_oid,
  n.nspname AS schema,n.oid::text AS schema_oid,
  (extract(epoch FROM pg_postmaster_start_time())*1000000)::bigint::text AS inicio,
  current_setting('data_directory') AS diretorio,current_setting('port') AS porta
 FROM pg_namespace n WHERE n.nspname=:'schema'
) i
\gset
\if :valida
\echo :identidade
SELECT coalesce(json_agg(json_build_object('Nome',migration_name,'SHA256',checksum,'Completa',completa)
 ORDER BY started_at,id COLLATE "C"),'[]')
FROM (
 SELECT id,migration_name,checksum,started_at,
  coalesce(rolled_back_at IS NULL AND finished_at IS NOT NULL AND finished_at>=started_at
   AND isfinite(started_at) AND isfinite(finished_at) AND applied_steps_count>0
   AND count(*) OVER(PARTITION BY started_at)=1,false) AS completa
 FROM ONLY :"schema"._prisma_migrations ORDER BY started_at,id COLLATE "C" LIMIT :limite
) h;
\endif
ROLLBACK;
`
