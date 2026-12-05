// Confere que o par aditivo é aceito só com seus pins, sem abrir clientes.
package runtimecompose

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/custodiadigital"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

func inventariosAditivosTeste(t *testing.T) (lote.Inventario, lote.Inventario, []migrador.Migracao, []migrador.Migracao) {
	t.Helper()
	b, n := migrador.Migracao{Nome: historicaPrimeiroPaiQA, SHA256: somaProva([]byte(sqlBasePrimeiroPaiQA))}, migrador.Migracao{Nome: aditivaPrimeiroPaiQA, SHA256: somaProva([]byte(sqlNovoPrimeiroPaiQA))}
	raiz := lote.Entrada{Caminho: raizMigracoesQA, Modo: "040000"}
	entradas := func(m migrador.Migracao, sql string) []lote.Entrada {
		p := raiz.Caminho + "/" + m.Nome
		return []lote.Entrada{{Caminho: p, Modo: "040000"}, {Caminho: p + "/migration.sql", Modo: "100644", Conteudo: sql}}
	}
	base := lote.Inventario{Revisao: strings.Repeat("a", 40), Entradas: append([]lote.Entrada{raiz}, entradas(b, sqlBasePrimeiroPaiQA)...)}
	alvo := lote.Inventario{Revisao: strings.Repeat("b", 40), PrimeiroPai: base.Revisao, Entradas: append(append([]lote.Entrada(nil), base.Entradas...), entradas(n, sqlNovoPrimeiroPaiQA)...)}
	return base, alvo, []migrador.Migracao{b}, []migrador.Migracao{n}
}

func conferirEmissaoAditivaTeste(t *testing.T, e *ensaio, i EntradaEmissaoTransicao, h []lote.Registro, emitida Emissao, cfg, pub ed25519.PublicKey) {
	t.Helper()
	p := e.p
	p.Evidencia = implantacao.EvidenciaAtestada{Vinculo: p.Plano.Dados(), ImagemBaseID: i.Imagens.Base.Identidade.ID, ImagemAlvoID: i.Imagens.Alvo.Identidade.ID}
	p.Qualificacao = implantacao.Qualificacao{ImagemAlvo: i.Imagens.Alvo.Identidade, PerfilSHA256: i.PerfilSHA256,
		Politica: autoridade.Politica{ChavePublica: pub, Epoca: i.Epoca, ValidadeMaxima: i.Validade}, Pacote: emitida.Recibo}
	c := Configuracao{Chave: cfg, Prova: emitida.Prova, Assinatura: emitida.Assinatura, Executor: e.c.Executor,
		ObservadorAditivo: observadorSentinelaAditivo(t)}
	tr := implantacao.Transicao{Plano: i.PlanoAdotado}
	tr.Ensaio.Destino.SocketEsperado = i.Adocao.Banco.Socket
	tr.Ensaio.Destino.Socket = filepath.Dir(i.Adocao.Banco.Socket.Caminho)
	tr.Ensaio.Custodia.Solicitar = func(context.Context, custodiadigital.Vinculo) error {
		t.Fatal("admissão alcançou a custódia")
		return nil
	}
	adm := AdmissaoAditiva{Historico: h, Sequencia: i.Sequencia, ReciboSHA256: somaProva(emitida.Recibo.Manifesto)}
	for _, caso := range []string{"sem observador", "par emitido", "pin cruzado", "sequencia errada", "outro conjunto", "testemunho trocado", "prova adulterada", "recibo adulterado", "socket trocado", "via histórica"} {
		t.Run(caso, func(t *testing.T) {
			p, c, tr, adm := p, c, tr, adm
			motivo := "qualificacao_nao_confirmada"
			switch caso {
			case "sem observador":
				c.ObservadorAditivo = nil
				motivo = "observador_aditivo_indisponivel"
			case "par emitido":
				motivo = "legado_nao_confirmado"
			case "pin cruzado":
				adm.ReciboSHA256 = id("0")
			case "sequencia errada":
				adm.Sequencia++
			case "outro conjunto":
				tr.Plano.Aprovacao.BackupSHA256 = id("0")
			case "testemunho trocado":
				tr.Plano.TestemunhoSHA256 = id("0")
			case "prova adulterada":
				c.Assinatura = append([]byte(nil), c.Assinatura...)
				c.Assinatura[0] ^= 1
				motivo = "prova_da_transicao_nao_confirmada"
			case "recibo adulterado":
				p.Qualificacao.Pacote.Assinatura = append([]byte(nil), p.Qualificacao.Pacote.Assinatura...)
				p.Qualificacao.Pacote.Assinatura[0] ^= 1
			case "socket trocado":
				tr.Ensaio.Destino.SocketEsperado = i.Referencia.Banco.Socket
				motivo = "destino_da_migracao_divergente"
			}
			motor := motorSentinelaTransicao(t, e, caso == "par emitido")
			if caso == "via histórica" {
				exigirResultadoQA(t, ImplantarComMigracao(t.Context(), p, c, motor, tr), implantacao.Deferido, motivo)
			} else {
				exigirResultadoQA(t, ImplantarComMigracaoAditiva(t.Context(), p, c, motor, tr, adm), implantacao.Deferido, motivo)
			}
			e.exigirJournal(t, 0, false)
		})
	}
}

func observadorSentinelaAditivo(t *testing.T) ObservadorAditivo {
	t.Helper()
	return func(context.Context, FaseAditiva) (RetratoAditivo, error) {
		t.Fatal("admissão alcançou o observador")
		return RetratoAditivo{}, errRetrato
	}
}

func TestAditivaRecusaOutroReciboValidoDaMesmaSequencia(t *testing.T) {
	chave := chaveEmissao("dois recibos aditivos")
	i := EntradaEmissao{Epoca: 1, Sequencia: 9, Validade: time.Minute}
	e, in := prepararEmissaoComInventariosQA(t, inventariosAditivosTeste)
	p := e.p
	p.Evidencia = implantacao.EvidenciaAtestada{Vinculo: p.Plano.Dados(), ImagemBaseID: in.Imagens.Base.Identidade.ID, ImagemAlvoID: in.Imagens.Alvo.Identidade.ID}
	p.Qualificacao = implantacao.Qualificacao{ImagemAlvo: in.Imagens.Alvo.Identidade, PerfilSHA256: in.PerfilSHA256, Politica: autoridade.Politica{ChavePublica: chave.Public().(ed25519.PublicKey), Epoca: 1, ValidadeMaxima: time.Minute}}
	e.prova.Papel = PapelProvaTransicao
	e.prova.Evidencia = p.Evidencia
	e.prova.Base = in.Adocao
	e.assinarComContexto(t, ContextoAssinaturaTransicao)
	e.c.ObservadorAditivo = observadorSentinelaAditivo(t)
	base := in.PlanoAdotado.Aprovacao.Anteriores[0]
	h := []lote.Registro{{Nome: base.Nome, SHA256: base.SHA256, Completa: true}}
	ex, err := implantacao.CalcularExpectativaAditiva(p, h, in.PlanoAdotado, somaProva(e.c.Prova))
	if err != nil {
		t.Fatal(err)
	}
	agora := time.Now()
	emitir := func(instante time.Time) autoridade.Pacote {
		t.Helper()
		r, err := i.assinarRecibo(t.Context(), ex.Vinculo, ex.Lote, autoridade.Ensaios{App: true, Migracoes: true}, instante, chave)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	original, outro := emitir(agora.Add(-time.Second)), emitir(agora)
	var a, b autoridade.Manifesto
	if json.Unmarshal(original.Manifesto, &a) != nil || json.Unmarshal(outro.Manifesto, &b) != nil || a.Sequencia != b.Sequencia || somaProva(original.Manifesto) == somaProva(outro.Manifesto) {
		t.Fatal("controle não isolou digest com a mesma sequência")
	}
	p.Qualificacao.Pacote = outro
	tr := implantacao.Transicao{Plano: in.PlanoAdotado}
	tr.Ensaio.Destino.SocketEsperado = in.Adocao.Banco.Socket
	tr.Ensaio.Custodia.Solicitar = func(context.Context, custodiadigital.Vinculo) error { t.Fatal("custódia indevida"); return nil }
	for _, c := range []struct {
		pin, motivo string
		aceita      bool
	}{{somaProva(outro.Manifesto), "legado_nao_confirmado", true}, {somaProva(original.Manifesto), "qualificacao_nao_confirmada", false}} {
		exigirResultadoQA(t, ImplantarComMigracaoAditiva(t.Context(), p, e.c, motorSentinelaTransicao(t, e, c.aceita), tr, AdmissaoAditiva{Historico: h, Sequencia: 9, ReciboSHA256: c.pin}), implantacao.Deferido, c.motivo)
	}
	e.exigirJournal(t, 0, false)
}
