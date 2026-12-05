// Cobre as fronteiras de revogação do expurgo com arquivos e journal sintéticos.
package retencao

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

func TestExpurgoLegadoRecusaRevogacaoNaFronteira(t *testing.T) {
	for _, fase := range []string{"intencao", "mkdir", "rename", "unlink", "rmdir", "desfecho"} {
		t.Run(fase, func(t *testing.T) {
			q := prepararRetratoLegadoQA(t)
			motor := motorPlanoQA(t, q)
			q.p.ValidadeObservacao = time.Minute
			dump := filepath.Join(q.origem.Banco, legadoEmpate+".dump.age")
			var tOperacao execucao.Tentativa
			var raizAntes map[string]arquivoPlanoQA
			var bancoAntes map[string]arquivoPlanoQA
			revogada := false
			sondar := func() {
				if revogada {
					return
				}
				// A sondagem é síncrona. A pilha só distingue o inventário
				// final do preparo e as guardas de journal do próprio teste.
				inventario, vistaQuarentena := inventarioDeFronteiraQA()
				operacao := tOperacao.Operacao
				if operacao == "" && inventario {
					journal, err := os.ReadDir(q.origem.JournalGo)
					if err != nil {
						t.Fatal(err)
					}
					for _, item := range journal {
						if !item.IsDir() {
							continue
						}
						pasta := filepath.Join(q.origem.JournalGo, item.Name())
						if _, err := os.Lstat(filepath.Join(pasta, "desfecho.json")); errors.Is(err, os.ErrNotExist) {
							operacao = item.Name()
						}
					}
				}
				pendente := operacao != ""
				quarentena := filepath.Join(q.origem.Banco, ".retencao-"+operacao)
				arquivos, err := os.ReadDir(quarentena)
				temQuarentena := err == nil
				if err != nil && !errors.Is(err, os.ErrNotExist) {
					t.Fatal(err)
				}
				_, err = os.Lstat(dump)
				dumpNaRaiz := err == nil
				switch fase {
				case "intencao":
					revogada = !pendente && inventario
				case "mkdir":
					revogada = pendente && !temQuarentena && dumpNaRaiz && inventario
				case "rename":
					revogada = pendente && temQuarentena && len(arquivos) == 0 && dumpNaRaiz
				case "unlink":
					revogada = pendente && temQuarentena && len(arquivos) == 5 && vistaQuarentena
				case "rmdir":
					revogada = pendente && temQuarentena && len(arquivos) == 0 && !dumpNaRaiz
				case "desfecho":
					revogada = pendente && !temQuarentena && !dumpNaRaiz && inventario
				}
				if revogada {
					raizAntes = retratoPlanoQA(t, q.raiz)
					bancoAntes = retratoPlanoQA(t, q.origem.Banco)
				}
			}
			fonte := fonteExpurgoQA(t, q, func(atual execucao.Tentativa) error {
				tOperacao = atual
				sondar()
				if revogada {
					return errors.New("autoridade sintética revogada")
				}
				return nil
			})
			ctx, cancelar := context.WithTimeout(t.Context(), 30*time.Second)
			defer cancelar()
			e, err := ExecutarLegadoLocal(sondaExpurgoQA{ctx, sondar}, motor, q.origem, q.p, fonte)
			if !revogada || e != (execucao.Evidencia{}) || err == nil {
				t.Fatalf("Sem recusa na fronteira %s: revogada=%t, evidência=%+v, erro=%v", fase, revogada, e, err)
			}
			if fase == "intencao" {
				if !mesmoRetratoQA(raizAntes, retratoPlanoQA(t, q.raiz)) {
					t.Fatal("A revogação anterior à intenção não permite escrita no journal nem no armazenamento.")
				}
				return
			}
			if !errors.Is(err, execucao.ErrIncerta) || !mesmoRetratoQA(bancoAntes, retratoPlanoQA(t, q.origem.Banco)) {
				t.Fatalf("Houve efeito depois da revogação em %s: %v", fase, err)
			}
			conferirExpurgoPendenteQA(t, q, tOperacao)
		})
	}
}

func inventarioDeFronteiraQA() (bool, bool) {
	var pcs [40]uintptr
	frames := runtime.CallersFrames(pcs[:runtime.Callers(2, pcs[:])])
	inventario, excluir, conferir := false, false, false

	for {
		f, mais := frames.Next()
		if strings.HasSuffix(f.Function, ".coletarLegado") {
			return false, false
		}
		inventario = inventario || strings.HasSuffix(f.Function, ".inventarioLegado")
		excluir = excluir || strings.HasSuffix(f.Function, ".excluirQuarentena")
		conferir = conferir || strings.HasSuffix(f.Function, ".(*pastaLegada).conferir")
		if !mais {
			return inventario, inventario && excluir && conferir
		}
	}
}
