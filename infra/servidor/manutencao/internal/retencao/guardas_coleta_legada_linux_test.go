// Verifica o vínculo à trava adotada, a vigência e o isolamento de escopo na coleta.
package retencao

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"syscall"
	"testing"
	"testing/synctest"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

func TestPlanejarLegadoLocalExigeTravaAdotada(t *testing.T) {
	for _, caso := range []string{"sem identidade", "inode anterior ainda travado"} {
		t.Run(caso, func(t *testing.T) {
			q := prepararRetratoLegadoQA(t)
			if caso == "sem identidade" {
				q.origem.Trava = execucao.IdentidadeArquivo{}
			} else {
				escritor, err := abrirFlockQA(t, q.lock)
				if err != nil {
					t.Fatal(err)
				}
				defer escritor.Close()
				var st syscall.Stat_t
				if err := syscall.Fstat(int(escritor.Fd()), &st); err != nil || uint64(st.Dev) != q.origem.Trava.Dev || st.Ino != q.origem.Trava.Ino {
					t.Fatalf("O escritor não segura o inode adotado: %v", err)
				}
				anterior := filepath.Join(q.raiz, "trava-do-escritor")
				if err := os.Rename(q.lock, anterior); err != nil {
					t.Fatal(err)
				}
				gravarLegadoQA(t, q.lock, nil)
				if f, err := abrirFlockQA(t, anterior); !errors.Is(err, syscall.EWOULDBLOCK) {
					if f != nil {
						f.Close()
					}
					t.Fatalf("A troca de nome não deve liberar o escritor: %v", err)
				}
			}
			antes := retratoPlanoQA(t, q.raiz)
			consultas := 0
			plano, err := PlanejarLegadoLocal(t.Context(), q.origem, q.p, q.consultar(t, func(int) { consultas++ }))
			if !errors.Is(err, execucao.ErrTrava) || consultas != 0 || !reflect.DeepEqual(plano, Plano{}) {
				t.Fatalf("Esperava recusa antes da fonte: erro=%v, consultas=%d, plano vazio=%t", err, consultas, reflect.DeepEqual(plano, Plano{}))
			}
			if !mesmoRetratoQA(antes, retratoPlanoQA(t, q.raiz)) {
				t.Fatal("A recusa alterou a fixture.")
			}
		})
	}
}

func TestPlanejarLegadoLocalNaoLeCifrasDeOutroEscopo(t *testing.T) {
	q := prepararRetratoLegadoQA(t)
	outro := q.p.Escopo
	outro.Banco = "outro"
	base := "frequenciapp-20260102T000000Z-00000001"
	r, _ := reciboPlanoQA(t, base, "2026-01-02T00:00:00.000Z", "gpg", outro, false)
	referencia := filepath.Join(q.origem.Estado, "recibos", r.Nome)
	q.prova.Recibos[r.Nome] = gravarLegadoQA(t, referencia, r.Bytes)
	gravarLegadoQA(t, filepath.Join(q.origem.Banco, r.Nome), r.Bytes)
	dump := filepath.Join(q.origem.Banco, base+".dump.gpg")
	gravarLegadoQA(t, dump, []byte("cifra sintética de outro escopo"))
	if err := os.Chmod(dump, 0644); err != nil {
		t.Fatal(err)
	}
	antes := retratoPlanoQA(t, q.raiz)
	plano, err := PlanejarLegadoLocal(t.Context(), q.origem, q.p, q.consultar(t, nil))
	if err != nil || plano.Confirmados != 4 || len(plano.Candidatos) != 1 || plano.Candidatos[0].Base != legadoEmpate {
		t.Fatalf("A cifra fora do escopo não deve interferir no plano: %+v, %v", plano, err)
	}
	if !mesmoRetratoQA(antes, retratoPlanoQA(t, q.raiz)) {
		t.Fatal("O plano alterou a fixture.")
	}
	q.prova.Recibos[r.Nome] = gravarLegadoQA(t, referencia, []byte("{}"))
	plano, err = PlanejarLegadoLocal(t.Context(), q.origem, q.p, q.consultar(t, nil))
	if err == nil || !reflect.DeepEqual(plano, Plano{}) {
		t.Fatalf("Mesmo fora do escopo o recibo precisa ser válido: %+v, %v", plano, err)
	}
}

func TestPlanejarLegadoLocalPrazoNaReconsulta(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		q := prepararRetratoLegadoQA(t)
		q.p.ValidadeObservacao = time.Second
		consultas := 0
		fonte := q.consultar(t, func(n int) {
			consultas = n
			if n == 2 {
				time.Sleep(q.p.ValidadeObservacao)
			}
		})
		plano, err := PlanejarLegadoLocal(t.Context(), q.origem, q.p, func(ctx context.Context, o OrigemLegada, e Escopo) (ProvaLegada, error) {
			p, err := fonte(ctx, o, e)
			return p, errors.Join(err, ctx.Err())
		})
		if consultas != 2 || !errors.Is(err, context.DeadlineExceeded) || !reflect.DeepEqual(plano, Plano{}) {
			t.Fatalf("Esperava descarte por prazo na segunda consulta: %+v, %v, consultas=%d", plano, err, consultas)
		}
	})
}
