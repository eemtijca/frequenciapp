// Exercita as guardas aditivas antes de abrir o cliente PostgreSQL.
package migrador_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
)

func TestAditivaRecusaAntesDoCliente(t *testing.T) {
	dir := pastaSocket(t)
	cliente := filepath.Join(dir, "psql")
	if err := os.WriteFile(cliente, []byte("#!/bin/sh\n: > \"${0%/*}/chamou\"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	p := pedido()
	p.Aprovacao.BackupSHA256 = strings.Repeat("a", 64)
	if err := migrador.ValidarAditiva(p); err != nil {
		t.Fatal(err)
	}
	d := migrador.Destino{PSQL: cliente, Socket: dir, Porta: 5432, Banco: p.Aprovacao.Identidade.Banco, Usuario: p.Aprovacao.Identidade.Usuario}
	for _, tc := range []struct {
		nome   string
		variar func(*migrador.Pedido, *migrador.Destino)
		err    error
	}{
		{"sem_pin_do_socket", func(*migrador.Pedido, *migrador.Destino) {}, migrador.ErrDestino},
		{"destino_divergente", func(_ *migrador.Pedido, d *migrador.Destino) { d.Banco = "outro" }, migrador.ErrDestino},
		{"bytes_alterados", func(p *migrador.Pedido, _ *migrador.Destino) { p.Arquivos[1].SQL += " " }, migrador.ErrLote},
		{"sem_pin_do_backup", func(p *migrador.Pedido, _ *migrador.Destino) { p.Aprovacao.BackupSHA256 = "" }, migrador.ErrLote},
	} {
		t.Run(tc.nome, func(t *testing.T) {
			q, destino := pedido(), d
			q.Aprovacao.BackupSHA256 = p.Aprovacao.BackupSHA256
			tc.variar(&q, &destino)
			estado, err := migrador.ObservarAditiva(t.Context(), destino, q)
			if estado != migrador.Incerto || !errors.Is(err, tc.err) {
				t.Fatalf("Observação = %s, %v; esperava %v.", estado, err, tc.err)
			}
		})
	}
	for _, semGuarda := range []bool{true, false} {
		q := p
		var guarda func() error
		if semGuarda {
			q.IntencaoSHA256 = strings.Repeat("b", 64)
		} else {
			guarda = func() error { t.Error("Guarda chamada sem intenção."); return nil }
		}
		if got, err := executarAditivaQA(t, d, q, guarda); got.Estado != migrador.SemCommit || !errors.Is(err, migrador.ErrAutorizacao) {
			t.Fatalf("Execução sem guarda ou intenção = %+v, %v.", got, err)
		}
	}
	for _, executar := range []func() (migrador.Resultado, error){
		func() (migrador.Resultado, error) { return migrador.Executar(t.Context(), d, p) },
		func() (migrador.Resultado, error) {
			q := p
			q.IntencaoSHA256 = strings.Repeat("b", 64)
			return migrador.ExecutarVinculado(t.Context(), d, q, func(context.Context) error { t.Error("Guarda histórica chamada."); return nil })
		},
	} {
		if got, err := executar(); got.Estado != migrador.SemCommit || !errors.Is(err, migrador.ErrLote) {
			t.Fatalf("Via histórica aceitou o lote: %+v, %v.", got, err)
		}
	}
	if estado, err := migrador.ObservarTransicao(t.Context(), d, p); estado != migrador.Incerto || !errors.Is(err, migrador.ErrLote) {
		t.Fatalf("Leitor histórico aceitou o lote: %s, %v.", estado, err)
	}
	if _, err := os.Lstat(filepath.Join(dir, "chamou")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("Cliente acionado em recusa: %v.", err)
	}
}

func TestAditivaExigeSocketFisicoEMarcadorVinculado(t *testing.T) {
	dir := pastaSocket(t)
	cliente := filepath.Join(dir, "psql")
	if err := os.WriteFile(cliente, []byte(`#!/bin/sh
: > "${0%/*}/chamou"
`), 0700); err != nil {
		t.Fatal(err)
	}
	nome := filepath.Join(dir, ".s.PGSQL.5432")
	// Um arquivo comum com o mesmo caminho, UID, dispositivo e inode não é
	// um socket. Não há listener neste teste.
	if err := os.WriteFile(nome, nil, 0600); err != nil {
		t.Fatal(err)
	}
	var st syscall.Stat_t
	if err := syscall.Lstat(nome, &st); err != nil {
		t.Fatal(err)
	}
	p := pedido()
	p.Aprovacao.BackupSHA256 = strings.Repeat("a", 64)
	p.IntencaoSHA256 = strings.Repeat("b", 64)
	identidade := p.Aprovacao.Identidade
	d := migrador.Destino{PSQL: cliente, Socket: dir, Porta: 5432, Banco: identidade.Banco, Usuario: identidade.Usuario,
		SocketEsperado: observador.SocketEsperado{Caminho: nome, UID: st.Uid, Dispositivo: uint64(st.Dev), Inode: st.Ino}}
	if err := migrador.ConferirDestinoAditivo(d, identidade); !errors.Is(err, migrador.ErrDestino) {
		t.Fatalf("Pin de arquivo comum aceito: %v.", err)
	}
	if got, err := migrador.ObservarAditiva(t.Context(), d, p); got != migrador.Incerto || !errors.Is(err, migrador.ErrDestino) {
		t.Fatalf("Observador aceitou arquivo comum: %s, %v.", got, err)
	}
	raiz, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer raiz.Close()
	p.Autorizacao = raiz
	for _, tc := range []struct {
		nome, marcador string
		err            error
	}{
		{"ausente", "", migrador.ErrAutorizacao},
		{"sem_intencao", p.Aprovacao.Marcador(), migrador.ErrAutorizacao},
		{"exato_mas_destino_invalido", p.Marcador(), migrador.ErrDestino},
	} {
		t.Run(tc.nome, func(t *testing.T) {
			if tc.marcador != "" {
				if err := raiz.WriteFile("autorizar", []byte(tc.marcador), 0600); err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() { _ = raiz.Remove("autorizar") })
			}
			got, err := executarAditivaQA(t, d, p, func() error { t.Error("Guarda chamada em recusa anterior à sessão."); return nil })
			if got.Estado != migrador.SemCommit || !errors.Is(err, tc.err) {
				t.Fatalf("Aplicador = %+v, %v; esperava %v.", got, err, tc.err)
			}
		})
	}
	if _, err := os.Lstat(filepath.Join(dir, "chamou")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("Cliente acionado em recusa: %v.", err)
	}
}

func executarAditivaQA(t *testing.T, d migrador.Destino, p migrador.Pedido, guarda func() error) (migrador.Resultado, error) {
	t.Helper()
	var conferir func(context.Context) error
	if guarda != nil {
		conferir = func(context.Context) error { return guarda() }
	}
	return migrador.ExecutarAditivaVinculada(t.Context(), d, p, conferir)
}
