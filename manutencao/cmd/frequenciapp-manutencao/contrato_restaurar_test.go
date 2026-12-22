// Contratos de admissão e procedência da restauração.
package main

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRestaurarExigeEvidenciaDoProjetoEDoBancoConfigurados(t *testing.T) {
	a := criarAmbienteTeste(t)
	m := criarManifestoTeste(t, a.CFG.DiretorioBackup)
	if err := prepararDiretorioEstado(a.CFG); err != nil {
		t.Fatal(err)
	}
	_, dados, err := lerManifesto(caminhoManifesto(a.CFG.DiretorioBackup, m.Conjunto))
	if err != nil {
		t.Fatal(err)
	}
	if err := escreverOrigemLocal(a.CFG, m, hashBytes(dados)); err != nil {
		t.Fatal(err)
	}
	for _, caso := range []struct {
		nome    string
		projeto string
		banco   string
	}{
		{"mesmo perfil", a.CFG.Projeto, a.CFG.NomeBanco},
		{"outro projeto", "outro-projeto", a.CFG.NomeBanco},
		{"outro banco", a.CFG.Projeto, "outro_banco"},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			cfg := *a.CFG
			cfg.Projeto, cfg.NomeBanco = caso.projeto, caso.banco
			_, _, _, dump, limpar, err := obterConjuntoLocal(&cfg, m.Conjunto)
			if limpar != nil {
				defer limpar()
			}
			if dump != nil {
				defer dump.Close()
			}
			if caso.nome == "mesmo perfil" {
				if err != nil || dump == nil {
					t.Fatalf("controle íntegro não admitido: %v", err)
				}
				return
			}
			f := exigirFalhaTeste(t, err, codigoRecusa)
			if f.motivo != "origem_nao_comprovada" || dump != nil {
				t.Fatalf("admissão incorreta: %v, dump=%v", err, dump != nil)
			}
		})
	}
}

type executorCancelaAoConferirCompose struct {
	*executorFalso
	cancelar context.CancelFunc
}

func (e executorCancelaAoConferirCompose) Executar(ctx context.Context, c Comando) error {
	err := e.executorFalso.Executar(ctx, c)
	if c.Nome == "docker" && len(c.Args) > 0 && c.Args[0] == "inspect" {
		e.cancelar()
	}
	return err
}

func TestRestaurarCanceladoAntesDoDespachoNaoReservaTentativa(t *testing.T) {
	a := criarAmbienteTeste(t)
	m := criarManifestoTeste(t, a.CFG.DiretorioBackup)
	if err := prepararDiretorioEstado(a.CFG); err != nil {
		t.Fatal(err)
	}
	_, dados, err := lerManifesto(caminhoManifesto(a.CFG.DiretorioBackup, m.Conjunto))
	if err != nil {
		t.Fatal(err)
	}
	if err := escreverOrigemLocal(a.CFG, m, hashBytes(dados)); err != nil {
		t.Fatal(err)
	}
	chave := filepath.Join(a.Dir, "identidade-teste")
	escreverTeste(t, chave, "identidade sintética não utilizada", 0o600)
	ctx, cancelar := context.WithCancel(t.Context())
	defer cancelar()
	ex := executorCancelaAoConferirCompose{&executorFalso{respostas: respostasComposeValido()}, cancelar}
	_, err = comandoRestaurar(ctx, ex, &opcoes{
		config: a.Caminho, conjunto: m.Conjunto, origem: "local", confirmar: true, identidade: chave, json: true,
	}, strings.NewReader(""), io.Discard)
	if f := exigirFalhaTeste(t, err, codigoOperacional); f.motivo != "operacao_cancelada" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	if ex.contem("psql") || ex.contem("createdb") {
		t.Fatal("houve comando delegado após cancelamento antes do despacho")
	}
	if _, err := os.Stat(caminhoPendencia(a.CFG)); !os.IsNotExist(err) {
		t.Fatalf("cancelamento sem despacho deixou pendência: %v", err)
	}
}
