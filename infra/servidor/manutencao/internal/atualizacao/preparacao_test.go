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
	"strings"
	"testing"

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
		nome   string
		mutar  func(*Entrada)
		codigo string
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
			nome:   "primeiro pai divergente",
			mutar:  func(e *Entrada) { e.MigracoesAlvo.PrimeiroPai = strings.Repeat("c", 40) },
			codigo: "migracoes_fora_da_politica_automatica",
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
