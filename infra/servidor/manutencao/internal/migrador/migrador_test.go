// Exercita recusas do lote pela interface pública sem abrir conexões.
package migrador_test

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

const nomeBase = "20261101010000_base"
const nomeNova = "20261102010000_nova"
const sqlBase = `CREATE TABLE "alunos" ("id" INTEGER);`
const sqlNova = `ALTER TABLE "alunos" ADD COLUMN "nota" TEXT;`

func hash(s string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(s))) }

func pedido() migrador.Pedido {
	base, alvo := strings.Repeat("1", 40), strings.Repeat("2", 40)
	return migrador.Pedido{Base: base, Alvo: alvo,
		Aprovacao: migrador.Aprovacao{Base: base, Alvo: alvo,
			Identidade:    migrador.Identidade{Cluster: "1234567", Banco: "qa", BancoOID: "16385", Schema: "public", SchemaOID: "2200", Usuario: "ensaio"},
			ImpressaoBase: hash("base"), ImpressaoAlvo: hash("alvo"),
			Anteriores: []migrador.Migracao{{Nome: nomeBase, SHA256: hash(sqlBase)}}, Novas: []migrador.Migracao{{Nome: nomeNova, SHA256: hash(sqlNova)}},
		}, Arquivos: []migrador.Arquivo{{Nome: nomeBase, SQL: sqlBase}, {Nome: nomeNova, SQL: sqlNova}},
	}
}

func TestNaoConectaComLoteDivergenteOuForaDaPolitica(t *testing.T) {
	for nome, alterar := range map[string]func(*migrador.Pedido){
		"novo_byte":         func(p *migrador.Pedido) { p.Arquivos[1].SQL += "\n" },
		"base_reescrita":    func(p *migrador.Pedido) { p.Arquivos[0].SQL += "\n" },
		"arquivo_extra":     func(p *migrador.Pedido) { p.Arquivos = append(p.Arquivos, p.Arquivos[1]) },
		"fora_de_ordem":     func(p *migrador.Pedido) { p.Arquivos[0], p.Arquivos[1] = p.Arquivos[1], p.Arquivos[0] },
		"alvo_da_aprovacao": func(p *migrador.Pedido) { p.Aprovacao.Alvo = strings.Repeat("3", 40) },
		"impressao_ausente": func(p *migrador.Pedido) { p.Aprovacao.ImpressaoBase = "" },
		"ddl_fora_da_politica": func(p *migrador.Pedido) {
			p.Arquivos[1].SQL += ` DROP TABLE "alunos";`
			p.Aprovacao.Novas[0].SHA256 = hash(p.Arquivos[1].SQL)
		},
		"meta": func(p *migrador.Pedido) {
			p.Arquivos[1].SQL += "\n\\q\n"
			p.Aprovacao.Novas[0].SHA256 = hash(p.Arquivos[1].SQL)
		},
		"historico_como_alvo": func(p *migrador.Pedido) {
			p.Arquivos[1].SQL = strings.Replace(sqlNova, `"alunos"`, `"_prisma_migrations"`, 1)
			p.Aprovacao.Novas[0].SHA256 = hash(p.Arquivos[1].SQL)
		},
	} {
		t.Run(nome, func(t *testing.T) {
			p := pedido()
			alterar(&p)
			r, e := migrador.Executar(context.Background(), migrador.Destino{}, p)
			if !errors.Is(e, migrador.ErrLote) || r.Estado != migrador.SemCommit {
				t.Fatalf("resultado=%+v, erro=%v", r, e)
			}
		})
	}
}
