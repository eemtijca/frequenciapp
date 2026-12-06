// Exercita o enquadramento da prova remota entre executor e lançador.
package lancador

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
)

func TestProvaRemotaAutenticaEEXecutaHelperPinado(t *testing.T) {
	raiz := t.TempDir()
	if err := os.Chmod(raiz, 0700); err != nil {
		t.Fatal(err)
	}
	helper := filepath.Join(raiz, "helper")
	if err := os.WriteFile(helper, []byte("#!/bin/sh\nexit 0\n"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(helper, 0755); err != nil {
		t.Fatal(err)
	}
	comp := composicaoBackup{Selecao: selecaoComposicao{
		Helper: helper, SocketProva: filepath.Join(raiz, "prova.sock"),
		TemporarioProva: filepath.Join(raiz, "prova"),
		UIDProva:        uint32(os.Geteuid()), GIDProva: uint32(os.Getegid()),
		UIDLancador: uint32(os.Geteuid()), GIDLancador: uint32(os.Getegid()),
		UIDExecutor: uint32(os.Geteuid()), GIDExecutor: uint32(os.Getegid()),
	}}
	if err := os.Mkdir(comp.Selecao.TemporarioProva, 0700); err != nil {
		t.Fatal(err)
	}
	pin, err := observarRecurso(recurso{caminho: helper, tipo: executavelProva}, uint32(os.Geteuid()))
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancelar := context.WithCancel(t.Context())
	defer cancelar()
	go func() { _ = ServirProva(ctx, comp, pin) }()
	if !esperarProva(comp.Selecao.SocketProva, 2*time.Second) {
		t.Fatal("socket de prova não apareceu")
	}
	provador := comp.probadorRemoto()
	ctxProva, cancelarProva := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancelarProva()
	candidata := &geracoes.Manifesto{Versao: 1}
	if err := provador(ctxProva, nil, candidata, bytesReader("artefato")); err != nil {
		t.Fatal(err)
	}
}

func bytesReader(s string) *strings.Reader { return strings.NewReader(s) }
