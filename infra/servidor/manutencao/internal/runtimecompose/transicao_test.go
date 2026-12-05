// Exercita a separação das provas de configuração e o pin físico do destino SQL.
package runtimecompose

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

func TestProvaDeConfiguracaoNaoTransitaEntreClasses(t *testing.T) {
	e := prepararEnsaio(t)
	if r := ImplantarComMigracao(t.Context(), e.p, e.c, e.motor, implantacao.Transicao{}); r.Motivo != "prova_da_transicao_nao_confirmada" {
		t.Fatalf("Prova de troca sem DDL chegou à transição: %+v", r)
	}
	e.prova.Papel = PapelProvaTransicao
	e.assinar(t)
	if r := ImplantarComMigracao(t.Context(), e.p, e.c, e.motor, implantacao.Transicao{}); r.Motivo != "prova_da_transicao_nao_confirmada" {
		t.Fatalf("Papel novo aceito com assinatura do contexto antigo: %+v", r)
	}
	e.assinarComContexto(t, ContextoAssinaturaTransicao)
	if r := Implantar(t.Context(), e.p, e.c, e.motor); r.Motivo != "prova_de_configuracao_nao_confirmada" {
		t.Fatalf("Prova composta chegou à troca sem DDL: %+v", r)
	}
	if r := ImplantarComMigracao(t.Context(), e.p, e.c, e.motor, implantacao.Transicao{}); r.Motivo != "entrada_indisponivel" {
		t.Fatalf("Prova composta não chegou à validação da transição: %+v", r)
	}
	e.exigirJournal(t, 0, false)
}

func TestTransicaoRecusaOutroPostgreSQLAntesDeConectar(t *testing.T) {
	e := prepararEnsaio(t)
	dir := filepath.Dir(e.prova.Base.Engine.Socket.Caminho)
	caminho := filepath.Join(dir, ".s.PGSQL.5432")
	pin, _ := abrirSocketPrivado(t, caminho)
	e.prova.Base.Banco.Socket = pin
	e.prova.Base.Banco.Cluster, e.prova.Base.Banco.BancoOID, e.prova.Base.Banco.SchemaOID = "100", "200", "300"
	r := &runtime{prova: e.prova}
	d := migrador.Destino{Socket: dir, Porta: 5432, Banco: "qa", Usuario: "ensaio"}
	i := migrador.Identidade{Cluster: "100", Banco: "qa", BancoOID: "200", Schema: "public", SchemaOID: "300", Usuario: "ensaio"}
	if err := r.ConferirDestinoMigracao(t.Context(), d, i); err != nil {
		t.Fatal("Destino controlado recusado.")
	}
	outro := i
	outro.Cluster = "101"
	if r.ConferirDestinoMigracao(t.Context(), d, outro) == nil {
		t.Fatal("Outro cluster aceito.")
	}
	if err := os.Rename(caminho, caminho+".antigo"); err != nil {
		t.Fatal(err)
	}
	abrirSocketPrivado(t, caminho)
	if r.ConferirDestinoMigracao(t.Context(), d, i) == nil {
		t.Fatal("Outro inode aceito sob o mesmo nome.")
	}
}
