// Verifica e encadeia os consumos de qualificação no journal operacional.
package execucao

import (
	"context"
	"errors"
	"io"
	"os"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional/recuperacao"
)

const nomeAncoraQualificacao = "ancora-qualificacao"

// ConsumoQualificacao vincula os bytes assinados à autorização desta tentativa.
// AnteriorSHA256 aponta para a intenção qualificada anterior ou para a âncora.
type ConsumoQualificacao struct {
	Epoca           uint64 `json:"epoca"`
	Sequencia       uint64 `json:"sequencia"`
	ManifestoSHA256 string `json:"manifestoSha256"`
	AnteriorSHA256  string `json:"anteriorSha256"`
}

func (c ConsumoQualificacao) valido() bool {
	return c.Epoca != 0 && c.Sequencia != 0 && hashValido(c.ManifestoSHA256) && hashValido(c.AnteriorSHA256)
}

func (c ConsumoQualificacao) sucede(antigo ConsumoQualificacao) bool {
	return c.Epoca > antigo.Epoca || (c.Epoca == antigo.Epoca && c.Sequencia > antigo.Sequencia)
}

// ExpectativaQualificacao não admite piso fornecido pelo chamador. Os vínculos
// vêm do plano, dos pins administrativos e da observação sob a trava.
type ExpectativaQualificacao struct {
	Vinculo autoridade.Vinculo
	Lote    autoridade.Lote
}

type prepararOperacao func(context.Context) (OperacaoPreparada, ExpectativaQualificacao, recuperacao.Comprovada, error)

type provaQualificacao struct {
	acao     Acao
	politica autoridade.Politica
	pacote   autoridade.Pacote
}

// ExecutarQualificado verifica o recibo e consome a sequência em uma única
// intenção de atualização, sob a mesma trava que autoriza o aplicador.
func (m *Motor) ExecutarQualificado(ctx context.Context, alvo string, politica autoridade.Politica, pacote autoridade.Pacote,
	preparar func(context.Context) (OperacaoPreparada, ExpectativaQualificacao, error)) (Evidencia, error) {
	if preparar == nil {
		return Evidencia{}, ErrConfiguracao
	}
	return m.executar(ctx, alvo, &provaQualificacao{Atualizar, politica, pacote}, func(ctx context.Context) (OperacaoPreparada, ExpectativaQualificacao, recuperacao.Comprovada, error) {
		op, esperado, err := preparar(ctx)
		return op, esperado, recuperacao.Comprovada{}, err
	})
}

// ExecutarMigracaoQualificada exige a comprovação tipada da recuperação e
// consome a qualificação na mesma intenção, sob a trava operacional.
func (m *Motor) ExecutarMigracaoQualificada(ctx context.Context, alvo string, politica autoridade.Politica, pacote autoridade.Pacote,
	preparar func(context.Context) (OperacaoPreparada, ExpectativaQualificacao, recuperacao.Comprovada, error)) (Evidencia, error) {
	return m.executar(ctx, alvo, &provaQualificacao{Migrar, politica, pacote}, preparar)
}

// ExecutarAtualizacaoComMigracao consome uma prova para o plano composto, não
// para as etapas separadas. Não fornece retomada baseada apenas no banco.
func (m *Motor) ExecutarAtualizacaoComMigracao(ctx context.Context, alvo string, politica autoridade.Politica, pacote autoridade.Pacote,
	preparar func(context.Context) (OperacaoPreparada, ExpectativaQualificacao, recuperacao.Comprovada, error)) (Evidencia, error) {
	return m.executar(ctx, alvo, &provaQualificacao{AtualizarComMigracao, politica, pacote}, preparar)
}

func (a Acao) requerBackup() bool { return a == Migrar || a == AtualizarComMigracao }

// RetomarMigracao só admite o observador depois de recomprovar o backup e o
// plano da pendência. Não recebe aplicador nem revalida vigência para escrever.
func (m *Motor) RetomarMigracao(ctx context.Context, alvo, base, plano string,
	preparar func(context.Context) (recuperacao.Comprovada, Observar, error)) (Evidencia, error) {
	if ctx == nil || m == nil || m.cfg.Alvo != alvo || preparar == nil || !hashValido(plano) {
		return Evidencia{}, ErrConfiguracao
	}
	return m.trancado(ctx, func(j journal, estado estadoJournal) (Evidencia, error) {
		t := estado.pendente
		if t.Operacao == "" {
			return Evidencia{}, ErrSemPendencia
		}
		if t.Pedido != (Pedido{Acao: Migrar, PlanoSHA256: plano}) {
			return Evidencia{}, ErrIncerta
		}
		b, observar, err := preparar(ctx)
		if err != nil || observar == nil || b.Vinculo(alvo, base) != t.Backup {
			return Evidencia{}, errors.Join(ErrIncerta, err)
		}
		return m.concluir(ctx, j, t, observar)
	})
}

func (j journal) conferirAncora() error {
	f, info, err := abrirArquivoPrivado(j.raiz, nomeAncoraQualificacao)
	if j.ancora == "" && errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return ErrJournal
	}
	defer f.Close()
	if j.ancora == "" || info.Size() != 32 {
		return ErrJournal
	}
	b, err := io.ReadAll(io.LimitReader(f, 33))
	if err != nil || len(b) != 32 || digest(b) != j.ancora || (!j.retrato && f.Sync() != nil) {
		return ErrJournal
	}
	return nil
}

// O encadeamento é independente da ordem de leitura dos UUIDs. Uma lacuna,
// bifurcação ou regressão torna o journal ilegível para todas as operações.
func (j journal) ultimoConsumo(elos map[string]Tentativa) (Tentativa, error) {
	var ultimo Tentativa
	anterior := j.ancora
	for range len(elos) {
		if err := j.erroContextoRetrato(); err != nil {
			return Tentativa{}, err
		}
		atual, existe := elos[anterior]
		if !existe || !atual.Qualificacao.sucede(ultimo.Qualificacao) {
			return Tentativa{}, ErrJournal
		}
		ultimo, anterior = atual, atual.IntencaoSHA256
	}
	return ultimo, nil
}

type vigencia struct{ inicio, fim time.Time }

func (v vigencia) ativa() bool {
	agora := time.Now()
	return !agora.Before(v.inicio) && agora.Before(v.fim)
}

func (j journal) qualificar(prova provaQualificacao, e ExpectativaQualificacao, ultimo Tentativa) (ConsumoQualificacao, vigencia, error) {
	var consumo ConsumoQualificacao
	if e.Vinculo.AlvoOperacional != j.alvo || e.Lote.Novas == nil || (len(e.Lote.Novas) != 0) != prova.acao.requerBackup() ||
		prova.politica.Epoca < ultimo.Qualificacao.Epoca {
		return consumo, vigencia{}, ErrQualificacao
	}
	if err := j.conferirAncora(); err != nil {
		return consumo, vigencia{}, err
	}
	piso, anterior := uint64(0), j.ancora
	if ultimo.Operacao != "" {
		anterior = ultimo.IntencaoSHA256
		if prova.politica.Epoca == ultimo.Qualificacao.Epoca {
			piso = ultimo.Qualificacao.Sequencia
		}
	}
	v, err := autoridade.Preparar(prova.politica, autoridade.Esperado{Vinculo: e.Vinculo, Lote: e.Lote, UltimaSequencia: piso})
	if err != nil {
		return consumo, vigencia{}, errors.Join(ErrQualificacao, err)
	}
	a, err := v.Verificar(prova.pacote, time.Now())
	if err != nil {
		return consumo, vigencia{}, errors.Join(ErrQualificacao, err)
	}
	m, sha := a.Dados()
	return ConsumoQualificacao{Epoca: m.Epoca, Sequencia: m.Sequencia, ManifestoSHA256: sha, AnteriorSHA256: anterior},
		vigencia{time.Unix(m.EmitidaEm, 0), time.Unix(m.ExpiraEm, 0)}, nil
}
