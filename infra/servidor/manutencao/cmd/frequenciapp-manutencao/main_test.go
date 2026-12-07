// Exercita o diagnóstico e a comparação pelo contrato de linha de comando.
package main

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const alvoTeste = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
const operacaoTeste = "15cd9ca1-4c22-4404-8a3e-9ccfb23b8d4e"

func gravarTeste(t *testing.T, raiz, nome, conteudo string) {
	t.Helper()
	p := filepath.Join(raiz, nome)
	if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(conteudo), 0600); err != nil {
		t.Fatal(err)
	}
}

func rodarTeste(args ...string) (int, string) {
	var saida, erros bytes.Buffer
	codigo := executar(args, &saida, &erros)
	return codigo, saida.String() + erros.String()
}

func TestStatusConservaIntencaoEExigeConclusaoCorrespondente(t *testing.T) {
	d := t.TempDir()
	journal := "dados/journal/" + operacaoTeste
	gravarTeste(t, d, "perfil.json", `{"versao":2,"alvo":"`+alvoTeste+`","segredo":"SEGREDO_SINTETICO"}`)
	intencao := `{"versao":1,"operacao":"` + operacaoTeste + `","alvo":"` + alvoTeste + `","acao":"backup-banco"}`
	gravarTeste(t, d, journal+"/intencao.json", intencao)
	c, s := rodarTeste("status", "--diretorio", d, "--alvo", alvoTeste)
	if c != 3 || !strings.Contains(s, `"resultado":"incerto"`) || strings.Contains(s, "SEGREDO_SINTETICO") {
		t.Fatalf("status: %d %s", c, s)
	}
	fim := fmt.Sprintf(`{"versao":1,"operacao":%q,"alvo":%q,"intencaoSha256":%q,"status":0}`, operacaoTeste, alvoTeste, fmt.Sprintf("%x", sha256.Sum256([]byte(intencao))))
	gravarTeste(t, d, journal+"/concluida.json", fim)
	c, s = rodarTeste("status", "--diretorio", d, "--alvo", alvoTeste)
	if c != 0 || !strings.Contains(s, `"resultado":"sem_pendencia_no_recorte"`) || !strings.Contains(s, `"autoriza_mutacao":false`) {
		t.Fatalf("status: %d %s", c, s)
	}
	if c, _ = rodarTeste("status", "--diretorio", d, "--alvo", strings.Repeat("b", 64)); c != 2 {
		t.Fatalf("aceitou outro alvo: %d", c)
	}
	if b, err := os.ReadFile(filepath.Join(d, journal, "intencao.json")); err != nil || string(b) != intencao {
		t.Fatal("intenção foi alterada", err)
	}
	gravarTeste(t, d, journal+"/intencao.json", intencao+"\n")
	if c, s = rodarTeste("status", "--diretorio", d, "--alvo", alvoTeste); c != 3 || !strings.Contains(s, "conclusao_divergente") {
		t.Fatalf("aceitou conclusão obsoleta: %d %s", c, s)
	}
}

func TestCompararNormalizaSomenteOpcionaisExatos(t *testing.T) {
	d := t.TempDir()
	modelo := func(imagem, ambiente, portas string) string {
		return `{"name":"qa","services":{"app":{"image":"` + imagem + `","environment":{` + ambiente + `}` + portas + `},"db":{"image":"postgres:17"}},"networks":{}}`
	}
	gravarTeste(t, d, "base.json", modelo("app:1", `"AUTH_SECRET":"SEGREDO_SINTETICO"`, ""))
	gravarTeste(t, d, "alvo.json", modelo("app:2", `"AUTH_SECRET":"SEGREDO_SINTETICO","OSRM_URL":"","NOMINATIM_URL":"","FILA_TIPOS_HABILITADOS":""`, ""))
	args := []string{"comparar-compose", "--base", filepath.Join(d, "base.json"), "--alvo", filepath.Join(d, "alvo.json")}
	if c, s := rodarTeste(args...); c != 0 || !strings.Contains(s, `"resultado":"imagem_do_app"`) || strings.Contains(s, "SEGREDO_SINTETICO") {
		t.Fatalf("opções vazias: %d %s", c, s)
	}
	for _, variacao := range []struct{ ambiente, portas string }{
		{`"OSRM_URL":"https://segredo.example.invalid"`, ""},
		{`"OSRM_URL":null`, ""},
		{`"OSRM_URL":" "`, ""},
		{`"AGENDA_PLANILHAS":""`, ""},
		{"", `,"ports":[{"target":3000,"published":"80"}]`},
	} {
		candidata := `"AUTH_SECRET":"SEGREDO_SINTETICO"`
		if variacao.ambiente != "" {
			candidata += "," + variacao.ambiente
		}
		gravarTeste(t, d, "alvo.json", modelo("app:2", candidata, variacao.portas))
		if c, s := rodarTeste(args...); c != 3 || !strings.Contains(s, `"resultado":"configuracao_diferente"`) || strings.Contains(s, "segredo.example") {
			t.Fatalf("mudança ignorada: %d %s", c, s)
		}
	}
	gravarTeste(t, d, "alvo.json", `{"name":"qa","name":"outro","services":{"app":{"image":"app:2"},"db":{}}}`)
	if c, _ := rodarTeste(args...); c != 2 {
		t.Fatalf("aceitou chave duplicada: %d", c)
	}
}

func TestSemComandoMostraAjudaESaiZero(t *testing.T) {
	c, s := rodarTeste()
	if c != 0 || !strings.Contains(s, "Uso: frequenciapp-manutencao") || !strings.Contains(s, "situacao") {
		t.Fatalf("ajuda sem comando: %d %s", c, s)
	}
}

func TestAjudaOperacionalSaiZero(t *testing.T) {
	c, s := rodarTeste("--ajuda")
	if c != 0 || !strings.Contains(s, "backup criar") {
		t.Fatalf("--ajuda: %d %s", c, s)
	}
}

func TestExecutarExigeFlagsDosSubcomandos(t *testing.T) {
	for _, args := range [][]string{
		{"estado"},
		{"status"},
		{"status-go"},
		{"comparar-compose"},
		{"planejar-atualizacao"},
		{"verificar-backup"},
		{"desconhecido"},
	} {
		if c, s := rodarTeste(args...); c != 2 || !strings.Contains(s, "Uso:") {
			t.Fatalf("%v: código %d, saída %q", args, c, s)
		}
	}
}
