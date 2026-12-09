// Exercita a seleção somente leitura de conjuntos Go com arquivos sintéticos.
package retencao

import (
	"context"
	"errors"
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

func basesDosCandidatos(plano Plano) []string {
	bases := make([]string, 0, len(plano.Candidatos))
	for _, conjunto := range plano.Candidatos {
		bases = append(bases, conjunto.Base)
	}
	return bases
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
	if err != nil || plano.Confirmados != 3 || !reflect.DeepEqual(basesDosCandidatos(plano), []string{baseGoLocalRecente}) {
		t.Fatalf("Pin antigo e último usado injetado deveriam proteger os conjuntos: %+v, %v", plano, err)
	}
	if !mesmoRetratoQA(antes, retratoPlanoQA(t, c.raiz)) {
		t.Fatal("A seleção com pins alterou a árvore de arquivos.")
	}
}

func TestPlanejarGoLocalReconhecePinHistoricoComPonteiro(t *testing.T) {
	c := prepararGoLocalQA(t)
	c.adicionar(t, baseGoLocalAntiga, "2026-01-01T00:01:00Z", "gpg")
	c.adicionar(t, baseGoLocalMedia, "2026-02-01T00:01:00Z", "gpg")
	c.gravarPinQA(t, opGoLocalDois, baseGoLocalAntiga, true)
	plano, err := PlanejarGoLocal(t.Context(), c.origem, c.politica)
	if err != nil || plano.Confirmados != 2 || !reflect.DeepEqual(basesDosCandidatos(plano), []string{baseGoLocalMedia}) {
		t.Fatalf("Pin histórico com ponteiro deveria proteger o conjunto antigo: %+v, %v", plano, err)
	}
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
			if !errors.Is(err, ErrRetratoGoLocal) || !reflect.DeepEqual(plano, Plano{}) {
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
			if err != nil || plano.Confirmados != 1 || !reflect.DeepEqual(basesDosCandidatos(plano), []string{baseGoLocalMedia}) {
				t.Fatalf("Conjunto incompleto ou adulterado não deveria contar nem ser candidato: %+v, %v", plano, err)
			}
			if !mesmoRetratoQA(antes, retratoPlanoQA(t, c.raiz)) {
				t.Fatal("A seleção alterou a árvore de arquivos.")
			}
		})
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
				if err == nil || !reflect.DeepEqual(plano, Plano{}) {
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
	})
	t.Run("contexto cancelado recusa sem plano", func(t *testing.T) {
		c := prepararGoLocalQA(t)
		ctx, cancelar := context.WithCancel(context.Background())
		cancelar()
		plano, err := PlanejarGoLocal(ctx, c.origem, c.politica)
		if !errors.Is(err, context.Canceled) || !reflect.DeepEqual(plano, Plano{}) {
			t.Fatalf("Contexto cancelado deveria recusar sem plano: %+v, %v", plano, err)
		}
	})
}
