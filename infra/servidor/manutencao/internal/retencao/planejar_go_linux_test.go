// Exercita a seleção somente leitura de conjuntos Go com arquivos sintéticos.
package retencao

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

const (
	baseGoLocalAntiga  = "frequenciapp-20260101T000000Z-11111111"
	baseGoLocalMedia   = "frequenciapp-20260201T000000Z-22222222"
	baseGoLocalRecente = "frequenciapp-20260301T000000Z-33333333"
	baseGoLocalNova    = "frequenciapp-20260401T000000Z-44444444"
	baseGoLocalSemana  = "frequenciapp-20261120T000000Z-55555555"
	opGoLocalUm        = "00000000-0000-4000-8000-000000000001"
	opGoLocalDois      = "00000000-0000-4000-8000-000000000002"
)

type cenarioGoLocal struct {
	raiz     string
	origem   OrigemGoLocal
	politica Politica
	recibos  map[string]Recibo
	membros  map[string][]MembroObservado
}

func montarPoliticaGoLocal() Politica {
	minimo, dias := 0, 30
	return Politica{
		Escopo:             Escopo{Alvo: "instalacao-go-sintetica", Banco: "frequencia", Schema: "public", Destino: ""},
		Copia:              Local,
		Agora:              time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC),
		ValidadeObservacao: time.Minute,
		Minimo:             &minimo,
		Dias:               &dias,
	}
}

func prepararGoLocalQA(t *testing.T) *cenarioGoLocal {
	t.Helper()
	raiz := t.TempDir()
	c := &cenarioGoLocal{
		raiz:     raiz,
		origem:   OrigemGoLocal{Armazenamento: filepath.Join(raiz, "armazenamento"), Estado: filepath.Join(raiz, "estado"), Dados: filepath.Join(raiz, "dados")},
		politica: montarPoliticaGoLocal(),
		recibos:  make(map[string]Recibo),
		membros:  make(map[string][]MembroObservado),
	}
	for _, pasta := range []string{
		c.origem.Armazenamento,
		filepath.Join(c.origem.Estado, "recibos"),
		filepath.Join(c.origem.Dados, "pins"),
		filepath.Join(c.origem.Dados, "journal"),
	} {
		if err := os.MkdirAll(pasta, 0700); err != nil {
			t.Fatal(err)
		}
	}
	return c
}

func bytesMembroGoLocalQA(a MembroObservado, r Recibo) []byte {
	if a.Nome == r.Nome {
		return r.Bytes
	}
	nome, sidecar := strings.CutSuffix(a.Nome, ".sha256")
	dados := []byte("bytes sintéticos de " + nome)
	if sidecar {
		dados = []byte(hash(dados) + "  " + nome + "\n")
	}
	return dados
}

func (c *cenarioGoLocal) adicionar(t *testing.T, base, em, cifra string) {
	t.Helper()
	r, membros := reciboPlanoQA(t, base, em, cifra, c.politica.Escopo, cifra == "age")
	gravarLegadoQA(t, filepath.Join(c.origem.Estado, "recibos", r.Nome), r.Bytes)
	dir := filepath.Join(c.origem.Armazenamento, base)
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	for _, a := range membros {
		gravarLegadoQA(t, filepath.Join(dir, a.Nome), bytesMembroGoLocalQA(a, r))
	}
	c.recibos[base] = r
	c.membros[base] = membros
}

func (c *cenarioGoLocal) gravarPinQA(t *testing.T, op, base string, historico bool) {
	t.Helper()
	r := c.recibos[base]
	pasta := filepath.Join(c.origem.Dados, "pins", op)
	if err := os.MkdirAll(pasta, 0700); err != nil {
		t.Fatal(err)
	}
	var arquivos []map[string]string
	for _, a := range c.membros[base] {
		gravarLegadoQA(t, filepath.Join(pasta, a.Nome), bytesMembroGoLocalQA(a, r))
		arquivos = append(arquivos, map[string]string{"nome": a.Nome, "sha256": a.SHA256})
	}
	ponteiro := jsonLegadoQA(t, map[string]any{
		"recibo": r.Nome, "arquivo": c.membros[base][0].Nome,
		"sha256": c.membros[base][0].SHA256, "schema": c.politica.Escopo.Schema,
	})
	arquivos = append(arquivos, map[string]string{"nome": "ponteiro.json", "sha256": hash(ponteiro)})
	gravarLegadoQA(t, filepath.Join(pasta, "ponteiro.json"), ponteiro)
	pin := map[string]any{"versao": 1, "operacao": op, "alvo": c.politica.Escopo.Alvo, "arquivos": arquivos}
	if !historico {
		pin["conjunto"] = base
		pin["reciboSha256"] = r.SHA256
	}
	gravarLegadoQA(t, filepath.Join(pasta, "pin.json"), jsonLegadoQA(t, pin))
}

func (c *cenarioGoLocal) gravarJournalQA(t *testing.T, op, acao string, concluida bool) {
	t.Helper()
	pasta := filepath.Join(c.origem.Dados, "journal", op)
	if err := os.MkdirAll(pasta, 0700); err != nil {
		t.Fatal(err)
	}
	intencao := jsonLegadoQA(t, map[string]any{"versao": 1, "alvo": c.politica.Escopo.Alvo, "operacao": op, "acao": acao})
	shaIntencao := gravarLegadoQA(t, filepath.Join(pasta, "intencao.json"), intencao)
	fimNome, status := "concluida.json", 0
	if !concluida {
		fimNome, status = "abortada.json", 20
	}
	fim := jsonLegadoQA(t, map[string]any{
		"versao": 1, "alvo": c.politica.Escopo.Alvo, "operacao": op,
		"intencaoSha256": shaIntencao, "status": status,
	})
	gravarLegadoQA(t, filepath.Join(pasta, fimNome), fim)
}

func evidenciaMigracoesAutoValidaQA() map[string]any {
	return map[string]any{
		"lote": map[string]any{
			"base": strings.Repeat("a", 40),
			"alvo": strings.Repeat("b", 40),
			"migracoes": []any{
				map[string]any{"caminho": "prisma/migrations/20260101000000_primeira/migration.sql", "sha256": strings.Repeat("c", 64)},
				map[string]any{"caminho": "prisma/migrations/20260201000000_segunda/migration.sql", "sha256": strings.Repeat("d", 64)},
			},
		},
		"ensaio":      map[string]any{"runId": 123, "tentativa": 1},
		"recuperacao": strings.Repeat("e", 64),
		"imagem":      "sha256:" + strings.Repeat("f", 64),
	}
}

type journalAutoQA struct {
	op                string
	acao              string
	migracoesAuto     bool
	concluida         bool
	evidencia         map[string]any
	semMigracoesAuto  bool
	recusa            bool
	modificarIntencao func(map[string]any)
	modificarFim      func(map[string]any)
	modificarRecusa   func(map[string]any)
}

func (c *cenarioGoLocal) gravarJournalAutoQA(t *testing.T, cfg journalAutoQA) {
	t.Helper()
	pasta := filepath.Join(c.origem.Dados, "journal", cfg.op)
	if err := os.MkdirAll(pasta, 0700); err != nil {
		t.Fatal(err)
	}
	acao := cfg.acao
	if acao == "" {
		acao = "atualizar"
	}
	intencaoMap := map[string]any{"versao": 1, "alvo": c.politica.Escopo.Alvo, "operacao": cfg.op, "acao": acao}
	if cfg.migracoesAuto {
		intencaoMap["migracoesAuto"] = true
	}
	if cfg.modificarIntencao != nil {
		cfg.modificarIntencao(intencaoMap)
	}
	shaIntencao := gravarLegadoQA(t, filepath.Join(pasta, "intencao.json"), jsonLegadoQA(t, intencaoMap))
	shaAprovacao := ""
	if cfg.concluida && cfg.migracoesAuto && acao == "atualizar" && !cfg.semMigracoesAuto {
		evidencia := cfg.evidencia
		if evidencia == nil {
			evidencia = evidenciaMigracoesAutoValidaQA()
		}
		bytesPin, err := os.ReadFile(filepath.Join(c.origem.Dados, "pins", cfg.op, "pin.json"))
		if err != nil {
			t.Fatal(err)
		}
		aprovacao := map[string]any{
			"versao": 1, "alvo": c.politica.Escopo.Alvo, "operacao": cfg.op,
			"pinSha256": hash(bytesPin), "em": "2026-11-29T12:00:00Z",
		}
		for nome, valor := range evidencia {
			aprovacao[nome] = valor
		}
		shaAprovacao = gravarLegadoQA(t, filepath.Join(pasta, "migracoes-auto.json"), jsonLegadoQA(t, aprovacao))
	}
	shaRecusa := ""
	if !cfg.concluida && cfg.recusa {
		recusaMap := map[string]any{
			"versao": 1, "alvo": c.politica.Escopo.Alvo, "operacao": cfg.op,
			"intencaoSha256": shaIntencao,
		}
		if cfg.modificarRecusa != nil {
			cfg.modificarRecusa(recusaMap)
		}
		shaRecusa = gravarLegadoQA(t, filepath.Join(pasta, "recusa-migracoes-auto.json"), jsonLegadoQA(t, recusaMap))
	}
	fimNome, status := "concluida.json", 0
	if !cfg.concluida {
		fimNome, status = "abortada.json", 20
	}
	fimMap := map[string]any{
		"versao": 1, "alvo": c.politica.Escopo.Alvo, "operacao": cfg.op,
		"intencaoSha256": shaIntencao, "status": status,
	}
	if shaAprovacao != "" {
		fimMap["migracoesAutoSha256"] = shaAprovacao
	}
	if shaRecusa != "" {
		fimMap["recusaSha256"] = shaRecusa
	}
	if cfg.modificarFim != nil {
		cfg.modificarFim(fimMap)
	}
	gravarLegadoQA(t, filepath.Join(pasta, fimNome), jsonLegadoQA(t, fimMap))
}

func basesDosCandidatos(plano PlanoGoLocal) []string {
	bases := make([]string, 0, len(plano.Candidatos))
	for _, conjunto := range plano.Candidatos {
		bases = append(bases, conjunto.Base)
	}
	return bases
}

func motivosDosProtegidos(plano PlanoGoLocal) map[string]string {
	motivos := make(map[string]string, len(plano.Protegidos))
	for _, protegido := range plano.Protegidos {
		motivos[protegido.Base] = protegido.Motivo
	}
	return motivos
}

func exigirProtegidosQA(t *testing.T, plano PlanoGoLocal, esperados []ProtegidoGoLocal) {
	t.Helper()
	if !reflect.DeepEqual(plano.Protegidos, esperados) {
		t.Fatalf("Protegidos divergentes: obtido %+v, esperado %+v", plano.Protegidos, esperados)
	}
}

func TestPlanejarGoLocalPisoIdadeEPlanoSemEscrita(t *testing.T) {
	c := prepararGoLocalQA(t)
	c.adicionar(t, baseGoLocalAntiga, "2026-01-01T00:01:00Z", "gpg")
	c.adicionar(t, baseGoLocalMedia, "2026-02-01T00:01:00Z", "age")
	c.adicionar(t, baseGoLocalRecente, "2026-03-01T00:01:00Z", "gpg")
	c.adicionar(t, baseGoLocalNova, "2026-04-01T00:01:00Z", "gpg")
	// Arquivos planos e diretório órfão no armazenamento ficam fora da seleção.
	gravarLegadoQA(t, filepath.Join(c.origem.Armazenamento, "frequenciapp-20260102T000000Z-99999999.dump.gpg"), []byte("plano sintético"))
	gravarLegadoQA(t, filepath.Join(c.origem.Armazenamento, "frequenciapp-20260102T000000Z-99999999.confirmado.json"), []byte("{}"))
	orfa := filepath.Join(c.origem.Armazenamento, "frequenciapp-20260103T000000Z-88888888")
	if err := os.MkdirAll(orfa, 0700); err != nil {
		t.Fatal(err)
	}
	gravarLegadoQA(t, filepath.Join(orfa, "frequenciapp-20260103T000000Z-88888888.dump.gpg"), []byte("órfão sintético"))
	*c.politica.Minimo = 2
	antes := retratoPlanoQA(t, c.raiz)
	plano, err := PlanejarGoLocal(t.Context(), c.origem, c.politica)
	if err != nil || plano.Confirmados != 4 || !reflect.DeepEqual(basesDosCandidatos(plano), []string{baseGoLocalMedia, baseGoLocalAntiga}) {
		t.Fatalf("Piso deveria proteger os dois mais recentes: %+v, %v", plano, err)
	}
	exigirProtegidosQA(t, plano, []ProtegidoGoLocal{
		{Base: baseGoLocalNova, Motivo: MotivoUltimaCopiaConfirmada},
		{Base: baseGoLocalRecente, Motivo: MotivoPiso},
	})
	if len(plano.Candidatos[0].Membros) != 5 || plano.Candidatos[0].Membros[4].Nome != baseGoLocalMedia+".confirmado.json" {
		t.Fatalf("Candidato deveria listar os membros exatos com o recibo por último: %+v", plano.Candidatos[0])
	}
	if !mesmoRetratoQA(antes, retratoPlanoQA(t, c.raiz)) {
		t.Fatal("A seleção somente leitura alterou a árvore de arquivos.")
	}
}

func TestPlanejarGoLocalIdadeProtegeRecenteAlemDoPiso(t *testing.T) {
	c := prepararGoLocalQA(t)
	c.adicionar(t, baseGoLocalAntiga, "2026-01-01T00:01:00Z", "gpg")
	c.adicionar(t, baseGoLocalSemana, "2026-11-20T00:01:00Z", "gpg")
	plano, err := PlanejarGoLocal(t.Context(), c.origem, c.politica)
	if err != nil || plano.Confirmados != 2 || !reflect.DeepEqual(basesDosCandidatos(plano), []string{baseGoLocalAntiga}) {
		t.Fatalf("Idade deveria proteger o conjunto recente mesmo com piso zero: %+v, %v", plano, err)
	}
	exigirProtegidosQA(t, plano, []ProtegidoGoLocal{
		{Base: baseGoLocalSemana, Motivo: MotivoUltimaCopiaConfirmada},
	})
}

func TestPlanejarGoLocalPinAntigoEUltimoUsadoProtegem(t *testing.T) {
	c := prepararGoLocalQA(t)
	c.adicionar(t, baseGoLocalAntiga, "2026-01-01T00:01:00Z", "gpg")
	c.adicionar(t, baseGoLocalMedia, "2026-02-01T00:01:00Z", "gpg")
	c.adicionar(t, baseGoLocalRecente, "2026-03-01T00:01:00Z", "gpg")
	c.gravarPinQA(t, opGoLocalUm, baseGoLocalAntiga, false)
	c.gravarJournalQA(t, opGoLocalUm, "atualizar", true)
	c.origem.UltimoUsado = ReferenciaLocal{Base: baseGoLocalMedia, ReciboSHA256: c.recibos[baseGoLocalMedia].SHA256}
	antes := retratoPlanoQA(t, c.raiz)
	plano, err := PlanejarGoLocal(t.Context(), c.origem, c.politica)
	if err != nil || plano.Confirmados != 3 || len(plano.Candidatos) != 0 {
		t.Fatalf("Pin antigo, último usado injetado e última cópia deveriam proteger os conjuntos: %+v, %v", plano, err)
	}
	exigirProtegidosQA(t, plano, []ProtegidoGoLocal{
		{Base: baseGoLocalRecente, Motivo: MotivoUltimaCopiaConfirmada},
		{Base: baseGoLocalMedia, Motivo: MotivoUltimoUsado},
		{Base: baseGoLocalAntiga, Motivo: MotivoPin},
	})
	if !mesmoRetratoQA(antes, retratoPlanoQA(t, c.raiz)) {
		t.Fatal("A seleção com pins alterou a árvore de arquivos.")
	}
}

func TestPlanejarGoLocalReconhecePinHistoricoComPonteiro(t *testing.T) {
	c := prepararGoLocalQA(t)
	c.adicionar(t, baseGoLocalAntiga, "2026-01-01T00:01:00Z", "gpg")
	c.adicionar(t, baseGoLocalMedia, "2026-02-01T00:01:00Z", "gpg")
	c.gravarPinQA(t, opGoLocalDois, baseGoLocalAntiga, true)
	c.gravarJournalQA(t, opGoLocalDois, "atualizar", true)
	plano, err := PlanejarGoLocal(t.Context(), c.origem, c.politica)
	if err != nil || plano.Confirmados != 2 || len(plano.Candidatos) != 0 {
		t.Fatalf("Pin histórico com ponteiro deveria proteger o conjunto antigo: %+v, %v", plano, err)
	}
	exigirProtegidosQA(t, plano, []ProtegidoGoLocal{
		{Base: baseGoLocalMedia, Motivo: MotivoUltimaCopiaConfirmada},
		{Base: baseGoLocalAntiga, Motivo: MotivoPin},
	})
}

func TestPlanejarGoLocalRecusaPinMalformadoOuInventarioIncompleto(t *testing.T) {
	const shaZero = "0000000000000000000000000000000000000000000000000000000000000000"
	for nome, modificar := range map[string]func(*testing.T, *cenarioGoLocal){
		"pin ilegível": func(t *testing.T, c *cenarioGoLocal) {
			gravarLegadoQA(t, filepath.Join(c.origem.Dados, "pins", opGoLocalUm, "pin.json"), []byte("{inválido"))
		},
		"alvo divergente": func(t *testing.T, c *cenarioGoLocal) {
			nome := filepath.Join(c.origem.Dados, "pins", opGoLocalUm, "pin.json")
			b, err := os.ReadFile(nome)
			if err != nil {
				t.Fatal(err)
			}
			gravarLegadoQA(t, nome, []byte(strings.Replace(string(b), c.politica.Escopo.Alvo, "outra-instalacao", 1)))
		},
		"hash do recibo divergente": func(t *testing.T, c *cenarioGoLocal) {
			nome := filepath.Join(c.origem.Dados, "pins", opGoLocalUm, "pin.json")
			b, err := os.ReadFile(nome)
			if err != nil {
				t.Fatal(err)
			}
			gravarLegadoQA(t, nome, []byte(strings.Replace(string(b), c.recibos[baseGoLocalAntiga].SHA256, shaZero, 1)))
		},
		"cópia do pin divergente": func(t *testing.T, c *cenarioGoLocal) {
			gravarLegadoQA(t, filepath.Join(c.origem.Dados, "pins", opGoLocalUm, baseGoLocalAntiga+".dump.gpg"), []byte("cópia adulterada"))
		},
		"arquivo extra no pin": func(t *testing.T, c *cenarioGoLocal) {
			gravarLegadoQA(t, filepath.Join(c.origem.Dados, "pins", opGoLocalUm, "extra.json"), []byte("{}"))
		},
		"diretório de pins ausente": func(t *testing.T, c *cenarioGoLocal) {
			if err := os.RemoveAll(filepath.Join(c.origem.Dados, "pins")); err != nil {
				t.Fatal(err)
			}
		},
		"atualização concluída sem pin": func(t *testing.T, c *cenarioGoLocal) {
			if err := os.RemoveAll(filepath.Join(c.origem.Dados, "pins", opGoLocalUm)); err != nil {
				t.Fatal(err)
			}
			c.gravarJournalQA(t, opGoLocalUm, "atualizar", true)
		},
		"referência injetada divergente": func(t *testing.T, c *cenarioGoLocal) {
			c.origem.Tentativa = ReferenciaLocal{Base: baseGoLocalAntiga, ReciboSHA256: shaZero}
		},
	} {
		t.Run(nome, func(t *testing.T) {
			c := prepararGoLocalQA(t)
			c.adicionar(t, baseGoLocalAntiga, "2026-01-01T00:01:00Z", "gpg")
			c.adicionar(t, baseGoLocalMedia, "2026-02-01T00:01:00Z", "gpg")
			c.gravarPinQA(t, opGoLocalUm, baseGoLocalAntiga, false)
			c.gravarJournalQA(t, opGoLocalUm, "atualizar", true)
			modificar(t, c)
			antes := retratoPlanoQA(t, c.raiz)
			plano, err := PlanejarGoLocal(t.Context(), c.origem, c.politica)
			if !errors.Is(err, ErrRetratoGoLocal) || !reflect.DeepEqual(plano, PlanoGoLocal{}) {
				t.Fatalf("Pin inválido deveria recusar a seleção inteira sem plano: %+v, %v", plano, err)
			}
			if !mesmoRetratoQA(antes, retratoPlanoQA(t, c.raiz)) {
				t.Fatal("A recusa alterou a árvore de arquivos.")
			}
		})
	}
}

func TestPlanejarGoLocalIncompletoOuAdulteradoNaoConta(t *testing.T) {
	for nome, modificar := range map[string]func(*testing.T, *cenarioGoLocal){
		"membro ausente": func(t *testing.T, c *cenarioGoLocal) {
			if err := os.Remove(filepath.Join(c.origem.Armazenamento, baseGoLocalAntiga, baseGoLocalAntiga+".dump.gpg")); err != nil {
				t.Fatal(err)
			}
		},
		"membro adulterado": func(t *testing.T, c *cenarioGoLocal) {
			gravarLegadoQA(t, filepath.Join(c.origem.Armazenamento, baseGoLocalAntiga, baseGoLocalAntiga+".dump.gpg"), []byte("conteúdo adulterado"))
		},
		"arquivo extra no conjunto": func(t *testing.T, c *cenarioGoLocal) {
			gravarLegadoQA(t, filepath.Join(c.origem.Armazenamento, baseGoLocalAntiga, "extra.txt"), []byte("extra"))
		},
		"diretório ausente": func(t *testing.T, c *cenarioGoLocal) {
			if err := os.RemoveAll(filepath.Join(c.origem.Armazenamento, baseGoLocalAntiga)); err != nil {
				t.Fatal(err)
			}
		},
	} {
		t.Run(nome, func(t *testing.T) {
			c := prepararGoLocalQA(t)
			c.adicionar(t, baseGoLocalAntiga, "2026-01-01T00:01:00Z", "gpg")
			c.adicionar(t, baseGoLocalMedia, "2026-02-01T00:01:00Z", "gpg")
			modificar(t, c)
			antes := retratoPlanoQA(t, c.raiz)
			plano, err := PlanejarGoLocal(t.Context(), c.origem, c.politica)
			if err != nil || plano.Confirmados != 1 || len(plano.Candidatos) != 0 {
				t.Fatalf("Conjunto incompleto ou adulterado não deveria contar nem ser candidato: %+v, %v", plano, err)
			}
			exigirProtegidosQA(t, plano, []ProtegidoGoLocal{
				{Base: baseGoLocalMedia, Motivo: MotivoUltimaCopiaConfirmada},
			})
			if !mesmoRetratoQA(antes, retratoPlanoQA(t, c.raiz)) {
				t.Fatal("A seleção alterou a árvore de arquivos.")
			}
		})
	}
}

func TestPlanejarGoLocalRecusaErroDeEnumeracaoDoConjunto(t *testing.T) {
	c := prepararGoLocalQA(t)
	c.adicionar(t, baseGoLocalAntiga, "2026-01-01T00:01:00Z", "gpg")
	// Estoura o limite global de entradas da retrato fotográfico ao abrir o
	// conjunto: falha de enumeração recusa o plano inteiro em vez de apenas
	// excluir o conjunto como se estivesse comprovadamente incompleto.
	dir := filepath.Join(c.origem.Armazenamento, baseGoLocalAntiga)
	for i := 0; i <= limiteEntradasLegado; i++ {
		if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("extra-%06d", i)), nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	plano, err := PlanejarGoLocal(t.Context(), c.origem, c.politica)
	if !errors.Is(err, ErrRetratoGoLocal) {
		t.Fatalf("erro de enumeração deveria recusar a seleção: %+v, %v", plano, err)
	}
	if !reflect.DeepEqual(plano, PlanoGoLocal{}) {
		t.Fatalf("recusa por enumeração não pode entregar plano parcial: %+v", plano)
	}
}

func TestPlanejarGoLocalExcedenteMaisNovoNaoTiraUltimaCopiaIntegra(t *testing.T) {
	c := prepararGoLocalQA(t)
	c.adicionar(t, baseGoLocalAntiga, "2026-01-01T00:01:00Z", "gpg")
	c.adicionar(t, baseGoLocalNova, "2026-04-01T00:01:00Z", "gpg")
	// O conjunto mais novo excede o teto do sidecar (1 KiB): fica fora sem
	// leitura, e a seleção continua com a única íntegra protegida.
	caminhoSidecar := filepath.Join(
		c.origem.Armazenamento, baseGoLocalNova, baseGoLocalNova+".dump.gpg.sha256",
	)
	if err := os.WriteFile(caminhoSidecar, []byte(strings.Repeat("x", 1025)), 0o600); err != nil {
		t.Fatal(err)
	}
	antes := retratoPlanoQA(t, c.raiz)
	plano, err := PlanejarGoLocal(t.Context(), c.origem, c.politica)
	if err != nil {
		t.Fatalf("excedente comprovado não deveria derrubar a seleção: %v", err)
	}
	if plano.Confirmados != 1 || len(plano.Candidatos) != 0 {
		t.Fatalf("esperada a única íntegra contada e protegida: %+v", plano.Plano)
	}
	if len(plano.Protegidos) != 1 ||
		plano.Protegidos[0].Base != baseGoLocalAntiga ||
		plano.Protegidos[0].Motivo != MotivoUltimaCopiaConfirmada {
		t.Fatalf("proteção da última íntegra divergente: %+v", plano.Protegidos)
	}
	if !mesmoRetratoQA(antes, retratoPlanoQA(t, c.raiz)) {
		t.Fatal("A seleção alterou a árvore de arquivos.")
	}
}

func TestPlanejarGoLocalPisoEIdadeSeguemContratoDoPlanejador(t *testing.T) {
	t.Run("negativos e nulos recusam", func(t *testing.T) {
		for nome, ajustar := range map[string]func(Politica) Politica{
			"piso negativo":  func(p Politica) Politica { v := -1; p.Minimo = &v; return p },
			"idade negativa": func(p Politica) Politica { v := -1; p.Dias = &v; return p },
			"piso nulo":      func(p Politica) Politica { p.Minimo = nil; return p },
			"idade nula":     func(p Politica) Politica { p.Dias = nil; return p },
		} {
			t.Run(nome, func(t *testing.T) {
				c := prepararGoLocalQA(t)
				c.adicionar(t, baseGoLocalAntiga, "2026-01-01T00:01:00Z", "gpg")
				plano, err := PlanejarGoLocal(t.Context(), c.origem, ajustar(c.politica))
				if err == nil || !reflect.DeepEqual(plano, PlanoGoLocal{}) {
					t.Fatalf("Política inválida deveria recusar sem plano: %+v, %v", plano, err)
				}
			})
		}
	})
	t.Run("idade zero desativa a seleção", func(t *testing.T) {
		c := prepararGoLocalQA(t)
		c.adicionar(t, baseGoLocalAntiga, "2026-01-01T00:01:00Z", "gpg")
		c.adicionar(t, baseGoLocalMedia, "2026-02-01T00:01:00Z", "gpg")
		*c.politica.Dias = 0
		plano, err := PlanejarGoLocal(t.Context(), c.origem, c.politica)
		if err != nil || plano.Confirmados != 2 || len(plano.Candidatos) != 0 {
			t.Fatalf("Idade zero explícita deveria desativar os candidatos: %+v, %v", plano, err)
		}
		exigirProtegidosQA(t, plano, []ProtegidoGoLocal{
			{Base: baseGoLocalMedia, Motivo: MotivoUltimaCopiaConfirmada},
			{Base: baseGoLocalAntiga, Motivo: MotivoSelecaoDesativada},
		})
	})
	t.Run("contexto cancelado recusa sem plano", func(t *testing.T) {
		c := prepararGoLocalQA(t)
		ctx, cancelar := context.WithCancel(context.Background())
		cancelar()
		plano, err := PlanejarGoLocal(ctx, c.origem, c.politica)
		if !errors.Is(err, context.Canceled) || !reflect.DeepEqual(plano, PlanoGoLocal{}) {
			t.Fatalf("Contexto cancelado deveria recusar sem plano: %+v, %v", plano, err)
		}
	})
}

func TestPlanejarGoLocalExigePinsEJournalPresentes(t *testing.T) {
	t.Run("journal ausente sem pins recusa", func(t *testing.T) {
		c := prepararGoLocalQA(t)
		c.adicionar(t, baseGoLocalAntiga, "2026-01-01T00:01:00Z", "gpg")
		if err := os.RemoveAll(filepath.Join(c.origem.Dados, "journal")); err != nil {
			t.Fatal(err)
		}
		plano, err := PlanejarGoLocal(t.Context(), c.origem, c.politica)
		if !errors.Is(err, ErrRetratoGoLocal) || !reflect.DeepEqual(plano, PlanoGoLocal{}) {
			t.Fatalf("Journal ausente deveria recusar mesmo sem pins: %+v, %v", plano, err)
		}
	})
	t.Run("journal ausente com pin recusa", func(t *testing.T) {
		c := prepararGoLocalQA(t)
		c.adicionar(t, baseGoLocalAntiga, "2026-01-01T00:01:00Z", "gpg")
		c.adicionar(t, baseGoLocalMedia, "2026-02-01T00:01:00Z", "gpg")
		c.gravarPinQA(t, opGoLocalUm, baseGoLocalAntiga, false)
		if err := os.RemoveAll(filepath.Join(c.origem.Dados, "journal")); err != nil {
			t.Fatal(err)
		}
		plano, err := PlanejarGoLocal(t.Context(), c.origem, c.politica)
		if !errors.Is(err, ErrRetratoGoLocal) || !reflect.DeepEqual(plano, PlanoGoLocal{}) {
			t.Fatalf("Journal ausente deveria recusar com pin: %+v, %v", plano, err)
		}
	})
	t.Run("journal presente com pin sem operação recusa", func(t *testing.T) {
		c := prepararGoLocalQA(t)
		c.adicionar(t, baseGoLocalAntiga, "2026-01-01T00:01:00Z", "gpg")
		c.adicionar(t, baseGoLocalMedia, "2026-02-01T00:01:00Z", "gpg")
		c.gravarPinQA(t, opGoLocalUm, baseGoLocalAntiga, false)
		plano, err := PlanejarGoLocal(t.Context(), c.origem, c.politica)
		if !errors.Is(err, ErrRetratoGoLocal) || !reflect.DeepEqual(plano, PlanoGoLocal{}) {
			t.Fatalf("Pin sem operação no journal presente deveria recusar: %+v, %v", plano, err)
		}
	})
	t.Run("pins ausente recusa", func(t *testing.T) {
		c := prepararGoLocalQA(t)
		c.adicionar(t, baseGoLocalAntiga, "2026-01-01T00:01:00Z", "gpg")
		if err := os.RemoveAll(filepath.Join(c.origem.Dados, "pins")); err != nil {
			t.Fatal(err)
		}
		plano, err := PlanejarGoLocal(t.Context(), c.origem, c.politica)
		if !errors.Is(err, ErrRetratoGoLocal) || !reflect.DeepEqual(plano, PlanoGoLocal{}) {
			t.Fatalf("Pins ausente deveria recusar: %+v, %v", plano, err)
		}
	})
	t.Run("ambos presentes e vazios passa", func(t *testing.T) {
		c := prepararGoLocalQA(t)
		c.adicionar(t, baseGoLocalAntiga, "2026-01-01T00:01:00Z", "gpg")
		c.adicionar(t, baseGoLocalMedia, "2026-02-01T00:01:00Z", "gpg")
		plano, err := PlanejarGoLocal(t.Context(), c.origem, c.politica)
		if err != nil || plano.Confirmados != 2 || !reflect.DeepEqual(basesDosCandidatos(plano), []string{baseGoLocalAntiga}) {
			t.Fatalf("Pins e journal vazios presentes deveriam passar: %+v, %v", plano, err)
		}
		exigirProtegidosQA(t, plano, []ProtegidoGoLocal{
			{Base: baseGoLocalMedia, Motivo: MotivoUltimaCopiaConfirmada},
		})
	})
}

func TestPlanejarGoLocalPonteiroOpcionalNoPinNovo(t *testing.T) {
	apontar := func(t *testing.T, c *cenarioGoLocal, op, destino string, atualizarLista bool) {
		t.Helper()
		r := c.recibos[destino]
		ponteiro := jsonLegadoQA(t, map[string]any{
			"recibo": r.Nome, "arquivo": c.membros[destino][0].Nome,
			"sha256": c.membros[destino][0].SHA256, "schema": c.politica.Escopo.Schema,
		})
		pastaPin := filepath.Join(c.origem.Dados, "pins", op)
		bytesVelhos, err := os.ReadFile(filepath.Join(pastaPin, "ponteiro.json"))
		if err != nil {
			t.Fatal(err)
		}
		gravarLegadoQA(t, filepath.Join(pastaPin, "ponteiro.json"), ponteiro)
		if atualizarLista {
			caminhoPin := filepath.Join(pastaPin, "pin.json")
			bytesPin, err := os.ReadFile(caminhoPin)
			if err != nil {
				t.Fatal(err)
			}
			novoPin := strings.Replace(string(bytesPin), hash(bytesVelhos), hash(ponteiro), 1)
			gravarLegadoQA(t, caminhoPin, []byte(novoPin))
		}
	}
	t.Run("ponteiro para outro conjunto passa e pin protege o selecionado", func(t *testing.T) {
		c := prepararGoLocalQA(t)
		c.adicionar(t, baseGoLocalAntiga, "2026-01-01T00:01:00Z", "gpg")
		c.adicionar(t, baseGoLocalMedia, "2026-02-01T00:01:00Z", "gpg")
		c.adicionar(t, baseGoLocalRecente, "2026-03-01T00:01:00Z", "gpg")
		c.gravarPinQA(t, opGoLocalUm, baseGoLocalAntiga, false)
		apontar(t, c, opGoLocalUm, baseGoLocalMedia, true)
		c.gravarJournalQA(t, opGoLocalUm, "atualizar", true)
		plano, err := PlanejarGoLocal(t.Context(), c.origem, c.politica)
		if err != nil || plano.Confirmados != 3 || !reflect.DeepEqual(basesDosCandidatos(plano), []string{baseGoLocalMedia}) {
			t.Fatalf("Pin novo com ponteiro para outro conjunto deveria proteger o selecionado: %+v, %v", plano, err)
		}
		if motivosDosProtegidos(plano)[baseGoLocalAntiga] != MotivoPin {
			t.Fatalf("Conjunto selecionado pelo pin novo deveria ter motivo pin: %+v", plano.Protegidos)
		}
	})
	t.Run("ponteiro com hash divergente recusa", func(t *testing.T) {
		c := prepararGoLocalQA(t)
		c.adicionar(t, baseGoLocalAntiga, "2026-01-01T00:01:00Z", "gpg")
		c.adicionar(t, baseGoLocalMedia, "2026-02-01T00:01:00Z", "gpg")
		c.gravarPinQA(t, opGoLocalUm, baseGoLocalAntiga, false)
		apontar(t, c, opGoLocalUm, baseGoLocalMedia, false)
		c.gravarJournalQA(t, opGoLocalUm, "atualizar", true)
		plano, err := PlanejarGoLocal(t.Context(), c.origem, c.politica)
		if !errors.Is(err, ErrRetratoGoLocal) || !reflect.DeepEqual(plano, PlanoGoLocal{}) {
			t.Fatalf("Ponteiro com hash divergente deveria recusar: %+v, %v", plano, err)
		}
	})
}

func TestPlanejarGoLocalUltimaCopiaConfirmada(t *testing.T) {
	t.Run("piso zero com única cópia íntegra antiga", func(t *testing.T) {
		c := prepararGoLocalQA(t)
		c.adicionar(t, baseGoLocalAntiga, "2026-01-01T00:01:00Z", "gpg")
		plano, err := PlanejarGoLocal(t.Context(), c.origem, c.politica)
		if err != nil || plano.Confirmados != 1 || len(plano.Candidatos) != 0 {
			t.Fatalf("Única cópia íntegra antiga não poderia ser candidata com piso zero: %+v, %v", plano, err)
		}
		exigirProtegidosQA(t, plano, []ProtegidoGoLocal{
			{Base: baseGoLocalAntiga, Motivo: MotivoUltimaCopiaConfirmada},
		})
	})
	t.Run("mais nova incompleta não tira a proteção da única íntegra", func(t *testing.T) {
		c := prepararGoLocalQA(t)
		c.adicionar(t, baseGoLocalAntiga, "2026-01-01T00:01:00Z", "gpg")
		c.adicionar(t, baseGoLocalMedia, "2026-02-01T00:01:00Z", "gpg")
		gravarLegadoQA(t, filepath.Join(c.origem.Armazenamento, baseGoLocalMedia, baseGoLocalMedia+".dump.gpg"), []byte("conteúdo adulterado"))
		plano, err := PlanejarGoLocal(t.Context(), c.origem, c.politica)
		if err != nil || plano.Confirmados != 1 || len(plano.Candidatos) != 0 {
			t.Fatalf("Cópia mais nova incompleta não deveria retirar a proteção da única íntegra: %+v, %v", plano, err)
		}
		exigirProtegidosQA(t, plano, []ProtegidoGoLocal{
			{Base: baseGoLocalAntiga, Motivo: MotivoUltimaCopiaConfirmada},
		})
	})
	t.Run("idade insuficiente além da última", func(t *testing.T) {
		c := prepararGoLocalQA(t)
		c.adicionar(t, baseGoLocalAntiga, "2026-01-01T00:01:00Z", "gpg")
		c.adicionar(t, baseGoLocalRecente, "2026-11-10T00:01:00Z", "gpg")
		c.adicionar(t, baseGoLocalSemana, "2026-11-20T00:01:00Z", "gpg")
		plano, err := PlanejarGoLocal(t.Context(), c.origem, c.politica)
		if err != nil || plano.Confirmados != 3 || !reflect.DeepEqual(basesDosCandidatos(plano), []string{baseGoLocalAntiga}) {
			t.Fatalf("Idade insuficiente deveria proteger além do piso: %+v, %v", plano, err)
		}
		exigirProtegidosQA(t, plano, []ProtegidoGoLocal{
			{Base: baseGoLocalSemana, Motivo: MotivoUltimaCopiaConfirmada},
			{Base: baseGoLocalRecente, Motivo: MotivoIdadeInsuficiente},
		})
	})
	t.Run("conjunto da tentativa tem motivo próprio", func(t *testing.T) {
		c := prepararGoLocalQA(t)
		c.adicionar(t, baseGoLocalAntiga, "2026-01-01T00:01:00Z", "gpg")
		c.adicionar(t, baseGoLocalMedia, "2026-02-01T00:01:00Z", "gpg")
		c.adicionar(t, baseGoLocalRecente, "2026-03-01T00:01:00Z", "gpg")
		c.origem.Tentativa = ReferenciaLocal{Base: baseGoLocalAntiga, ReciboSHA256: c.recibos[baseGoLocalAntiga].SHA256}
		c.origem.UltimoUsado = ReferenciaLocal{Base: baseGoLocalMedia, ReciboSHA256: c.recibos[baseGoLocalMedia].SHA256}
		plano, err := PlanejarGoLocal(t.Context(), c.origem, c.politica)
		if err != nil || plano.Confirmados != 3 || len(plano.Candidatos) != 0 {
			t.Fatalf("Tentativa, último usado e última cópia deveriam proteger: %+v, %v", plano, err)
		}
		exigirProtegidosQA(t, plano, []ProtegidoGoLocal{
			{Base: baseGoLocalRecente, Motivo: MotivoUltimaCopiaConfirmada},
			{Base: baseGoLocalMedia, Motivo: MotivoUltimoUsado},
			{Base: baseGoLocalAntiga, Motivo: MotivoConjuntoDaTentativa},
		})
	})
}

func TestPlanejarGoLocalDesfechoVinculadoAMigracoesAuto(t *testing.T) {
	montar := func(t *testing.T, cfg journalAutoQA) *cenarioGoLocal {
		t.Helper()
		c := prepararGoLocalQA(t)
		c.adicionar(t, baseGoLocalAntiga, "2026-01-01T00:01:00Z", "gpg")
		c.adicionar(t, baseGoLocalMedia, "2026-02-01T00:01:00Z", "gpg")
		c.gravarPinQA(t, opGoLocalUm, baseGoLocalAntiga, false)
		if cfg.op == "" {
			cfg.op = opGoLocalUm
		}
		c.gravarJournalAutoQA(t, cfg)
		return c
	}
	t.Run("concluída automática íntegra passa", func(t *testing.T) {
		c := montar(t, journalAutoQA{migracoesAuto: true, concluida: true})
		plano, err := PlanejarGoLocal(t.Context(), c.origem, c.politica)
		if err != nil || plano.Confirmados != 2 {
			t.Fatalf("Concluída automática íntegra deveria passar: %+v, %v", plano, err)
		}
		exigirProtegidosQA(t, plano, []ProtegidoGoLocal{
			{Base: baseGoLocalMedia, Motivo: MotivoUltimaCopiaConfirmada},
			{Base: baseGoLocalAntiga, Motivo: MotivoPin},
		})
	})
	t.Run("abortada íntegra passa", func(t *testing.T) {
		c := montar(t, journalAutoQA{migracoesAuto: true, concluida: false, recusa: true})
		plano, err := PlanejarGoLocal(t.Context(), c.origem, c.politica)
		if err != nil || plano.Confirmados != 2 {
			t.Fatalf("Abortada automática íntegra deveria passar: %+v, %v", plano, err)
		}
	})
	loteVazio := evidenciaMigracoesAutoValidaQA()
	loteVazio["lote"].(map[string]any)["migracoes"] = []any{}
	loteForaDeOrdem := evidenciaMigracoesAutoValidaQA()
	migracoesValidas := loteForaDeOrdem["lote"].(map[string]any)["migracoes"].([]any)
	loteForaDeOrdem["lote"].(map[string]any)["migracoes"] = []any{migracoesValidas[1], migracoesValidas[0]}
	tentativaZero := evidenciaMigracoesAutoValidaQA()
	tentativaZero["ensaio"].(map[string]any)["tentativa"] = 0
	recuperacaoCurta := evidenciaMigracoesAutoValidaQA()
	recuperacaoCurta["recuperacao"] = "abc"
	shaZero := strings.Repeat("0", 64)
	for nome, cfg := range map[string]journalAutoQA{
		"evidência lote vazio recusa": {
			migracoesAuto: true, concluida: true, evidencia: loteVazio,
		},
		"evidência lote fora de ordem recusa": {
			migracoesAuto: true, concluida: true, evidencia: loteForaDeOrdem,
		},
		"evidência tentativa zero recusa": {
			migracoesAuto: true, concluida: true, evidencia: tentativaZero,
		},
		"evidência recuperação curta recusa": {
			migracoesAuto: true, concluida: true, evidencia: recuperacaoCurta,
		},
		"concluída automática sem migrações-auto recusa": {
			migracoesAuto: true, concluida: true, semMigracoesAuto: true,
		},
		"concluída automática com hash divergente recusa": {
			migracoesAuto: true, concluida: true,
			modificarFim: func(fim map[string]any) { fim["migracoesAutoSha256"] = shaZero },
		},
		"concluída não automática com hash de migrações recusa": {
			migracoesAuto: false, concluida: true,
			modificarFim: func(fim map[string]any) { fim["migracoesAutoSha256"] = shaZero },
		},
		"abortada sem recusa recusa": {
			migracoesAuto: true, concluida: false, recusa: false,
		},
		"abortada com recusaSha divergente recusa": {
			migracoesAuto: true, concluida: false, recusa: true,
			modificarFim: func(fim map[string]any) { fim["recusaSha256"] = shaZero },
		},
		"abortada sem automação recusa": {
			migracoesAuto: false, concluida: false, recusa: true,
		},
		"abortada de outra ação recusa": {
			acao: "restaurar", migracoesAuto: true, concluida: false, recusa: true,
		},
	} {
		t.Run(nome, func(t *testing.T) {
			c := montar(t, cfg)
			antes := retratoPlanoQA(t, c.raiz)
			plano, err := PlanejarGoLocal(t.Context(), c.origem, c.politica)
			if !errors.Is(err, ErrRetratoGoLocal) || !reflect.DeepEqual(plano, PlanoGoLocal{}) {
				t.Fatalf("Desfecho inválido deveria recusar sem plano: %+v, %v", plano, err)
			}
			if !mesmoRetratoQA(antes, retratoPlanoQA(t, c.raiz)) {
				t.Fatal("A recusa do desfecho alterou a árvore de arquivos.")
			}
		})
	}
}
