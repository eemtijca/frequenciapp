// Exercita a revogação entre o preparo do backup agendado e sua intenção.
package rotina

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"testing/synctest"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/agenda"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

func TestPartidaFechaJanelaAntesDaIntencao(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		raiz := t.TempDir()
		dir := func(nome string) string {
			p := filepath.Join(raiz, nome)
			if err := os.Mkdir(p, 0700); err != nil {
				t.Fatal(err)
			}
			return p
		}
		a := Adocao{
			Alvo: hashJSON("alvo da janela"), RevisaoSHA256: hashJSON("revisão da janela"),
			RaizTrava: dir("trava"), RaizJournal: dir("journal"), DiretorioCopia: dir("backup"),
			Janela: agenda.Politica{InicioMinuto: 0, FimMinuto: 1440, Tentativas: 1, Intervalo: time.Minute},
		}
		a.Banco.Socket, a.ChaveiroGPG = dir("socket"), dir("chaveiro")
		caminho := filepath.Join(a.RaizTrava, "operacoes-"+a.Alvo+".lock")
		if err := os.WriteFile(caminho, nil, 0600); err != nil {
			t.Fatal(err)
		}
		fuso, err := time.LoadLocation("America/Fortaleza")
		if err != nil {
			t.Fatal(err)
		}
		agora := time.Now().In(fuso)
		a.Janela.InicioMinuto = agora.Hour()*60 + agora.Minute()
		a.Janela.FimMinuto = a.Janela.InicioMinuto + 1
		antes, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, "")
		if err != nil {
			t.Fatal(err)
		}
		partiu := false
		partida := func(context.Context) error {
			partiu = true
			// A guarda consome a janela e a decisão precisa ser refeita depois.
			time.Sleep(2 * time.Minute)
			return nil
		}
		r, err := executar(t.Context(), Agendado, a, func(context.Context, Adocao) error { return nil }, nil, nil, partida, nil)
		depois, erroJournal := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, "")
		entradas, erroCopia := os.ReadDir(a.DiretorioCopia)
		if !partiu || err != nil || erroJournal != nil || r.Decisao != agenda.ForaDaJanela ||
			r.Conjunto != (copia.Conjunto{}) || depois != antes || erroCopia != nil || len(entradas) != 0 {
			t.Fatalf("Janela fechada na partida: partiu=%t, decisão=%s, pendente=%t, cópias=%d, erro=%v, journal=%v",
				partiu, r.Decisao, depois.Pendente != "", len(entradas), err, erroJournal)
		}
	})
}

func TestAgendaRecusaRevogacaoDurantePreparoSemGravarIntencao(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		raiz := t.TempDir()
		dir := func(nome string) string {
			p := filepath.Join(raiz, nome)
			if err := os.Mkdir(p, 0700); err != nil {
				t.Fatal(err)
			}
			return p
		}
		a := Adocao{
			Alvo: hashJSON("alvo do ensaio"), RevisaoSHA256: hashJSON("revisão do ensaio"),
			RaizTrava: dir("trava"), RaizJournal: dir("journal"), DiretorioCopia: dir("backup"),
			Janela: agenda.Politica{InicioMinuto: 0, FimMinuto: 1440, Tentativas: 1, Intervalo: time.Minute},
		}
		a.Banco.Socket, a.ChaveiroGPG = dir("socket"), dir("chaveiro")
		caminho := filepath.Join(a.RaizTrava, "operacoes-"+a.Alvo+".lock")
		if err := os.WriteFile(caminho, nil, 0600); err != nil {
			t.Fatal(err)
		}
		concorrente, err := os.Open(caminho)
		if err != nil {
			t.Fatal(err)
		}
		defer concorrente.Close()
		conferirTrava := func() {
			t.Helper()
			if err := syscall.Flock(int(concorrente.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); !errors.Is(err, syscall.EWOULDBLOCK) {
				t.Fatalf("Consulta sem a trava operacional adotada: %v", err)
			}
		}
		lerJournal := func() execucao.Retrato {
			t.Helper()
			r, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, "")
			if err != nil {
				t.Fatal(err)
			}
			return r
		}
		antes := lerJournal()
		revogada, preparou := false, false
		var naRecusa execucao.Retrato
		conferir := func(_ context.Context, atual Adocao) error {
			conferirTrava()
			if atual != a {
				t.Fatal("Consulta para outra adoção.")
			}
			if revogada {
				naRecusa = lerJournal()
				return ErrAutoridade
			}
			return nil
		}
		partida := func(context.Context) error {
			conferirTrava()
			if preparou || lerJournal() != antes {
				t.Fatal("A recusa deve ocorrer no preparo, antes da intenção.")
			}
			preparou = true
			naRecusa = lerJournal()
			return ErrAutoridade
		}
		r, err := executar(t.Context(), Agendado, a, conferir, nil, nil, partida, nil)
		depois := lerJournal()
		entradas, erroCopia := os.ReadDir(a.DiretorioCopia)
		if !preparou || !errors.Is(err, ErrAutoridade) || r != (Resultado{}) || naRecusa != antes || depois != antes || erroCopia != nil || len(entradas) != 0 {
			t.Fatalf("Revogação pré-intenção: preparou=%t, pendente na recusa=%t, pendente ao sair=%t, cópias=%d, erro=%v", preparou, naRecusa.Pendente != "", depois.Pendente != "", len(entradas), err)
		}

		// Sem mudar o dia nem o journal, a autoridade volta a permitir a
		// partida. Revogá-la agora só após a intenção deve manter a pendência.
		revogada = false
		conferirAposIntencao := func(ctx context.Context, atual Adocao) error {
			if lerJournal().Pendente != "" {
				revogada = true
			}
			return conferir(ctx, atual)
		}
		if _, err := Executar(t.Context(), Agendado, a, conferirAposIntencao); !errors.Is(err, execucao.ErrIncerta) {
			t.Fatalf("Disparo no mesmo dia não alcançou a fronteira pós-intenção: %v", err)
		}
		depois = lerJournal()
		entradas, erroCopia = os.ReadDir(a.DiretorioCopia)
		if !revogada || depois.Pendente == "" || depois != naRecusa || depois.Encerradas != antes.Encerradas || erroCopia != nil || len(entradas) != 0 {
			t.Fatal("A recusa pós-intenção deve preservar a pendência sem produzir cópia.")
		}
	})
}

func TestPartidaDepoisDaAutoridadeNoBackupManual(t *testing.T) {
	raiz := t.TempDir()
	dir := func(nome string) string {
		p := filepath.Join(raiz, nome)
		if err := os.Mkdir(p, 0700); err != nil {
			t.Fatal(err)
		}
		return p
	}
	a := Adocao{
		Alvo: hashJSON("alvo manual"), RevisaoSHA256: hashJSON("revisão manual"),
		RaizTrava: dir("trava"), RaizJournal: dir("journal"), DiretorioCopia: dir("backup"),
		Janela: agenda.Politica{InicioMinuto: 0, FimMinuto: 1440, Tentativas: 1, Intervalo: time.Minute},
	}
	a.Banco.Socket, a.ChaveiroGPG = dir("socket"), dir("chaveiro")
	caminho := filepath.Join(a.RaizTrava, "operacoes-"+a.Alvo+".lock")
	if err := os.WriteFile(caminho, nil, 0600); err != nil {
		t.Fatal(err)
	}
	consultas := 0
	var eventos []string
	conferir := func(context.Context, Adocao) error {
		consultas++
		eventos = append(eventos, "autoridade")
		return nil
	}
	partida := func(context.Context) error {
		if consultas == 0 {
			t.Fatal("partida executada antes de qualquer consulta de autoridade")
		}
		eventos = append(eventos, "partida")
		if len(eventos) < 2 || eventos[len(eventos)-2] != "autoridade" {
			t.Fatalf("partida não sucede a última consulta de autoridade: %v", eventos)
		}
		return errors.New("janela fechada")
	}
	r, err := executar(t.Context(), Manual, a, conferir, nil, nil, partida, nil)
	if err == nil || r != (Resultado{}) {
		t.Fatalf("janela fechada na partida manual: %+v, %v", r, err)
	}
	retrato, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, "")
	if err != nil || retrato.Pendente != "" || retrato.Encerradas != 0 {
		t.Fatalf("intenção publicada após a recusa: %+v, %v", retrato, err)
	}
	if entradas, err := os.ReadDir(a.DiretorioCopia); err != nil || len(entradas) != 0 {
		t.Fatalf("cópia parcial após a recusa: %v, %v", entradas, err)
	}
}

func TestUltimaGuardaDaFaseNaRecuperacao(t *testing.T) {
	consultas := 0
	validar := func(context.Context) error {
		consultas++
		return nil
	}
	partida := func(context.Context) error {
		if consultas != 1 {
			t.Fatalf("partida executada antes da autoridade: %d", consultas)
		}
		return errors.New("janela fechada")
	}
	if err := ultimaGuardaDaFase(t.Context(), partida, validar, nil); err == nil {
		t.Fatal("recusa da última guarda não foi propagada")
	}
}
