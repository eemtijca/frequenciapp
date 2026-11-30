// Ensaios de descoberta em catálogo selado e vinculação da geração ao disparo.
package runtimecompose_test

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"syscall"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/ciclomanutencao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
)

const alvoSelecaoCicloQA = "frequenciapp/qa"

var errGeracaoDivergenteQA = errors.New("a ativa não corresponde à geração escolhida para o disparo")

type geracoesCicloQA struct {
	selecao  string
	catalogo *os.Root
	politica geracoes.Politica
	provar   geracoes.Probador
}

func novaSelecaoCicloQA(t *testing.T, raiz string, pub ed25519.PublicKey, provar geracoes.Probador) geracoesCicloQA {
	t.Helper()
	selecao := filepath.Join(raiz, "selecao")
	semErroCicloQA(t, os.Mkdir(selecao, 0700))
	semErroCicloQA(t, os.WriteFile(filepath.Join(selecao, "trava"), nil, 0600))
	return geracoesCicloQA{selecao: selecao, politica: geracoes.Politica{Alvo: alvoSelecaoCicloQA, Contrato: 1, Chave: pub}, provar: provar}
}

func pacoteGeracaoCicloQA(t *testing.T, chave ed25519.PrivateKey, versao uint64) geracoes.Pacote {
	t.Helper()
	bin := fmt.Appendf(nil, "geração sintética do ciclo hospedado %d", versao)
	m := geracoes.Manifesto{Formato: 1, Papel: "motor-manutencao", Alvo: alvoSelecaoCicloQA, Contrato: 1, Versao: versao, SHA256: digestCicloQA(bin)}
	b, err := json.Marshal(m)
	semErroCicloQA(t, err)
	return geracoes.Pacote{Manifesto: b, Assinatura: ed25519.Sign(chave, b), Binario: bin}
}

// O publicador encerra a escrita antes de entregar o catálogo ao leitor. Nem a
// chave privada nem a política de confiança fazem parte dos arquivos de release.
func selarCatalogoGeracoesQA(t *testing.T, raiz string, pacotes map[uint64]geracoes.Pacote) *os.Root {
	t.Helper()
	pasta := filepath.Join(raiz, "catalogo-geracoes")
	semErroCicloQA(t, os.Mkdir(pasta, 0700))
	for versao, pacote := range pacotes {
		b, err := json.Marshal(pacote)
		semErroCicloQA(t, err)
		semErroCicloQA(t, os.WriteFile(filepath.Join(pasta, strconv.FormatUint(versao, 10)), b, 0400))
	}
	semErroCicloQA(t, os.Chmod(pasta, 0500))
	r, err := os.OpenRoot(pasta)
	semErroCicloQA(t, err)
	t.Cleanup(func() {
		semErroCicloQA(t, r.Close())
		semErroCicloQA(t, os.Chmod(pasta, 0700)) // Permite a limpeza da fixture sem root.
	})
	return r
}

// Os nomes ordenam a descoberta, não conferem autoridade. A entrada mais
// próxima acima do piso deve ser válida; não há salto sobre entrada recusada.
func proximaGeracaoQA(catalogo *os.Root, piso uint64) (geracoes.Pacote, geracoes.Manifesto, error) {
	var p geracoes.Pacote
	var m geracoes.Manifesto
	dir, err := catalogo.Open(".")
	if err != nil {
		return p, m, err
	}
	defer dir.Close()
	const maxEntradas = 16
	entradas, err := dir.Readdirnames(maxEntradas + 1)
	if (err != nil && !errors.Is(err, io.EOF)) || len(entradas) > maxEntradas {
		return p, m, errors.New("inventário de gerações indisponível ou excedido")
	}
	var proxima uint64
	for _, nome := range entradas {
		v, err := strconv.ParseUint(nome, 10, 64)
		if err != nil || v == 0 || strconv.FormatUint(v, 10) != nome {
			return p, m, errors.New("entrada inesperada no catálogo de gerações")
		}
		if v > piso && (proxima == 0 || v < proxima) {
			proxima = v
		}
	}
	if proxima == 0 {
		return p, m, errors.New("catálogo sem nova geração acima do piso")
	}
	f, err := catalogo.OpenFile(strconv.FormatUint(proxima, 10), os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return p, m, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || info.Mode() != 0400 {
		return p, m, errors.New("release fora do catálogo somente leitura")
	}
	const limite = 2048 // A fixture usa cargas de diagnóstico curtas, nunca um ELF.
	b, err := io.ReadAll(io.LimitReader(f, limite+1))
	if err != nil || len(b) > limite || json.Unmarshal(b, &p) != nil || json.Unmarshal(p.Manifesto, &m) != nil || m.Versao != proxima {
		return p, m, geracoes.ErrRelease
	}
	return p, m, nil
}

func (g geracoesCicloQA) preparar(ctx context.Context) (geracoes.Manifesto, error) {
	s, err := geracoes.Abrir(g.selecao, g.politica, g.provar)
	if err != nil {
		return geracoes.Manifesto{}, err
	}
	defer s.Fechar()
	e, err := s.Estado() // Retrato para descoberta, nunca autoridade para partir.
	inicial := errors.Is(err, os.ErrNotExist)
	if err != nil && !inicial {
		return geracoes.Manifesto{}, err
	}
	if e.Pendente != nil {
		return geracoes.Manifesto{}, geracoes.ErrPendente
	}
	p, esperado, err := proximaGeracaoQA(g.catalogo, e.Piso)
	if err == nil {
		if inicial {
			err = s.Inicializar(ctx, p)
		} else {
			err = s.Promover(ctx, p)
		}
	}
	if err != nil {
		return geracoes.Manifesto{}, err
	}
	return esperado, nil
}

func (g geracoesCicloQA) abrirDisparo(esperada geracoes.Manifesto) (*geracoes.Supervisor, error) {
	// ExecutarElegivel chama a sonda com a ativa autenticada, sob o flock
	// que só libera ao fim do ciclo. Não releia a seleção fora dessa trava.
	return geracoes.Abrir(g.selecao, g.politica, func(ctx context.Context, ativa, candidata *geracoes.Manifesto, entrada io.Reader) error {
		if ativa == nil || candidata == nil || *ativa != esperada || *candidata != esperada {
			return errGeracaoDivergenteQA
		}
		return g.provar(ctx, ativa, candidata, entrada)
	})
}

func provarGeracaoCicloQA(ctx context.Context, _, m *geracoes.Manifesto, binario io.Reader) error {
	b, err := io.ReadAll(io.LimitReader(binario, 128))
	if err != nil || !bytes.Equal(b, fmt.Appendf(nil, "geração sintética do ciclo hospedado %d", m.Versao)) {
		return geracoes.ErrProva
	}
	return ctx.Err()
}

func TestCatalogoESelecaoProtegidaDoCiclo(t *testing.T) {
	ctx, raiz := t.Context(), t.TempDir()
	pub, chave, err := ed25519.GenerateKey(nil)
	semErroCicloQA(t, err)
	sondas := 0
	g := novaSelecaoCicloQA(t, raiz, pub, func(ctx context.Context, a, m *geracoes.Manifesto, r io.Reader) error {
		sondas++
		return provarGeracaoCicloQA(ctx, a, m, r)
	})
	// Ordens de diretório e versões consecutivas não são premissas da descoberta.
	g.catalogo = selarCatalogoGeracoesQA(t, raiz, map[uint64]geracoes.Pacote{
		11: pacoteGeracaoCicloQA(t, chave, 11), 3: pacoteGeracaoCicloQA(t, chave, 3),
	})
	primeira, err := g.preparar(ctx)
	semErroCicloQA(t, err)
	if primeira.Versao != 3 || sondas != 1 {
		t.Fatalf("primeira descoberta: versão %d, sondas %d", primeira.Versao, sondas)
	}
	// Sem um pedido elegível, o coordenador para após selecionar e diagnosticar.
	// Isso prova a barreira sem iniciar Docker, backup, rede ou PostgreSQL.
	disparar := func(esperada geracoes.Manifesto) (ciclomanutencao.ResultadoElegivel, error) {
		t.Helper()
		s, err := g.abrirDisparo(esperada)
		semErroCicloQA(t, err)
		defer s.Fechar()
		return ciclomanutencao.ExecutarElegivel(ctx, s, ciclomanutencao.PedidoElegivel{}, ciclomanutencao.AutoridadeElegivel{
			Conferir: func(context.Context, ciclomanutencao.VinculoElegivel) error {
				t.Fatal("autoridade operacional alcançada sem pedido elegível")
				return nil
			},
			ObservarRecuperacao: func(context.Context, copia.Banco, string) (string, error) {
				t.Fatal("observador de recuperação alcançado sem pedido elegível")
				return "", nil
			},
		})
	}
	r, err := disparar(primeira)
	semErroCicloQA(t, err)
	if r.Geracao != primeira || r.Atualizacao.Estado != implantacao.Deferido || sondas != 2 {
		t.Fatal("primeiro disparo não usou a geração inicial autenticada")
	}
	segunda, err := g.preparar(ctx) // Outro supervisor publica entre preparar e disparar.
	semErroCicloQA(t, err)
	if segunda.Versao != 11 || sondas != 3 {
		t.Fatalf("segunda descoberta: versão %d, sondas %d", segunda.Versao, sondas)
	}
	r, err = disparar(primeira)
	if !errors.Is(err, geracoes.ErrProva) || !errors.Is(err, errGeracaoDivergenteQA) || r.Geracao != (geracoes.Manifesto{}) || sondas != 3 {
		t.Fatalf("disparo obsoleto não foi recusado antes da sonda: geração %d, sondas %d, erro %v", r.Geracao.Versao, sondas, err)
	}
	promotor, err := geracoes.Abrir(g.selecao, g.politica, provarGeracaoCicloQA)
	semErroCicloQA(t, err)
	defer promotor.Fechar()
	terceira := pacoteGeracaoCicloQA(t, chave, 12)
	provar := g.provar
	g.provar = func(ctx context.Context, a, m *geracoes.Manifesto, r io.Reader) error {
		if err := promotor.Promover(ctx, terceira); !errors.Is(err, geracoes.ErrOcupado) {
			t.Fatalf("promoção durante o disparo não recusada pela trava: %v", err)
		}
		return provar(ctx, a, m, r)
	}
	r, err = disparar(segunda)
	semErroCicloQA(t, err)
	if r.Geracao != segunda || r.Atualizacao.Estado != implantacao.Deferido || sondas != 4 {
		t.Fatalf("disparo vinculado não chegou ao coordenador: geração %d, sondas %d, estado %s", r.Geracao.Versao, sondas, r.Atualizacao.Estado)
	}
	e, err := promotor.Estado()
	semErroCicloQA(t, err)
	if e.Piso != 11 || e.Ativa == nil || *e.Ativa != segunda || e.Anterior == nil || *e.Anterior != primeira || e.Pendente != nil {
		t.Fatal("as recusas alteraram o piso, a ativa ou o retorno")
	}
	if _, err := g.preparar(ctx); err == nil {
		t.Fatal("catálogo esgotado reutilizou geração confirmada")
	}
}

func TestCatalogoNaoPulaReleaseRecusada(t *testing.T) {
	raiz := t.TempDir()
	pub, chave, err := ed25519.GenerateKey(nil)
	semErroCicloQA(t, err)
	g := novaSelecaoCicloQA(t, raiz, pub, func(context.Context, *geracoes.Manifesto, *geracoes.Manifesto, io.Reader) error {
		t.Fatal("release não autenticada ou salto indevido chegou à sonda")
		return nil
	})
	adulterada := pacoteGeracaoCicloQA(t, chave, 2)
	adulterada.Assinatura[0] ^= 1
	g.catalogo = selarCatalogoGeracoesQA(t, raiz, map[uint64]geracoes.Pacote{
		2: adulterada, 5: pacoteGeracaoCicloQA(t, chave, 5),
	})
	if m, err := g.preparar(t.Context()); !errors.Is(err, geracoes.ErrRelease) || m != (geracoes.Manifesto{}) {
		t.Fatalf("catálogo não recusou a assinatura inválida: versão %d, erro %v", m.Versao, err)
	}
}

func digestCicloQA(b []byte) string { return fmt.Sprintf("%x", sha256.Sum256(b)) }

func semErroCicloQA(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
