//go:build integration

// Mede o lote fixado no PostgreSQL descartável sem produzir qualificação.
package compose

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

const (
	baseDDLQA = "39eec61e86f505fc21a894b0f7ddb6006ab2f119"
	alvoDDLQA = "c9ec456829188b4dbc12f15814eeef6ff4b8c5a6"
	// SHA-256 da lista nome/checksum dos 57 blobs de prisma/migrations em alvoDDLQA.
	inventarioDDLQA     = "3a772248f77dbaf797c09b827dc684db9223a322498a183f84842894ef47c46f"
	inventarioBaseDDLQA = "98817fa00e099dd00c3e86dafb50907855b77aeddf747ebf5fae801477df48de"
	anterioresDDLQA     = 53
	baseMedidaDDLQA     = "53|f|f|0|1"
	alvoMedidoDDLQA     = "57|t|t|2|1"
	// MAINTAIN permite as travas de catálogo do migrador, sem tornar o papel superusuário.
	permissoesDDLQA = `GRANT CREATE ON SCHEMA public TO ensaio;
GRANT MAINTAIN ON pg_catalog.pg_event_trigger, pg_catalog.pg_namespace, pg_catalog.pg_class, pg_catalog.pg_type TO ensaio;`
	sqlMedirDDLQA = `SELECT (SELECT count(*) FROM public._prisma_migrations),
 to_regclass('public.trabalhos') IS NOT NULL, to_regclass('public.trabalhos_mensal_aberto_uk') IS NOT NULL,
 (SELECT count(*) FROM pg_attribute WHERE attnum > 0 AND NOT attisdropped AND
  ((attrelid='public.participantes_prova'::regclass AND attname='latitude') OR
   (attrelid='public.provas_especificas'::regclass AND attname='rota_ordem'))),
 (SELECT count(*) FROM public.series WHERE nome='QA testemunha Go' AND ordem=1),
 (SELECT encode(sha256(convert_to(string_agg(migration_name || ' ' || checksum || chr(10), '' ORDER BY started_at),'UTF8')),'hex')
 FROM public._prisma_migrations WHERE finished_at >= started_at AND rolled_back_at IS NULL AND applied_steps_count=1);`
)

var nomeSQLDDLQA = regexp.MustCompile(`^[0-9]{14}_[a-z0-9_]+\.sql$`)

func (i identidadeSocketQA) identidadeDDL() migrador.Identidade {
	return migrador.Identidade{Cluster: i.Cluster, Banco: i.Banco, BancoOID: i.BancoOID, Schema: "public", SchemaOID: i.SchemaOID, Usuario: "ensaio"}
}

// Lê exclusivamente os blobs fixados, sem executar SQL.
func carregarDDLQA(pasta string) (migrador.Pedido, error) {
	entradas, err := os.ReadDir(pasta)
	if err != nil || len(entradas) != anterioresDDLQA+4 {
		return migrador.Pedido{}, migrador.ErrLote
	}
	p := migrador.Pedido{Base: baseDDLQA, Alvo: alvoDDLQA, Aprovacao: migrador.Aprovacao{
		Base: baseDDLQA, Alvo: alvoDDLQA,
	}}
	var inventario strings.Builder
	for n, entrada := range entradas {
		if !entrada.Type().IsRegular() || !nomeSQLDDLQA.MatchString(entrada.Name()) {
			return migrador.Pedido{}, migrador.ErrLote
		}
		b, err := os.ReadFile(filepath.Join(pasta, entrada.Name()))
		if err != nil || len(b) == 0 || len(b) > 128<<10 {
			return migrador.Pedido{}, migrador.ErrLote
		}
		nome := strings.TrimSuffix(entrada.Name(), ".sql")
		m := migrador.Migracao{Nome: nome, SHA256: shaQA(b)}
		fmt.Fprintf(&inventario, "%s %s\n", m.Nome, m.SHA256)
		p.Arquivos = append(p.Arquivos, migrador.Arquivo{Nome: nome, SQL: string(b)})
		if n < anterioresDDLQA {
			p.Aprovacao.Anteriores = append(p.Aprovacao.Anteriores, m)
		} else {
			p.Aprovacao.Novas = append(p.Aprovacao.Novas, m)
		}
	}
	if shaQA([]byte(inventario.String())) != inventarioDDLQA {
		return migrador.Pedido{}, migrador.ErrLote
	}
	return p, nil
}

// A referência vive em outro banco da mesma instância descartável. Só recebe
// o SQL direto depois de fixar o retrato da base, nunca no banco do ator.
func prepararDDLQA(t *testing.T, pasta string, identidade identidadeSocketQA, escuta string, sql func(banco, texto string) string, dump func() []byte) migrador.Pedido {
	t.Helper()
	p, err := carregarDDLQA(pasta)
	if err != nil || !identidade.valida("postgres", escuta) {
		t.Fatal("inventário ou identidade da base do DDL indisponível")
	}
	p.Aprovacao.Identidade = identidade.identidadeDDL()
	sql(bancoSocketQA, permissoesDDLQA+` SET ROLE ensaio;
CREATE TABLE public._prisma_migrations (
 id varchar(36) PRIMARY KEY, checksum varchar(64) NOT NULL, finished_at timestamptz,
 migration_name varchar(255) NOT NULL, logs text, rolled_back_at timestamptz,
 started_at timestamptz NOT NULL, applied_steps_count integer NOT NULL);`)
	var base strings.Builder
	base.WriteString("SET ROLE ensaio;\n")
	for n, m := range p.Aprovacao.Anteriores {
		base.WriteString(p.Arquivos[n].SQL + "\n")
		fmt.Fprintf(&base, `INSERT INTO public._prisma_migrations
 SELECT gen_random_uuid()::text,'%s',i,'%s',NULL,NULL,i,1 FROM
 (SELECT '2026-11-27Z'::timestamptz + %d * interval '1 second' AS i) t;`+"\n", m.SHA256, m.Nome, n)
	}
	base.WriteString("INSERT INTO public.series (nome,ordem) VALUES ('QA testemunha Go',1);\n")
	sql(bancoSocketQA, base.String())
	medirDDLQA(t, sql, baseMedidaDDLQA, inventarioBaseDDLQA)
	copia := dump()
	if len(copia) < 5 || string(copia[:5]) != "PGDMP" {
		t.Fatal("dump custom da base descartável não confirmado")
	}
	p.Aprovacao.BackupSHA256 = shaQA(copia)
	sql("postgres", "CREATE DATABASE qa_referencia TEMPLATE qa_socket OWNER ensaio;")
	// A consulta é a mesma impressão de catálogo consumida pelo Go, mas
	// calculada fora do banco que o Go deve migrar. A medição final é separada.
	b, err := os.ReadFile(filepath.Join(pasta, "..", "testemunho-transicao.sql"))
	if err != nil {
		t.Fatal("consulta de impressão indisponível")
	}
	consulta := "SET search_path=pg_catalog;\n" + strings.ReplaceAll(string(b), "@SCHEMA@", "'public'")
	impressao := func(alvo bool) string {
		var r struct {
			SHA256     string
			Base, Alvo bool
		}
		if json.Unmarshal([]byte(sql("qa_referencia", consulta)), &r) != nil || !hashValido.MatchString(r.SHA256) || r.Base == alvo || r.Alvo != alvo {
			t.Fatal("impressão independente do catálogo não confirmada")
		}
		return r.SHA256
	}
	p.Aprovacao.ImpressaoBase = impressao(false)
	for _, a := range p.Arquivos[anterioresDDLQA:] {
		sql("qa_referencia", "SET ROLE ensaio;\n"+a.SQL)
	}
	p.Aprovacao.ImpressaoAlvo = impressao(true)
	if err := migrador.ValidarTransicao(p); err != nil {
		t.Fatal("lote original recusado pelo migrador:", err)
	}
	return p
}

func medirDDLQA(t *testing.T, sql func(banco, texto string) string, esperado, inventario string) {
	t.Helper()
	s := sql(bancoSocketQA, "BEGIN READ ONLY;\n"+sqlMedirDDLQA+"\nROLLBACK;")
	pos := strings.LastIndexByte(s, '|')
	if pos < 0 || s[pos+1:] != inventario {
		t.Fatal("nomes, checksums ou ordem do histórico Prisma divergentes")
	}
	obtido := s[:pos]
	if obtido != esperado {
		t.Fatalf("histórico, tabela, índice, colunas e linha testemunha: obtido %q, esperado %q", obtido, esperado)
	}
	t.Logf("histórico, tabela, índice, colunas e linha testemunha: %s", obtido)
}

func aplicarDDLQA(t *testing.T, ctx context.Context, i entradaAtorSocketQA, p migrador.Pedido, vazio, autorizar string) {
	t.Helper()
	if p.Aprovacao.Identidade != i.Identidade.identidadeDDL() || p.IntencaoSHA256 != "" || p.Autorizacao != nil || i.Pin.Conferir() != nil {
		t.Fatal("pedido de DDL não corresponde à identidade fixada")
	}
	d := migrador.Destino{PSQL: clientePGQA, Socket: filepath.Dir(i.Pin.Caminho), Porta: 5432, Banco: bancoSocketQA, Usuario: "ensaio", SocketEsperado: i.Pin}
	if estado, err := migrador.ObservarTransicao(ctx, d, p); estado != migrador.SemCommit || err != nil {
		t.Fatalf("base exata pelo migrador: %v, %v", estado, err)
	}
	outro := d
	outro.SocketEsperado.Inode ^= 1
	if r, err := migrador.Executar(ctx, outro, p); r != (migrador.Resultado{Estado: migrador.SemCommit}) || !errors.Is(err, migrador.ErrDestino) {
		t.Fatalf("controle de inode: %+v, %v", r, err)
	}
	semMarcador, err := os.OpenRoot(vazio)
	if err != nil {
		t.Fatal("raiz vazia do controle indisponível")
	}
	defer semMarcador.Close()
	p.Autorizacao = semMarcador
	if r, err := migrador.Executar(ctx, d, p); r != (migrador.Resultado{Estado: migrador.SemCommit}) || !errors.Is(err, migrador.ErrAutorizacao) {
		t.Fatalf("controle sem marcador: %+v, %v", r, err)
	}
	if estado, err := migrador.ObservarTransicao(ctx, d, p); estado != migrador.SemCommit || err != nil {
		t.Fatalf("controles alteraram a base: %v, %v", estado, err)
	}
	raiz, err := os.OpenRoot(autorizar)
	if err != nil {
		t.Fatal("raiz do marcador descartável indisponível")
	}
	defer raiz.Close()
	p.Autorizacao = raiz
	if r, err := migrador.Executar(ctx, d, p); r != (migrador.Resultado{Estado: migrador.Aplicado, Aplicadas: len(p.Aprovacao.Novas)}) || err != nil {
		t.Fatalf("lote de DDL pelo ator: %+v, %v", r, err)
	}
}
