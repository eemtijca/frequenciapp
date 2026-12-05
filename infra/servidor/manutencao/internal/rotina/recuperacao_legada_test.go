// Exercita a admissão da recuperação legada pela interface protegida.
package rotina_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"syscall"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

func TestRestauracaoLegadaExigeOrigemETrava(t *testing.T) {
	raiz := t.TempDir()
	o := instalacao(t, raiz)
	a := rotina.AdocaoRecuperacao{Origem: o, Banco: o.Banco, ChaveiroRecuperacao: filepath.Join(raiz, "privado")}
	a.Banco.Cluster, a.Banco.Socket = "18", filepath.Join(raiz, "outro-socket")
	p := copia.PinosLegado{
		Conjunto: copia.Conjunto{Base: "frequenciapp-20261129T010000Z-01234567", ReciboSHA256: hash("recibo plano")},
		Alvo:     o.Alvo, Banco: o.Banco.Nome, Schema: o.Schema, Cluster: o.Banco.Cluster,
		Criptografia: "gpg", Destinatario: o.DestinatarioGPG,
		Origem: copia.OrigemLegado{Container: hash("container"), Cluster: o.Banco.Cluster, Banco: o.Banco.Nome,
			BancoOID: "16384", Schema: o.Schema, SchemaOID: "2200", Operacao: "74336b51-ddcd-4d30-8559-bc5c9653b18b"},
	}
	observar := func(context.Context, copia.Banco, string) (string, error) {
		t.Fatal("A observação não deveria rodar.")
		return "", nil
	}
	f, err := os.Open(caminhoTrava(o))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	chamadas := 0
	conferir := func(_ context.Context, adotada rotina.AdocaoRecuperacao, pin copia.PinosLegado) error {
		chamadas++
		if adotada != a || pin != p || !errors.Is(syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB), syscall.EWOULDBLOCK) {
			t.Fatal("A autoridade não recebeu todos os pinos sob o flock adotado.")
		}
		return errors.New("recibo não atestado pelo catálogo independente")
	}
	tentar := func(a rotina.AdocaoRecuperacao, p copia.PinosLegado, conferir rotina.ConferirRecuperacaoLegada, esperado error) {
		t.Helper()
		if e, err := rotina.RestaurarLocalLegado(t.Context(), a, p, conferir, observar); !errors.Is(err, esperado) || e != (execucao.Evidencia{}) {
			t.Fatalf("Esperava recusa %v, obtive %v.", esperado, err)
		}
	}
	semOrigem := p
	semOrigem.Origem = copia.OrigemLegado{}
	tentar(a, semOrigem, conferir, rotina.ErrAutoridade)
	tentar(a, p, nil, rotina.ErrAutoridade)
	outroAlvo := p
	outroAlvo.Alvo = hash("outra instalação")
	tentar(a, outroAlvo, conferir, rotina.ErrAutoridade)
	outraCifra := p
	outraCifra.Criptografia, outraCifra.Destinatario = "age", hash("outro destinatário")
	tentar(a, outraCifra, conferir, rotina.ErrAutoridade)
	mesmaOrigem := a
	mesmaOrigem.Banco.Cluster = o.Banco.Cluster
	tentar(mesmaOrigem, p, conferir, execucao.ErrConfiguracao)
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		t.Fatal(err)
	}
	tentar(a, p, conferir, execucao.ErrOcupado)
	if chamadas != 0 {
		t.Fatal("Recusa de admissão consultou a autoridade.")
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_UN); err != nil {
		t.Fatal(err)
	}
	tentar(a, p, conferir, execucao.ErrLegado)
	if chamadas != 1 {
		t.Fatalf("Número inesperado de consultas: %d.", chamadas)
	}
	vazio(t, o.RaizJournal, o.DiretorioCopia)
}
