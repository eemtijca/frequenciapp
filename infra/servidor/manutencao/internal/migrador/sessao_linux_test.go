// Exercita o limite entre a comprovação do destino e o início da migração.
package migrador_test

import (
	"errors"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

func pastaSocket(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("", "migrador-qa-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	return dir
}

func TestExecutarConfereIdentidadeAntesDeTravar(t *testing.T) {
	dir := pastaSocket(t)
	ouvinte, err := net.ListenUnix("unix", &net.UnixAddr{Name: filepath.Join(dir, ".s.PGSQL.5432"), Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ouvinte.Close() })
	cliente := filepath.Join(dir, "psql")
	// O cliente de teste informa uma identidade ausente e registra somente a
	// primeira instrução, antes de devolver o resultado ao migrador.
	if err := os.WriteFile(cliente, []byte(`#!/bin/sh
while IFS= read -r linha && [ -z "$linha" ]; do :; done
printf '%s\n' "$linha" > "${0%/*}/primeira"
printf '{}\n'
`), 0700); err != nil {
		t.Fatal(err)
	}
	d := migrador.Destino{PSQL: cliente, Socket: dir, Porta: 5432, Banco: "qa", Usuario: "ensaio"}
	r, err := migrador.Executar(t.Context(), d, pedido())
	primeira, leitura := os.ReadFile(filepath.Join(dir, "primeira"))
	if r.Estado != migrador.SemCommit || !errors.Is(err, migrador.ErrDestino) || leitura != nil || !strings.HasPrefix(string(primeira), "SELECT ") {
		t.Fatalf("Primeira instrução deveria conferir a identidade; obtidos %q, %+v, %v (leitura: %v).", primeira, r, err, leitura)
	}
}
