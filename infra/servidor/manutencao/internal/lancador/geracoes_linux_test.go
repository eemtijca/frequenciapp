// Provisiona a seleção assinada e a sonda sintética dos ensaios do supervisor.
package lancador

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"syscall"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/ciclomanutencao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

const alvoSelecaoQA = "fixture/supervisor"

func TestSondaAtivaRecusadaNaoDespacha(t *testing.T) {
	t.Setenv("ZONEINFO", "")
	d := raizPrivada(t)
	p := novoPerfil()
	b := serializar(t, p)
	gravar(t, filepath.Join(d, "perfil.json"), b)
	gravar(t, filepath.Join(d, "pinos.json"), serializar(t, pinosSinteticos(p, hashBytes(b))))
	raiz := filepath.Join(d, "geracoes")
	selecaoQA(t, raiz)
	chave, err := os.ReadFile(filepath.Join(raiz, "publica-qa"))
	precisa(t, err)
	f := fonte{d, uint32(os.Geteuid())}
	c, err := f.carregar()
	precisa(t, err)
	ciclo := &cicloProtegido{pedido: ciclomanutencao.PedidoElegivel{Recuperacao: rotina.AdocaoRecuperacao{Origem: c.adocao()}}, autoridade: ciclomanutencao.AutoridadeElegivel{
		Conferir:            func(context.Context, ciclomanutencao.VinculoElegivel) error { return rotina.ErrAutoridade },
		ObservarRecuperacao: func(context.Context, copia.Banco, string) (string, error) { return "", rotina.ErrAutoridade },
	}}
	for _, caso := range []struct {
		nome, resultado string
		cancelar        bool
	}{
		{"trava citada pela sonda", "geracao_nao_verificada", false},
		{"cancelamento durante a sonda", "cancelado", true},
	} {
		for _, comando := range []string{"backup", "atualizar"} {
			t.Run(caso.nome+"/"+comando, func(t *testing.T) {
				ctx, cancelar := context.WithCancel(t.Context())
				defer cancelar()
				sondas := 0
				s, err := geracoes.Abrir(raiz, geracoes.Politica{Alvo: alvoSelecaoQA, Contrato: 1, Chave: chave},
					func(context.Context, *geracoes.Manifesto, *geracoes.Manifesto, io.Reader) error {
						sondas++
						if caso.cancelar {
							cancelar()
						}
						return geracoes.ErrOcupado
					})
				precisa(t, err)
				defer s.Fechar()
				prova := &autoridade{selecao: s, conferir: func(context.Context, geracoes.Manifesto, operacao, rotina.Adocao) error {
					t.Fatal("Diagnóstico recusado chegou à autoridade operacional.")
					return nil
				}, ciclo: ciclo}
				var out bytes.Buffer
				if rc := executar(ctx, []string{comando, "manual"}, &out, f, prova); rc != 3 || formatoJSON(t, out.Bytes()).Resultado != caso.resultado || sondas != 1 {
					t.Fatalf("Esperava 3/%s e uma sonda; recebido %d/%s, sondas: %d", caso.resultado, rc, &out, sondas)
				}
			})
		}
	}
}

func diagnosticoQA(versao uint64) []byte {
	return fmt.Appendf(nil, "diagnóstico sintético %d", versao)
}

func selecaoQA(t *testing.T, raiz string) (ed25519.PrivateKey, geracoes.Pacote) {
	t.Helper()
	publica, privada, err := ed25519.GenerateKey(nil)
	precisa(t, err)
	precisa(t, os.Mkdir(raiz, 0700))
	gravar(t, filepath.Join(raiz, "trava"), nil)
	gravar(t, filepath.Join(raiz, "publica-qa"), publica)
	s := abrirSelecaoQA(t, raiz)
	defer s.Fechar()
	p := pacoteSelecaoQA(t, privada, 1, diagnosticoQA(1))
	precisa(t, s.Inicializar(t.Context(), p))
	return privada, p
}

func pacoteSelecaoQA(t *testing.T, chave ed25519.PrivateKey, versao uint64, binario []byte) geracoes.Pacote {
	t.Helper()
	m := serializar(t, geracoes.Manifesto{Formato: 1, Papel: "motor-manutencao", Alvo: alvoSelecaoQA, Contrato: 1, Versao: versao, SHA256: hashBytes(binario)})
	return geracoes.Pacote{Manifesto: m, Assinatura: ed25519.Sign(chave, m), Binario: binario}
}

func abrirSelecaoQA(t *testing.T, raiz string) *geracoes.Supervisor {
	t.Helper()
	publica, err := os.ReadFile(filepath.Join(raiz, "publica-qa"))
	precisa(t, err)
	s, err := geracoes.Abrir(raiz, geracoes.Politica{Alvo: alvoSelecaoQA, Contrato: 1, Chave: publica},
		func(ctx context.Context, _, candidata *geracoes.Manifesto, binario io.Reader) error {
			dados, err := io.ReadAll(io.LimitReader(binario, 128))
			if err != nil || !bytes.Equal(dados, diagnosticoQA(candidata.Versao)) {
				return geracoes.ErrProva
			}
			return ctx.Err()
		})
	precisa(t, err)
	return s
}

func travaOcupadaQA(caminho string) bool {
	f, err := os.Open(caminho)
	if err != nil {
		return false
	}
	defer f.Close()
	return errors.Is(syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB), syscall.EWOULDBLOCK)
}
