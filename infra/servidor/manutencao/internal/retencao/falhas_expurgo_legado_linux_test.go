// Exercita revogação, substituição e interrupção com journal e arquivos reais de teste.
package retencao

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

func TestExecutarLegadoLocalRevalidaDepoisDaIntencao(t *testing.T) {
	for _, caso := range []string{"revogação", "bytes divergentes", "inode novo com mesmos bytes", "intenção substituída"} {
		t.Run(caso, func(t *testing.T) {
			q := prepararRetratoLegadoQA(t)
			motor := motorPlanoQA(t, q)
			banco := retratoPlanoQA(t, q.origem.Banco)
			var tentativa execucao.Tentativa
			e, err := ExecutarLegadoLocal(t.Context(), motor, q.origem, q.p, fonteExpurgoQA(t, q, func(atual execucao.Tentativa) error {
				if atual == (execucao.Tentativa{}) {
					return nil
				}
				tentativa = atual
				membro := filepath.Join(q.origem.Banco, legadoEmpate+".dump.age")
				switch caso {
				case "revogação":
					return errors.New("autoridade sintética revogada")
				case "bytes divergentes":
					gravarLegadoQA(t, membro, []byte("outros bytes sintéticos"))
				case "inode novo com mesmos bytes", "intenção substituída":
					if caso == "intenção substituída" {
						membro = filepath.Join(q.origem.JournalGo, atual.Operacao, "intencao.json")
					}
					b, err := os.ReadFile(membro)
					if err != nil {
						t.Fatal(err)
					}
					substituto := filepath.Join(q.raiz, "substituto")
					gravarLegadoQA(t, substituto, b)
					if err := os.Rename(substituto, membro); err != nil {
						t.Fatal(err)
					}
				}
				banco = retratoPlanoQA(t, q.origem.Banco)
				return nil
			}))
			if !errors.Is(err, execucao.ErrIncerta) || e != (execucao.Evidencia{}) || !mesmoRetratoQA(banco, retratoPlanoQA(t, q.origem.Banco)) {
				t.Fatalf("A recusa deve preservar o banco como encontrado: %+v, %v", e, err)
			}
			conferirExpurgoPendenteQA(t, q, tentativa)
		})
	}
}

func TestExecutarLegadoLocalInterrompeSemRepetir(t *testing.T) {
	for _, depoisDoUnlink := range []bool{false, true} {
		nome := "após mover os membros"
		if depoisDoUnlink {
			nome = "após o primeiro unlink"
		}
		t.Run(nome, func(t *testing.T) {
			runtime.LockOSThread()
			defer runtime.UnlockOSThread()
			q := prepararRetratoLegadoQA(t)
			motor := motorPlanoQA(t, q)
			antesBanco := retratoPlanoQA(t, q.origem.Banco)
			antesEstado, antesDados := retratoPlanoQA(t, q.origem.Estado), retratoPlanoQA(t, q.origem.Dados)
			var tentativa execucao.Tentativa
			var quarentena string
			ctx, cancelar := context.WithTimeout(t.Context(), time.Second*10)
			defer cancelar()
			q.p.ValidadeObservacao = time.Minute
			interrompido := false
			sonda := sondaExpurgoQA{ctx, func() {
				if !depoisDoUnlink || quarentena == "" || interrompido {
					return
				}
				dump := filepath.Join(quarentena, legadoEmpate+".dump.age")
				_, errDump := os.Lstat(dump)
				_, errSidecar := os.Lstat(dump + ".sha256")
				if errors.Is(errDump, os.ErrNotExist) && errSidecar == nil {
					interrompido = true
					cancelar()
				}
			}}
			fonte := fonteExpurgoQA(t, q, func(atual execucao.Tentativa) error {
				if atual.Operacao == "" {
					return nil
				}
				tentativa = atual
				quarentena = filepath.Join(q.origem.Banco, ".retencao-"+atual.Operacao)
				if _, err := os.Lstat(filepath.Join(quarentena, legadoEmpate+".confirmado.json")); err == nil && !depoisDoUnlink {
					interrompido = true
					cancelar()
				}
				return nil
			})
			e, err := ExecutarLegadoLocal(sonda, motor, q.origem, q.p, fonte)
			if !interrompido || !errors.Is(err, execucao.ErrIncerta) || e != (execucao.Evidencia{}) {
				t.Fatalf("Não observou a interrupção prevista: %+v, %v", e, err)
			}
			conferirExpurgoPendenteQA(t, q, tentativa)
			depois := retratoPlanoQA(t, q.origem.Banco)
			delete(antesBanco, q.origem.Banco)
			delete(depois, q.origem.Banco)
			delete(depois, quarentena)
			for _, sufixo := range []string{".dump.age", ".dump.age.sha256", "-ambiente.env.age", "-ambiente.env.age.sha256", ".confirmado.json"} {
				nome := legadoEmpate + sufixo
				original := filepath.Join(q.origem.Banco, nome)
				if !depoisDoUnlink || sufixo != ".dump.age" {
					antesBanco[filepath.Join(quarentena, nome)] = antesBanco[original]
				}
				delete(antesBanco, original)
			}
			if !mesmoRetratoQA(antesBanco, depois) || !mesmoRetratoQA(antesEstado, retratoPlanoQA(t, q.origem.Estado)) ||
				!mesmoRetratoQA(antesDados, retratoPlanoQA(t, q.origem.Dados)) {
				t.Fatal("O conjunto interrompido e as referências não foram preservados como esperado.")
			}
		})
	}
}

func TestExecutarLegadoLocalNaoConcluiSeAutoridadeRevogadaAposExpurgo(t *testing.T) {
	q := prepararRetratoLegadoQA(t)
	var tentativa execucao.Tentativa
	revogou := false
	fonte := fonteExpurgoQA(t, q, func(atual execucao.Tentativa) error {
		if atual.Operacao == "" {
			return nil
		}
		tentativa = atual
		_, original := os.Lstat(filepath.Join(q.origem.Banco, legadoEmpate+".dump.age"))
		_, quarentena := os.Lstat(filepath.Join(q.origem.Banco, ".retencao-"+atual.Operacao))
		if errors.Is(original, os.ErrNotExist) && errors.Is(quarentena, os.ErrNotExist) {
			revogou = true
			return errors.New("autoridade sintética revogada antes da confirmação")
		}
		return nil
	})
	e, err := ExecutarLegadoLocal(t.Context(), motorPlanoQA(t, q), q.origem, q.p, fonte)
	if !revogou || !errors.Is(err, execucao.ErrIncerta) || e != (execucao.Evidencia{}) {
		t.Fatalf("A ausência física não pode confirmar desfecho após revogação: %+v, %v", e, err)
	}
	conferirExpurgoPendenteQA(t, q, tentativa)
}

type sondaExpurgoQA struct {
	context.Context
	sondar func()
}

func (s sondaExpurgoQA) Err() error {
	s.sondar()
	return s.Context.Err()
}

func conferirExpurgoPendenteQA(t *testing.T, q *retratoLegadoQA, tentativa execucao.Tentativa) {
	t.Helper()
	r, err := execucao.InspecionarRetratoContexto(t.Context(), q.origem.JournalGo, q.p.Escopo.Alvo, q.origem.AncoraGo)
	if err != nil || tentativa.Operacao == "" || r.Pendente != tentativa.Operacao {
		t.Fatalf("O journal deveria conservar a intenção sem desfecho: %+v, %v", r, err)
	}
	antes := retratoPlanoQA(t, q.raiz)
	outroMotor := motorPlanoQA(t, q)
	e, err := ExecutarLegadoLocal(t.Context(), outroMotor, q.origem, q.p, fonteExpurgoSoObservarQA(func(context.Context, OrigemLegada, Escopo) (ProvaLegada, error) {
		t.Fatal("Não deve reconsultar a fonte após reiniciar com pendência.")
		return ProvaLegada{}, nil
	}))
	if !errors.Is(err, execucao.ErrPendente) || e != (execucao.Evidencia{}) || !mesmoRetratoQA(antes, retratoPlanoQA(t, q.raiz)) {
		t.Fatalf("O relançamento não deve repetir nem remover resíduos: %+v, %v", e, err)
	}
}
