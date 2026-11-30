// Exercita a admissão do par de provas composto sem conectar ao Engine ou PostgreSQL.
package runtimecompose

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/custodiadigital"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

func TestTransicaoRecusaLoteNaoQualificadoAntesDaTrava(t *testing.T) {
	e := prepararEnsaio(t)
	e.prova.Papel = PapelProvaTransicao
	e.assinarComContexto(t, ContextoAssinaturaTransicao)
	tr := implantacao.Transicao{}
	tr.Plano.Vinculo.AlvoOperacional = e.p.AlvoOperacional
	motor := motorSentinelaTransicao(t, e, false)
	exigirResultadoQA(t, ImplantarComMigracao(t.Context(), e.p, e.c, motor, tr), implantacao.Deferido, "qualificacao_nao_confirmada")
	e.exigirJournal(t, 0, false)
}

func inventariosTransicaoQA(t *testing.T) (lote.Inventario, lote.Inventario, []migrador.Migracao, []migrador.Migracao) {
	t.Helper()
	const raiz = "prisma/migrations"
	dir := filepath.Join("../../../../..", raiz)
	entradas, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		t.Skip("exige os blobs de migração do checkout em projeção somente leitura")
	}
	if err != nil {
		t.Fatal(err)
	}
	const base, alvo = "39eec61e86f505fc21a894b0f7ddb6006ab2f119", "c9ec456829188b4dbc12f15814eeef6ff4b8c5a6"
	const primeiroPai = "adfb05982a8074829203d30cfe9e3057454551e5"
	baseGit := lote.Inventario{Revisao: base, Entradas: []lote.Entrada{{Caminho: raiz, Modo: "040000"}}}
	alvoGit := lote.Inventario{Revisao: alvo, PrimeiroPai: primeiroPai, Entradas: []lote.Entrada{{Caminho: raiz, Modo: "040000"}}}
	var antigas, novas []migrador.Migracao
	for _, f := range entradas {
		if !f.IsDir() || f.Name() > "20261128183000_rota_da_prova" {
			continue
		}
		c := raiz + "/" + f.Name()
		sql, err := os.ReadFile(filepath.Join(dir, f.Name(), "migration.sql"))
		if err != nil {
			t.Fatal(err)
		}
		e := []lote.Entrada{{Caminho: c, Modo: "040000"}, {Caminho: c + "/migration.sql", Modo: "100644", Conteudo: string(sql)}}
		alvoGit.Entradas = append(alvoGit.Entradas, e...)
		m := migrador.Migracao{Nome: f.Name(), SHA256: somaProva(sql)}
		if f.Name() < "20261128140000_fila_trabalhos" {
			antigas = append(antigas, m)
			baseGit.Entradas = append(baseGit.Entradas, e...)
		} else {
			novas = append(novas, m)
		}
	}
	return baseGit, alvoGit, antigas, novas
}

func TestAdmissaoDoParAssinadoDaTransicao(t *testing.T) {
	baseGit, alvoGit, antigas, novas := inventariosTransicaoQA(t)
	base, alvo := baseGit.Revisao, alvoGit.Revisao
	for _, caso := range []string{"par válido", "canal de custódia ausente", "configuração adulterada", "chaves iguais", "recibo ausente", "recibo adulterado", "recibo expirado", "recibo de migração isolada", "sem declaração de ensaio migrador", "outra prova administrativa", "outro backup", "outro testemunho", "outro lote no recibo", "blobs alterados"} {
		t.Run(caso, func(t *testing.T) {
			e := prepararEnsaio(t)
			modelo := func(ref, rev string) string {
				return fmt.Sprintf(`{"name":"qa","services":{"app":{"image":%q,"command":["./docker/app/entrypoint.sh"],"environment":{"COMMIT_SHA":%q,"MIGRAR_NA_PARTIDA":"false","MIGRACAO_AUTOMATICA":"false"},"healthcheck":{"test":["CMD","sonda"]},"cap_drop":["ALL"],"security_opt":["no-new-privileges:true"],"networks":{"interna":null}},"db":{},"caddy":{}},"networks":{"interna":{"name":"qa_interna"}}}`, ref, rev)
			}
			ref := e.prova.Base.Engine.ReferenciaCandidata
			plano, err := implantacao.Preparar(implantacao.Configuracao{Projeto: "qa", Base: base, Alvo: alvo, BaseJSON: modelo("qa/app:base", base), AlvoJSON: modelo(ref, alvo)})
			if err != nil {
				t.Fatal(err)
			}
			e.p.Plano, e.p.MigracoesBase, e.p.MigracoesAlvo = plano, baseGit, alvoGit
			e.p.AppBase.Revisao, e.p.AppBase.RevisaoSaude, e.p.AppBase.SHA256Modelo = base, base, plano.Dados().SHA256ModeloBase
			e.prova.Papel, e.prova.Base.Engine.RevisaoApp, e.prova.Evidencia.Vinculo = PapelProvaTransicao, base, plano.Dados()
			e.p.Evidencia = e.prova.Evidencia
			e.assinarComContexto(t, ContextoAssinaturaTransicao)
			chave := chaveEmissao("qualificador independente da transição sintética")
			imagem := autoridade.Imagem{Referencia: ref, Manifesto: "sha256:" + id("8"), Config: e.prova.Evidencia.ImagemAlvoID, ID: e.prova.Evidencia.ImagemAlvoID}
			e.p.Qualificacao = implantacao.Qualificacao{Politica: autoridade.Politica{ChavePublica: chave.Public().(ed25519.PublicKey), Epoca: 1, ValidadeMaxima: time.Minute}, ImagemAlvo: imagem, PerfilSHA256: id("1")}
			tr := implantacao.Transicao{}
			tr.Ensaio.Custodia.Solicitar = func(context.Context, custodiadigital.Vinculo) error {
				t.Fatal("A admissão não deve solicitar custódia antes do motor.")
				return execucao.ErrConfiguracao
			}
			tr.Plano.Vinculo = autoridade.Vinculo{AlvoOperacional: e.p.AlvoOperacional, Base: base, Alvo: alvo, ImagemBaseID: e.p.AppBase.ImagemID, ImagemAlvo: imagem,
				ModeloBaseSHA256: plano.Dados().SHA256ModeloBase, ModeloAlvoSHA256: plano.Dados().SHA256ModeloAlvo, PerfilSHA256: e.p.Qualificacao.PerfilSHA256}
			tr.Plano.Aprovacao = migrador.Aprovacao{Base: base, Alvo: alvo, Identidade: migrador.Identidade{Cluster: "100", Banco: "qa", BancoOID: "200", Schema: "public", SchemaOID: "300", Usuario: "ensaio"},
				ImpressaoBase: id("2"), ImpressaoAlvo: id("3"), BackupSHA256: id("4"), Anteriores: antigas, Novas: novas}
			tr.Plano.TestemunhoSHA256, tr.Plano.AmbienteSHA256 = id("5"), id("6")
			v, err := implantacao.VinculoTransicao(e.p, tr.Plano, somaProva(e.c.Prova))
			if err != nil {
				t.Fatal(err)
			}
			agora := time.Now().Unix()
			m := autoridade.Manifesto{Formato: autoridade.Formato, Papel: autoridade.Papel, Aplicativo: autoridade.Aplicativo, Epoca: 1, Sequencia: 2, EmitidaEm: agora - 1, ExpiraEm: agora + 45,
				Vinculo: v, Ensaios: autoridade.Ensaios{App: true, Migracoes: true}}
			for _, a := range antigas {
				m.Lote.Anteriores = append(m.Lote.Anteriores, autoridade.Migracao(a))
			}
			for _, a := range novas {
				m.Lote.Novas = append(m.Lote.Novas, autoridade.Migracao(a))
			}
			switch caso {
			case "recibo expirado":
				m.EmitidaEm, m.ExpiraEm = agora-10, agora-1
			case "recibo de migração isolada":
				m.Vinculo = tr.Plano.VinculoQualificacao()
			case "sem declaração de ensaio migrador":
				m.Ensaios.Migracoes = false
			case "outro lote no recibo":
				m.Lote.Novas[0].SHA256 = id("0")
			}
			b, err := json.Marshal(m)
			if err != nil {
				t.Fatal(err)
			}
			sig, err := chave.Sign(nil, b, &ed25519.Options{Context: autoridade.ContextoAssinatura})
			if err != nil {
				t.Fatal(err)
			}
			e.p.Qualificacao.Pacote = autoridade.Pacote{Manifesto: b, Assinatura: sig}
			motivo := "qualificacao_nao_confirmada"
			switch caso {
			case "par válido":
				motivo = "legado_nao_confirmado"
			case "canal de custódia ausente":
				tr.Ensaio.Custodia.Solicitar = nil
				motivo = "entrada_indisponivel"
			case "configuração adulterada":
				e.c.Assinatura[0] ^= 1
				motivo = "prova_da_transicao_nao_confirmada"
			case "chaves iguais":
				e.p.Qualificacao.Politica.ChavePublica = e.c.Chave
			case "recibo ausente":
				e.p.Qualificacao.Pacote = autoridade.Pacote{}
			case "recibo adulterado":
				e.p.Qualificacao.Pacote.Assinatura[0] ^= 1
			case "outra prova administrativa":
				e.prova.Alvo.Config = id("9")
				e.assinarComContexto(t, ContextoAssinaturaTransicao)
			case "outro backup":
				tr.Plano.Aprovacao.BackupSHA256 = id("a")
			case "outro testemunho":
				tr.Plano.TestemunhoSHA256 = id("b")
			case "blobs alterados":
				e.p.MigracoesAlvo.Entradas = append([]lote.Entrada(nil), alvoGit.Entradas...)
				ultimo := &e.p.MigracoesAlvo.Entradas[len(alvoGit.Entradas)-1]
				ultimo.Conteudo = strings.TrimSpace(ultimo.Conteudo) + "\n-- alterado\n"
			}
			motor := motorSentinelaTransicao(t, e, caso == "par válido")
			exigirResultadoQA(t, ImplantarComMigracao(t.Context(), e.p, e.c, motor, tr), implantacao.Deferido, motivo)
			e.exigirJournal(t, 0, false)
		})
	}
}

func motorSentinelaTransicao(t *testing.T, e *ensaio, esperaChamada bool) *execucao.Motor {
	t.Helper()
	cfg := e.cfgMotor
	chamadas := 0
	cfg.ConferirLegado = func(context.Context) (string, error) {
		chamadas++
		return "", errors.New("sentinela para antes das sondas da transição")
	}
	t.Cleanup(func() {
		if chamadas > 1 || (chamadas == 1) != esperaChamada {
			t.Error("a admissão incorreta alcançou ou bloqueou o motor")
		}
	})
	m, err := execucao.Abrir(cfg)
	if err != nil {
		t.Fatal(err)
	}
	return m
}
