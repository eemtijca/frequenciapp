//go:build integration

// Confere a trilha de preparo sem Engine, PostgreSQL ou transporte do ator.
package compose

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retrato"
)

func TestTrilhaCadeiaMaterialInvalido(t *testing.T) {
	if os.Getenv("FA_QA_TESTE_TRILHA_MATERIAL") == "1" {
		const canario = "/credencial-sintetica-nao-publicavel"
		_, err := conferirMaterialRodadaQA(t.Context(), nil, EntradaRodadaPrimeiroPaiQA{}, canario, MaterialCanalPrimeiroPaiQA{Base: canario})
		if !errors.Is(err, errAtorPrimeiroPaiQA) {
			t.Fatal("o material inválido não foi recusado")
		}
		return
	}
	cmd := filhoTrilhaCadeiaQA(t, "TestTrilhaCadeiaMaterialInvalido", "FA_QA_TESTE_TRILHA_MATERIAL")
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		t.Fatal("o controle não chegou à recusa de material")
	}
	if got := stderr.String(); got != "qa_cadeia_primeiro_pai recusa=material.vinculo\n" {
		t.Fatal("faltou a recusa sanitizada exata do vínculo de material")
	}
}

func TestTrilhaCadeiaRecuperacaoRecusaVinculo(t *testing.T) {
	if os.Getenv("FA_QA_TESTE_TRILHA_RECEPTOR") == "1" {
		ler := vincularLeitorRecuperacaoPrimeiroPaiQA(copia.Banco{}, retrato.BancoEsperado{}, "", nil, "")
		if h, err := ler(t.Context(), copia.Banco{Senha: "canario-nao-publicavel"}, schemaPrimeiroPaiQA); h != "" || !errors.Is(err, errObservacaoPrimeiroPaiQA) {
			t.Fatal("a divergência não bloqueou a leitura")
		}
		return
	}
	cmd := filhoTrilhaCadeiaQA(t, "TestTrilhaCadeiaRecuperacaoRecusaVinculo", "FA_QA_TESTE_TRILHA_RECEPTOR")
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil || stderr.String() != "qa_cadeia_primeiro_pai recusa=recuperacao.vinculo_receptor\n" {
		t.Fatal("recusa anterior à leitura do receptor não foi identificada")
	}
}

func TestTrilhaCadeiaManifestoSeparaLeituraDeCompletude(t *testing.T) {
	completo := Emissao{
		Prova: []byte("prova sintética"), Assinatura: make([]byte, ed25519.SignatureSize),
	}
	completo.Recibo.Manifesto = []byte("{\n  \"sintetico\": true\n}")
	completo.Recibo.Assinatura = make([]byte, ed25519.SignatureSize)
	canonico, err := json.Marshal(completo)
	if err != nil {
		t.Fatal(err)
	}
	vazio, err := json.Marshal(Emissao{})
	if err != nil {
		t.Fatal(err)
	}
	casos := []struct{ nome, entrada, trilha string }{
		{"quadro inválido", "{canario-nao-publicavel", "qa_cadeia_primeiro_pai recusa=manifesto.quadro_canonico\n"},
		{"envelopes ausentes", string(vazio), "qa_cadeia_primeiro_pai marco=manifesto.quadro_canonico\nqa_cadeia_primeiro_pai recusa=manifesto.envelopes_completos\n"},
		{"envelopes completos", string(canonico), "qa_cadeia_primeiro_pai marco=manifesto.quadro_canonico\nqa_cadeia_primeiro_pai marco=manifesto.envelopes_completos\nqa_cadeia_primeiro_pai marco=manifesto.digest_fixado\n"},
	}
	if s := os.Getenv("FA_QA_TESTE_TRILHA_MANIFESTO"); s == "1" {
		entrada, err := io.ReadAll(io.LimitReader(os.Stdin, 4096))
		if err != nil {
			t.Fatal("fixture não lida")
		}
		got, h, err := relerEmissaoCadeiaQA(bytes.NewReader(entrada))
		if bytes.Equal(entrada, canonico) {
			if err != nil || h != shaQA(completo.Recibo.Manifesto) || !bytes.Equal(got.Recibo.Manifesto, completo.Recibo.Manifesto) {
				t.Fatal("a releitura não preservou os bytes do manifesto")
			}
		} else if !errors.Is(err, errReferenciaPrimeiroPaiQA) || h != "" || len(got.Recibo.Manifesto) != 0 {
			t.Fatal("a recusa não preservou a saída vazia")
		}
		return
	}
	for _, c := range casos {
		t.Run(c.nome, func(t *testing.T) {
			cmd := filhoTrilhaCadeiaQA(t, "TestTrilhaCadeiaManifestoSeparaLeituraDeCompletude", "FA_QA_TESTE_TRILHA_MANIFESTO")
			cmd.Stdin = strings.NewReader(c.entrada)
			var stderr bytes.Buffer
			cmd.Stderr = &stderr
			if err := cmd.Run(); err != nil || stderr.String() != c.trilha {
				t.Fatal("a trilha não identificou a primeira guarda do manifesto")
			}
		})
	}
}

func TestTrilhaCadeiaFiltraStderrAntesDaSaidaDoFilho(t *testing.T) {
	const marco = "qa_cadeia_primeiro_pai marco=referencia.backup_dump\n"
	const recusa = "qa_cadeia_primeiro_pai recusa=referencia.backup_cifra\n"
	if os.Getenv("FA_QA_TESTE_TRILHA_FILHO") == "1" {
		_, _ = fmt.Fprint(os.Stderr, "canario-nao-publicavel\n", strings.Repeat("x", 8192), marco, marco[:15])
		_, _ = fmt.Fprint(os.Stderr, marco[15:], marco, "qa_cadeia_primeiro_pai marco=custodiante_material.cifra\n")
		if _, err := io.ReadFull(os.Stdin, make([]byte, 1)); err != nil {
			os.Exit(24)
		}
		_, _ = fmt.Fprint(os.Stderr, recusa, "qa_cadeia_primeiro_pai marco=referencia.publicacao")
		os.Exit(23)
	}
	cmd := filhoTrilhaCadeiaQA(t, "TestTrilhaCadeiaFiltraStderrAntesDaSaidaDoFilho", "FA_QA_TESTE_TRILHA_FILHO")
	var stdout bytes.Buffer
	cmd.Stdout = &stdout
	linhas := make(canalTrilhaCadeiaQA, 128)
	cmd.Stderr = novaTrilhaFilhoCadeiaQA(linhas, etapasReferenciaCadeiaQA)
	entrada, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = entrada.Close()
		if cmd.ProcessState == nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	})
	select {
	case primeira := <-linhas:
		if primeira != marco {
			t.Fatal("marco não publicado ou ruído vazou antes da espera")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("nenhum marco publicado enquanto o filho aguardava")
	}
	if _, err := entrada.Write([]byte{1}); err != nil {
		t.Fatal(err)
	}
	_ = entrada.Close()
	var saida *exec.ExitError
	if err := cmd.Wait(); !errors.As(err, &saida) || saida.ExitCode() != 23 || stdout.Len() != 0 {
		t.Fatal("a observação alterou o resultado ou stdout do filho")
	}
	close(linhas)
	var restantes []string
	for linha := range linhas {
		restantes = append(restantes, linha)
	}
	if len(restantes) != 1 || restantes[0] != recusa {
		t.Fatal("recusa não preservada, duplicata, ruído ou linha parcial publicada")
	}
}

func TestTrilhaCadeiaCustodianteFiltraCadaAcao(t *testing.T) {
	casos := []struct{ acao, etapa string }{
		{"fixar", "custodiante_fixacao.vinculo"},
		{"fixar", "custodiante_fixacao.origem"},
		{"terminal", "custodiante_terminal.trava"},
		{"terminal", "custodiante_terminal.journal"},
		{"conferir", "custodiante_consulta.pin"},
	}
	for _, c := range casos {
		t.Run(c.etapa, func(t *testing.T) {
			var out bytes.Buffer
			f := novaTrilhaFilhoCadeiaQA(&out, etapasCustodiaRodadaQA(c.acao))
			linha := linhaTrilhaCadeiaQA(c.etapa, false)
			_, _ = io.WriteString(f, "quadro-canario-nao-publicavel\n"+linhaTrilhaCadeiaQA("referencia.backup_dump", false)+linha+linha)
			if out.String() != linha {
				t.Fatal("recusa não encaminhada exatamente uma vez")
			}
		})
	}
}

type canalTrilhaCadeiaQA chan string

func (c canalTrilhaCadeiaQA) Write(b []byte) (int, error) {
	c <- string(b)
	return len(b), nil
}

func filhoTrilhaCadeiaQA(t *testing.T, teste, chave string) *exec.Cmd {
	t.Helper()
	ctx, parar := context.WithTimeout(t.Context(), 5*time.Second)
	t.Cleanup(parar)
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(ctx, exe, "-test.run=^"+teste+"$")
	cmd.Env = []string{chave + "=1"}
	return cmd
}
