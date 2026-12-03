// Exercita a admissão composta e seus bloqueios sem conectar a banco ou Engine.
package implantacao_test

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"slices"
	"syscall"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/custodiadigital"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

func TestImplantacaoAditivaExplicitaPreservaAsGuardas(t *testing.T) {
	for _, tc := range []struct {
		nome      string
		motivo    string
		consultas int
	}{
		{"via_historica", "lote_fora_da_transicao_qualificada", 0},
		{"primeiro_pai_divergente", "primeiro_pai_divergente", 0},
		{"historico_ausente", "historico_desconhecido", 0},
		{"bytes_divergentes", "historico_ou_migracoes_divergentes", 0},
		{"sem_pin_de_backup", "lote_fora_da_politica_aditiva", 0},
		{"sem_custodia", "entrada_indisponivel", 0},
		{"lote_admitido_sem_destino_protegido", "entrada_indisponivel", 1},
	} {
		t.Run(tc.nome, func(t *testing.T) {
			p, r, tr := pedidoCompostoAditivoQA(t)
			h := r.anterior.Historico
			a := prepararMotor(t)
			consultas := 0
			a.ConferirLegado = func(context.Context) (string, error) {
				consultas++
				f, err := os.Open(a.lock)
				if err != nil {
					t.Fatal(err)
				}
				defer f.Close()
				if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); !errors.Is(err, syscall.EWOULDBLOCK) {
					t.Fatalf("Consulta fora da trava: %v", err)
				}
				return a.Alvo, nil
			}
			switch tc.nome {
			case "primeiro_pai_divergente":
				p.MigracoesAlvo.PrimeiroPai = p.MigracoesAlvo.Revisao
			case "historico_ausente":
				h = nil
			case "bytes_divergentes":
				p.MigracoesAlvo.Entradas[len(p.MigracoesAlvo.Entradas)-1].Conteudo += "\n"
			case "sem_pin_de_backup":
				tr.Plano.Aprovacao.BackupSHA256 = ""
			case "sem_custodia":
				tr.Ensaio.Custodia.Solicitar = nil
			}
			var got implantacao.Resultado
			if tc.nome == "via_historica" {
				got = implantacao.ImplantarComMigracao(t.Context(), p, r, a.abrir(t), tr, id("b"))
			} else {
				got = implantacao.ImplantarComMigracaoAditiva(t.Context(), p, r, a.abrir(t), tr, id("b"), h)
			}
			if got.Estado != implantacao.Deferido || got.Motivo != tc.motivo || consultas != tc.consultas || r.eventos != "" {
				t.Fatalf("Resultado %+v, consultas à autoridade %d, eventos %q.", got, consultas, r.eventos)
			}
			a.exigirTentativas(t, 0)
		})
	}
}

type runtimeAditivoQA struct{ *duble }

func (r runtimeAditivoQA) ConferirDestinoMigracao(context.Context, migrador.Destino, migrador.Identidade) error {
	r.eventos += "destino,"
	return migrador.ErrDestino
}

func pedidoCompostoAditivoQA(t *testing.T) (implantacao.Pedido, runtimeAditivoQA, implantacao.Transicao) {
	t.Helper()
	p, d := pedido(t)
	const sql = `ALTER TABLE "alunos" ADD COLUMN "nota" TEXT;`
	const nome = "20260213000000_aditiva"
	const raiz = "prisma/migrations/" + nome
	p.MigracoesAlvo.PrimeiroPai = p.MigracoesBase.Revisao
	p.MigracoesAlvo.Entradas = append(slices.Clone(p.MigracoesBase.Entradas), lote.Entrada{Caminho: raiz, Modo: "040000"}, lote.Entrada{Caminho: raiz + "/migration.sql", Modo: "100644", Conteudo: sql})
	v := p.Plano.Dados()
	q := p.Qualificacao
	vinculo := autoridade.Vinculo{AlvoOperacional: p.AlvoOperacional, Base: v.Base, Alvo: v.Alvo, ImagemBaseID: p.AppBase.ImagemID,
		ImagemAlvo: q.ImagemAlvo, ModeloBaseSHA256: v.SHA256ModeloBase, ModeloAlvoSHA256: v.SHA256ModeloAlvo, PerfilSHA256: q.PerfilSHA256}
	a := migrador.Aprovacao{Base: v.Base, Alvo: v.Alvo, Identidade: migrador.Identidade{Cluster: "1", Banco: "qa_aditiva", BancoOID: "2", Schema: "public", SchemaOID: "3", Usuario: "ensaio"},
		BackupSHA256: id("3"), ImpressaoBase: id("4"), ImpressaoAlvo: id("5"),
		Anteriores: []migrador.Migracao{{Nome: d.anterior.Historico[0].Nome, SHA256: d.anterior.Historico[0].SHA256}},
		Novas:      []migrador.Migracao{{Nome: nome, SHA256: fmt.Sprintf("%x", sha256.Sum256([]byte(sql)))}},
	}
	plano := migracaooperacional.Plano{Vinculo: vinculo, Aprovacao: a, AmbienteSHA256: id("8"), CustodiaSHA256: id("9")}
	e := migracaooperacional.Ensaio{Custodia: migracaooperacional.CustodiaComposta{
		Manifesto: espelho.Manifesto{Destino: "sintetico", Membros: make([]espelho.Membro, 3)},
		Solicitar: func(context.Context, custodiadigital.Vinculo) error {
			t.Fatal("Fixação solicitada sem destino protegido.")
			return nil
		},
	}}
	return p, runtimeAditivoQA{d}, implantacao.Transicao{Ensaio: e, Plano: plano}
}
