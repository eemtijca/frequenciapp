// Exercita a descoberta e o plano de preparação com dados sintéticos.
package atualizacao

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/troca"
)

const (
	prepModelo   = `{"name":"qa","services":{"app":{"image":"%s","platform":"linux/amd64","command":["./docker/app/entrypoint.sh"],"environment":{"MIGRAR_NA_PARTIDA":"false","MIGRACAO_AUTOMATICA":"false","COMMIT_SHA":"%s","SEGREDO_TESTE":"sentinela-nao-pode-vazar"},"healthcheck":{"test":["CMD","sonda"]},"cap_drop":["ALL"],"security_opt":["no-new-privileges:true"],"networks":{"interna":null}},"db":{}},"networks":{"interna":{"name":"qa_interna"}}}`
	prepMigBase  = "20261101000000_base"
	prepMigNova  = "20261102000000_nova"
	prepMigOutra = "20261103000000_outra"
	prepSQLBase  = "CREATE TABLE ensaio (id integer);"
	prepSQLNova  = "ALTER TABLE ensaio ADD COLUMN nota integer;"
	prepSQLOutra = "ALTER TABLE ensaio ADD COLUMN obs text;"
	prepRevBase  = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	prepRevAlvo  = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
)

func prepSoma(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:])
}

func prepEntradas(nome, sql string) []lote.Entrada {
	dir := "prisma/migrations/" + nome
	return []lote.Entrada{{Caminho: dir, Modo: "040000"}, {Caminho: dir + "/migration.sql", Modo: "100644", Conteudo: sql}}
}

func prepArvore(comNovas bool) []lote.Entrada {
	arvore := []lote.Entrada{{Caminho: "prisma/migrations", Modo: "040000"}}
	arvore = append(arvore, prepEntradas(prepMigBase, prepSQLBase)...)
	if comNovas {
		arvore = append(arvore, prepEntradas(prepMigNova, prepSQLNova)...)
		arvore = append(arvore, prepEntradas(prepMigOutra, prepSQLOutra)...)
	}
	return arvore
}

func prepDetalhes() []DetalheMigracao {
	return []DetalheMigracao{
		{Nome: prepMigNova, SHA256: prepSoma(prepSQLNova), Impacto: "coluna anulável nova", LocksBackfill: "sem backfill"},
		{Nome: prepMigOutra, SHA256: prepSoma(prepSQLOutra), Impacto: "coluna anulável nova", LocksBackfill: "sem backfill"},
	}
}

func prepTrocarSQLAlvo(e *Entrada, nome, sql string) {
	caminho := "prisma/migrations/" + nome + "/migration.sql"
	for i := range e.MigracoesAlvo.Entradas {
		if e.MigracoesAlvo.Entradas[i].Caminho == caminho {
			e.MigracoesAlvo.Entradas[i].Conteudo = sql
		}
	}
}

func prepEntrada() Entrada {
	refBase := "registry.example.net/qa/app@sha256:" + strings.Repeat("a", 64)
	refAlvo := "registry.example.net/qa/app@sha256:" + strings.Repeat("b", 64)
	return Entrada{
		Instalacao:     "escola-qa",
		Perfil:         "servidor-unico",
		RevisaoServida: prepRevBase,
		RevisaoAlvo:    prepRevAlvo,
		Alvo:           Alvo{Tag: "v1.2.0"},
		Imagem: Imagem{
			Referencia: "registry.example.net/qa/app",
			Digest:     "sha256:" + strings.Repeat("b", 64),
			Plataforma: "linux/amd64",
			Origem:     "registro-externo-de-testes",
		},
		Compose: troca.Configuracao{
			Projeto:  "qa",
			Base:     prepRevBase,
			Alvo:     prepRevAlvo,
			BaseJSON: fmt.Sprintf(prepModelo, refBase, prepRevBase),
			AlvoJSON: fmt.Sprintf(prepModelo, refAlvo, prepRevAlvo),
		},
		MigracoesBase:               lote.Inventario{Revisao: prepRevBase, Entradas: prepArvore(true)[:3]},
		MigracoesAlvo:               lote.Inventario{Revisao: prepRevAlvo, PrimeiroPai: prepRevBase, Entradas: prepArvore(true)},
		HistoricoBanco:              []lote.Registro{{Nome: prepMigBase, SHA256: prepSoma(prepSQLBase), Completa: true}},
		Detalhes:                    prepDetalhes(),
		VersaoMotor:                 "1.4.0",
		VersaoMotorMinima:           "1.2.0",
		PoliticaBackup:              "backup-go-confirmado",
		PoliticaBackupEsperada:      "backup-go-confirmado",
		CondicaoRecuperacao:         "restore ensaiado antes da janela",
		JanelaInicio:                "2026-12-10T02:00:00Z",
		JanelaFim:                   "2026-12-10T04:00:00Z",
		IndisponibilidadeAutorizada: true,
		PossibilidadeRetorno:        "imagem anterior preservada no registro",
		EfeitosEsperados:            []string{"troca de imagem por digest", "migração one-shot do lote aprovado"},
	}
}

func TestDescobrirElegivelComLoteNovo(t *testing.T) {
	r := Descobrir(prepEntrada())
	if !r.Elegivel || len(r.Motivos) != 0 {
		t.Fatalf("descoberta elegível esperada, motivos: %+v", r.Motivos)
	}
	p, err := Planejar(prepEntrada())
	if err != nil {
		t.Fatalf("preparação deveria montar o plano: %v", err)
	}
	if len(p.Lote) != 2 || p.Lote[0].Nome != prepMigNova || p.Lote[0].Ordem != 1 ||
		p.Lote[0].SHA256 != prepSoma(prepSQLNova) || p.Lote[0].SQL != prepSQLNova {
		t.Fatalf("lote do plano divergente: %+v", p.Lote)
	}
	if p.ClasseLote != string(lote.RequerEnsaio) {
		t.Fatalf("classe do lote divergente: %s", p.ClasseLote)
	}
	if len(p.SHA256()) != 64 {
		t.Fatalf("hash do plano inválido: %q", p.SHA256())
	}
}

func TestDescobrirElegivelSemMigracoesNovas(t *testing.T) {
	e := prepEntrada()
	e.MigracoesBase.Entradas = prepArvore(false)
	e.MigracoesAlvo.Entradas = prepArvore(false)
	e.Detalhes = nil
	r := Descobrir(e)
	if !r.Elegivel {
		t.Fatalf("sem migrações novas deveria ser elegível: %+v", r.Motivos)
	}
	p, err := Planejar(e)
	if err != nil {
		t.Fatalf("preparação sem lote deveria montar o plano: %v", err)
	}
	if len(p.Lote) != 0 || p.ClasseLote != string(lote.SemMigracoesNovas) {
		t.Fatalf("plano sem lote divergente: %+v classe %s", p.Lote, p.ClasseLote)
	}
}

func TestDescobrirAlvoSHADerivaRevisaoAlvo(t *testing.T) {
	e := prepEntrada()
	e.Alvo = Alvo{SHA: prepRevAlvo}
	e.RevisaoAlvo = ""
	if r := Descobrir(e); !r.Elegivel {
		t.Fatalf("alvo por SHA deveria ser elegível: %+v", r.Motivos)
	}
	p, err := Planejar(e)
	if err != nil || p.RevisaoAlvo != prepRevAlvo {
		t.Fatalf("revisão alvo derivada divergente: %v %+v", err, p)
	}
}

func TestRecusasDeDescobertaEPlano(t *testing.T) {
	casos := []struct {
		nome     string
		mutar    func(*Entrada)
		codigo   string
		proibido string
	}{
		{
			nome:   "digest inválido",
			mutar:  func(e *Entrada) { e.Imagem.Digest = "sha256:xyz" },
			codigo: MotivoDigestInvalido,
		},
		{
			nome:   "checksum do lote ausente",
			mutar:  func(e *Entrada) { e.Detalhes[0].SHA256 = "" },
			codigo: MotivoLoteChecksumAusente,
		},
		{
			nome:   "checksum do lote divergente",
			mutar:  func(e *Entrada) { e.Detalhes[0].SHA256 = prepSoma("outro SQL") },
			codigo: MotivoLoteChecksumDivergente,
		},
		{
			nome:   "checksum do histórico ausente",
			mutar:  func(e *Entrada) { e.HistoricoBanco[0].SHA256 = "" },
			codigo: MotivoLoteChecksumAusente,
		},
		{
			nome:   "detalhe do lote ausente",
			mutar:  func(e *Entrada) { e.Detalhes = e.Detalhes[:1] },
			codigo: MotivoLoteChecksumAusente,
		},
		{
			nome:   "alvo ambíguo",
			mutar:  func(e *Entrada) { e.Alvo = Alvo{Tag: "v1.2.0", SHA: prepRevAlvo} },
			codigo: MotivoAlvoAmbiguo,
		},
		{
			nome:   "alvo ausente",
			mutar:  func(e *Entrada) { e.Alvo = Alvo{} },
			codigo: MotivoAlvoAusente,
		},
		{
			nome:   "alvo divergente da imagem",
			mutar:  func(e *Entrada) { e.Alvo = Alvo{Digest: "sha256:" + strings.Repeat("c", 64)} },
			codigo: MotivoAlvoDivergente,
		},
		{
			nome:   "política de backup divergente",
			mutar:  func(e *Entrada) { e.PoliticaBackupEsperada = "outra-politica" },
			codigo: MotivoPoliticaDivergente,
		},
		{
			nome:   "motor abaixo do mínimo",
			mutar:  func(e *Entrada) { e.VersaoMotor = "1.0.0" },
			codigo: MotivoMotorAbaixoDoMinimo,
		},
		{
			nome:   "plataforma divergente do contrato",
			mutar:  func(e *Entrada) { e.Imagem.Plataforma = "linux/arm64" },
			codigo: MotivoPlataformaDivergente,
		},
		{
			nome:   "imagem divergente do contrato",
			mutar:  func(e *Entrada) { e.Imagem.Digest = "sha256:" + strings.Repeat("c", 64) },
			codigo: MotivoImagemDivergenteDoContrato,
		},
		{
			nome:     "primeiro pai divergente",
			mutar:    func(e *Entrada) { e.MigracoesAlvo.PrimeiroPai = strings.Repeat("c", 40) },
			codigo:   MotivoMigracoesPrimeiroPaiDivergente,
			proibido: "migracoes_fora_da_politica_automatica",
		},
		{
			nome:   "inventário base divergente da servida",
			mutar:  func(e *Entrada) { e.MigracoesBase.Revisao = strings.Repeat("c", 40) },
			codigo: MotivoMigracoesBaseDivergente,
		},
		{
			nome:   "inventário alvo divergente da resolvida",
			mutar:  func(e *Entrada) { e.MigracoesAlvo.Revisao = strings.Repeat("c", 40) },
			codigo: MotivoMigracoesAlvoDivergente,
		},
		{
			nome: "primeiro pai divergente sem migrações novas",
			mutar: func(e *Entrada) {
				e.MigracoesBase.Entradas = prepArvore(false)
				e.MigracoesAlvo.Entradas = prepArvore(false)
				e.Detalhes = nil
				e.MigracoesAlvo.PrimeiroPai = strings.Repeat("c", 40)
			},
			codigo: MotivoMigracoesPrimeiroPaiDivergente,
		},
		{
			nome: "SQL vazio em migração nova",
			mutar: func(e *Entrada) {
				prepTrocarSQLAlvo(e, prepMigNova, "")
				e.Detalhes[0].SHA256 = prepSoma("")
			},
			codigo:   MotivoMigracoesSQLVazio,
			proibido: "migracoes_fora_da_politica_automatica",
		},
		{
			nome: "prefixo anterior ao último aplicado",
			mutar: func(e *Entrada) {
				sqlAntiga := "ALTER TABLE ensaio ADD COLUMN antiga integer;"
				e.MigracoesAlvo.Entradas = append(e.MigracoesAlvo.Entradas, prepEntradas("20261001000000_antiga", sqlAntiga)...)
				e.Detalhes = append(e.Detalhes, DetalheMigracao{Nome: "20261001000000_antiga", SHA256: prepSoma(sqlAntiga), Impacto: "coluna anulável nova", LocksBackfill: "sem backfill"})
			},
			codigo:   MotivoMigracoesPrefixoNaoPosterior,
			proibido: "migracoes_fora_da_politica_automatica",
		},
		{
			nome: "contrato Compose fora da troca exclusiva",
			mutar: func(e *Entrada) {
				e.Compose.AlvoJSON = strings.Replace(e.Compose.AlvoJSON, `"MIGRAR_NA_PARTIDA":"false"`, `"MIGRAR_NA_PARTIDA":"true"`, 1)
			},
			codigo: MotivoComposeForaDoContrato,
		},
		{
			nome:   "janela inválida",
			mutar:  func(e *Entrada) { e.JanelaFim = e.JanelaInicio },
			codigo: MotivoJanelaInvalida,
		},
		{
			nome:   "indisponibilidade não autorizada",
			mutar:  func(e *Entrada) { e.IndisponibilidadeAutorizada = false },
			codigo: MotivoIndisponibilidadeNaoAutorizada,
		},
		{
			nome:   "revisão já atual",
			mutar:  func(e *Entrada) { e.RevisaoServida = prepRevAlvo },
			codigo: MotivoRevisaoJaAtual,
		},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			e := prepEntrada()
			caso.mutar(&e)
			r := Descobrir(e)
			if r.Elegivel || !r.Contem(caso.codigo) {
				t.Fatalf("esperado motivo %s, obtido: %+v", caso.codigo, r.Motivos)
			}
			if caso.proibido != "" && r.Contem(caso.proibido) {
				t.Fatalf("motivo %s não deveria constar duplicado: %+v", caso.proibido, r.Motivos)
			}
			p, err := Planejar(e)
			if err == nil {
				t.Fatalf("preparação deveria recusar com motivo %s", caso.codigo)
			}
			var ep *ErroPreparacao
			if !errors.As(err, &ep) || !(&ResultadoDescoberta{Motivos: ep.Motivos}).Contem(caso.codigo) {
				t.Fatalf("erro deveria carregar o motivo %s: %v", caso.codigo, err)
			}
			if !reflect.DeepEqual(p, Plano{}) {
				t.Fatalf("recusa não pode entregar plano parcial: %+v", p)
			}
		})
	}
}

func TestJanelaSubsegundoHashesDistintosEInstantesPreservados(t *testing.T) {
	e25 := prepEntrada()
	e25.JanelaInicio = "2026-12-10T02:00:00.250Z"
	e25.JanelaFim = "2026-12-10T04:00:00.250Z"
	e75 := prepEntrada()
	e75.JanelaInicio = "2026-12-10T02:00:00.750Z"
	e75.JanelaFim = "2026-12-10T04:00:00.750Z"
	p25, err := Planejar(e25)
	if err != nil {
		t.Fatalf("preparação com fração .25 deveria montar o plano: %v", err)
	}
	p75, err := Planejar(e75)
	if err != nil {
		t.Fatalf("preparação com fração .75 deveria montar o plano: %v", err)
	}
	if p25.SHA256() == p75.SHA256() {
		t.Fatalf("janelas .25 e .75 não podem gerar o mesmo hash: %s", p25.SHA256())
	}
	// RFC3339Nano omite zeros finais na serialização (.250 vira .25),
	// por isso os instantes serializados são comparados após o reparse.
	for _, caso := range []struct {
		rotulo  string
		entrada Entrada
		plano   Plano
	}{
		{rotulo: ".25", entrada: e25, plano: p25},
		{rotulo: ".75", entrada: e75, plano: p75},
	} {
		inicioOrig, err := time.Parse(time.RFC3339Nano, caso.entrada.JanelaInicio)
		if err != nil {
			t.Fatalf("início original %s: %v", caso.rotulo, err)
		}
		fimOrig, err := time.Parse(time.RFC3339Nano, caso.entrada.JanelaFim)
		if err != nil {
			t.Fatalf("fim original %s: %v", caso.rotulo, err)
		}
		inicioPlano, err := time.Parse(time.RFC3339Nano, caso.plano.JanelaInicio)
		if err != nil {
			t.Fatalf("início serializado %s: %v", caso.rotulo, err)
		}
		fimPlano, err := time.Parse(time.RFC3339Nano, caso.plano.JanelaFim)
		if err != nil {
			t.Fatalf("fim serializado %s: %v", caso.rotulo, err)
		}
		if !inicioPlano.Equal(inicioOrig) || !fimPlano.Equal(fimOrig) {
			t.Fatalf("janela %s: instantes serializados divergem dos originais: %s/%s contra %s/%s",
				caso.rotulo, caso.plano.JanelaInicio, caso.plano.JanelaFim,
				inicioOrig.Format(time.RFC3339Nano), fimOrig.Format(time.RFC3339Nano))
		}
		if !inicioPlano.Before(fimPlano) {
			t.Fatalf("janela %s: início serializado deveria preceder o fim: %s não precede %s",
				caso.rotulo, caso.plano.JanelaInicio, caso.plano.JanelaFim)
		}
	}
}

func TestJanelaSubsegundoValidaSerializaFimPosterior(t *testing.T) {
	e := prepEntrada()
	e.JanelaInicio = "2026-12-10T02:00:00.25Z"
	e.JanelaFim = "2026-12-10T02:00:00.75Z"
	if r := Descobrir(e); !r.Elegivel {
		t.Fatalf("janela sub-segundo válida deveria ser elegível: %+v", r.Motivos)
	}
	p, err := Planejar(e)
	if err != nil {
		t.Fatalf("preparação de janela sub-segundo: %v", err)
	}
	if p.JanelaInicio == p.JanelaFim {
		t.Fatalf("janela sub-segundo colidiu na serialização: %q", p.JanelaInicio)
	}
	inicioPlano, err := time.Parse(time.RFC3339Nano, p.JanelaInicio)
	if err != nil {
		t.Fatalf("início serializado: %v", err)
	}
	fimPlano, err := time.Parse(time.RFC3339Nano, p.JanelaFim)
	if err != nil {
		t.Fatalf("fim serializado: %v", err)
	}
	if !inicioPlano.Before(fimPlano) {
		t.Fatalf("fim serializado %s deveria ser posterior ao início %s", p.JanelaFim, p.JanelaInicio)
	}
}

func TestJanelaDezDigitosFracionariosRecusa(t *testing.T) {
	casos := []struct {
		nome  string
		mutar func(*Entrada)
	}{
		{nome: "início com dez dígitos", mutar: func(e *Entrada) { e.JanelaInicio = "2026-12-10T02:00:00.1234567890Z" }},
		{nome: "fim com dez dígitos", mutar: func(e *Entrada) { e.JanelaFim = "2026-12-10T04:00:00.1234567890Z" }},
		{nome: "início com vírgula e dez dígitos", mutar: func(e *Entrada) { e.JanelaInicio = "2026-12-10T02:00:00,1234567890Z" }},
		{nome: "fim com vírgula e dez dígitos", mutar: func(e *Entrada) { e.JanelaFim = "2026-12-10T04:00:00,1234567890Z" }},
		{nome: "início com vírgula e um dígito", mutar: func(e *Entrada) { e.JanelaInicio = "2026-12-10T02:00:00,5Z" }},
		{nome: "fim com vírgula e um dígito", mutar: func(e *Entrada) { e.JanelaFim = "2026-12-10T04:00:00,5Z" }},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			e := prepEntrada()
			caso.mutar(&e)
			r := Descobrir(e)
			if r.Elegivel || !r.Contem(MotivoJanelaInvalida) {
				t.Fatalf("esperado motivo %s, obtido: %+v", MotivoJanelaInvalida, r.Motivos)
			}
			p, err := Planejar(e)
			if err == nil {
				t.Fatalf("preparação deveria recusar a janela com dez dígitos")
			}
			var ep *ErroPreparacao
			if !errors.As(err, &ep) || !(&ResultadoDescoberta{Motivos: ep.Motivos}).Contem(MotivoJanelaInvalida) {
				t.Fatalf("erro deveria carregar o motivo %s: %v", MotivoJanelaInvalida, err)
			}
			if !reflect.DeepEqual(p, Plano{}) {
				t.Fatalf("recusa não pode entregar plano parcial: %+v", p)
			}
		})
	}
}

func TestJanelaForaDaFaixaUTCRecusa(t *testing.T) {
	casos := []struct {
		nome  string
		mutar func(*Entrada)
	}{
		{nome: "fim cai no ano 10000 em UTC", mutar: func(e *Entrada) { e.JanelaFim = "9999-12-31T23:00:00-02:00" }},
		{
			nome: "início cai no ano -1 em UTC",
			mutar: func(e *Entrada) {
				e.JanelaInicio = "0000-01-01T00:30:00+02:00"
				e.JanelaFim = "0000-01-01T04:00:00Z"
			},
		},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			e := prepEntrada()
			caso.mutar(&e)
			r := Descobrir(e)
			if r.Elegivel || !r.Contem(MotivoJanelaInvalida) {
				t.Fatalf("esperado motivo %s, obtido: %+v", MotivoJanelaInvalida, r.Motivos)
			}
			p, err := Planejar(e)
			if err == nil || !reflect.DeepEqual(p, Plano{}) {
				t.Fatalf("recusa fora da faixa não pode entregar plano: %+v, %v", p, err)
			}
		})
	}
	// O limite representável em si continua aceito.
	e := prepEntrada()
	e.JanelaFim = "9999-12-31T23:59:59Z"
	if r := Descobrir(e); !r.Elegivel {
		t.Fatalf("fim no limite representável deveria preparar: %+v", r.Motivos)
	}
}

func TestDetalhesExtrasDeterministicosOrdenados(t *testing.T) {
	extraUm := DetalheMigracao{Nome: "20261104000000_extra_um", SHA256: prepSoma("extra um"), Impacto: "coluna anulável nova", LocksBackfill: "sem backfill"}
	extraDois := DetalheMigracao{Nome: "20261105000000_extra_dois", SHA256: prepSoma("extra dois"), Impacto: "coluna anulável nova", LocksBackfill: "sem backfill"}
	esperado := "detalhes sem migração nova correspondente: 20261104000000_extra_um, 20261105000000_extra_dois"
	e1 := prepEntrada()
	e1.Detalhes = append(prepDetalhes(), extraDois, extraUm)
	e2 := prepEntrada()
	e2.Detalhes = append(prepDetalhes(), extraUm, extraDois)
	r1 := Descobrir(e1)
	r2 := Descobrir(e2)
	if r1.Elegivel {
		t.Fatalf("detalhes extras deveriam recusar a descoberta: %+v", r1.Motivos)
	}
	if !slices.Equal(r1.Motivos, r2.Motivos) {
		t.Fatalf("ordem dos extras não pode mudar os motivos:\n%+v\n%+v", r1.Motivos, r2.Motivos)
	}
	encontrado := false
	for _, m := range r1.Motivos {
		if m.Codigo == MotivoLoteIncompleto {
			if m.Detalhe != esperado {
				t.Fatalf("detalhe esperado %q, obtido %q", esperado, m.Detalhe)
			}
			encontrado = true
		}
	}
	if !encontrado {
		t.Fatalf("esperado motivo %s com o agregado ordenado: %+v", MotivoLoteIncompleto, r1.Motivos)
	}
}

func TestSQLUTF8ForaDoSubconjuntoASCIIPrepara(t *testing.T) {
	sqlUTF8 := "-- comentário com ç\nALTER TABLE ensaio ADD COLUMN nota integer;"
	e := prepEntrada()
	prepTrocarSQLAlvo(&e, prepMigNova, sqlUTF8)
	e.Detalhes[0].SHA256 = prepSoma(sqlUTF8)
	if r := Descobrir(e); !r.Elegivel {
		t.Fatalf("SQL UTF-8 fora do subconjunto ASCII deveria ser elegível no preparo assistido: %+v", r.Motivos)
	}
	p, err := Planejar(e)
	if err != nil {
		t.Fatalf("preparação de SQL UTF-8: %v", err)
	}
	if len(p.Lote) != 2 || p.Lote[0].Nome != prepMigNova || p.Lote[0].SQL != sqlUTF8 {
		t.Fatalf("SQL UTF-8 deveria constar no plano: %+v", p.Lote)
	}
	if p.ClasseLote != string(lote.ForaDaPolitica) {
		t.Fatalf("classe do lote divergente: %s", p.ClasseLote)
	}
}

func TestPlanoEstavelMesmaEntradaMesmoHash(t *testing.T) {
	p1, err := Planejar(prepEntrada())
	if err != nil {
		t.Fatalf("primeira preparação: %v", err)
	}
	p2, err := Planejar(prepEntrada())
	if err != nil {
		t.Fatalf("segunda preparação: %v", err)
	}
	if p1.SHA256() != p2.SHA256() {
		t.Fatalf("mesma entrada gerou hashes distintos: %s e %s", p1.SHA256(), p2.SHA256())
	}
	b1, _ := p1.Serializar()
	b2, _ := p2.Serializar()
	if !bytes.Equal(b1, b2) {
		t.Fatalf("serializações divergentes para a mesma entrada")
	}

	// Ordem de detalhes e de entradas do inventário não muda o plano:
	// a ordem do lote vem da classificação por nome.
	e := prepEntrada()
	e.Detalhes[0], e.Detalhes[1] = e.Detalhes[1], e.Detalhes[0]
	invertidas := make([]lote.Entrada, 0, len(e.MigracoesAlvo.Entradas))
	for i := len(e.MigracoesAlvo.Entradas) - 1; i >= 0; i-- {
		invertidas = append(invertidas, e.MigracoesAlvo.Entradas[i])
	}
	e.MigracoesAlvo.Entradas = invertidas
	p3, err := Planejar(e)
	if err != nil {
		t.Fatalf("preparação com ordem distinta: %v", err)
	}
	if p3.SHA256() != p1.SHA256() {
		t.Fatalf("ordem de entrada não deveria mudar o hash: %s e %s", p3.SHA256(), p1.SHA256())
	}
}

func TestPreparacaoNaoAlteraEntradas(t *testing.T) {
	e := prepEntrada()
	antes, err := json.Marshal(e)
	if err != nil {
		t.Fatalf("serialização inicial: %v", err)
	}
	_ = Descobrir(e)
	if _, err := Planejar(e); err != nil {
		t.Fatalf("preparação: %v", err)
	}
	depois, err := json.Marshal(e)
	if err != nil {
		t.Fatalf("serialização final: %v", err)
	}
	if !bytes.Equal(antes, depois) {
		t.Fatalf("preparação alterou as entradas injetadas")
	}
}

func TestPlanoNaoExpoeModeloNemIdentificadoresDeEfeito(t *testing.T) {
	p, err := Planejar(prepEntrada())
	if err != nil {
		t.Fatalf("preparação: %v", err)
	}
	b, err := p.Serializar()
	if err != nil {
		t.Fatalf("serialização: %v", err)
	}
	if bytes.Contains(b, []byte("sentinela-nao-pode-vazar")) {
		t.Fatalf("plano expôs valor presente apenas no modelo Compose")
	}
	if bytes.Contains(b, []byte("backup_id")) || bytes.Contains(b, []byte("aprovacao")) {
		t.Fatalf("plano não pode conter backup da tentativa nem aprovação")
	}
	if p.Compose.SHA256ModeloBase == "" || p.Compose.SHA256ModeloAlvo == "" {
		t.Fatalf("plano deveria registrar os hashes do contrato: %+v", p.Compose)
	}
	if !slicesIguais(p.Compose.Diferencas, []string{"app.environment.COMMIT_SHA", "app.image"}) {
		t.Fatalf("diferenças do contrato divergentes: %+v", p.Compose.Diferencas)
	}
}

func slicesIguais(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func TestTiposDePreparacaoSemInterfacesDeEscrita(t *testing.T) {
	tipos := []reflect.Type{
		reflect.TypeOf(Entrada{}),
		reflect.TypeOf(Plano{}),
		reflect.TypeOf(ResultadoDescoberta{}),
		reflect.TypeOf(Alvo{}),
		reflect.TypeOf(Imagem{}),
		reflect.TypeOf(DetalheMigracao{}),
		reflect.TypeOf(MigracaoPlano{}),
		reflect.TypeOf(ContratoComposePlano{}),
		reflect.TypeOf(Motivo{}),
	}
	for _, tipo := range tipos {
		if campo := campoComEscrita(tipo, map[reflect.Type]bool{}); campo != "" {
			t.Fatalf("tipo %s expõe campo de escrita em %s", tipo.Name(), campo)
		}
	}
}

func campoComEscrita(tipo reflect.Type, visitados map[reflect.Type]bool) string {
	if tipo == nil || visitados[tipo] {
		return ""
	}
	visitados[tipo] = true
	switch tipo.Kind() {
	case reflect.Interface, reflect.Func, reflect.Chan:
		return tipo.String()
	case reflect.Pointer, reflect.Slice, reflect.Array:
		return campoComEscrita(tipo.Elem(), visitados)
	case reflect.Struct:
		for i := 0; i < tipo.NumField(); i++ {
			if campo := campoComEscrita(tipo.Field(i).Type, visitados); campo != "" {
				return tipo.Field(i).Name + " (" + campo + ")"
			}
		}
	case reflect.Map:
		if campo := campoComEscrita(tipo.Key(), visitados); campo != "" {
			return campo
		}
		return campoComEscrita(tipo.Elem(), visitados)
	}
	return ""
}
