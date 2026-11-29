// Cancela um expurgo local depois do primeiro unlink real, sem dublê de armazenamento.
package retencao_test

import (
	"context"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retencao"
)

// Sonda síncrona do cancelamento: não dependa de polling ou de uma janela de tempo entre unlinks.
type contextoComSonda struct {
	context.Context
	sondar func()
}

func (c contextoComSonda) Err() error {
	c.sondar()
	return c.Context.Err()
}

func TestRetencaoLocalParcialNaoConcluiNemRepete(t *testing.T) {
	motor, estado, dados, journal, _ := fixtureLocal(t)
	antes := retratoLocal(t, dados)
	ctx, cancelar := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancelar()
	var intencaoAntesDoUnlink, cancelouAposUnlink bool
	var quarentena string
	sonda := contextoComSonda{ctx, func() {
		for _, e := range estadoDoJournal(t, dados) {
			op, ok := strings.CutPrefix(e.Name(), ".retencao-")
			if !ok {
				continue
			}
			quarentena = e.Name()
			// Até na primeira observação da quarentena, a intenção já precisa existir.
			if _, err := os.Stat(filepath.Join(journal, op, "intencao.json")); err != nil {
				t.Fatalf("quarentena criada antes da intenção: %v", err)
			}
			conjunto := filepath.Join(dados, quarentena, baseLocalAntiga)
			membro := filepath.Join(conjunto, baseLocalAntiga+".dump.age")
			_, dump := os.Stat(membro)
			_, checksum := os.Stat(membro + ".sha256")
			intencaoAntesDoUnlink = intencaoAntesDoUnlink || dump == nil
			if errors.Is(dump, os.ErrNotExist) && checksum == nil {
				cancelouAposUnlink = true
				cancelar()
			}
		}
	}}
	consultar := func(context.Context) (retencao.EstadoLocal, error) { return estado, nil }
	e, err := retencao.ExecutarLocal(sonda, motor, alvoRetencao, consultar)
	if !errors.Is(err, execucao.ErrIncerta) || e != (execucao.Evidencia{}) || !intencaoAntesDoUnlink || !cancelouAposUnlink {
		t.Fatalf("não observou a interrupção parcial com intenção anterior: %+v, %v", e, err)
	}
	op, ok := strings.CutPrefix(quarentena, ".retencao-")
	if _, err := os.Lstat(filepath.Join(journal, op, "desfecho.json")); !ok || !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("tentativa parcial não pode ter desfecho: %v", err)
	}
	esperado := make(map[string]string)
	esperado[quarentena] = "diretório"
	for nome, valor := range antes {
		if nome == baseLocalAntiga+"/"+baseLocalAntiga+".dump.age" {
			continue
		}
		if nome == baseLocalAntiga || strings.HasPrefix(nome, baseLocalAntiga+"/") {
			nome = quarentena + "/" + nome
		}
		esperado[nome] = valor
	}
	if !maps.Equal(esperado, retratoLocal(t, dados)) {
		t.Fatal("apenas o primeiro membro deveria estar ausente do conjunto em quarentena")
	}
	if _, err := retencao.ExecutarLocal(t.Context(), motor, alvoRetencao, consultar); !errors.Is(err, execucao.ErrPendente) {
		t.Fatalf("a tentativa parcial não bloqueou o relançamento: %v", err)
	}
	if !maps.Equal(esperado, retratoLocal(t, dados)) || len(estadoDoJournal(t, journal)) != 1 {
		t.Fatal("o relançamento alterou os arquivos ou criou outra tentativa")
	}
}

func TestRetencaoLocalRecusaSubstituicaoComOsMesmosBytes(t *testing.T) {
	motor, estado, dados, journal, _ := fixtureLocal(t)
	membro := filepath.Join(dados, baseLocalAntiga, baseLocalAntiga+".dump.age")
	b, err := os.ReadFile(membro)
	if err != nil {
		t.Fatal(err)
	}
	antes := retratoLocal(t, dados)
	ctx, cancelar := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancelar()
	substituiu := false
	sonda := contextoComSonda{ctx, func() {
		if substituiu {
			return
		}
		for _, op := range estadoDoJournal(t, journal) {
			if _, err := os.Stat(filepath.Join(journal, op.Name(), "intencao.json")); err != nil {
				continue
			}
			// Simula uma troca fora do protocolo entre o plano e o primeiro efeito.
			if err := os.Rename(membro, filepath.Join(filepath.Dir(dados), "inode-original")); err != nil {
				t.Fatal(err)
			}
			gravarLocal(t, membro, b)
			substituiu = true
		}
	}}
	e, err := retencao.ExecutarLocal(sonda, motor, alvoRetencao, func(context.Context) (retencao.EstadoLocal, error) { return estado, nil })
	if !substituiu || !errors.Is(err, execucao.ErrIncerta) || e != (execucao.Evidencia{}) || !maps.Equal(antes, retratoLocal(t, dados)) {
		t.Fatalf("uma identidade física nova deveria ser preservada: %+v, %v", e, err)
	}
	ops := estadoDoJournal(t, journal)
	if len(ops) != 1 {
		t.Fatalf("esperava uma intenção pendente, recebeu %d entradas", len(ops))
	}
	if _, err := os.Lstat(filepath.Join(journal, ops[0].Name(), "desfecho.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("a substituição não pode ter desfecho: %v", err)
	}
}
