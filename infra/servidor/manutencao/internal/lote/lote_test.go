// Confere a fidelidade do diagnóstico aos bytes e ao histórico de migrações.
package lote_test

import (
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
)

const (
	raiz         = "prisma/migrations"
	lock         = raiz + "/migration_lock.toml"
	inicial      = "20260101000000_inicial"
	primeira     = "20260201000000_primeira"
	segunda      = "20260301000000_segunda"
	shaBase      = "1111111111111111111111111111111111111111"
	shaAlvo      = "2222222222222222222222222222222222222222"
	sqlInicial   = "-- histórico\nCREATE TABLE \"registro\" (\"nome\" TEXT NOT NULL);\n"
	sqlPrimeira  = "-- CreateTable\nCREATE TABLE \"notas\" (\"nome\" TEXT NOT NULL, \"valor\" INTEGER);\n"
	sqlSegunda   = "ALTER TABLE \"notas\" ADD COLUMN \"dia\" DATE;\r\n"
	hashInicial  = "310ca9cb18f1f98159fecc6bc1281648df64abcc154a3f1fdb6725af26b9daab"
	hashPrimeira = "514e3aff0aa0a3713568ba3703b41dd28f86d53f735417dd4fc55954fa3d788c"
	hashSegunda  = "2f7eabbc6da7b2bd3ca90bfc8cd8920f160bf7c803ea64a97d738854d4bb9b60"
)

func acrescentar(i *lote.Inventario, nome, sql string) {
	pasta := raiz + "/" + nome
	i.Entradas = append(i.Entradas, lote.Entrada{Caminho: pasta, Modo: "040000"},
		lote.Entrada{Caminho: pasta + "/migration.sql", Modo: "100644", Conteudo: sql})
}

func inventarios() (lote.Inventario, lote.Inventario, []lote.Registro) {
	base := lote.Inventario{Revisao: shaBase, Entradas: []lote.Entrada{
		{Caminho: raiz, Modo: "040000"},
		{Caminho: lock, Modo: "100644", Conteudo: "provider = \"postgresql\"\n"},
	}}
	acrescentar(&base, inicial, sqlInicial)
	alvo := lote.Inventario{Revisao: shaAlvo, PrimeiroPai: shaBase, Entradas: append([]lote.Entrada(nil), base.Entradas...)}
	historico := []lote.Registro{{Nome: inicial, SHA256: hashInicial, Completa: true}}
	return base, alvo, historico
}

func TestClassificarInventariaLotePorNomeEBytes(t *testing.T) {
	base, alvo, historico := inventarios()
	// A ordem de entrada não é a ordem de execução. Os hashes são dos bytes literais.
	acrescentar(&alvo, segunda, sqlSegunda)
	acrescentar(&alvo, primeira, sqlPrimeira)
	baseOriginal, alvoOriginal := slices.Clone(base.Entradas), slices.Clone(alvo.Entradas)
	obtido := lote.Classificar(base, alvo, historico)
	esperado := lote.Diagnostico{
		Base: shaBase, Alvo: shaAlvo, Classe: lote.RequerEnsaio,
		Anteriores: []lote.Migracao{{Nome: inicial, Caminho: raiz + "/" + inicial + "/migration.sql", SHA256: hashInicial}},
		Novas: []lote.Migracao{
			{Nome: primeira, Caminho: raiz + "/" + primeira + "/migration.sql", SHA256: hashPrimeira},
			{Nome: segunda, Caminho: raiz + "/" + segunda + "/migration.sql", SHA256: hashSegunda},
		},
	}
	if !reflect.DeepEqual(obtido, esperado) {
		t.Fatalf("diagnóstico = %+v, esperado %+v", obtido, esperado)
	}
	if !slices.Equal(base.Entradas, baseOriginal) || !slices.Equal(alvo.Entradas, alvoOriginal) {
		t.Fatal("a classificação modificou os inventários recebidos")
	}
}

func TestClassificarDistingueHistoricoDesconhecidoDeLoteSemNovas(t *testing.T) {
	base, alvo, historico := inventarios()
	// Sem SQL novo, a relação de primeiro pai não condiciona o diagnóstico.
	alvo.PrimeiroPai = ""
	for _, caso := range []struct {
		nome      string
		historico []lote.Registro
		classe    lote.Classe
	}{
		{"base exata", historico, lote.SemMigracoesNovas},
		{"consulta ausente", nil, lote.HistoricoDesconhecido},
		{"consulta vazia", []lote.Registro{}, lote.HistoricoDivergente},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			r := lote.Classificar(base, alvo, caso.historico)
			if r.Classe != caso.classe || len(r.Novas) != 0 || len(r.Anteriores) != 1 {
				t.Fatalf("diagnóstico = %+v, esperada classe %s sem novas", r, caso.classe)
			}
		})
	}
}

func TestClassificarExigeHistoricoCompletoNaOrdemDaBase(t *testing.T) {
	base, alvo, historico := inventarios()
	acrescentar(&base, primeira, sqlPrimeira)
	acrescentar(&alvo, primeira, sqlPrimeira)
	acrescentar(&alvo, segunda, sqlSegunda)
	a := historico[0]
	b := lote.Registro{Nome: primeira, SHA256: hashPrimeira, Completa: true}
	c := lote.Registro{Nome: segunda, SHA256: hashSegunda, Completa: true}
	incompleta := b
	incompleta.Completa = false
	checksumDivergente := b
	checksumDivergente.SHA256 = hashSegunda
	for _, caso := range []struct {
		nome      string
		historico []lote.Registro
		classe    lote.Classe
	}{
		{"base exata", []lote.Registro{a, b}, lote.RequerEnsaio},
		{"desconhecido", nil, lote.HistoricoDesconhecido},
		{"linha ausente", []lote.Registro{a}, lote.HistoricoDivergente},
		{"reordenado", []lote.Registro{b, a}, lote.HistoricoDivergente},
		{"duplicado", []lote.Registro{a, a}, lote.HistoricoDivergente},
		{"nome diferente com mesmo checksum", []lote.Registro{a, {Nome: segunda, SHA256: hashPrimeira, Completa: true}}, lote.HistoricoDivergente},
		{"linha extra mesmo se for do alvo", []lote.Registro{a, b, c}, lote.HistoricoDivergente},
		{"incompleta", []lote.Registro{a, incompleta}, lote.HistoricoDivergente},
		{"checksum divergente", []lote.Registro{a, checksumDivergente}, lote.HistoricoDivergente},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			original := slices.Clone(caso.historico)
			r := lote.Classificar(base, alvo, caso.historico)
			if r.Classe != caso.classe || len(r.Novas) != 1 || r.Novas[0].Nome != segunda {
				t.Fatalf("diagnóstico = %+v, esperada classe %s preservando a pendência", r, caso.classe)
			}
			if !reflect.DeepEqual(original, caso.historico) {
				t.Fatal("a classificação modificou o histórico recebido")
			}
		})
	}
}

func TestClassificarDistingueLimitesDaPoliticaDeEnsaioPendente(t *testing.T) {
	for _, caso := range []struct {
		nome   string
		pai    string
		sufixo string
		sql    string
		motivo string
	}{
		{"pai diferente", shaAlvo, primeira, sqlPrimeira, "primeiro_pai_divergente"},
		{"pai não observado", "", primeira, sqlPrimeira, "primeiro_pai_divergente"},
		{"prefixo instalado", shaBase, "20260101000000_nova", sqlPrimeira, "prefixo_nao_posterior"},
		{"prefixo anterior", shaBase, "20250101000000_nova", sqlPrimeira, "prefixo_nao_posterior"},
		{"SQL vazio", shaBase, primeira, "", "tamanho_sql"},
		{"SQL grande", shaBase, primeira, strings.Repeat("x", 128*1024+1), "tamanho_sql"},
		{"SQL com comentário não ASCII", shaBase, primeira, "-- criação\n" + sqlPrimeira, "bytes_sql_fora_do_subconjunto"},
		{"DDL de referência", shaBase, primeira, sqlPrimeira, ""},
		{"limite de tamanho", shaBase, primeira, sqlPrimeira + strings.Repeat(" ", 128*1024-len(sqlPrimeira)), ""},
		{"sintaxe não avaliada neste recorte", shaBase, primeira, "texto ASCII que nao e SQL;", ""},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			base, alvo, historico := inventarios()
			alvo.PrimeiroPai = caso.pai
			acrescentar(&alvo, caso.sufixo, caso.sql)
			classe := lote.RequerEnsaio
			if caso.motivo != "" {
				classe = lote.ForaDaPolitica
			}
			r := lote.Classificar(base, alvo, historico)
			if r.Classe != classe || r.Motivo != caso.motivo || len(r.Novas) != 1 || r.Novas[0].Nome != caso.sufixo {
				t.Fatalf("diagnóstico = %+v, esperada classe %s (%s) preservando a pendência", r, classe, caso.motivo)
			}
		})
	}
}

func TestClassificarLimitaLoteInteiroSemTruncar(t *testing.T) {
	base, alvo, historico := inventarios()
	// O legado ordena pelo nome todo e não exige prefixos distintos entre as novas.
	for i := 63; i >= 0; i-- {
		acrescentar(&alvo, fmt.Sprintf("20260201000000_nova_%02d", i), sqlPrimeira)
	}
	r := lote.Classificar(base, alvo, historico)
	if r.Classe != lote.RequerEnsaio || len(r.Novas) != 64 || r.Novas[0].Nome != "20260201000000_nova_00" || r.Novas[63].Nome != "20260201000000_nova_63" {
		t.Fatalf("classe %s, quantidade %d: esperado lote inteiro de 64 em ordem", r.Classe, len(r.Novas))
	}
	acrescentar(&alvo, "20260201000000_nova_64", sqlPrimeira)
	r = lote.Classificar(base, alvo, historico)
	if r.Classe != lote.ForaDaPolitica || r.Motivo != "quantidade_de_novas" || len(r.Novas) != 65 {
		t.Fatalf("classe %s, motivo %s, quantidade %d: esperada recusa sem truncar", r.Classe, r.Motivo, len(r.Novas))
	}
}

func TestClassificarDetectaMudancasNosBytesJaRegistrados(t *testing.T) {
	pasta := raiz + "/" + inicial
	caminho := pasta + "/migration.sql"
	for _, caso := range []struct {
		nome  string
		mudar func(base, alvo *lote.Inventario)
	}{
		{"mudança apenas de fim de linha", func(_, alvo *lote.Inventario) {
			for i, e := range alvo.Entradas {
				if e.Caminho == caminho {
					alvo.Entradas[i].Conteudo = strings.ReplaceAll(e.Conteudo, "\n", "\r\n")
				}
			}
		}},
		{"remove migração", func(_, alvo *lote.Inventario) {
			alvo.Entradas = remover(alvo.Entradas, pasta, caminho)
		}},
		{"renomeia SQL mantendo bytes", func(_, alvo *lote.Inventario) {
			alvo.Entradas = remover(alvo.Entradas, pasta, caminho)
			acrescentar(alvo, "20260101000000_outro_nome", sqlInicial)
		}},
		{"muda lockfile", func(_, alvo *lote.Inventario) {
			for i, e := range alvo.Entradas {
				if e.Caminho == lock {
					alvo.Entradas[i].Conteudo += "\n"
				}
			}
		}},
		{"remove lockfile", func(_, alvo *lote.Inventario) { alvo.Entradas = remover(alvo.Entradas, lock) }},
		{"adiciona lockfile", func(base, _ *lote.Inventario) { base.Entradas = remover(base.Entradas, lock) }},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			base, alvo, historico := inventarios()
			acrescentar(&alvo, primeira, sqlPrimeira)
			caso.mudar(&base, &alvo)
			r := lote.Classificar(base, alvo, historico)
			if r.Classe != lote.HistoricoReescrito || len(r.Novas) != 0 {
				t.Fatalf("diagnóstico = %+v: esperada recusa sem inventário parcial", r)
			}
		})
	}
}

func remover(entradas []lote.Entrada, caminhos ...string) []lote.Entrada {
	return slices.DeleteFunc(entradas, func(e lote.Entrada) bool { return slices.Contains(caminhos, e.Caminho) })
}

func TestClassificarRecusaInventarioInvalidoEmQualquerRevisao(t *testing.T) {
	pasta := raiz + "/" + inicial
	caminho := pasta + "/migration.sql"
	for _, caso := range []struct {
		nome    string
		remover string
		entrada lote.Entrada
	}{
		{"raiz ausente", raiz, lote.Entrada{}},
		{"diretório ausente", pasta, lote.Entrada{}},
		{"diretório vazio", caminho, lote.Entrada{}},
		{"duplicata", "", lote.Entrada{Caminho: pasta, Modo: "040000"}},
		{"link", caminho, lote.Entrada{Caminho: caminho, Modo: "120000", Conteudo: "/nao-ler"}},
		{"arquivo executável", caminho, lote.Entrada{Caminho: caminho, Modo: "100755", Conteudo: sqlInicial}},
		{"arquivo extra", "", lote.Entrada{Caminho: pasta + "/README.md", Modo: "100644"}},
		{"caminho não canônico", "", lote.Entrada{Caminho: pasta + "/../migration.sql", Modo: "100644"}},
		{"nome inválido", "", lote.Entrada{Caminho: raiz + "/" + inicial + "\n", Modo: "040000"}},
		{"UTF-8 inválido", caminho, lote.Entrada{Caminho: caminho, Modo: "100644", Conteudo: "\xff"}},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			base, alvo, historico := inventarios()
			for _, i := range []*lote.Inventario{&base, &alvo} {
				original := i.Entradas
				i.Entradas = remover(slices.Clone(original), caso.remover)
				if caso.entrada.Caminho != "" {
					i.Entradas = append(i.Entradas, caso.entrada)
				}
				r := lote.Classificar(base, alvo, historico)
				if r.Classe != lote.InventarioInvalido || len(r.Novas) != 0 || len(r.Anteriores) != 0 {
					t.Fatalf("revisão %s: diagnóstico = %+v, esperada recusa sem inventário parcial", i.Revisao, r)
				}
				i.Entradas = original
			}
		})
	}
}

func TestClassificarRecusaRevisoesSemIdentidadeExata(t *testing.T) {
	for _, sha := range []string{"HEAD", shaBase, shaAlvo[:39], shaAlvo + "\n"} {
		base, alvo, historico := inventarios()
		alvo.Revisao = sha
		r := lote.Classificar(base, alvo, historico)
		if !reflect.DeepEqual(r, lote.Diagnostico{Classe: lote.RevisaoInvalida}) {
			t.Fatalf("revisão %q: diagnóstico = %+v, esperada recusa sem reproduzir a entrada", sha, r)
		}
	}
}

func TestClassificarVerificaUltimoBlobMesmoSemLockfileNasDuasRevisoes(t *testing.T) {
	base, alvo, historico := inventarios()
	base.Entradas = remover(base.Entradas, lock)
	alvo.Entradas = remover(alvo.Entradas, lock)
	acrescentar(&alvo, segunda, sqlSegunda+"\x00")
	acrescentar(&alvo, primeira, sqlPrimeira)
	r := lote.Classificar(base, alvo, historico)
	if r.Classe != lote.ForaDaPolitica || r.Motivo != "bytes_sql_fora_do_subconjunto" || len(r.Novas) != 2 || r.Novas[0].SHA256 != hashPrimeira || r.Novas[1].Nome != segunda {
		t.Fatalf("diagnóstico = %+v: esperada recusa pelo último blob sem perder o lote", r)
	}
}

func TestClassificarLimitaTotalDoInventario(t *testing.T) {
	base, alvo, historico := inventarios()
	for i := 1; i < 2048; i++ {
		nome := fmt.Sprintf("20260102000000_nova_%04d", i)
		acrescentar(&base, nome, sqlInicial)
		acrescentar(&alvo, nome, sqlInicial)
		historico = append(historico, lote.Registro{Nome: nome, SHA256: hashInicial, Completa: true})
	}
	if r := lote.Classificar(base, alvo, historico); r.Classe != lote.SemMigracoesNovas || len(r.Anteriores) != 2048 {
		t.Fatalf("classe %s, quantidade %d: esperado inventário de 2048", r.Classe, len(r.Anteriores))
	}
	acrescentar(&alvo, primeira, sqlPrimeira)
	if r := lote.Classificar(base, alvo, historico); r.Classe != lote.InventarioInvalido {
		t.Fatalf("classe %s: esperado inventário inválido acima do limite", r.Classe)
	}
}
