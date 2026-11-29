// Confere a prova de recuperação contra os bytes lidos pelo motor de cópia.
package recuperacao_test

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional/recuperacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

func TestConferirCopiaComOuSemAmbiente(t *testing.T) {
	for _, caso := range []struct {
		nome     string
		ambiente bool
		alterar  string
	}{
		{nome: "três membros"},
		{nome: "cinco membros", ambiente: true},
		{nome: "ambiente corrompido", ambiente: true, alterar: "ambiente"},
		{nome: "sidecar trocado", ambiente: true, alterar: "sidecar"},
		{nome: "ambiente ausente", ambiente: true, alterar: "ausente"},
		{nome: "recibo incompleto com pin correspondente", ambiente: true, alterar: "recibo"},
		{nome: "dump corrompido", ambiente: true, alterar: "dump"},
		{nome: "dump do testemunho não corresponde", ambiente: true, alterar: "testemunho"},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			const base = "frequenciapp-20261129T020000Z-0123abcd"
			const dump = base + ".dump.age"
			const ambiente = base + "-ambiente.env.age"
			const recibo = base + ".confirmado.json"
			const alvo = "instalacao-sintetica"
			const revisao = "revisao-sintetica"
			const cifraDump = "dump-cifrado-sintetico"
			const cifraAmbiente = "ambiente-cifrado-sintetico"
			chave := soma("destinatario-sintetico")
			dir := t.TempDir()
			if err := os.Chmod(dir, 0700); err != nil {
				t.Fatal(err)
			}
			pasta := filepath.Join(dir, base)
			if err := os.Mkdir(pasta, 0700); err != nil {
				t.Fatal(err)
			}

			// Recibo v1 de referência, com bytes sintéticos e pins independentes
			// de qualquer arquivo lido pelo verificador durante a conferência.
			arquivos := make(map[string]string)
			var artefatos []string
			adicionar := func(nome, conteudo string) {
				arquivos[nome] = conteudo
				artefatos = append(artefatos, fmt.Sprintf(`{"nome":%q,"sha256":%q}`, nome, soma(conteudo)))
			}
			adicionar(dump, cifraDump)
			adicionar(dump+".sha256", soma(cifraDump)+"  "+dump+"\n")
			if caso.ambiente {
				adicionar(ambiente, cifraAmbiente)
				adicionar(ambiente+".sha256", soma(cifraAmbiente)+"  "+ambiente+"\n")
			}
			if caso.alterar == "recibo" {
				artefatos = artefatos[:3]
			}
			arquivos[recibo] = fmt.Sprintf(`{"versao":1,"base":%q,"em":"2026-11-29T02:00:00Z","escopo":{"tipo":"schema","schema":"public","alvo":"url-cluster-101","banco":"qa"},"criptografia":"age","destinatario":%q,"remoto":"","etapas":{"local":true},"artefatos":[%s]}`, base, chave, strings.Join(artefatos, ","))
			testemunho := recuperacao.Testemunho{
				Versao: 1, AlvoOperacional: alvo, RevisaoBase: revisao,
				Origem:     migrador.Identidade{Cluster: "101", Banco: "qa", Usuario: "qa", Schema: "public"},
				Conjunto:   recuperacao.Conjunto{Base: base, ReciboSHA256: soma(arquivos[recibo])},
				DumpSHA256: soma(cifraDump), ClusterRestaurado: "202",
				RetratoOrigemSHA256: soma("retrato"), RetratoRestauradoSHA256: soma("retrato"),
			}
			switch caso.alterar {
			case "ambiente":
				arquivos[ambiente] += "x"
			case "sidecar":
				arquivos[ambiente+".sha256"] = arquivos[dump+".sha256"]
			case "ausente":
				delete(arquivos, ambiente)
			case "dump":
				arquivos[dump] += "x"
			case "testemunho":
				testemunho.DumpSHA256 = soma(cifraAmbiente)
			}
			for nome, conteudo := range arquivos {
				if err := os.WriteFile(filepath.Join(pasta, nome), []byte(conteudo), 0600); err != nil {
					t.Fatal(err)
				}
			}
			bytesTestemunho, err := json.Marshal(testemunho)
			if err != nil {
				t.Fatal(err)
			}
			i := recuperacao.Insumos{Diretorio: dir, Destinatario: chave, Age: true, Testemunho: bytesTestemunho, TestemunhoSHA256: soma(string(bytesTestemunho))}
			banco := copia.Banco{Cluster: "101", Nome: "qa", Usuario: "qa", Socket: "/sem-conexao", Porta: 1}
			motor := copia.Motor{Age: &copia.ConfiguracaoAge{}}
			chamadas := 0
			var erroVerificador error
			p, err := recuperacao.Conferir(t.Context(), alvo, revisao, testemunho.Origem, i, func(c recuperacao.Conjunto) (string, error) {
				chamadas++
				if c != testemunho.Conjunto {
					t.Fatal("Verificador recebeu outro conjunto.")
				}
				m, digest, err := motor.ConferirManifestoComDigestDoDump(banco, "public", dir, copia.Conjunto(c), chave, "cofre-qa")
				erroVerificador = err
				if err == nil && (digest != soma(cifraDump) || len(m.Membros) != len(arquivos)) {
					t.Fatal("O verificador não devolveu o digest do dump e todos os membros.")
				}
				if err != nil && digest != "" {
					t.Fatal("O verificador devolveu um digest sem validar o conjunto.")
				}
				return digest, err
			})
			if chamadas != 1 || (erroVerificador != nil) != (caso.alterar != "" && caso.alterar != "testemunho") {
				t.Fatalf("Comportamento inesperado do verificador oficial: chamadas=%d, erro=%v", chamadas, erroVerificador)
			}
			if caso.alterar != "" {
				if !errors.Is(err, recuperacao.ErrBackup) || p.Vinculo(alvo, revisao).Valido() {
					t.Fatalf("Cópia divergente aceita: %v", err)
				}
				return
			}
			esperado := recuperacao.Vinculo{Base: base, ReciboSHA256: testemunho.Conjunto.ReciboSHA256, DumpSHA256: soma(cifraDump), TestemunhoSHA256: i.TestemunhoSHA256}
			if err != nil || p.Vinculo(alvo, revisao) != esperado {
				t.Fatalf("O conjunto íntegro não comprovou a recuperação: %v", err)
			}
			entradas, err := os.ReadDir(pasta)
			if err != nil || len(entradas) != len(arquivos) {
				t.Fatal("A conferência alterou os membros publicados.")
			}
			for nome, esperado := range arquivos {
				b, err := os.ReadFile(filepath.Join(pasta, nome))
				if err != nil || string(b) != esperado {
					t.Fatalf("A conferência alterou os bytes de %s: %v", nome, err)
				}
			}
		})
	}
}

func soma(s string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(s))) }
