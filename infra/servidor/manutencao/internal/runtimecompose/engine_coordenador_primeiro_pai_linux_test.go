//go:build fa_qa_ciclo

// Despacha o coordenador real dentro do ator descartável da rodada de primeiro pai.
package runtimecompose_test

import (
	"context"
	"crypto/ed25519"
	"path/filepath"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/agenda"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/atualizacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/ciclomanutencao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/runtimecompose"
)

func TestRodadaDDLPrimeiroPaiEngineDescartavel(t *testing.T) {
	runtimecompose.EnsaiarRodadaPrimeiroPaiQA(t)
}

func TestAtorRodadaPrimeiroPaiFilho(t *testing.T) {
	runtimecompose.ExecutarAtorRodadaPrimeiroPaiQA(t, func(i runtimecompose.EntradaRodadaPrimeiroPaiQA, e migracaooperacional.Ensaio,
		compose func(ed25519.PublicKey) runtimecompose.Configuracao, emitir func(context.Context, runtimecompose.MaterialCanalPrimeiroPaiQA) (runtimecompose.Emissao, string, error), reler func(context.Context) (string, error)) {
		executarCoordenadorPrimeiroPaiQA(t, i, e, compose, emitir, reler)
	})
}

func executarCoordenadorPrimeiroPaiQA(t *testing.T, i runtimecompose.EntradaRodadaPrimeiroPaiQA, e migracaooperacional.Ensaio,
	compose func(ed25519.PublicKey) runtimecompose.Configuracao, emitir func(context.Context, runtimecompose.MaterialCanalPrimeiroPaiQA) (runtimecompose.Emissao, string, error), reler func(context.Context) (string, error)) {
	t.Helper()
	ctx := t.Context()
	const raiz = "/rodada-qa"
	plano, err := implantacao.Preparar(i.Modelos)
	semErroCicloQA(t, err)
	if plano.Dados() != i.Evidencia.Vinculo || e.Destino.SocketEsperado.Conferir() != nil || i.PinReceptor.Conferir() != nil {
		t.Fatal("plano selado ou sockets do ator divergentes")
	}
	local := runtimecompose.DiretorioCopiasRodadaPrimeiroPaiQA
	estagio := diretorioCicloQA(t, raiz, "estagio")
	chavesPub, chavesPriv, destinatario := chavesGPGCicloQA(t, ctx, raiz)
	d, externa, _, _, contarEnvios := espelho.CenarioTLS(t)
	pub, chave, err := ed25519.GenerateKey(nil)
	semErroCicloQA(t, err)
	selecao := novaSelecaoCicloQA(t, raiz, pub, provarGeracaoCicloQA)
	selecao.catalogo = selarCatalogoGeracoesQA(t, raiz, map[uint64]geracoes.Pacote{1: pacoteGeracaoCicloQA(t, chave, 1)})
	ativa, err := selecao.preparar(ctx)
	semErroCicloQA(t, err)
	s, err := selecao.abrirDisparo(ativa)
	semErroCicloQA(t, err)
	defer s.Fechar()
	a := rotina.Adocao{Alvo: i.Alvo, RevisaoSHA256: digestCicloQA([]byte("adoção descartável:" + i.Alvo)),
		RaizTrava: raiz + "/trava", RaizJournal: raiz + "/journal", AncoraQualificacaoSHA256: i.Ancora,
		Banco: i.Origem, Schema: i.Plano.Aprovacao.Identidade.Schema, DiretorioCopia: local, DiretorioPostgres: "/usr/lib/postgresql/17/bin",
		BinarioGPG: "/usr/bin/gpg", ChaveiroGPG: chavesPub, DestinatarioGPG: destinatario, Dropbox: externa,
		Janela: agenda.Politica{FimMinuto: 1440, Tentativas: 1, Intervalo: time.Minute}}
	r := rotina.AdocaoRecuperacao{Origem: a, Banco: i.Receptor, DiretorioEstagio: estagio, ChaveiroRecuperacao: chavesPriv}
	inicial := lerJournalCicloQA(t, a)
	p := ciclomanutencao.PedidoComposto{
		Preparo: ciclomanutencao.PedidoPreparoComposto{Modo: rotina.Manual, Recuperacao: r, Dropbox: d, Plano: plano, BancoSHA256: i.Identidade.Banco, Origem: i.Plano.Aprovacao.Identidade,
			RetratoOrigemSHA256: i.RetratoOrigem, HistoricoAgenda: agenda.Historico{Completo: true}},
		Atualizacao: atualizacao.Pedido{Modelos: i.Modelos, HistoricoBanco: i.Historico, Troca: implantacao.Pedido{AlvoOperacional: i.Alvo, Plano: plano, Identidade: i.Identidade, AppBase: i.AppBase,
			Evidencia: i.Evidencia, MigracoesBase: i.MigracoesBase, MigracoesAlvo: i.MigracoesAlvo,
			Qualificacao: implantacao.Qualificacao{Politica: i.QualificacaoPolitica, ImagemAlvo: i.Plano.Vinculo.ImagemAlvo, PerfilSHA256: i.Plano.Vinculo.PerfilSHA256}}},
		Plano: i.Plano, Ensaio: e, Compose: compose(i.ConfiguracaoPublica), Sequencia: 1, Geracao: ativa,
	}
	op := filepath.Join(a.RaizTrava, "operacoes-"+a.Alvo+".lock")
	sel := filepath.Join(selecao.selecao, "trava")
	var preparo ciclomanutencao.VinculoElegivel
	var pin string
	autoridade := ciclomanutencao.AutoridadeElegivel{Conferir: func(ctx context.Context, v ciclomanutencao.VinculoElegivel) error {
		if ctx.Err() != nil || !flocksCicloQA(sel, op) || v.Geracao != ativa || v.Modo != rotina.Manual || v.Recuperacao != r || v.Troca != plano.Dados() ||
			v.BancoSHA256 != i.Identidade.Banco || v.OrigemComposta != i.Plano.Aprovacao.Identidade || v.RetratoOrigemSHA256 != i.RetratoOrigem ||
			e.Destino.SocketEsperado.Conferir() != nil || i.PinReceptor.Conferir() != nil {
			return rotina.ErrAutoridade
		}
		switch v.Etapa {
		case ciclomanutencao.VerificarBackup, ciclomanutencao.VerificarRecuperacao:
		case ciclomanutencao.VerificarEmissaoComposta:
			if v.BackupConfirmado.Desfecho != execucao.Aplicado || v.Recuperada.Desfecho != execucao.Aplicado {
				return rotina.ErrAutoridade
			}
			preparo = v
		case ciclomanutencao.VerificarAtualizacao:
			if pin == "" || v.ReciboQualificacaoSHA256 != pin || v.BaseCopia != preparo.BaseCopia || v.ReciboSHA256 != preparo.ReciboSHA256 ||
				v.CatalogoSHA256 != preparo.CatalogoSHA256 || v.BackupConfirmado != preparo.BackupConfirmado || v.Recuperada != preparo.Recuperada {
				runtimecompose.RegistrarMarcoAtorRodadaQA("vinculo-atualizacao-recusado")
				return rotina.ErrAutoridade
			}
			runtimecompose.RegistrarMarcoAtorRodadaQA("vinculo-atualizacao-conferido")
		default:
			return rotina.ErrAutoridade
		}
		return nil
	}, ObservarRecuperacao: func(ctx context.Context, b copia.Banco, schema string) (string, error) {
		if b != i.Receptor || schema != a.Schema || i.PinReceptor.Conferir() != nil {
			return "", rotina.ErrAutoridade
		}
		return reler(ctx)
	}}
	feito, err := ciclomanutencao.ExecutarComposto(ctx, s, p, autoridade, func(ctx context.Context, m migracaooperacional.Plano) (runtimecompose.Emissao, string, error) {
		if pin != "" || preparo.PlanoComposto != m.VinculoQualificacao() || preparo.ReciboSHA256 == "" || !flocksCicloQA(sel, op) {
			return runtimecompose.Emissao{}, "", rotina.ErrAutoridade
		}
		prova, sha, err := emitir(ctx, runtimecompose.MaterialCanalPrimeiroPaiQA{Plano: m, Base: preparo.BaseCopia, Recibo: preparo.ReciboSHA256, Catalogo: preparo.CatalogoSHA256,
			Destinatario: destinatario, Destino: externa.Destino(), Backup: preparo.BackupConfirmado, Recuperacao: preparo.Recuperada})
		if err == nil {
			pin = sha
		}
		return prova, sha, err
	})
	if err != nil {
		runtimecompose.RegistrarMarcoAtorRodadaQA("coordenador-retornou-erro")
	}
	switch {
	case feito.Atualizacao.Estado == implantacao.Confirmado:
		runtimecompose.RegistrarMarcoAtorRodadaQA("atualizacao-confirmada")
	case feito.Atualizacao.Motivo == "entrada_indisponivel":
		runtimecompose.RegistrarMarcoAtorRodadaQA("atualizacao-entrada-indisponivel")
	case feito.Atualizacao.Motivo == "qualificacao_nao_confirmada":
		runtimecompose.RegistrarMarcoAtorRodadaQA("atualizacao-qualificacao-nao-confirmada")
	case feito.Atualizacao.Motivo == "prova_da_transicao_nao_confirmada":
		runtimecompose.RegistrarMarcoAtorRodadaQA("atualizacao-prova-da-transicao-nao-confirmada")
	case feito.Atualizacao.Motivo == "destino_da_migracao_divergente":
		runtimecompose.RegistrarMarcoAtorRodadaQA("atualizacao-destino-da-migracao-divergente")
	case feito.Atualizacao.Motivo == "legado_nao_confirmado":
		runtimecompose.RegistrarMarcoAtorRodadaQA("atualizacao-legado-nao-confirmado")
	case feito.Atualizacao.Motivo == "intencao_pendente":
		runtimecompose.RegistrarMarcoAtorRodadaQA("atualizacao-intencao-pendente")
	default:
		runtimecompose.RegistrarMarcoAtorRodadaQA("atualizacao-nao-confirmada")
	}
	if err != nil || pin == "" || feito.ReciboSHA256 != pin || feito.Preparo.Material == nil || feito.Preparo.Recuperacao != preparo.Recuperada ||
		feito.Atualizacao.Estado != implantacao.Confirmado {
		t.Fatalf("coordenador não confirmou a rodada: %s/%s", feito.Atualizacao.Estado, feito.Atualizacao.Motivo)
	}
	j, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, a.AncoraQualificacaoSHA256)
	semErroCicloQA(t, err)
	mapa := lerJournalCicloQA(t, a)
	b := mapa.confirmadoDepoisDe(inicial, execucao.BackupBanco, preparo.CatalogoSHA256)
	rec := mapa.confirmadoDepoisDe(inicial, execucao.Restaurar, preparo.Recuperada.ProvaSHA256)
	fim := mapa.confirmadoDepoisDe(inicial, execucao.AtualizarComMigracao, "")
	_, envios := contarEnvios()
	if j.Encerradas != 3 || j.Pendente != "" || b.Evidencia != preparo.BackupConfirmado || rec.Evidencia != preparo.Recuperada ||
		!b.Em.Before(rec.Em) || !rec.Em.Before(fim.Em) || !fim.consumiuQualificacao(1, pin) || envios != len(feito.Preparo.Material.Manifesto.Membros) {
		t.Fatal("journal não confirma a cópia, recuperação e consumo do manifesto da mesma rodada")
	}
}
