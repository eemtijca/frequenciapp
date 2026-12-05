// Exercita a decisão one-shot sobre modelos e históricos sintéticos.
package atualizacao

import (
	"crypto/sha256"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/agenda"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/runtimecompose"
)

const (
	modelo = `{"name":"qa","services":{"app":{"image":"%s","command":["./docker/app/entrypoint.sh"],"environment":{"MIGRAR_NA_PARTIDA":"false","MIGRACAO_AUTOMATICA":"false","COMMIT_SHA":"%s"},"healthcheck":{"test":["CMD","sonda"]},"cap_drop":["ALL"],"security_opt":["no-new-privileges:true"],"networks":{"interna":null}},"db":{}},"networks":{"interna":{"name":"qa_interna"}}}`
	mig    = "20261101000000_base"
	sql    = "CREATE TABLE ensaio (id integer);"
)

func hex64(c string) string  { return strings.Repeat(c, 64) }
func digest(c string) string { return "sha256:" + hex64(c) }
func soma(s string) string   { return fmt.Sprintf("%x", sha256.Sum256([]byte(s))) }

func imagemRef(c string) string { return "registry.example.net/qa/app@" + digest(c) }

func entradas(nome, sql string) []lote.Entrada {
	dir := "prisma/migrations/" + nome
	return []lote.Entrada{{Caminho: dir, Modo: "040000"}, {Caminho: dir + "/migration.sql", Modo: "100644", Conteudo: sql}}
}

func pedidoSintetico(b, a string) Pedido {
	base, alvo := strings.Repeat(b, 40), strings.Repeat(a, 40)
	arvore := append([]lote.Entrada{{Caminho: "prisma/migrations", Modo: "040000"}}, entradas(mig, sql)...)
	return Pedido{
		Modelos: implantacao.Configuracao{Projeto: "qa", Base: base, Alvo: alvo,
			BaseJSON: fmt.Sprintf(modelo, imagemRef(b), base), AlvoJSON: fmt.Sprintf(modelo, imagemRef(a), alvo)},
		Troca: implantacao.Pedido{AlvoOperacional: hex64("9"),
			MigracoesBase: lote.Inventario{Revisao: base, Entradas: arvore},
			MigracoesAlvo: lote.Inventario{Revisao: alvo, PrimeiroPai: base, Entradas: arvore}},
		HistoricoBanco: []lote.Registro{{Nome: mig, SHA256: soma(sql), Completa: true}},
	}
}

func agendaAberta() Adocao {
	return Adocao{Janela: agenda.Politica{FimMinuto: 1440, Tentativas: 1, Intervalo: time.Minute}, HistoricoAgenda: agenda.Historico{Completo: true}}
}

func TestLoteNovoNaoCaiNaTrocaSoDoApp(t *testing.T) {
	p := pedidoSintetico("a", "b")
	p.Troca.MigracoesAlvo.Entradas = append(p.Troca.MigracoesAlvo.Entradas, entradas("20261102000000_nova", "ALTER TABLE ensaio ADD COLUMN nota integer;")...)
	if r := Executar(t.Context(), p, agendaAberta(), runtimecompose.Configuracao{}); r.Estado != implantacao.Deferido || r.Motivo != "migracao_sem_troca_integrada" {
		t.Fatalf("lote novo não foi explicitamente bloqueado: %+v", r)
	}
}
