// Exercita a custódia em outro processo e a projeção somente leitura do migrador.

//go:build migrador_pg17

package migrador_test

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/custodiadigital"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional"
)

func copiarMembros(t *testing.T, origem, destino string, m espelho.Manifesto) {
	t.Helper()
	if err := os.Mkdir(destino, 0700); err != nil {
		t.Fatal(err)
	}
	for _, a := range m.Membros {
		b, err := os.ReadFile(filepath.Join(origem, a.Nome))
		if err != nil || int64(len(b)) != a.Bytes || hash(string(b)) != a.SHA256 {
			t.Fatal("Membro divergente no ensaio.")
		}
		if err := os.WriteFile(filepath.Join(destino, a.Nome), b, 0600); err != nil {
			t.Fatal(err)
		}
	}
}

func fixarCopiaDoEnsaio(t *testing.T, e migracaooperacional.Ensaio, v custodiadigital.Vinculo, fase string) string {
	t.Helper()
	pasta, err := os.MkdirTemp("/tmp/troca-custodia", "pedido-")
	if err != nil {
		t.Fatal(err)
	}
	m := v.Manifesto
	if fase == "backup_pin_errado" {
		v.IntencaoSHA256 = hash("outro journal")
	}
	d := custodiadigital.Desfecho{IntencaoSHA256: v.IntencaoSHA256, Situacao: "sem-efeito", ProvaSHA256: hash("encerramento sintético")}
	origem := filepath.Join(e.Backup.Diretorio, m.Base)
	copiarMembros(t, origem, filepath.Join(pasta, "origem"), m)
	b, err := json.Marshal(struct {
		Vinculo  custodiadigital.Vinculo
		Desfecho custodiadigital.Desfecho
		Fase     string
	}{v, d, fase})
	if err != nil {
		t.Fatal(err)
	}
	gravar := func(nome string, b []byte) {
		if err := os.WriteFile(nome, b, 0600); err != nil {
			t.Fatal(err)
		}
	}
	gravar(filepath.Join(pasta, "preparo"), b)
	if err := os.Rename(filepath.Join(pasta, "preparo"), filepath.Join(pasta, "fixar")); err != nil {
		t.Fatal(err)
	}
	esperarCustodiante(t, filepath.Join(pasta, "fixado"))
	membro := m.Membros[0].Nome
	custodiado := filepath.Join(e.Custodia.Raiz, v.IntencaoSHA256, membro)
	a, err := os.Stat(custodiado)
	if err != nil {
		t.Fatal(err)
	}
	bInfo, err := os.Stat(filepath.Join(origem, membro))
	if err != nil || os.SameFile(a, bInfo) {
		t.Fatal("Cofre compartilha inode com a origem.")
	}
	if err := os.WriteFile(custodiado, []byte("x"), 0600); !errors.Is(err, syscall.EROFS) {
		t.Fatalf("Escrita no cofre: %v", err)
	}
	if fase == "backup_alterado" {
		gravar("/tmp/troca-copia-no-sql", []byte(pasta+"\n"))
	}
	return pasta
}

func esperarCustodiante(t *testing.T, nome string) {
	t.Helper()
	limite := time.Now().Add(5 * time.Second)
	for time.Now().Before(limite) {
		if _, err := os.Stat(nome); err == nil {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("O custodiante separado não confirmou o ensaio.")
}
