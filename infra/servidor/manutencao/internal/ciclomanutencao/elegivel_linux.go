// Coordena a troca exclusiva do app após um novo backup externo recuperado.
package ciclomanutencao

import (
	"context"
	"crypto/ed25519"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"syscall"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/agenda"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/atualizacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/runtimecompose"
)

// PedidoElegivel reúne insumos imutáveis do provisionador, não da release.
// A adoção de origem também define a trava, o journal e a janela da troca.
type PedidoElegivel struct {
	Modo            rotina.Modo
	Recuperacao     rotina.AdocaoRecuperacao
	Dropbox         *espelho.Dropbox
	Atualizacao     atualizacao.Pedido
	Compose         runtimecompose.Configuracao
	HistoricoAgenda agenda.Historico
}

type Etapa string

const (
	VerificarBackup      Etapa = "backup"
	VerificarRecuperacao Etapa = "recuperacao"
	VerificarAtualizacao Etapa = "atualizacao"
)

// VinculoElegivel identifica o pedido inteiro e, após o backup, o conjunto
// exato confirmado. Os hashes são expectativas para conferência, não uma
// declaração de autoridade. A evidência da recuperação só aparece na troca.
type VinculoElegivel struct {
	Etapa                                   Etapa
	Geracao                                 geracoes.Manifesto
	Modo                                    rotina.Modo
	Recuperacao                             rotina.AdocaoRecuperacao
	Troca                                   implantacao.Vinculo
	BancoSHA256                             string
	BaseCopia, ReciboSHA256, CatalogoSHA256 string
	Recuperada                              execucao.Evidencia
}

// AutoridadeElegivel pertence ao provisionador confiável. Conferir é somente
// leitura, sob ambas as travas. Deve vincular o pedido à adoção vigente e ao
// banco exato da troca, preservar a continuidade do journal e excluir outros
// escritores. Deve confirmar os hashes esperados no journal e no catálogo
// protegido, conferir a recuperação exata na troca e preservar os pins e
// recursos físicos inclusive entre as três aquisições e até o desfecho final.
// ObservarRecuperacao compara o banco descartável com uma referência independente.
type AutoridadeElegivel struct {
	Conferir            func(context.Context, VinculoElegivel) error
	ObservarRecuperacao rotina.ObservarRecuperacao
}

type ResultadoElegivel struct {
	Geracao     geracoes.Manifesto
	Backup      rotina.Resultado
	Recuperacao execucao.Evidencia
	Atualizacao implantacao.Resultado
}

// ExecutarElegivel não concilia, retenta ou faz fallback. Uma recusa de
// atualização não invalida um backup ou uma recuperação já confirmados.
func ExecutarElegivel(ctx context.Context, s *geracoes.Supervisor, p PedidoElegivel, a AutoridadeElegivel) (ResultadoElegivel, error) {
	if a.Conferir == nil || a.ObservarRecuperacao == nil {
		return ResultadoElegivel{}, rotina.ErrAutoridade
	}
	var r ResultadoElegivel
	err := s.SobAtivaDiagnosticada(ctx, func(ctx context.Context, m geracoes.Manifesto) error {
		r.Geracao = m
		v, motivo := elegibilidade(p)
		if motivo != "" {
			r.Atualizacao = implantacao.Resultado{Estado: implantacao.Deferido, Motivo: motivo}
			return nil
		}
		return executarElegivel(ctx, p, a, v, &r)
	})
	return r, err
}

func elegibilidade(p PedidoElegivel) (implantacao.Vinculo, string) {
	at := p.Atualizacao
	if at.Transicao != nil {
		return implantacao.Vinculo{}, "ddl_fora_do_ciclo"
	}
	plano, err := implantacao.Preparar(at.Modelos)
	if err != nil {
		return implantacao.Vinculo{}, "compose_fora_da_troca_exclusiva"
	}
	v := plano.Dados()
	t := at.Troca
	if t.MigracoesBase.Revisao != v.Base || t.MigracoesAlvo.Revisao != v.Alvo || t.MigracoesAlvo.PrimeiroPai != v.Base {
		return implantacao.Vinculo{}, "inventario_fora_do_plano"
	}
	if d := lote.Classificar(t.MigracoesBase, t.MigracoesAlvo, at.HistoricoBanco); d.Classe != lote.SemMigracoesNovas {
		return implantacao.Vinculo{}, string(d.Classe)
	}
	return v, ""
}

var digestElegivel = regexp.MustCompile(`^[0-9a-f]{64}$`)
var errPartidaAdiada = errors.New("agenda não permite a partida da fase")

func executarElegivel(ctx context.Context, p PedidoElegivel, a AutoridadeElegivel, v implantacao.Vinculo, r *ResultadoElegivel) error {
	origem := p.Recuperacao.Origem
	destino := p.Recuperacao.Banco
	troca := p.Atualizacao.Troca
	q := troca.Qualificacao
	if (p.Modo != rotina.Agendado && p.Modo != rotina.Manual) ||
		!digestElegivel.MatchString(origem.Alvo) || troca.AlvoOperacional != origem.Alvo ||
		!digestElegivel.MatchString(origem.AncoraQualificacaoSHA256) || !digestElegivel.MatchString(troca.Identidade.Banco) ||
		p.Compose.Executor == nil || len(p.Compose.Prova) == 0 || len(p.Compose.Assinatura) != ed25519.SignatureSize || len(p.Compose.Chave) != ed25519.PublicKeySize ||
		len(q.Pacote.Manifesto) == 0 || len(q.Pacote.Assinatura) != ed25519.SignatureSize || len(q.Politica.ChavePublica) != ed25519.PublicKeySize ||
		!p.Dropbox.ConfereAdocao(origem.Dropbox) ||
		destino.Cluster == "" || destino.Cluster == origem.Banco.Cluster || destino.Socket == origem.Banco.Socket ||
		p.Recuperacao.DiretorioEstagio == "" || p.Recuperacao.ChaveiroRecuperacao == "" ||
		p.Recuperacao.Age != (rotina.CifraRecuperacaoAge{}) {
		return rotina.ErrAutoridade
	}
	h := p.HistoricoAgenda
	h.Pausada = h.Pausada || origem.Pausada
	decidir := func() agenda.Decisao { return agenda.Decidir(origem.Janela, time.Now(), h) }
	deferir := func(d agenda.Decisao) {
		r.Atualizacao = implantacao.Resultado{Estado: implantacao.Deferido, Motivo: string(d)}
	}
	if d := decidir(); d != agenda.Executar {
		deferir(d)
		return nil
	}
	pins, err := fixarRecursos(origem)
	if err != nil {
		return err
	}
	defer pins.fechar()
	vinculo := VinculoElegivel{Etapa: VerificarBackup, Geracao: r.Geracao, Modo: p.Modo, Recuperacao: p.Recuperacao, Troca: v, BancoSHA256: troca.Identidade.Banco}
	conferir := func(ctx context.Context) error {
		if ctx.Err() != nil || !pins.conferem() || a.Conferir(ctx, vinculo) != nil || !pins.conferem() {
			return rotina.ErrAutoridade
		}
		return ctx.Err()
	}
	var bloqueio agenda.Decisao
	partida := func(ctx context.Context) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		if d := decidir(); d != agenda.Executar {
			bloqueio = d
			return errPartidaAdiada
		}
		return nil
	}
	erroFase := func(err error) error {
		// Uma recusa após a intenção não equivale a adiar sem pendência.
		if !errors.Is(err, execucao.ErrIncerta) && errors.Is(err, errPartidaAdiada) {
			deferir(bloqueio)
			return nil
		}
		return err
	}
	r.Backup, err = rotina.ExecutarComDropboxAutorizado(ctx, p.Modo, origem, func(ctx context.Context, observada rotina.Adocao) error {
		if observada != origem {
			return rotina.ErrAutoridade
		}
		return conferir(ctx)
	}, p.Dropbox, partida)
	if err != nil {
		return erroFase(err)
	}
	if r.Backup.Decisao != agenda.Executar {
		deferir(r.Backup.Decisao)
		return nil
	}
	c := r.Backup.CatalogoDropbox
	if c == nil || c.Conjunto != r.Backup.Conjunto || c.Conjunto.Base == "" || !digestElegivel.MatchString(c.Conjunto.ReciboSHA256) {
		return rotina.ErrAutoridade
	}
	vinculo.Etapa = VerificarRecuperacao
	vinculo.BaseCopia, vinculo.ReciboSHA256, vinculo.CatalogoSHA256 = c.Conjunto.Base, c.Conjunto.ReciboSHA256, c.SHA256(origem)
	r.Recuperacao, err = rotina.RestaurarDropboxAutorizado(ctx, p.Recuperacao, *c, vinculo.CatalogoSHA256, p.Dropbox,
		func(ctx context.Context, observada rotina.AdocaoRecuperacao, catalogo string) error {
			if observada != p.Recuperacao || catalogo != vinculo.CatalogoSHA256 {
				return rotina.ErrAutoridade
			}
			return conferir(ctx)
		}, a.ObservarRecuperacao, partida)
	if err != nil {
		return erroFase(err)
	}
	if r.Recuperacao.Desfecho != execucao.Aplicado || !digestElegivel.MatchString(r.Recuperacao.IntencaoSHA256) || !digestElegivel.MatchString(r.Recuperacao.ProvaSHA256) {
		return execucao.ErrIncerta
	}
	vinculo.Etapa, vinculo.Recuperada = VerificarAtualizacao, r.Recuperacao
	p.Compose.Executor = executorConferido{Executor: p.Compose.Executor, conferir: conferir}
	r.Atualizacao = atualizacao.Executar(ctx, p.Atualizacao, atualizacao.Adocao{Janela: origem.Janela, HistoricoAgenda: h, Motor: execucao.Configuracao{
		Alvo: origem.Alvo, RaizTrava: origem.RaizTrava, RaizJournal: origem.RaizJournal, AncoraQualificacaoSHA256: origem.AncoraQualificacaoSHA256,
		ConferirLegado: func(ctx context.Context) (string, error) { return origem.Alvo, conferir(ctx) },
	}}, p.Compose)
	return nil
}

type executorConferido struct {
	runtimecompose.Executor
	conferir func(context.Context) error
}

// O runtime volta a conferir o socket antes do retrato final. Revalida a
// autoridade também nessa fase, sem reabrir a janela exigida só para partir.
func (e executorConferido) ConferirSocket(ctx context.Context, p observador.SocketEsperado) error {
	if err := e.conferir(ctx); err != nil {
		return err
	}
	return e.Executor.ConferirSocket(ctx, p)
}

type recurso struct {
	arquivo *os.File
	info    os.FileInfo
}

type recursos []recurso

// Os motores adquirem o flock em sequência. Os descritores aqui só pinam os
// inodes, sem reentrar no flock nem aceitar outro inode entre as fases.
func fixarRecursos(a rotina.Adocao) (recursos, error) {
	const oPath = 0x200000 // O_PATH do Linux.
	var pins recursos
	for _, caminho := range []string{a.RaizTrava, a.RaizJournal, filepath.Join(a.RaizTrava, "operacoes-"+a.Alvo+".lock")} {
		if !filepath.IsAbs(caminho) || filepath.Clean(caminho) != caminho || caminho == "/" {
			pins.fechar()
			return nil, execucao.ErrConfiguracao
		}
		f, err := os.OpenFile(caminho, oPath|syscall.O_NOFOLLOW, 0)
		if err != nil {
			pins.fechar()
			return nil, rotina.ErrAutoridade
		}
		i, err := f.Stat()
		if err != nil {
			_ = f.Close()
			pins.fechar()
			return nil, rotina.ErrAutoridade
		}
		pins = append(pins, recurso{f, i})
	}
	return pins, nil
}

func (p recursos) conferem() bool {
	for _, pin := range p {
		atual, err := os.Lstat(pin.arquivo.Name())
		if err != nil || !os.SameFile(pin.info, atual) {
			return false
		}
	}
	return true
}

func (p recursos) fechar() {
	for _, pin := range p {
		_ = pin.arquivo.Close()
	}
}
