// Exercita a admissão somente leitura dos conjuntos planos do Compose legado.
package copia

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

func TestConferirLegadoCompose(t *testing.T) {
	for _, caso := range []string{"íntegro", "sem ambiente", "com origem fixada", "origem sem pin", "origem divergente", "âmbito", "banco", "schema", "destino", "destinatário", "etapas", "pin divergente", "chave repetida", "campo desconhecido", "null", "extravio", "cifra adulterada", "ambiente adulterado", "sidecar trocado", "FIFO", "link simbólico", "membro extra no recibo"} {
		t.Run(caso, func(t *testing.T) {
			dir := filepath.Join(t.TempDir(), "backup")
			if err := os.Mkdir(dir, 0700); err != nil {
				t.Fatal(err)
			}
			const base = "frequenciapp-20261129T030000Z-0123abcd"
			dump, ambiente := base+".dump.age", base+"-ambiente.env.age"
			p := PinosLegado{Conjunto: Conjunto{Base: base}, Alvo: strings.Repeat("a", 64), Banco: "qa", Schema: "public", Cluster: "42", Criptografia: "age", Destinatario: strings.Repeat("b", 64), Remoto: "copia:sintetica", RemotoVerificado: true}
			escopo := map[string]any{"tipo": "schema", "alvo": p.Alvo, "banco": p.Banco, "schema": p.Schema}
			etapas := map[string]any{"local": true, "remotoVerificado": true, "recuperacaoExercitada": false}
			r := map[string]any{"versao": 1, "base": base, "em": "2026-11-29T03:00:05.123Z", "escopo": escopo, "etapas": etapas, "criptografia": "age", "destinatario": p.Destinatario, "remoto": p.Remoto}
			if caso == "com origem fixada" || caso == "origem sem pin" || caso == "origem divergente" {
				o := OrigemLegado{Container: strings.Repeat("7", 64), Cluster: "42", Banco: "qa", BancoOID: "17000", Schema: "public", SchemaOID: "2200", Operacao: "74336b51-ddcd-4d30-8559-bc5c9653b18b"}
				r["origem"] = o
				if caso != "origem sem pin" {
					p.Origem = o
				}
				if caso == "origem divergente" {
					p.Origem.SchemaOID = "2201"
				}
			}
			arquivos := map[string][]byte{}
			var membros []map[string]string
			for _, nome := range []string{dump, ambiente} {
				if nome == ambiente && caso == "sem ambiente" {
					continue
				}
				arquivos[nome] = []byte("cifra sintética " + nome)
				sha := hash(arquivos[nome])
				arquivos[nome+".sha256"] = []byte(sha + "  " + nome + "\n")
				if caso == "sidecar trocado" && nome == ambiente {
					arquivos[nome+".sha256"] = []byte(sha + "  " + dump + "\n")
				}
				membros = append(membros, map[string]string{"nome": nome, "sha256": sha}, map[string]string{"nome": nome + ".sha256", "sha256": hash(arquivos[nome+".sha256"])})
			}
			if caso == "membro extra no recibo" {
				membros = append(membros, map[string]string{"nome": "../arquivo", "sha256": strings.Repeat("c", 64)})
			}
			r["artefatos"] = membros
			switch caso {
			case "âmbito":
				escopo["alvo"] = strings.Repeat("c", 64)
			case "banco":
				escopo["banco"] = "outro"
			case "schema":
				escopo["schema"] = "outro"
			case "destino":
				r["remoto"] = "outro:sintetico"
			case "destinatário":
				r["destinatario"] = strings.Repeat("c", 64)
			case "etapas":
				delete(etapas, "recuperacaoExercitada")
			case "campo desconhecido":
				membros[0]["SHA256"] = membros[0]["sha256"]
			case "null":
				etapas["recuperacaoExercitada"] = nil
			case "extravio", "FIFO", "link simbólico":
				delete(arquivos, ambiente)
			case "cifra adulterada":
				arquivos[dump] = []byte("alterada")
			case "ambiente adulterado":
				arquivos[ambiente] = []byte("alterado")
			}
			b, err := json.Marshal(r)
			if err != nil {
				t.Fatal(err)
			}
			if caso == "chave repetida" {
				b = []byte(strings.Replace(string(b), `"local":true`, `"local":false,"loc\u0061l":true`, 1))
			}
			arquivos[base+".confirmado.json"] = b
			p.ReciboSHA256 = hash(b)
			if caso == "pin divergente" {
				p.ReciboSHA256 = strings.Repeat("e", 64)
			}
			for nome, dados := range arquivos {
				if err := os.WriteFile(filepath.Join(dir, nome), dados, 0600); err != nil {
					t.Fatal(err)
				}
			}
			if caso == "FIFO" {
				if err := syscall.Mkfifo(filepath.Join(dir, ambiente), 0600); err != nil {
					t.Fatal(err)
				}
			}
			if caso == "link simbólico" {
				if err := os.Symlink(dump, filepath.Join(dir, ambiente)); err != nil {
					t.Fatal(err)
				}
			}
			antes, err := os.ReadDir(dir)
			if err != nil {
				t.Fatal(err)
			}
			aceito := caso == "íntegro" || caso == "sem ambiente" || caso == "com origem fixada"
			if err := ConferirLegado(context.Background(), dir, p); (err == nil) != aceito {
				t.Fatalf("aceitação esperada %v, erro: %v", aceito, err)
			}
			depois, err := os.ReadDir(dir)
			if err != nil || len(depois) != len(antes) {
				t.Fatal("O conferente não deve criar arquivos nem alterar o conjunto.")
			}
			for nome, dados := range arquivos {
				lidos, err := os.ReadFile(filepath.Join(dir, nome))
				if err != nil || string(lidos) != string(dados) {
					t.Fatal("O conferente modificou os bytes do conjunto.")
				}
			}
		})
	}
}
