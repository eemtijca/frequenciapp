// Ensaios do lote original sobre histórico e schema reais, com dados sintéticos.

//go:build migrador_pg17

package migrador_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

const baseReal = "39eec61e86f505fc21a894b0f7ddb6006ab2f119"
const alvoReal = "c9ec456829188b4dbc12f15814eeef6ff4b8c5a6"

var loteReal = []migrador.Migracao{
	{Nome: "20261128140000_fila_trabalhos", SHA256: "c36add81f8583893b4330ba14ab3d92aaa6585416333cdf891a03456fcf9f384"},
	{Nome: "20261128160000_local_do_aluno_na_prova", SHA256: "6d71607cd1cc0dcfcc505505ebe84e83a83baeddf05093d7ef46d27d95b0fc11"},
	{Nome: "20261128180000_fila_agenda_e_bloqueio_mensal", SHA256: "a5b2dccdeb2059e5013fa23e1bc0fbe282e16f0108f39832d4651f7d73a1fbca"},
	{Nome: "20261128183000_rota_da_prova", SHA256: "f70e16f4d085d7a771e77f47f4d349f4c45f53a2fc8b4c7aca24c621e39c21c6"},
}

func testarTransicaoReal(t *testing.T, c migrador.Destino, raiz *os.Root, sql func(string, string) string) {
	t.Helper()
	pasta := "/runtime/sql"
	entradas, e := os.ReadDir(pasta)
	const antigas = 53
	if e != nil || len(entradas) != antigas+len(loteReal) {
		t.Fatalf("Inventário real não projetado: %d entradas, %v", len(entradas), e)
	}
	c.Banco = "qa_transicao"
	sql("postgres", `CREATE DATABASE qa_transicao TEMPLATE template0`)
	banco := func(q string) string { return sql(c.Banco, q) }
	conexao := func(nome string) []string {
		return []string{"-h", c.Socket, "-p", fmt.Sprint(c.Porta), "-U", c.Usuario, "-d", nome}
	}
	aplicar := func(nome, arquivo string) {
		args := append(conexao(nome), "-XwqAt", "-v", "ON_ERROR_STOP=1", "-f", filepath.Join(pasta, arquivo))
		comando(t, "psql", args...)
	}
	p := migrador.Pedido{Base: baseReal, Alvo: alvoReal, Autorizacao: raiz, Aprovacao: migrador.Aprovacao{
		Base: baseReal, Alvo: alvoReal, Novas: loteReal,
	}}
	if e := json.Unmarshal([]byte(banco(`SELECT json_build_object('Cluster',(SELECT system_identifier::text FROM pg_control_system()), 'Banco',current_database(), 'BancoOID',(SELECT oid::text FROM pg_database WHERE datname=current_database()), 'Schema','public','SchemaOID','public'::regnamespace::oid::text,'Usuario',current_user)`)), &p.Aprovacao.Identidade); e != nil {
		t.Fatal(e)
	}
	banco(`CREATE TABLE _prisma_migrations (
 id varchar(36) PRIMARY KEY, checksum varchar(64) NOT NULL, finished_at timestamptz,
 migration_name varchar(255) NOT NULL, logs text, rolled_back_at timestamptz,
 started_at timestamptz NOT NULL, applied_steps_count integer NOT NULL);`)
	for i, entrada := range entradas {
		nome, ok := strings.CutSuffix(entrada.Name(), ".sql")
		if !ok || !entrada.Type().IsRegular() {
			t.Fatal("Arquivo inesperado no inventário.")
		}
		texto := ler(t, filepath.Join(pasta, entrada.Name()))
		p.Arquivos = append(p.Arquivos, migrador.Arquivo{Nome: nome, SQL: texto})
		if i >= antigas {
			if loteReal[i-antigas] != (migrador.Migracao{Nome: nome, SHA256: hash(texto)}) {
				t.Fatal("SQL novo não corresponde aos bytes do lote.")
			}
			continue
		}
		p.Aprovacao.Anteriores = append(p.Aprovacao.Anteriores, migrador.Migracao{Nome: nome, SHA256: hash(texto)})
		aplicar(c.Banco, entrada.Name())
		banco(fmt.Sprintf(`INSERT INTO _prisma_migrations VALUES (gen_random_uuid()::text,'%s','2026-11-27Z'::timestamptz + %d * interval '1 second','%s',NULL,NULL,'2026-11-27Z'::timestamptz + %d * interval '1 second',1)`, hash(texto), i, nome, i))
	}
	banco(`INSERT INTO series (nome,ordem) VALUES ('QA serie',1);
INSERT INTO turmas (serie_id,nome) SELECT id,'QA turma' FROM series WHERE nome='QA serie';
INSERT INTO alunos (turma_id,turma_original_id,nome,ordem) SELECT id,id,'QA aluno',1 FROM turmas WHERE nome='QA turma';
INSERT INTO provas_especificas (nome,local,dia,atualizado_em) VALUES ('QA prova','QA local','2026-11-29','2026-11-27Z');
INSERT INTO participantes_prova (prova_id,aluno_id,presente,atualizado_em)
 SELECT p.id,a.id,true,'2026-11-27Z' FROM provas_especificas p, alunos a WHERE p.nome='QA prova' AND a.nome='QA aluno';
INSERT INTO fila_planilha (tipo,dia,tentativas,atualizado_em) VALUES ('FREQUENCIA','2026-11-29',2,'2026-11-27Z');`)
	const dados = `SELECT p.nome,p.local,p.dia,a.nome,l.presente,f.tipo,f.tentativas
 FROM provas_especificas p JOIN participantes_prova l ON l.prova_id=p.id JOIN alunos a ON a.id=l.aluno_id CROSS JOIN fila_planilha f;`
	const historico = `SELECT migration_name,checksum,finished_at=started_at,rolled_back_at IS NULL,applied_steps_count FROM _prisma_migrations ORDER BY started_at;`
	esperado := func(ms []migrador.Migracao) string {
		linhas := make([]string, len(ms))
		for i, m := range ms {
			linhas[i] = m.Nome + "|" + m.SHA256 + "|t|t|1"
		}
		return strings.Join(linhas, "\n")
	}
	antigos := esperado(p.Aprovacao.Anteriores)
	const dadosBase = "QA prova|QA local|2026-11-29|QA aluno|t|FREQUENCIA|2"
	if banco(dados) != dadosBase || banco(historico) != antigos {
		t.Fatal("Histórico ou dados sintéticos da base não conferem.")
	}
	// O backup e o resultado de referência são produzidos fora do executor.
	// O dump não sai do tmpfs. A restauração é em outro banco do cluster de QA.
	backup := filepath.Join(t.TempDir(), "base.dump")
	comando(t, "pg_dump", append(conexao(c.Banco), "--format=custom", "--file", backup)...)
	p.Aprovacao.BackupSHA256 = hash(ler(t, backup))
	const referencia = "qa_referencia"
	sql("postgres", `CREATE DATABASE qa_referencia TEMPLATE template0`)
	comando(t, "pg_restore", append(conexao(referencia), "--exit-on-error", "--single-transaction", backup)...)
	if sql(referencia, dados) != dadosBase || sql(referencia, historico) != antigos {
		t.Fatal("Cópia não recuperou o histórico e os dados da base.")
	}
	consulta := "SET search_path = pg_catalog;\n" + strings.ReplaceAll(ler(t, "/runtime/testemunho-transicao.sql"), "@SCHEMA@", "'public'")
	impressao := func(fase string) string {
		var obs struct {
			SHA256     string
			Base, Alvo bool
		}
		if e := json.Unmarshal([]byte(sql(referencia, consulta)), &obs); e != nil || obs.Base != (fase == "base") || obs.Alvo != (fase == "alvo") {
			t.Fatalf("Testemunho de %s não conferiu: %+v, %v", fase, obs, e)
		}
		return obs.SHA256
	}
	p.Aprovacao.ImpressaoBase = impressao("base")
	for _, m := range loteReal {
		aplicar(referencia, m.Nome+".sql")
	}
	p.Aprovacao.ImpressaoAlvo = impressao("alvo")
	publicar := func(t *testing.T, a migrador.Aprovacao) {
		t.Helper()
		if e := raiz.WriteFile("autorizar", []byte(a.Marcador()), 0600); e != nil {
			t.Fatal(e)
		}
	}
	revogar := func(t *testing.T) {
		t.Helper()
		if e := raiz.Remove("autorizar"); e != nil && !errors.Is(e, os.ErrNotExist) {
			t.Fatal(e)
		}
	}
	t.Cleanup(func() { revogar(t) })
	const efeitosAusentes = `SELECT to_regclass('trabalhos') IS NULL AND to_regclass('trabalho_eventos') IS NULL
 AND to_regtype('estado_trabalho') IS NULL AND NOT EXISTS (
 SELECT FROM information_schema.columns WHERE (table_name,column_name) IN
 (('fila_planilha','reservado_por'),('participantes_prova','latitude'),('provas_especificas','rota_ordem')));`
	recusar := func(t *testing.T, p migrador.Pedido, erro error, efeitos string) {
		t.Helper()
		r, e := migrador.Executar(context.Background(), c, p)
		if !errors.Is(e, erro) || r != (migrador.Resultado{Estado: migrador.SemCommit}) {
			t.Fatalf("Resultado=%+v, erro=%v, esperado=%v", r, e, erro)
		}
		if banco(historico) != antigos || banco(dados) != dadosBase || banco(efeitos) != "t" {
			t.Fatal("Recusa alterou o histórico, os dados ou o schema.")
		}
	}
	t.Run("marcador_ausente_ou_backup_divergente", func(t *testing.T) {
		recusar(t, p, migrador.ErrAutorizacao, efeitosAusentes)
		outro := p.Aprovacao
		outro.BackupSHA256 = hash("outro backup")
		publicar(t, outro)
		recusar(t, p, migrador.ErrAutorizacao, efeitosAusentes)
		revogar(t)
	})
	t.Run("chancela_nao_amplia_o_lote", func(t *testing.T) {
		for nome, alterar := range map[string]func(*migrador.Pedido){
			"byte_com_checksum_recalculado": func(outro *migrador.Pedido) {
				outro.Arquivos[antigas].SQL += "\n"
				outro.Aprovacao.Novas[0].SHA256 = hash(outro.Arquivos[antigas].SQL)
			},
			"alvo":       func(outro *migrador.Pedido) { outro.Alvo = strings.Repeat("a", 40); outro.Aprovacao.Alvo = outro.Alvo },
			"sem_backup": func(outro *migrador.Pedido) { outro.Aprovacao.BackupSHA256 = "" },
			"parcial": func(outro *migrador.Pedido) {
				outro.Arquivos = outro.Arquivos[:antigas+3]
				outro.Aprovacao.Novas = outro.Aprovacao.Novas[:3]
			},
		} {
			t.Run(nome, func(t *testing.T) {
				outro := p
				outro.Arquivos = slices.Clone(p.Arquivos)
				outro.Aprovacao.Novas = slices.Clone(p.Aprovacao.Novas)
				alterar(&outro)
				publicar(t, outro.Aprovacao)
				recusar(t, outro, migrador.ErrLote, efeitosAusentes)
				revogar(t)
			})
		}
	})
	t.Run("base_conflitante_com_indice_unico", func(t *testing.T) {
		banco(`CREATE TABLE trabalhos (tipo text, chave_idempotencia text, origem text);
INSERT INTO trabalhos VALUES ('QA','janela','agenda'), ('QA','janela','agenda');`)
		defer banco(`DROP TABLE trabalhos;`)
		publicar(t, p.Aprovacao)
		defer revogar(t)
		recusar(t, p, migrador.ErrImpressao, `SELECT count(*)=2 AND to_regclass('trabalhos_agenda_uk') IS NULL FROM trabalhos;`)
	})
	t.Run("colisao_no_terceiro_sql_reverte_lote", func(t *testing.T) {
		banco(`CREATE INDEX trabalhos_mensal_aberto_uk ON series (nome);`)
		defer banco(`DROP INDEX trabalhos_mensal_aberto_uk;`)
		publicar(t, p.Aprovacao)
		defer revogar(t)
		recusar(t, p, migrador.ErrSessao, efeitosAusentes)
	})
	t.Run("testemunho_final_incorreto_reverte_lote", func(t *testing.T) {
		outro := p
		outro.Aprovacao.ImpressaoAlvo = hash("estado final divergente")
		publicar(t, outro.Aprovacao)
		recusar(t, outro, migrador.ErrImpressao, efeitosAusentes)
		revogar(t)
		recusar(t, p, migrador.ErrAutorizacao, efeitosAusentes)
	})
	if os.Getenv("FA_MIGRADOR_BACKUP_AGE") == "1" {
		for _, fase := range []string{"confirmada", "ddl", "antes_da_partida", "partida", "saude"} {
			t.Run("composta_"+fase, func(t *testing.T) {
				d, pedido := c, p
				d.Banco = "qa_composta_" + fase
				sql("postgres", "CREATE DATABASE "+d.Banco+" TEMPLATE "+c.Banco)
				defer sql("postgres", "DROP DATABASE "+d.Banco)
				consulta := func(q string) string { return sql(d.Banco, q) }
				pedido.Aprovacao.Identidade.Banco = d.Banco
				pedido.Aprovacao.Identidade.BancoOID = consulta("SELECT oid::text FROM pg_database WHERE datname=current_database()")
				executarTransicaoOperacional(t, d, pedido, consulta, dados, historico, efeitosAusentes, fase)
			})
		}
		executarTransicaoOperacional(t, c, p, banco, dados, historico, efeitosAusentes, "")
	} else {
		publicar(t, p.Aprovacao)
		r, e := migrador.Executar(context.Background(), c, p)
		if e != nil || r != (migrador.Resultado{Estado: migrador.Aplicado, Aplicadas: len(loteReal)}) {
			t.Fatalf("Lote real não aplicado: resultado=%+v, erro=%v", r, e)
		}
	}
	completos := antigos + "\n" + esperado(loteReal)
	if banco(historico) != completos || banco(dados) != dadosBase || banco(`SELECT f.reservado_por IS NULL AND l.latitude IS NULL AND l.longitude IS NULL AND l.local IS NULL
 AND p.origem_rota IS NULL AND p.origem_latitude IS NULL AND p.origem_longitude IS NULL AND p.rota_criterio IS NULL
 AND p.rota_voltar IS NULL AND p.rota_ordem IS NULL FROM fila_planilha f, participantes_prova l, provas_especificas p;`) != "t" {
		t.Fatal("Histórico final ou dados antigos divergentes.")
	}
	// Compara também o schema inteiro via pg_dump, não apenas a projeção do Go.
	esquema := func(nome string) string {
		dump := comando(t, "pg_dump", append(conexao(nome), "--schema-only", "--no-owner", "--no-privileges")...)
		var linhas []string
		for linha := range strings.SplitSeq(dump, "\n") {
			if !strings.HasPrefix(linha, `\restrict `) && !strings.HasPrefix(linha, `\unrestrict `) {
				linhas = append(linhas, linha)
			}
		}
		return strings.Join(linhas, "\n")
	}
	if esquema(c.Banco) != esquema(referencia) {
		t.Fatal("Schema do executor difere do resultado do SQL original aplicado diretamente.")
	}
	revogar(t)
	r, e := migrador.Executar(context.Background(), c, p)
	if e != nil || r != (migrador.Resultado{Estado: migrador.JaAplicado}) || banco(historico) != completos {
		t.Fatalf("Repetição após revogar: resultado=%+v, erro=%v", r, e)
	}
	banco(`DROP INDEX trabalhos_agenda_uk;`)
	r, e = migrador.Executar(context.Background(), c, p)
	if !errors.Is(e, migrador.ErrImpressao) || r.Estado != migrador.SemCommit || banco(historico) != completos {
		t.Fatalf("Ausência de índice aceito como aplicado: resultado=%+v, erro=%v", r, e)
	}
	t.Logf("%d migrações históricas e %d novas conferidas; schema, dados e recuperação da base sintética verificados.", antigas, len(loteReal))
}
