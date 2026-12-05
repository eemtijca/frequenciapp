// Exercita a retenção sob flock real e journal com conjuntos descartáveis.
package retencao_test

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retencao"
)

const alvoRetencao = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
const baseLocalAntiga = "frequenciapp-20000101T000000Z-11111111"
const baseLocalNova = "frequenciapp-20000301T000000Z-22222222"
const baseFixada = "frequenciapp-20000201T000000Z-33333333"
const baseOutraElegivel = "frequenciapp-19991201T000000Z-44444444"

func gravarLocal(t *testing.T, caminho string, dados []byte) {
	t.Helper()
	if err := os.WriteFile(caminho, dados, 0600); err != nil {
		t.Fatal(err)
	}
}

func fixtureLocal(t *testing.T) (*execucao.Motor, retencao.EstadoLocal, string, string, string) {
	t.Helper()
	raiz := t.TempDir()
	if err := os.Chmod(raiz, 0700); err != nil {
		t.Fatal(err)
	}
	criarDir := func(nome string) string {
		p := filepath.Join(raiz, nome)
		if err := os.Mkdir(p, 0700); err != nil {
			t.Fatal(err)
		}
		return p
	}
	trava, journal, dados := criarDir("trava"), criarDir("journal"), criarDir("dados")
	lock := filepath.Join(trava, "operacoes-"+alvoRetencao+".lock")
	gravarLocal(t, lock, nil)
	motor, err := execucao.Abrir(execucao.Configuracao{Alvo: alvoRetencao, RaizTrava: trava, RaizJournal: journal,
		ConferirLegado: func(ctx context.Context) (string, error) { return alvoRetencao, ctx.Err() },
	})
	if err != nil {
		t.Fatal(err)
	}
	armazem, err := os.OpenRoot(dados)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { armazem.Close() })
	p, c, o, pins := cenario(retencao.Local)
	for _, f := range []struct{ base, data, cifra string }{
		{baseLocalAntiga, "2000-01-01T00:01:00Z", "age"},
		{baseFixada, "2000-02-01T00:01:00Z", "gpg"},
		{baseLocalNova, "2000-03-01T00:01:00Z", "gpg"},
		{baseOutraElegivel, "1999-12-01T00:01:00Z", "gpg"},
	} {
		o.Membros = nil
		incluir(t, &c, &o, f.base, f.data, f.cifra, f.cifra == "age", false, nil)
		dir := filepath.Join(dados, f.base)
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
		for _, a := range o.Membros {
			b := []byte("conteúdo sintético de " + a.Nome)
			if n, ok := strings.CutSuffix(a.Nome, ".sha256"); ok {
				b = []byte(hash([]byte("conteúdo sintético de "+n)) + "  " + n + "\n")
			}
			if strings.HasSuffix(a.Nome, ".confirmado.json") {
				b = c.Recibos[len(c.Recibos)-1].Bytes
			}
			gravarLocal(t, filepath.Join(dir, a.Nome), b)
		}
	}
	gravarLocal(t, filepath.Join(dados, "arquivo-sem-recibo"), []byte("preservar"))
	pins.Bases = []string{baseFixada}
	return motor, retencao.EstadoLocal{AlvoOperacional: alvoRetencao, Armazenamento: armazem, Politica: p, Catalogo: c, Pins: pins,
		ConferirVigencia: func(ctx context.Context) error { return ctx.Err() }}, dados, journal, lock
}

func retratoLocal(t *testing.T, raiz string) map[string]string {
	t.Helper()
	r := map[string]string{}
	if err := fs.WalkDir(os.DirFS(raiz), ".", func(c string, e fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if e.IsDir() {
			r[c] = "diretório"
		} else if e.Type()&os.ModeSymlink != 0 {
			alvo, err := os.Readlink(filepath.Join(raiz, c))
			if err != nil {
				return err
			}
			r[c] = "link:" + alvo
		} else {
			b, err := os.ReadFile(filepath.Join(raiz, c))
			if err != nil {
				return err
			}
			r[c] = hash(b)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	return r
}

func estadoDoJournal(t *testing.T, journal string) []os.DirEntry {
	t.Helper()
	entradas, err := os.ReadDir(journal)
	if err != nil {
		t.Fatal(err)
	}
	return entradas
}

func TestExecutaRetencaoLocalSobTravaEJournal(t *testing.T) {
	motor, estado, dados, journal, lock := fixtureLocal(t)
	antes := retratoLocal(t, dados)
	f, err := os.Open(lock)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	e, err := retencao.ExecutarLocal(t.Context(), motor, alvoRetencao, func(context.Context) (retencao.EstadoLocal, error) {
		if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); !errors.Is(err, syscall.EWOULDBLOCK) {
			t.Fatalf("o preparo não detém o inode comum: %v", err)
		}
		if len(estadoDoJournal(t, journal)) != 0 {
			t.Fatal("preparo deve anteceder a intenção")
		}
		return estado, nil
	})
	if err != nil || e.Desfecho != execucao.Aplicado {
		t.Fatalf("expurgo do conjunto antigo não confirmado: %+v, %v", e, err)
	}
	for k := range antes {
		if k == baseLocalAntiga || strings.HasPrefix(k, baseLocalAntiga+"/") {
			delete(antes, k)
		}
	}
	if depois := retratoLocal(t, dados); !maps.Equal(antes, depois) {
		t.Fatalf("só o primeiro conjunto elegível deveria desaparecer: %v, %v", antes, depois)
	}
	ops := estadoDoJournal(t, journal)
	if len(ops) != 1 {
		t.Fatalf("esperava uma tentativa: %v", ops)
	}
	b, err := os.ReadFile(filepath.Join(journal, ops[0].Name(), "intencao.json"))
	var intencao struct{ Pedido execucao.Pedido }
	if err != nil || json.Unmarshal(b, &intencao) != nil || intencao.Pedido.Acao != execucao.Reter ||
		len(intencao.Pedido.PlanoSHA256) != 64 || hash(b) != e.IntencaoSHA256 {
		t.Fatalf("intenção da retenção incompatível: %v", err)
	}
	if _, err := os.Stat(filepath.Join(journal, ops[0].Name(), "desfecho.json")); err != nil {
		t.Fatal(err)
	}
}
