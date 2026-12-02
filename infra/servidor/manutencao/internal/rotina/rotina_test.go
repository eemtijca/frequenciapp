// Exercita as recusas da entrada pública antes de qualquer efeito de backup.
package rotina_test

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"testing/synctest"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/agenda"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

func hash(s string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(s))) }

func instalacao(t *testing.T, raiz string) rotina.Adocao {
	t.Helper()
	if err := os.Chmod(raiz, 0700); err != nil {
		t.Fatal(err)
	}
	p := func(n string) string {
		d := filepath.Join(raiz, n)
		if err := os.Mkdir(d, 0700); err != nil {
			t.Fatal(err)
		}
		return d
	}
	a := rotina.Adocao{
		Alvo: hash("alvo sintético"), RevisaoSHA256: hash("adoção sintética"),
		RaizTrava: p("trava"), RaizJournal: p("journal"), DiretorioCopia: p("backup"),
		Janela: agenda.Politica{InicioMinuto: 0, FimMinuto: 1440, Tentativas: 1, Intervalo: time.Minute},
		Banco:  copia.Banco{Socket: p("socket"), Porta: 55431, Cluster: "17", Usuario: "ensaio", Nome: "qa"},
		Schema: "public", DiretorioPostgres: "/usr/lib/postgresql/17/bin", BinarioGPG: "/usr/bin/gpg",
		ChaveiroGPG: p("publico"), DestinatarioGPG: "1234567890ABCDEF01234567890ABCDEF0123456",
	}
	if err := os.WriteFile(caminhoTrava(a), nil, 0600); err != nil {
		t.Fatal(err)
	}
	return a
}

func caminhoTrava(a rotina.Adocao) string {
	return filepath.Join(a.RaizTrava, "operacoes-"+a.Alvo+".lock")
}

func TestRevogacaoDepoisDaIntencaoBloqueiaTambemAAgenda(t *testing.T) {
	a := instalacao(t, t.TempDir())
	chamadas := 0
	if _, err := rotina.Executar(t.Context(), rotina.Manual, a, func(context.Context, rotina.Adocao) error {
		chamadas++
		if chamadas == 3 {
			return errors.New("revisão revogada após a intenção")
		}
		return nil
	}); !errors.Is(err, execucao.ErrIncerta) || chamadas != 3 {
		t.Fatalf("Mudança antes do efeito não bloqueada: %v (%d leituras)", err, chamadas)
	}
	r, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, "")
	if err != nil || r.Pendente == "" || r.Encerradas != 0 {
		t.Fatalf("A intenção deveria permanecer sem desfecho: %v, %v", r, err)
	}
	confirmar := func(context.Context, rotina.Adocao) error { return nil }
	for _, modo := range []rotina.Modo{rotina.Agendado, rotina.Manual} {
		if _, err := rotina.Executar(t.Context(), modo, a, confirmar); !errors.Is(err, execucao.ErrPendente) {
			t.Fatalf("Pendência não bloqueou o modo %s: %v", modo, err)
		}
	}
	vazio(t, a.DiretorioCopia)
}

func TestRevogacaoAntesDaIntencaoNaoAbreTentativa(t *testing.T) {
	a := instalacao(t, t.TempDir())
	chamadas := 0
	if _, err := rotina.Executar(t.Context(), rotina.Manual, a, func(context.Context, rotina.Adocao) error {
		chamadas++
		if chamadas == 2 {
			return errors.New("revisão revogada antes da intenção")
		}
		return nil
	}); !errors.Is(err, execucao.ErrLegado) || chamadas != 2 {
		t.Fatalf("Revogação anterior à intenção não recusada: %v (%d leituras)", err, chamadas)
	}
	r, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, "")
	if err != nil || r.Pendente != "" || r.Encerradas != 0 {
		t.Fatalf("Revogação anterior à intenção abriu tentativa: %v, %v", r, err)
	}
	vazio(t, a.DiretorioCopia)
}

func TestAgendaRecusaRevogacaoAntesDaIntencaoSemGravarIntencao(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		a := instalacao(t, t.TempDir())
		ler := func() execucao.Retrato {
			t.Helper()
			r, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, "")
			if err != nil {
				t.Fatal(err)
			}
			return r
		}
		antes := ler()
		var naRecusa execucao.Retrato
		revogada := false
		chamadas := 0
		conferir := func(_ context.Context, atual rotina.Adocao) error {
			if atual != a {
				t.Fatal("Consulta para outra adoção.")
			}
			chamadas++
			if chamadas == 2 {
				revogada = true
				naRecusa = ler()
				return rotina.ErrAutoridade
			}
			return nil
		}
		r, err := rotina.Executar(t.Context(), rotina.Agendado, a, conferir)
		depois := ler()
		if !revogada || !errors.Is(err, execucao.ErrLegado) || r != (rotina.Resultado{}) || naRecusa != antes || depois != antes {
			t.Fatalf("Revogação pré-intenção: revogada=%t, antes=%+v, naRecusa=%+v, depois=%+v, resultado=%+v, erro=%v", revogada, antes, naRecusa, depois, r, err)
		}

		revogada = false
		conferirAposIntencao := func(ctx context.Context, atual rotina.Adocao) error {
			if atual != a {
				t.Fatal("Consulta para outra adoção.")
			}
			if ler().Pendente != "" {
				revogada = true
				naRecusa = ler()
				return rotina.ErrAutoridade
			}
			return nil
		}
		if _, err := rotina.Executar(t.Context(), rotina.Agendado, a, conferirAposIntencao); !errors.Is(err, execucao.ErrIncerta) {
			t.Fatalf("Revogação pós-intenção não deixou a tentativa incerta: %v", err)
		}
		depois = ler()
		if !revogada || depois.Pendente == "" || depois != naRecusa || depois.Encerradas != antes.Encerradas {
			t.Fatalf("Revogação pós-intenção não preservou a pendência: %+v", depois)
		}
		vazio(t, a.DiretorioCopia)
	})
}

func vazio(t *testing.T, caminhos ...string) {
	t.Helper()
	for _, d := range caminhos {
		if entradas, err := os.ReadDir(d); err != nil || len(entradas) != 0 {
			t.Fatalf("Efeito inesperado em %s: %v", filepath.Base(d), err)
		}
	}
}

func TestRevogacaoAntesDaIntencaoNaoAbreTentativa(t *testing.T) {
	a := instalacao(t, t.TempDir())
	chamadas := 0
	if _, err := rotina.Executar(t.Context(), rotina.Manual, a, func(context.Context, rotina.Adocao) error {
		chamadas++
		if chamadas == 2 {
			return errors.New("revisão revogada antes da intenção")
		}
		return nil
	}); !errors.Is(err, execucao.ErrLegado) || chamadas != 2 {
		t.Fatalf("Revogação anterior à intenção não recusada: %v (%d leituras)", err, chamadas)
	}
	r, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, "")
	if err != nil || r.Pendente != "" || r.Encerradas != 0 {
		t.Fatalf("Revogação anterior à intenção abriu tentativa: %v, %v", r, err)
	}
	vazio(t, a.DiretorioCopia)
}

func TestAgendaConfereAutoridadeSobOMesmoFlockAntesDaJanela(t *testing.T) {
	a := instalacao(t, t.TempDir())
	fuso, err := time.LoadLocation("America/Fortaleza")
	if err != nil {
		t.Fatal(err)
	}
	agora := time.Now().In(fuso)
	a.Janela.InicioMinuto = (agora.Hour()*60 + agora.Minute() + 720) % 1440
	a.Janela.FimMinuto = a.Janela.InicioMinuto + 1
	f, err := os.Open(caminhoTrava(a))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	chamadas := 0
	confirmar := func(_ context.Context, obtida rotina.Adocao) error {
		chamadas++
		if obtida != a || !errors.Is(syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB), syscall.EWOULDBLOCK) {
			t.Fatal("Autoridade não conferida sob a trava física adotada.")
		}
		return nil
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		t.Fatal(err)
	}
	if _, err := rotina.Executar(t.Context(), rotina.Agendado, a, confirmar); !errors.Is(err, execucao.ErrOcupado) || chamadas != 0 {
		t.Fatalf("Trava ocupada: autoridade chamada %d vez(es), erro %v", chamadas, err)
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_UN); err != nil {
		t.Fatal(err)
	}
	r, err := rotina.Executar(t.Context(), rotina.Agendado, a, confirmar)
	if err != nil || r.Decisao != agenda.ForaDaJanela || chamadas != 1 {
		t.Fatalf("Agenda fora da janela: %v, autoridade chamada %d vez(es), erro %v", r.Decisao, chamadas, err)
	}
	vazio(t, a.RaizJournal, a.DiretorioCopia)
}

func TestAgendaRecusaMudancaDeHorarioDuranteConsultaSemGravarIntencao(t *testing.T) {
	fuso, err := time.LoadLocation("America/Fortaleza")
	if err != nil {
		t.Fatal(err)
	}
	for _, caso := range []struct {
		nome    string
		diaNovo bool
		decisao agenda.Decisao
	}{
		{"fim_da_janela", false, agenda.ForaDaJanela},
		{"novo_dia_ainda_na_janela", true, agenda.HistoricoInvalido},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				a := instalacao(t, t.TempDir())
				inicio := time.Now().In(fuso)
				limite := inicio.Truncate(time.Minute).Add(time.Minute)
				if caso.diaNovo {
					ano, mes, dia := inicio.Date()
					limite = time.Date(ano, mes, dia+1, 0, 0, 0, 0, fuso)
				} else {
					a.Janela.InicioMinuto = inicio.Hour()*60 + inicio.Minute()
					a.Janela.FimMinuto = a.Janela.InicioMinuto + 1
				}
				consultaInicial, cruzou := false, false
				r, err := rotina.Executar(t.Context(), rotina.Agendado, a, func(context.Context, rotina.Adocao) error {
					if !consultaInicial {
						consultaInicial = true
						return nil
					}
					if !cruzou {
						vazio(t, a.RaizJournal, a.DiretorioCopia)
						time.Sleep(time.Until(limite))
						cruzou = true
					}
					return nil
				})
				depois, erroJournal := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, "")
				if !cruzou || err != nil || r.Decisao != caso.decisao || r.Conjunto != (copia.Conjunto{}) || erroJournal != nil || depois.Pendente != "" {
					t.Fatalf("Mudança de horário: cruzou=%t, decisão=%s, pendente=%t, erro=%v, journal=%v", cruzou, r.Decisao, depois.Pendente != "", err, erroJournal)
				}
				vazio(t, a.RaizJournal, a.DiretorioCopia)
			})
		})
	}
}

func TestRecusaSemAutoridadeOuComAdocaoRevogada(t *testing.T) {
	a := instalacao(t, t.TempDir())
	if _, err := rotina.Executar(t.Context(), rotina.Manual, a, nil); !errors.Is(err, rotina.ErrAutoridade) {
		t.Fatalf("Ausência de autoridade não recusada: %v", err)
	}
	if _, err := rotina.Executar(t.Context(), rotina.Manual, a, func(context.Context, rotina.Adocao) error {
		return errors.New("revogada")
	}); !errors.Is(err, execucao.ErrLegado) {
		t.Fatalf("Autoridade revogada não recusada: %v", err)
	}
	vazio(t, a.RaizJournal, a.DiretorioCopia)
}
