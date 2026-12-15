// Contratos de destino, cancelamento e exclusão mútua da manutenção.
package main

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

type sessaoCanceladaNoFim struct {
	sessaoContratoBackup
	cancelar context.CancelFunc
}

func (s sessaoCanceladaNoFim) Wait() error {
	s.cancelar()
	return nil
}

type executorCancelaAntesDePublicar struct {
	executorPrimeiroEnvioFalha
	cancelar context.CancelFunc
}

func (e executorCancelaAntesDePublicar) Iniciar(context.Context, Comando) (Processo, error) {
	return sessaoCanceladaNoFim{cancelar: e.cancelar}, nil
}

func TestBackupCanceladoAposSessaoNaoPublica(t *testing.T) {
	a := criarAmbienteTeste(t)
	a.CFG.Remoto = ""
	if err := prepararDiretorioEstado(a.CFG); err != nil {
		t.Fatal(err)
	}
	ctx, cancelar := context.WithCancel(t.Context())
	defer cancelar()
	_, err := criarConjunto(ctx, executorCancelaAntesDePublicar{cancelar: cancelar}, a.CFG, io.Discard)
	f := exigirFalhaTeste(t, err, codigoOperacional)
	if f.motivo != "operacao_cancelada" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	arquivos, err := os.ReadDir(a.CFG.DiretorioBackup)
	if err != nil || len(arquivos) != 0 {
		t.Fatalf("cancelamento deixou arquivos: %v, %v", arquivos, err)
	}
}

func TestSimulacaoUsaAlvoConferidoSemArquivoDeControle(t *testing.T) {
	a := criarAmbienteTeste(t)
	respostas := respostasComposeValido()
	respostas["SELECT 1;"] = "1\n"
	ex := &executorFalso{respostas: respostas}
	r, err := comandoBackup(t.Context(), ex, &opcoes{config: a.Caminho, simular: true}, strings.NewReader(""), io.Discard)
	if err != nil || !r.Ok {
		t.Fatalf("simulação: %+v, %v", r, err)
	}
	for _, c := range ex.chamadas {
		if slices.Contains(c.Args, "psql") {
			if c.Args[0] != "exec" || slices.Contains(c.Args, "compose") || slices.Contains(c.Args, "sh") || !slices.Contains(c.Args, hashComposeTeste) {
				t.Fatalf("consulta não fixada ao alvo conferido ou com criação de controle: %v", c.Args)
			}
			return
		}
	}
	t.Fatal("consulta de controle da simulação não executada")
}

func TestBackupRecusaNovaTentativaComPendencia(t *testing.T) {
	a := criarAmbienteTeste(t)
	pendencia := a.CFG.CaminhoTrava + ".pendente.json"
	original := "registro incompleto ainda exige inspeção\n"
	escreverTeste(t, pendencia, original, 0o600)
	ex := &executorFalso{respostas: respostasComposeValido()}
	_, err := comandoBackup(t.Context(), ex, &opcoes{config: a.Caminho}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoOperacional)
	if f.motivo != "estado_incerto" || ex.contem("pg_dump") || ex.contem("psql") {
		t.Fatalf("nova tentativa não bloqueada: %v", f)
	}
	depois, err := os.ReadFile(pendencia)
	if err != nil || string(depois) != original {
		t.Fatalf("pendência alterada: %v", err)
	}
	if _, err := os.Stat(filepath.Join(a.CFG.DiretorioEstado, "conjuntos")); !os.IsNotExist(err) {
		t.Fatalf("recusa inicial alterou o estado: %v", err)
	}
}

type executorDespachoIncerto struct {
	executorPrimeiroEnvioFalha
	*executorFalso
	identidade string
	inicios    int
}

func (e *executorDespachoIncerto) Iniciar(ctx context.Context, c Comando) (Processo, error) {
	e.inicios++
	return e.executorPrimeiroEnvioFalha.Iniciar(ctx, c)
}

func (e *executorDespachoIncerto) Executar(ctx context.Context, c Comando) error {
	if slices.Contains(c.Args, "pg_dump") {
		for _, arg := range c.Args {
			if token, ok := strings.CutPrefix(arg, "PGAPPNAME="); ok {
				e.identidade = token
			}
		}
		return errors.New("o cliente não confirmou o despacho")
	}
	if slices.Contains(c.Args, scriptConferirTerminoNoBanco) && slices.Contains(c.Args, e.identidade) {
		return nil // A observação não trouxe o recibo obrigatório.
	}
	if c.Nome == "docker" {
		return e.executorFalso.Executar(ctx, c)
	}
	return e.executorPrimeiroEnvioFalha.Executar(ctx, c)
}

func TestBackupSemProvaDeDespachoPreservaPendenciaETravaLogica(t *testing.T) {
	a := criarAmbienteTeste(t)
	ex := &executorDespachoIncerto{executorFalso: &executorFalso{respostas: respostasComposeValido()}}
	executar := func() *falha {
		t.Helper()
		_, err := comandoBackup(t.Context(), ex, &opcoes{config: a.Caminho}, strings.NewReader(""), io.Discard)
		f := exigirFalhaTeste(t, err, codigoOperacional)
		if f.motivo != "estado_incerto" {
			t.Fatalf("motivo: %s", f.motivo)
		}
		return f
	}
	f := executar()
	caminho := caminhoPendencia(a.CFG)
	if f.dados["pendencia"] != caminho || f.dados["conteiner"] != hashComposeTeste || ex.identidade == "" {
		t.Fatalf("tentativa não identificada após perda da prova: %+v", f.dados)
	}
	antes, err := os.ReadFile(caminho)
	if err != nil {
		t.Fatal(err)
	}
	executar()
	depois, err := os.ReadFile(caminho)
	if err != nil || string(depois) != string(antes) || ex.inicios != 1 {
		t.Fatalf("estado mudou ou comando foi repetido: inícios=%d, erro=%v", ex.inicios, err)
	}
	entradas, err := os.ReadDir(a.CFG.DiretorioBackup)
	if err != nil || len(entradas) != 0 {
		t.Fatalf("tentativa incerta não pode publicar: %v, %v", entradas, err)
	}
}
