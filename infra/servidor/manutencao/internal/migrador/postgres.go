// Confere identidade, catálogo e histórico reais sob as travas da transação.
package migrador

import (
	"context"
	"fmt"
	"strings"
	"time"
)

const iniciar = `
SET search_path = pg_catalog;
SET standard_conforming_strings = on;
SET statement_timeout = '30s';
SET lock_timeout = '5s';
SET idle_in_transaction_session_timeout = '15s';
SET synchronous_commit = on;
SET row_security = off;
BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE;
DO $travas$ BEGIN
 PERFORM pg_catalog.pg_advisory_xact_lock(72707369);
 PERFORM pg_catalog.pg_advisory_xact_lock(727001);
END $travas$;
LOCK TABLE pg_catalog.pg_event_trigger, pg_catalog.pg_namespace IN SHARE MODE;`

func conferirIdentidade(s *sessao, i Identidade) error {
	var o struct {
		Identidade
		Versao                                                   int
		Primario, Socket, UTF8, SemGatilhos, HistoricoCompativel bool
	}
	sql := `SELECT coalesce((SELECT json_build_object(
 'Cluster',(SELECT system_identifier::text FROM pg_control_system()),
 'Banco',current_database(), 'BancoOID',(SELECT oid::text FROM pg_database WHERE datname=current_database()),
 'Schema',nspname,'SchemaOID',n.oid::text,'Usuario',current_user,
 'Versao',current_setting('server_version_num')::int,'UTF8',current_setting('server_encoding')='UTF8',
 'Primario',NOT pg_is_in_recovery(), 'Socket',inet_server_addr() IS NULL,
 'SemGatilhos', NOT EXISTS(SELECT FROM pg_event_trigger WHERE evtenabled <> 'D'),
 'HistoricoCompativel', EXISTS(SELECT FROM pg_class c WHERE c.relnamespace=n.oid AND c.relname='_prisma_migrations'
  AND c.relkind='r' AND c.relpersistence='p' AND NOT c.relispartition AND c.reloftype=0
  AND NOT c.relhasrules AND NOT c.relhastriggers AND NOT c.relforcerowsecurity
  AND NOT EXISTS(SELECT FROM pg_inherits WHERE inhparent=c.oid OR inhrelid=c.oid)
  AND NOT EXISTS(SELECT FROM pg_policy WHERE polrelid=c.oid)
  AND NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid=c.oid AND contype<>'p')
  AND NOT EXISTS(SELECT FROM pg_index WHERE indrelid=c.oid AND (indexprs IS NOT NULL OR indpred IS NOT NULL))
  AND (SELECT count(*)=8 AND bool_and((attname::text, atttypid) IN (
    ('id','varchar'::regtype), ('checksum','varchar'::regtype), ('migration_name','varchar'::regtype),
    ('logs','text'::regtype), ('started_at','timestamptz'::regtype), ('finished_at','timestamptz'::regtype),
    ('rolled_back_at','timestamptz'::regtype), ('applied_steps_count','integer'::regtype)
  ) AND attgenerated='' AND attidentity='')
  FROM pg_attribute WHERE attrelid=c.oid AND attnum>0 AND NOT attisdropped)
  AND row_security_active(c.oid) IS FALSE)
 ) FROM pg_namespace n WHERE nspname=` + literal(i.Schema) + `),'{}');`
	if s.consulta(sql, &o) != nil || o.Identidade != i || o.Versao < 170000 || o.Versao >= 180000 || !o.UTF8 || !o.Primario || !o.Socket || !o.SemGatilhos {
		return ErrDestino
	}
	if !o.HistoricoCompativel {
		return ErrHistorico
	}
	return nil
}

const xidsComTrava = ` FROM pg_catalog.pg_locks WHERE locktype='transactionid' AND mode='ExclusiveLock'
 AND granted AND pid IS DISTINCT FROM pg_catalog.pg_backend_pid()`

func esperarEscritasAnteriores(ctx context.Context, s *sessao) error {
	// PG17 pode liberar RowExclusive de pg_event_trigger antes do commit do
	// CREATE EVENT TRIGGER. O XID permanece, inclusive em transações preparadas.
	prazo := time.Now().Add(5 * time.Second)
	var xids []string
	if e := s.consulta(`SELECT coalesce(json_agg(transactionid::text),'[]')`+xidsComTrava+`;`, &xids); e != nil {
		return e
	}
	if len(xids) == 0 {
		return nil
	}
	for _, xid := range xids {
		if !inteiroPositivo(xid, 32) {
			return ErrSessao
		}
	}
	// As únicas entradas interpoladas são inteiros canônicos validados.
	filtro := ` AND transactionid::text IN ('` + strings.Join(xids, "','") + `')`
	for time.Now().Before(prazo) {
		var livre bool
		if e := s.consulta(`SELECT to_json(NOT EXISTS(SELECT`+xidsComTrava+filtro+`));`, &livre); e != nil {
			return e
		}
		if livre {
			return nil
		}
		select {
		case <-ctx.Done():
			return ErrConcorrencia
		case <-time.After(50 * time.Millisecond):
		}
	}
	return ErrConcorrencia
}

type registro struct {
	Nome, SHA256 string
	Completa     bool
}

func lerHistorico(s *sessao, tabela string, limite int) ([]registro, error) {
	var r []registro
	e := s.consulta(fmt.Sprintf(`SELECT coalesce(json_agg(json_build_object('Nome',migration_name,'SHA256',checksum,'Completa',completa) ORDER BY started_at),'[]')
 FROM (SELECT migration_name,checksum,started_at,
  (rolled_back_at IS NULL AND finished_at IS NOT NULL AND finished_at>=started_at
  AND isfinite(started_at) AND isfinite(finished_at) AND applied_steps_count>0
  AND count(*) OVER(PARTITION BY started_at)=1) AS completa
 FROM ONLY %s ORDER BY started_at LIMIT %d) h;`, tabela, limite), &r)
	if e != nil {
		return nil, ErrHistorico
	}
	return r, nil
}

func confereHistorico(registros []registro, esperadas []Migracao) bool {
	if len(registros) != len(esperadas) {
		return false
	}
	for n, m := range esperadas {
		if registros[n] != (registro{m.Nome, m.SHA256, true}) {
			return false
		}
	}
	return true
}

func imprimirLote(s *sessao, schema string, tabelas []string, transicao, concluida bool) (string, error) {
	if transicao {
		return imprimirTransicao(s, schema, concluida)
	}
	return imprimirTabelas(s, schema, tabelas)
}

func imprimirTabelas(s *sessao, schema string, tabelas []string) (string, error) {
	var o struct {
		SHA256 string
		Valida bool
	}
	nomes := make([]string, len(tabelas))
	for j, nome := range tabelas {
		nomes[j] = "(" + literal(nome) + ")"
	}
	sql := `WITH alvos(nome) AS (VALUES ` + strings.Join(nomes, ",") + `), retrato AS (
 SELECT nome,c.oid,c.relkind='r' AND c.relpersistence='p' AND NOT c.relispartition AND c.reloftype=0
  AND NOT EXISTS(SELECT FROM pg_inherits WHERE inhparent=c.oid OR inhrelid=c.oid) AS valida,
  (SELECT coalesce(jsonb_agg(jsonb_build_array(a.attname, format_type(a.atttypid,a.atttypmod),
   a.attnotnull, a.attidentity::text, a.attgenerated::text, pg_get_expr(d.adbin,d.adrelid)) ORDER BY a.attnum),'[]')
   FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
   WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) AS colunas
 FROM alvos LEFT JOIN pg_class c ON c.relname=alvos.nome AND c.relnamespace=(SELECT oid FROM pg_namespace WHERE nspname=` + literal(schema) + `)
 ) SELECT json_build_object('Valida',bool_and(coalesce(valida,false)),
 'SHA256',encode(sha256(convert_to(jsonb_agg(jsonb_build_array(nome,colunas) ORDER BY nome COLLATE "C")::text,'UTF8')),'hex')) FROM retrato;`
	if s.consulta(sql, &o) != nil || !o.Valida || !hashRE.MatchString(o.SHA256) {
		return "", ErrImpressao
	}
	return o.SHA256, nil
}

func (s *sessao) selecionarSchema(schema string, tabelas []string) error {
	if e := s.confirmar("SET LOCAL search_path = " + id(schema) + ", pg_temp;"); e != nil {
		return e
	}
	condicoes := []string{"pg_catalog.current_schema() = " + literal(schema)}
	for _, nome := range tabelas {
		condicoes = append(condicoes, "pg_catalog.to_regclass("+literal(id(nome))+") = pg_catalog.to_regclass("+literal(id(schema)+"."+id(nome))+")")
	}
	var confere bool
	if s.consulta(`SELECT pg_catalog.to_json(`+strings.Join(condicoes, " AND ")+`);`, &confere) != nil || !confere {
		return ErrDestino
	}
	return nil
}

func inserirHistorico(tabela string, m Migracao) string {
	return fmt.Sprintf(`INSERT INTO %s (id,checksum,finished_at,migration_name,logs,rolled_back_at,started_at,applied_steps_count)
 SELECT pg_catalog.gen_random_uuid()::text,%s,instante,%s,NULL,NULL,instante,1
 FROM (SELECT greatest(pg_catalog.clock_timestamp(),max(started_at)+interval '1 microsecond') AS instante FROM ONLY %s) tempo;`,
		tabela, literal(m.SHA256), literal(m.Nome), tabela)
}
