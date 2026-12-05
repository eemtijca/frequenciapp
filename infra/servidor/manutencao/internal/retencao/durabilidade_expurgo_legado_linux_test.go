// Exercita falhas controladas e permite observar fsync em uma fixture Linux isolada.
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

func TestExpurgoLegadoCancelaAposPrimeiroRename(t *testing.T) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	q := prepararRetratoLegadoQA(t)
	motor := motorPlanoQA(t, q)
	ctx, cancelar := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancelar()
	q.p.ValidadeObservacao = time.Minute
	var tentativa execucao.Tentativa
	var quarentena string
	interrompido := false
	sonda := sondaExpurgoQA{ctx, func() {
		if quarentena == "" || interrompido {
			return
		}
		if _, err := os.Lstat(filepath.Join(quarentena, legadoEmpate+".dump.age")); err == nil {
			interrompido = true
			cancelar()
		}
	}}
	fonte := fonteExpurgoQA(t, q, func(atual execucao.Tentativa) error {
		if atual.Operacao != "" {
			tentativa = atual
			quarentena = filepath.Join(q.origem.Banco, ".retencao-"+atual.Operacao)
		}
		return nil
	})
	e, err := ExecutarLegadoLocal(sonda, motor, q.origem, q.p, fonte)
	if !interrompido || !errors.Is(err, execucao.ErrIncerta) || !errors.Is(err, context.Canceled) || e != (execucao.Evidencia{}) {
		t.Fatalf("Cancelamento após um movimento não reconhecido: %+v, %v", e, err)
	}
	membros, err := os.ReadDir(quarentena)
	if err != nil || len(membros) != 1 || membros[0].Name() != legadoEmpate+".dump.age" {
		t.Fatalf("A quarentena deve conservar somente o membro movido: %v, %v", membros, err)
	}
	if _, err := os.Lstat(filepath.Join(q.origem.Banco, legadoEmpate+".dump.age.sha256")); err != nil {
		t.Fatal(err)
	}
	conferirExpurgoPendenteQA(t, q, tentativa)
}

func TestExpurgoLegadoDesfechoVisivel(t *testing.T) {
	// O ensaio opcional injeta EIO por ptrace só no fsync externo escolhido.
	// Prender a goroutine a uma thread torna a contagem do strace reproduzível.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	q := prepararRetratoLegadoQA(t)
	antesJournal, err := execucao.InspecionarRetratoContexto(t.Context(), q.origem.JournalGo, q.p.Escopo.Alvo, q.origem.AncoraGo)
	if err != nil || antesJournal.Pendente != "" {
		t.Fatalf("A fixture exige journal sem pendência: %+v, %v", antesJournal, err)
	}
	var tentativa execucao.Tentativa
	fonte := fonteExpurgoQA(t, q, func(atual execucao.Tentativa) error {
		if atual.Operacao != "" {
			tentativa = atual
		}
		return nil
	})
	e, err := ExecutarLegadoLocal(t.Context(), motorPlanoQA(t, q), q.origem, q.p, fonte)
	if os.Getenv("FA_TESTE_EXPURGO_EIO") == "1" {
		if !errors.Is(err, execucao.ErrIncerta) || e != (execucao.Evidencia{}) {
			t.Fatalf("Falha de sincronização não pode confirmar desfecho: %+v, %v", e, err)
		}
	} else if err != nil || e.Desfecho != execucao.Aplicado {
		t.Fatalf("Controle sem falha não concluiu: %+v, %v", e, err)
	}
	if tentativa.Operacao == "" || !padraoOperacao.MatchString(tentativa.Operacao) {
		t.Fatal("Intenção não identificada.")
	}
	r, err := execucao.InspecionarRetratoContexto(t.Context(), q.origem.JournalGo, q.p.Escopo.Alvo, q.origem.AncoraGo)
	if err != nil || r.Encerradas != antesJournal.Encerradas+1 || r.Pendente != "" {
		t.Fatalf("O recibo visível precisa ser legível, sem alegação de durabilidade: %+v, %v", r, err)
	}
	antes := retratoPlanoQA(t, q.raiz)
	consultou := false
	e, err = ExecutarLegadoLocal(t.Context(), motorPlanoQA(t, q), q.origem, q.p, fonteExpurgoSoObservarQA(func(context.Context, OrigemLegada, Escopo) (ProvaLegada, error) {
		consultou = true
		return ProvaLegada{}, errors.New("encerra a sonda após reabrir o journal")
	}))
	if !consultou || !errors.Is(err, ErrRetratoLegado) || e != (execucao.Evidencia{}) || !mesmoRetratoQA(antes, retratoPlanoQA(t, q.raiz)) {
		t.Fatalf("O relançamento deve reler a conclusão sem repetir o expurgo: %+v, %v", e, err)
	}
}

func TestExpurgoLegadoRespeitaCancelamentoAoLerJournal(t *testing.T) {
	q := prepararRetratoLegadoQA(t)
	motor := motorPlanoQA(t, q)
	if _, err := motor.Executar(t.Context(), execucao.Pedido{Acao: execucao.BackupBanco, PlanoSHA256: hash([]byte("histórico sintético"))},
		func(context.Context, execucao.Tentativa) error { return nil },
		func(_ context.Context, tent execucao.Tentativa) (execucao.Evidencia, error) {
			return execucao.Evidencia{IntencaoSHA256: tent.IntencaoSHA256, Desfecho: execucao.Aplicado, ProvaSHA256: hash([]byte("prova sintética"))}, nil
		}); err != nil {
		t.Fatal(err)
	}
	antes := retratoPlanoQA(t, q.raiz)
	ctx, cancelar := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancelar()
	q.p.ValidadeObservacao = time.Minute
	interrompido, consultou := false, false
	sonda := sondaExpurgoQA{ctx, func() {
		if interrompido {
			return
		}
		var pcs [32]uintptr
		frames := runtime.CallersFrames(pcs[:runtime.Callers(2, pcs[:])])
		for {
			f, mais := frames.Next()
			if strings.HasSuffix(f.Function, ".journal.lerTentativa") {
				interrompido = true
				cancelar()
				return
			}
			if !mais {
				return
			}
		}
	}}
	e, err := ExecutarLegadoLocal(sonda, motor, q.origem, q.p, fonteExpurgoSoObservarQA(func(context.Context, OrigemLegada, Escopo) (ProvaLegada, error) {
		consultou = true
		return ProvaLegada{}, ErrRetratoLegado
	}))
	if !interrompido || consultou || !errors.Is(err, context.Canceled) || e != (execucao.Evidencia{}) || !mesmoRetratoQA(antes, retratoPlanoQA(t, q.raiz)) {
		t.Fatalf("O journal deve parar antes do preparo: interrompido=%t, consultou=%t, evidência=%+v, erro=%v", interrompido, consultou, e, err)
	}
}
