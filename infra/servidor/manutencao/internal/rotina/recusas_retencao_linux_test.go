// Confere retenção recusada, revogada ou interrompida pela entrada pública.
package rotina_test

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/agenda"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retencao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

func conferirAcao(t *testing.T, a rotina.Adocao, acao execucao.Acao, digest string) {
	t.Helper()
	entradas, err := os.ReadDir(a.RaizJournal)
	if err != nil {
		t.Fatal(err)
	}
	for _, op := range entradas {
		b, err := os.ReadFile(filepath.Join(a.RaizJournal, op.Name(), "intencao.json"))
		var i struct{ Pedido execucao.Pedido }
		if err != nil || json.Unmarshal(b, &i) != nil {
			t.Fatalf("Intenção inválida: %v", err)
		}
		if i.Pedido.Acao == acao && hash(string(b)) == digest {
			return
		}
	}
	t.Fatalf("Não encontrou intenção distinta para %s.", acao)
}

func prepararProjecao(t *testing.T, a rotina.Adocao, bases ...string) rotina.EstadoRetencaoLocal {
	t.Helper()
	e, c := catalogoHistorico(t, a, bases...)
	raiz, err := os.OpenRoot(a.DiretorioCopia)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { raiz.Close() })
	minimo, dias := 1, 1
	return rotina.EstadoRetencaoLocal{
		Armazenamento: raiz, Catalogo: c,
		Politica: retencao.Politica{Escopo: e, Copia: retencao.Local, Minimo: &minimo, Dias: &dias, ValidadeObservacao: time.Minute},
		Pins:     retencao.Pins{Completos: true},
	}
}

func confirmarAdocao(_ context.Context, _ rotina.Adocao) error { return nil }

func TestRotinaNaoRetemSemPoliticaCatalogoEPinsCompletos(t *testing.T) {
	for _, caso := range []struct {
		nome    string
		alterar func(*rotina.EstadoRetencaoLocal)
		semErro bool
	}{
		{"piso atingido", func(e *rotina.EstadoRetencaoLocal) { *e.Politica.Minimo = 2 }, true},
		{"piso ausente", func(e *rotina.EstadoRetencaoLocal) { e.Politica.Minimo = nil }, false},
		{"catálogo incompleto", func(e *rotina.EstadoRetencaoLocal) { e.Catalogo.Completo = false }, false},
		{"backup novo fora do catálogo", func(e *rotina.EstadoRetencaoLocal) { e.Catalogo.Recibos = e.Catalogo.Recibos[:1] }, false},
		{"hash não confirmado", func(e *rotina.EstadoRetencaoLocal) { e.Catalogo.Recibos[1].SHA256 = hash("outro") }, false},
		{"pins incompletos", func(e *rotina.EstadoRetencaoLocal) { e.Pins.Completos = false }, false},
		{"escopo divergente", func(e *rotina.EstadoRetencaoLocal) { e.Politica.Escopo.Banco = "outro" }, false},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			a := copiarSintetico(t)
			e := prepararProjecao(t, a, baseExpurgo)
			r, err := rotina.ExecutarComRetencaoLocal(t.Context(), rotina.Manual, a, confirmarAdocao, nil,
				func(_ context.Context, _ rotina.Adocao, b rotina.BackupConfirmado) (rotina.EstadoRetencaoLocal, error) {
					e.Catalogo.Recibos = append(e.Catalogo.Recibos, entradaConfirmada(t, a, b))
					caso.alterar(&e)
					return e, nil
				})
			if (caso.semErro && err != nil) || (!caso.semErro && !errors.Is(err, rotina.ErrRetencaoLocal)) ||
				r.Conjunto.Base == "" || r.RetencaoLocal != nil {
				t.Fatalf("Backup confirmado deveria sobreviver à retenção não autorizada: %+v, %v", r, err)
			}
			for _, base := range []string{baseExpurgo, r.Conjunto.Base} {
				if _, err := e.Armazenamento.Lstat(base); err != nil {
					t.Fatalf("Conjunto não preservado: %s (%v)", base, err)
				}
			}
			if j, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, ""); err != nil || j.Encerradas != 1 || j.Pendente != "" {
				t.Fatalf("Só o backup deveria ter intenção: %+v, %v", j, err)
			}
		})
	}
}

func TestRotinaNaoConsultaRetencaoSemNovoBackupTerminal(t *testing.T) {
	for _, caso := range []string{"pausada", "trava ocupada", "backup pendente", "espelho sem adaptador", "agenda encerrada"} {
		t.Run(caso, func(t *testing.T) {
			a := copiarSintetico(t)
			e := prepararProjecao(t, a, baseExpurgo)
			modo := rotina.Manual
			var esperado error
			var decisao agenda.Decisao
			switch caso {
			case "pausada":
				a.Pausada = true
				decisao = agenda.Bloqueada
			case "trava ocupada":
				f, err := os.Open(caminhoTrava(a))
				if err != nil {
					t.Fatal(err)
				}
				defer f.Close()
				if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
					t.Fatal(err)
				}
				esperado = execucao.ErrOcupado
			case "backup pendente":
				gravar(t, filepath.Join(a.DiretorioPostgres, "pg_dump"), "#!/bin/sh\nexit 1\n", 0700)
				esperado = execucao.ErrIncerta
			case "espelho sem adaptador":
				a.Dropbox.Conta = "sintetica"
				esperado = rotina.ErrAutoridade
			case "agenda encerrada":
				if r, err := rotina.Executar(t.Context(), rotina.Manual, a, confirmarAdocao); err != nil || r.Conjunto.Base == "" {
					t.Fatalf("Controle sem retenção falhou: %+v, %v", r, err)
				}
				modo, decisao = rotina.Agendado, agenda.Encerrada
			}
			r, err := rotina.ExecutarComRetencaoLocal(t.Context(), modo, a, confirmarAdocao, nil,
				func(context.Context, rotina.Adocao, rotina.BackupConfirmado) (rotina.EstadoRetencaoLocal, error) {
					t.Fatal("Retenção não deveria ser consultada sem backup terminal novo.")
					return e, nil
				})
			if !errors.Is(err, esperado) || r.Decisao != decisao || r.Conjunto.Base != "" || r.RetencaoLocal != nil {
				t.Fatalf("Recusa inesperada: %+v, %v", r, err)
			}
			if _, err := e.Armazenamento.Lstat(baseExpurgo); err != nil {
				t.Fatalf("Backup anterior não preservado: %v", err)
			}
		})
	}
}

type sondaRetencao struct {
	context.Context
	sondar func()
}

func (s sondaRetencao) Err() error { s.sondar(); return s.Context.Err() }

func TestRotinaPreservaPendenciaDaRetencaoSemRepetirBackup(t *testing.T) {
	for _, caso := range []string{"revogação antes da quarentena", "revogação depois da quarentena", "interrupção depois do primeiro unlink"} {
		t.Run(caso, func(t *testing.T) {
			a := copiarSintetico(t)
			e := prepararProjecao(t, a, baseExpurgo, baseOutra)
			e.Pins.Bases = []string{baseOutra}
			ctx, cancelar := context.WithTimeout(t.Context(), 10*time.Second)
			defer cancelar()
			var quarentena string
			var revogou bool
			var execCtx context.Context = ctx
			if caso == "interrupção depois do primeiro unlink" {
				execCtx = sondaRetencao{ctx, func() {
					entradas, err := os.ReadDir(a.DiretorioCopia)
					if err != nil {
						t.Fatal(err)
					}
					for _, d := range entradas {
						if strings.HasPrefix(d.Name(), ".retencao-") {
							membro := filepath.Join(d.Name(), baseExpurgo, baseExpurgo+".dump.gpg")
							_, dump := e.Armazenamento.Lstat(membro)
							_, sidecar := e.Armazenamento.Lstat(membro + ".sha256")
							if errors.Is(dump, os.ErrNotExist) && sidecar == nil {
								quarentena = d.Name()
								cancelar()
							}
						}
					}
				}}
			}
			validar := func(context.Context, rotina.Adocao) error {
				j, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, "")
				if err != nil {
					t.Fatal(err)
				}
				if caso == "revogação antes da quarentena" && j.Encerradas == 1 && j.Pendente != "" {
					revogou = true
					return errors.New("revisão sintética revogada")
				}
				if caso == "revogação depois da quarentena" {
					entradas, err := os.ReadDir(a.DiretorioCopia)
					if err != nil {
						t.Fatal(err)
					}
					for _, d := range entradas {
						if strings.HasPrefix(d.Name(), ".retencao-") {
							quarentena = d.Name()
							revogou = true
							return errors.New("revisão sintética revogada")
						}
					}
				}
				return nil
			}
			consultas := 0
			consultar := func(_ context.Context, _ rotina.Adocao, b rotina.BackupConfirmado) (rotina.EstadoRetencaoLocal, error) {
				consultas++
				e.Catalogo.Recibos = append(e.Catalogo.Recibos, entradaConfirmada(t, a, b))
				return e, nil
			}
			r, err := rotina.ExecutarComRetencaoLocal(execCtx, rotina.Manual, a, validar, nil, consultar)
			if !errors.Is(err, rotina.ErrRetencaoLocal) || !errors.Is(err, execucao.ErrIncerta) || r.Conjunto.Base == "" || r.RetencaoLocal != nil {
				t.Fatalf("Retenção incerta não pode apagar o resultado do backup: %+v, %v", r, err)
			}
			j, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, "")
			if err != nil || j.Encerradas != 1 || j.Pendente == "" {
				t.Fatalf("Retenção incerta sem intenção pendente: %+v, %v", j, err)
			}
			for _, base := range []string{baseOutra, r.Conjunto.Base} {
				if _, err := e.Armazenamento.Lstat(base); err != nil {
					t.Fatalf("Conjunto protegido ausente: %s, %v", base, err)
				}
			}
			if caso == "revogação antes da quarentena" {
				if _, err := e.Armazenamento.Lstat(filepath.Join(baseExpurgo, baseExpurgo+".dump.gpg")); !revogou || err != nil {
					t.Fatalf("Revogação depois da intenção não protegeu o conjunto: %v", err)
				}
			} else if quarentena != ".retencao-"+j.Pendente {
				t.Fatal("Operação parcial não confirmada na quarentena da intenção.")
			}
			if caso == "revogação depois da quarentena" {
				if !revogou {
					t.Fatal("Revogação depois da quarentena não foi observada.")
				}
				if _, err := e.Armazenamento.Lstat(filepath.Join(quarentena, baseExpurgo, baseExpurgo+".dump.gpg")); err != nil {
					t.Fatalf("Revogação na quarentena não preservou o conjunto: %v", err)
				}
				if _, err := e.Armazenamento.Lstat(baseExpurgo); !errors.Is(err, os.ErrNotExist) {
					t.Fatal("Conjunto revogado na quarentena permaneceu na raiz.")
				}
			}
			if _, err := rotina.ExecutarComRetencaoLocal(t.Context(), rotina.Manual, a, confirmarAdocao, nil, consultar); !errors.Is(err, execucao.ErrPendente) || consultas != 1 {
				t.Fatalf("Pendência não impediu nova partida: %v (%d consultas)", err, consultas)
			}
		})
	}
}
