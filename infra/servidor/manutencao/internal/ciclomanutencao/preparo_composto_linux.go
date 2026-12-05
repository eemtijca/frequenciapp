// Prepara os vínculos do backup recém-restaurado, sem emitir ou consumir qualificação.
package ciclomanutencao

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"slices"
	"strconv"
	"syscall"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/agenda"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional/recuperacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

// PedidoPreparoComposto vem da adoção protegida. Origem e retrato da fonte
// são independentes do catálogo e da recuperação. Plano é o modelo já selado
// pelo provisionador, não uma prova de admissão do lote aditivo.
type PedidoPreparoComposto struct {
	Modo                rotina.Modo
	Recuperacao         rotina.AdocaoRecuperacao
	Dropbox             *espelho.Dropbox
	Plano               implantacao.Plano
	BancoSHA256         string
	Origem              migrador.Identidade
	RetratoOrigemSHA256 string
	HistoricoAgenda     agenda.Historico
}

// MaterialComposto não autoriza efeito. O futuro emissor deve consultar a
// autoridade e confirmar a continuidade e a custódia antes de usar os pins.
// O manifesto contém só nomes, tamanhos, digests e o identificador do destino.
type MaterialComposto struct {
	AlvoOperacional, BancoSHA256, CatalogoSHA256 string
	Geracao                                      geracoes.Manifesto
	Troca                                        implantacao.Vinculo
	Backup                                       recuperacao.Vinculo
	BackupConfirmado, Recuperacao                execucao.Evidencia
	Manifesto                                    espelho.Manifesto
	Testemunho                                   []byte
}

type ResultadoPreparoComposto struct {
	Geracao     geracoes.Manifesto
	Decisao     agenda.Decisao
	Backup      copia.Conjunto
	Recuperacao execucao.Evidencia
	Material    *MaterialComposto
}

// PrepararComposto faz apenas backup e restauração. Não aceita prova assinada,
// sequências, catálogo de entrada, executor de atualização ou callback de
// emissão. Uma recusa final não apaga desfechos já publicados.
func PrepararComposto(ctx context.Context, s *geracoes.Supervisor, p PedidoPreparoComposto, a AutoridadeElegivel) (ResultadoPreparoComposto, error) {
	var r ResultadoPreparoComposto
	if ctx == nil || s == nil || a.Conferir == nil || a.ObservarRecuperacao == nil || !p.origemValida() {
		return r, rotina.ErrAutoridade
	}
	err := s.SobAtivaDiagnosticada(ctx, func(ctx context.Context, m geracoes.Manifesto) error {
		r.Geracao = m
		c := novoPreparoComposto(p, a, m)
		defer func() { c.pins.fechar() }()
		_, err := c.preparar(ctx, &r)
		return err
	})
	if err != nil {
		r.Material = nil
	}
	return r, err
}

func novoPreparoComposto(p PedidoPreparoComposto, a AutoridadeElegivel, m geracoes.Manifesto) *cicloCopia {
	h := p.HistoricoAgenda
	h.Pausada = h.Pausada || p.Recuperacao.Origem.Pausada
	observar := a.ObservarRecuperacao
	a.ObservarRecuperacao = func(ctx context.Context, b copia.Banco, schema string) (string, error) {
		sha, err := observar(ctx, b, schema)
		if err != nil || sha != p.RetratoOrigemSHA256 {
			return "", recuperacao.ErrBackup
		}
		return sha, nil
	}
	return &cicloCopia{dropbox: p.Dropbox, historico: h, autoridade: a, vinculo: VinculoElegivel{
		Etapa: VerificarBackup, Geracao: m, Modo: p.Modo, Recuperacao: p.Recuperacao, Troca: p.Plano.Dados(), BancoSHA256: p.BancoSHA256,
		OrigemComposta: p.Origem, RetratoOrigemSHA256: p.RetratoOrigemSHA256,
	}}
}

func (c *cicloCopia) preparar(ctx context.Context, r *ResultadoPreparoComposto) (conclusaoCopia, error) {
	f, err := c.executar(ctx, func(d agenda.Decisao) { r.Decisao = d })
	r.Backup, r.Recuperacao = f.backup.Conjunto, f.restauracao.Evidencia()
	if r.Decisao == "" {
		r.Decisao = f.backup.Decisao
	}
	if err == nil && r.Recuperacao.Desfecho == execucao.Aplicado {
		r.Material, err = c.prepararMaterial(ctx, f)
	}
	return f, err
}

func (p PedidoPreparoComposto) origemValida() bool {
	a, i, v := p.Recuperacao.Origem, p.Origem, p.Plano.Dados()
	oid := func(s string) bool {
		n, e := strconv.ParseUint(s, 10, 32)
		return e == nil && n != 0 && strconv.FormatUint(n, 10) == s
	}
	return v.Base != "" && v.Alvo != "" && v.Base != v.Alvo && digestElegivel.MatchString(p.BancoSHA256) &&
		i.Cluster != "" && i.Cluster == a.Banco.Cluster && i.Banco != "" && i.Banco == a.Banco.Nome &&
		i.Usuario != "" && i.Usuario == a.Banco.Usuario && i.Schema != "" && i.Schema == a.Schema && oid(i.BancoOID) && oid(i.SchemaOID) &&
		digestElegivel.MatchString(p.RetratoOrigemSHA256)
}

func (c *cicloCopia) prepararMaterial(ctx context.Context, f conclusaoCopia) (*MaterialComposto, error) {
	v := c.vinculo
	a := v.Recuperacao.Origem
	var material *MaterialComposto
	err := c.sobOperacao(ctx, func() error {
		if !c.pins.conferem() {
			return execucao.ErrTrava
		}
		b := f.backup.RegistroDropbox()
		// Confere a vigência antes de abrir o journal e o conjunto local.
		c.vinculo.Etapa, c.vinculo.BackupConfirmado = VerificarEmissaoComposta, b.Evidencia()
		if err := c.conferir(ctx); err != nil {
			return err
		}
		if err := rotina.ConferirRegistrosDropbox(ctx, v.Recuperacao, v.Modo, v.CatalogoSHA256, b, f.restauracao); err != nil {
			return err
		}
		cat := f.backup.CatalogoDropbox
		motor := copia.Motor{}
		m, dump, err := motor.ConferirManifestoComDigestDoDump(a.Banco, a.Schema, a.DiretorioCopia, cat.Conjunto, a.DestinatarioGPG, a.Dropbox.Destino())
		if err != nil || m.Base != cat.Manifesto.Base || m.Destino != cat.Manifesto.Destino || !slices.Equal(m.Membros, cat.Manifesto.Membros) {
			return recuperacao.ErrBackup
		}
		t := recuperacao.Testemunho{Versao: 1, AlvoOperacional: a.Alvo, RevisaoBase: v.Troca.Base, Origem: v.OrigemComposta,
			Conjunto: recuperacao.Conjunto(cat.Conjunto), DumpSHA256: dump, ClusterRestaurado: v.Recuperacao.Banco.Cluster,
			RetratoOrigemSHA256: v.RetratoOrigemSHA256, RetratoRestauradoSHA256: f.restauracao.ObservacaoSHA256(),
		}
		dados, err := json.Marshal(t)
		if err != nil {
			return recuperacao.ErrBackup
		}
		sha := sha256.Sum256(dados)
		backup, err := recuperacao.ConferirTestemunho(ctx, a.Alvo, v.Troca.Base, v.OrigemComposta, recuperacao.Insumos{Testemunho: dados, TestemunhoSHA256: hex.EncodeToString(sha[:])})
		if err != nil {
			return err
		}
		if err := c.conferir(ctx); err != nil {
			return err
		}
		material = &MaterialComposto{AlvoOperacional: a.Alvo, BancoSHA256: v.BancoSHA256, CatalogoSHA256: v.CatalogoSHA256, Geracao: v.Geracao,
			Troca: v.Troca, Backup: backup, BackupConfirmado: b.Evidencia(), Recuperacao: f.restauracao.Evidencia(), Manifesto: m, Testemunho: dados}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return material, nil
}

func (c *cicloCopia) sobOperacao(ctx context.Context, executar func() error) error {
	if len(c.pins) == 0 {
		return execucao.ErrTrava
	}
	trava, ok := c.pins[len(c.pins)-1].info.Sys().(*syscall.Stat_t)
	if !ok {
		return execucao.ErrTrava
	}
	a := c.vinculo.Recuperacao.Origem
	return execucao.ComTravaLeitura(ctx, a.RaizTrava, a.Alvo, execucao.IdentidadeArquivo{Dev: uint64(trava.Dev), Ino: trava.Ino}, executar)
}
