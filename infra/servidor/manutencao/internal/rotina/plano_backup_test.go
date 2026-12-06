// Fixa os digests de plano que o executor anterior persistia no journal.
package rotina

import (
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/agenda"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
)

func TestDigestPlanoBackupCompativelComJournalAnterior(t *testing.T) {
	a := Adocao{
		Alvo: strings.Repeat("a", 64), RevisaoSHA256: strings.Repeat("b", 64),
		RaizTrava: "/qa/trava", RaizJournal: "/qa/journal", AncoraQualificacaoSHA256: strings.Repeat("c", 64),
		Janela: agenda.Politica{InicioMinuto: 180, FimMinuto: 240, Tentativas: 1, Intervalo: time.Minute},
		Banco:  copia.Banco{Socket: "/qa/socket", Porta: 55431, Usuario: "ensaio", Nome: "qa", Cluster: "17"},
		Schema: "public", DiretorioCopia: "/qa/backup", DiretorioPostgres: "/pg17/bin",
		BinarioGPG: "/usr/bin/gpg", ChaveiroGPG: "/qa/chaveiro", DestinatarioGPG: strings.Repeat("D", 40),
	}
	comAmbienteEEspelho := a
	comAmbienteEEspelho.ArquivoAmbiente = "/qa/privado/&ambiente"
	comAmbienteEEspelho.Dropbox = espelho.AdocaoDropbox{
		Conta: "dbid:qa", Aplicativo: "qa", Namespace: "42", PastaID: "id:qa", Pasta: "/sintético",
		ArquivoToken: "/qa/token", Trava: "/qa/trava-dropbox", LimiteBytes: 1 << 20, PrazoPedido: time.Second,
	}
	for _, caso := range []struct {
		nome, digest string
		a            Adocao
		modo         Modo
	}{
		// Vetores materializados pela rotina da base c66907f.
		{"agendado local", "aedfcea2743de03622bdd395742b51fbacc09c5c6e178a5644dd0395422bdd49", a, Agendado},
		{"manual local", "7d293f309982b9156266b68c43a8514448c4053b20800de218f18bea15dbea64", a, Manual},
		{"agendado com ambiente e espelho", "881ae5505ee0ab049398aa0ea8feff82aacaa4e4d80cb9d668861543e1728e4e", comAmbienteEEspelho, Agendado},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			for _, senha := range []string{"", "marcador sintético <&>"} {
				a := caso.a
				a.Banco.Senha = senha
				if obtido := DigestPlanoBackup(a, caso.modo); obtido != caso.digest {
					t.Fatalf("Digest do plano: %s; esperado no journal anterior: %s", obtido, caso.digest)
				}
			}
		})
	}
}

func TestDigestPlanoCandidatoIncluiInsumosSemAlterarHistorico(t *testing.T) {
	a := Adocao{Alvo: strings.Repeat("a", 64), RevisaoSHA256: strings.Repeat("b", 64)}
	historico := DigestPlanoBackup(a, Agendado)
	a.InsumosSHA256 = strings.Repeat("c", 64)
	if candidato := DigestPlanoBackup(a, Agendado); candidato == historico {
		t.Fatal("insumos do candidato não alteraram o plano")
	}
	a.InsumosSHA256 = ""
	if DigestPlanoBackup(a, Agendado) != historico {
		t.Fatal("campo vazio alterou o digest histórico")
	}
}
