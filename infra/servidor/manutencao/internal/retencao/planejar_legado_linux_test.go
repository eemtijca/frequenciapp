// Exercita o diagnóstico sob o flock do legado, com arquivos sintéticos em disco.
package retencao

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

const idLegadoQA = "00000000-0000-4000-8000-000000000001"
const idGoQA = "00000000-0000-4000-8000-000000000002"

type retratoLegadoQA struct {
	raiz, lock, pin, journal string
	origem                   OrigemLegada
	p                        Politica
	prova                    ProvaLegada
}

func prepararRetratoLegadoQA(t *testing.T) *retratoLegadoQA {
	t.Helper()
	raiz := t.TempDir()
	q := &retratoLegadoQA{raiz: raiz, p: montarPoliticaLegada()}
	q.p.Escopo.Alvo = strings.Repeat("a", 64)
	q.p.Escopo.Destino = ""
	*q.p.Minimo = 0
	q.origem = OrigemLegada{Travas: filepath.Join(raiz, "locks"), Estado: filepath.Join(raiz, "estado"),
		Dados: filepath.Join(raiz, "dados"), Banco: filepath.Join(raiz, "banco"), JournalGo: filepath.Join(raiz, "journal-go")}
	q.lock = filepath.Join(q.origem.Travas, "operacoes-"+q.p.Escopo.Alvo+".lock")
	q.pin = filepath.Join(q.origem.Dados, "pins", idLegadoQA)
	q.journal = filepath.Join(q.origem.Dados, "journal", idLegadoQA)
	ref := filepath.Join(q.origem.Estado, "recibos")
	for _, pasta := range []string{q.origem.Travas, ref, q.origem.Banco, q.origem.JournalGo, q.pin, q.journal} {
		if err := os.MkdirAll(pasta, 0700); err != nil {
			t.Fatal(err)
		}
	}
	gravarLegadoQA(t, q.lock, nil)
	var adotada syscall.Stat_t
	if err := syscall.Stat(q.lock, &adotada); err != nil {
		t.Fatal(err)
	}
	q.origem.Trava = execucao.IdentidadeArquivo{Dev: uint64(adotada.Dev), Ino: adotada.Ino}
	q.prova = ProvaLegada{Escopo: q.p.Escopo, SemPendencias: true, SomenteLegado: true, Recibos: make(map[string]string),
		Pins: make(map[string]string), Journal: make(map[string]map[string]string), JournalGo: make(map[string]map[string]string)}
	for _, caso := range []struct{ base, em, cifra string }{
		{legadoPinned, "2026-01-10T00:00:00.000Z", "gpg"},
		{legadoVigente, "2026-01-15T00:00:00.000Z", "gpg"},
		{legadoEmpate, "2026-01-15T00:00:00.000Z", "age"},
		{legadoCorte, "2026-02-01T00:00:00.000Z", "gpg"},
		{legadoParcial, "2026-02-27T00:00:00.000Z", "age"},
	} {
		r, membros := reciboPlanoQA(t, caso.base, caso.em, caso.cifra, q.p.Escopo, caso.cifra == "age")
		q.prova.Recibos[r.Nome] = gravarLegadoQA(t, filepath.Join(ref, r.Nome), r.Bytes)
		dump := caso.base + ".dump." + caso.cifra
		ambiente := ""
		if caso.cifra == "age" {
			ambiente = caso.base + "-ambiente.env.age"
		}
		for _, a := range membros {
			dados := r.Bytes
			if a.Nome != r.Nome {
				nome, sidecar := strings.CutSuffix(a.Nome, ".sha256")
				dados = []byte("bytes sintéticos de " + nome)
				if sidecar {
					dados = []byte(hash(dados) + "  " + nome + "\n")
				}
			}
			if !(caso.base == legadoParcial && a.Nome == dump) {
				gravarLegadoQA(t, filepath.Join(q.origem.Banco, a.Nome), dados)
			}
			if caso.base == legadoPinned {
				gravarLegadoQA(t, filepath.Join(q.pin, a.Nome), dados)
			}
		}
		if caso.base != legadoVigente && caso.base != legadoPinned {
			continue
		}
		ambSHA := ""
		if ambiente != "" {
			ambSHA = hash([]byte("bytes sintéticos de " + ambiente))
		}
		ponteiro := jsonLegadoQA(t, map[string]any{"em": caso.em, "modo": "full", "criptografia": caso.cifra, "arquivo": dump,
			"sha256": membros[0].SHA256, "schema": q.p.Escopo.Schema, "ambiente": ambiente, "ambienteSha256": ambSHA,
			"remoto": "", "verificadoRemoto": false, "recibo": r.Nome})
		if caso.base == legadoVigente {
			q.prova.PonteiroSHA256 = gravarLegadoQA(t, filepath.Join(q.origem.Estado, "ultimo-backup.json"), ponteiro)
			continue
		}
		membros = append(membros, MembroObservado{Nome: "ponteiro.json", SHA256: gravarLegadoQA(t, filepath.Join(q.pin, "ponteiro.json"), ponteiro)})
		var lista []map[string]string
		for _, a := range membros {
			lista = append(lista, map[string]string{"nome": a.Nome, "sha256": a.SHA256})
		}
		q.prova.Pins[idLegadoQA] = gravarLegadoQA(t, filepath.Join(q.pin, "pin.json"), jsonLegadoQA(t,
			map[string]any{"versao": 1, "operacao": idLegadoQA, "alvo": q.p.Escopo.Alvo, "arquivos": lista}))
	}
	intencao := gravarLegadoQA(t, filepath.Join(q.journal, "intencao.json"), jsonLegadoQA(t,
		map[string]any{"versao": 1, "alvo": q.p.Escopo.Alvo, "operacao": idLegadoQA, "acao": "atualizar"}))
	fim := gravarLegadoQA(t, filepath.Join(q.journal, "concluida.json"), jsonLegadoQA(t,
		map[string]any{"versao": 1, "alvo": q.p.Escopo.Alvo, "operacao": idLegadoQA, "intencaoSha256": intencao, "status": 0}))
	q.prova.Journal[idLegadoQA] = map[string]string{"intencao.json": intencao, "concluida.json": fim}
	q.gravarJournalGo(t, true)
	return q
}

func (q *retratoLegadoQA) gravarJournalGo(t *testing.T, concluir bool) {
	t.Helper()
	d := filepath.Join(q.origem.JournalGo, idGoQA)
	if err := os.MkdirAll(d, 0700); err != nil {
		t.Fatal(err)
	}
	intencao := fmt.Appendf(nil, `{"versao":1,"operacao":"%s","alvo":"%s","pedido":{"acao":"backup-banco","planoSha256":"%s"},"em":"2026-02-01T10:00:00Z"}`+"\n",
		idGoQA, q.p.Escopo.Alvo, strings.Repeat("b", 64))
	sha := gravarLegadoQA(t, filepath.Join(d, "intencao.json"), intencao)
	q.prova.JournalGo[idGoQA] = map[string]string{"intencao.json": sha}
	if concluir {
		fim := fmt.Appendf(nil, `{"versao":1,"evidencia":{"intencaoSha256":"%s","desfecho":"aplicado","provaSha256":"%s"},"em":"2026-02-01T10:00:01Z"}`+"\n",
			sha, strings.Repeat("c", 64))
		q.prova.JournalGo[idGoQA]["desfecho.json"] = gravarLegadoQA(t, filepath.Join(d, "desfecho.json"), fim)
	} else if err := os.Remove(filepath.Join(d, "desfecho.json")); err != nil {
		t.Fatal(err)
	}
}

func gravarLegadoQA(t *testing.T, nome string, b []byte) string {
	t.Helper()
	if err := os.WriteFile(nome, b, 0600); err != nil {
		t.Fatal(err)
	}
	return hash(b)
}

func jsonLegadoQA(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return append(b, '\n')
}

func (q *retratoLegadoQA) consultar(t *testing.T, mudanca func(int)) ConferirFonteLegada {
	t.Helper()
	chamadas := 0
	return func(_ context.Context, o OrigemLegada, e Escopo) (ProvaLegada, error) {
		chamadas++
		if o != q.origem || e != q.p.Escopo {
			t.Fatalf("Consulta sem a origem e o escopo adotados: %+v, %+v", o, e)
		}
		if f, err := abrirFlockQA(t, q.lock); f != nil || !errors.Is(err, syscall.EWOULDBLOCK) {
			if f != nil {
				f.Close()
			}
			t.Fatalf("A consulta %d aconteceu fora do mesmo flock: %v", chamadas, err)
		}
		if mudanca != nil {
			mudanca(chamadas)
		}
		return q.prova, nil
	}
}

func abrirFlockQA(t *testing.T, nome string) (*os.File, error) {
	t.Helper()
	f, err := os.Open(nome)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}

func TestPlanejarLegadoLocalConservaDiscoEUsaFlock(t *testing.T) {
	q := prepararRetratoLegadoQA(t)
	antes := retratoPlanoQA(t, q.raiz)
	chamadas := 0
	plano, err := PlanejarLegadoLocal(t.Context(), q.origem, q.p, q.consultar(t, func(n int) { chamadas = n }))
	if err != nil || chamadas != 2 || plano.Confirmados != 4 || len(plano.Candidatos) != 1 || plano.Candidatos[0].Base != legadoEmpate ||
		len(plano.Candidatos[0].Membros) != 5 || plano.Candidatos[0].Membros[4].Nome != legadoEmpate+".confirmado.json" {
		t.Fatalf("Plano, guardas ou membros inesperados: %+v, %v, consultas=%d", plano, err, chamadas)
	}
	if !mesmoRetratoQA(antes, retratoPlanoQA(t, q.raiz)) {
		t.Fatal("Planejamento alterou fontes, journal, pins ou trava.")
	}
	f, err := abrirFlockQA(t, q.lock)
	if err != nil {
		t.Fatal("A trava não foi liberada:", err)
	}
	defer f.Close()
	plano, err = PlanejarLegadoLocal(t.Context(), q.origem, q.p, func(context.Context, OrigemLegada, Escopo) (ProvaLegada, error) {
		t.Fatal("Não deve consultar a fonte com a trava ocupada.")
		return ProvaLegada{}, nil
	})
	if !errors.Is(err, execucao.ErrOcupado) || !reflect.DeepEqual(plano, Plano{}) {
		t.Fatalf("A trava concorrente deveria impedir o retrato: %+v, %v", plano, err)
	}
	if !mesmoRetratoQA(antes, retratoPlanoQA(t, q.raiz)) {
		t.Fatal("A recusa com a trava ocupada alterou disco.")
	}
}

func TestPlanejarLegadoLocalRecusaEstadoNaoComprovado(t *testing.T) {
	for _, caso := range []struct {
		nome string
		mod  func(*testing.T, *retratoLegadoQA)
		quer error
	}{
		{"catálogo não exclusivamente legado", func(_ *testing.T, q *retratoLegadoQA) { q.prova.SomenteLegado = false }, ErrRetratoLegado},
		{"escopo da fonte divergente", func(_ *testing.T, q *retratoLegadoQA) { q.prova.Escopo.Banco = "outro" }, ErrRetratoLegado},
		{"catálogo parcial", func(_ *testing.T, q *retratoLegadoQA) { delete(q.prova.Recibos, legadoEmpate+".confirmado.json") }, ErrRetratoLegado},
		{"ponteiro divergente mesmo com digest atestado", func(t *testing.T, q *retratoLegadoQA) {
			b, err := os.ReadFile(filepath.Join(q.origem.Estado, "ultimo-backup.json"))
			if err != nil {
				t.Fatal(err)
			}
			q.prova.PonteiroSHA256 = gravarLegadoQA(t, filepath.Join(q.origem.Estado, "ultimo-backup.json"), []byte(strings.Replace(string(b), ".dump.gpg", ".dump.age", 1)))
		}, ErrRetratoLegado},
		{"pin com bytes divergentes", func(t *testing.T, q *retratoLegadoQA) {
			gravarLegadoQA(t, filepath.Join(q.pin, legadoPinned+".dump.gpg"), []byte("cifra adulterada"))
		}, ErrRetratoLegado},
		{"marcador manual em link quebrado", func(t *testing.T, q *retratoLegadoQA) {
			if err := os.Symlink("inexistente", filepath.Join(q.origem.Estado, "atualizacao-manual-pendente.json")); err != nil {
				t.Fatal(err)
			}
		}, execucao.ErrPendente},
		{"journal legado incerto", func(t *testing.T, q *retratoLegadoQA) {
			gravarLegadoQA(t, filepath.Join(q.journal, "incerta.json"), []byte("{}"))
		}, execucao.ErrIncerta},
		{"intenção Go sem desfecho", func(t *testing.T, q *retratoLegadoQA) { q.gravarJournalGo(t, false) }, execucao.ErrPendente},
		{"journal Go recuado", func(t *testing.T, q *retratoLegadoQA) {
			if err := os.Rename(filepath.Join(q.origem.JournalGo, idGoQA), filepath.Join(q.raiz, "historico-omitido")); err != nil {
				t.Fatal(err)
			}
		}, execucao.ErrJournal},
		{"recibo plano sem referência", func(t *testing.T, q *retratoLegadoQA) {
			gravarLegadoQA(t, filepath.Join(q.origem.Banco, "frequenciapp-20260101T000000Z-00000001.confirmado.json"), []byte("{}"))
		}, nil},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			q := prepararRetratoLegadoQA(t)
			caso.mod(t, q)
			antes := retratoPlanoQA(t, q.raiz)
			plano, err := PlanejarLegadoLocal(t.Context(), q.origem, q.p, q.consultar(t, nil))
			if err == nil || (caso.quer != nil && !errors.Is(err, caso.quer)) || !reflect.DeepEqual(plano, Plano{}) {
				t.Fatalf("Esperava recusa sem plano: %+v, %v; esperado %v", plano, err, caso.quer)
			}
			if !mesmoRetratoQA(antes, retratoPlanoQA(t, q.raiz)) {
				t.Fatal("A recusa alterou arquivos da fixture.")
			}
		})
	}
}

func TestPlanejarLegadoLocalRecusaDerivaDuranteColeta(t *testing.T) {
	for _, caso := range []struct {
		nome string
		alvo func(*retratoLegadoQA) string
		quer error
	}{
		{"pin trocado com os mesmos bytes", func(q *retratoLegadoQA) string { return filepath.Join(q.pin, "pin.json") }, ErrRetratoLegado},
		{"membro trocado com os mesmos bytes", func(q *retratoLegadoQA) string { return filepath.Join(q.origem.Banco, legadoEmpate+".dump.age") }, ErrRetratoLegado},
		{"trava trocada com os mesmos bytes", func(q *retratoLegadoQA) string { return q.lock }, execucao.ErrTrava},
		{"fonte revogada", nil, ErrRetratoLegado},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			q := prepararRetratoLegadoQA(t)
			plano, err := PlanejarLegadoLocal(t.Context(), q.origem, q.p, q.consultar(t, func(n int) {
				if n != 2 {
					return
				}
				if caso.alvo == nil {
					q.prova.SemPendencias = false
					return
				}
				nome := caso.alvo(q)
				b, err := os.ReadFile(nome)
				if err != nil {
					t.Fatal(err)
				}
				substituto := filepath.Join(q.raiz, "substituto")
				gravarLegadoQA(t, substituto, b)
				if err := os.Rename(substituto, nome); err != nil {
					t.Fatal(err)
				}
			}))
			if !errors.Is(err, caso.quer) || !reflect.DeepEqual(plano, Plano{}) {
				t.Fatalf("Deriva deve descartar o plano: %+v, %v; esperado %v", plano, err, caso.quer)
			}
		})
	}
}

func TestPlanejarLegadoLocalMedeBytesENaoSegueLinks(t *testing.T) {
	for _, nome := range []string{"bytes divergentes", "link simbólico"} {
		t.Run(nome, func(t *testing.T) {
			q := prepararRetratoLegadoQA(t)
			dump := filepath.Join(q.origem.Banco, legadoEmpate+".dump.age")
			if nome == "bytes divergentes" {
				gravarLegadoQA(t, dump, []byte("conteúdo físico fora da referência"))
			} else {
				if err := os.Rename(dump, filepath.Join(q.raiz, "fora")); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink("../fora", dump); err != nil {
					t.Fatal(err)
				}
			}
			antes := retratoPlanoQA(t, q.raiz)
			plano, err := PlanejarLegadoLocal(t.Context(), q.origem, q.p, q.consultar(t, nil))
			if err != nil || plano.Confirmados != 3 || len(plano.Candidatos) != 0 {
				t.Fatalf("Arquivo divergente não conta nem é candidato: %+v, %v", plano, err)
			}
			if !mesmoRetratoQA(antes, retratoPlanoQA(t, q.raiz)) {
				t.Fatal("Planejamento alterou os arquivos.")
			}
		})
	}
}

func TestPlanejarLegadoLocalRecusaSemTravaProvisionada(t *testing.T) {
	q := prepararRetratoLegadoQA(t)
	if err := os.Remove(q.lock); err != nil {
		t.Fatal(err)
	}
	plano, err := PlanejarLegadoLocal(t.Context(), q.origem, q.p, q.consultar(t, nil))
	if !errors.Is(err, execucao.ErrTrava) || !reflect.DeepEqual(plano, Plano{}) {
		t.Fatalf("Trava ausente não autoriza abrir um plano: %+v, %v", plano, err)
	}
	if _, err := os.Lstat(q.lock); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("A leitura não pode provisionar a trava.")
	}
}

func TestPlanejarLegadoLocalRecusaObservacaoExpirada(t *testing.T) {
	q := prepararRetratoLegadoQA(t)
	q.p.ValidadeObservacao = time.Nanosecond
	plano, err := PlanejarLegadoLocal(t.Context(), q.origem, q.p, q.consultar(t, nil))
	if !errors.Is(err, context.DeadlineExceeded) || !reflect.DeepEqual(plano, Plano{}) {
		t.Fatalf("Retrato expirado não deve ser retornado: %+v, %v", plano, err)
	}
}
