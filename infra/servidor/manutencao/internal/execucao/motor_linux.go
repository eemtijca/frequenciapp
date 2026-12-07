// Coordena uma tentativa de manutenção e a verificação independente do seu desfecho.
package execucao

import (
	"context"
	"errors"
	"io"
	"os"
	"strings"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracao/recuperacao"
)

var (
	ErrConfiguracao = errors.New("configuração do motor inválida")
	ErrTrava        = errors.New("trava operacional inválida")
	ErrOcupado      = errors.New("outra operação detém a trava operacional")
	ErrLegado       = errors.New("alvo ou estado legado não confirmado")
	ErrJournal      = errors.New("journal do motor inválido ou indisponível")
	ErrIncerta      = errors.New("operação pendente de evidência conclusiva")
	ErrPendente     = errors.New("já existe intenção pendente no journal")
	ErrSemPendencia = errors.New("nenhuma operação pendente")
	ErrQualificacao = errors.New("qualificação da atualização não confirmada")
)

type Acao string

const (
	BackupBanco          Acao = "backup-banco"
	Restaurar            Acao = "restaurar"
	Reter                Acao = "retencao"
	Atualizar            Acao = "atualizar"
	Migrar               Acao = "migrar"
	AtualizarComMigracao Acao = "atualizar-com-migracao"
)

type Pedido struct {
	Acao        Acao   `json:"acao"`
	PlanoSHA256 string `json:"planoSha256"`
}

type Tentativa struct {
	Operacao       string
	Alvo           string
	Pedido         Pedido
	IntencaoSHA256 string
	Qualificacao   ConsumoQualificacao
	Backup         recuperacao.Vinculo
}

type Desfecho string

const (
	Aplicado  Desfecho = "aplicado"
	SemEfeito Desfecho = "sem-efeito"
)

type Evidencia struct {
	IntencaoSHA256 string   `json:"intencaoSha256"`
	Desfecho       Desfecho `json:"desfecho"`
	ProvaSHA256    string   `json:"provaSha256"`
}

// Observar deve conferir o estado efetivo e a quiescência da tentativa de forma
// independente, sem mutações. Dúvida, ausência de prova ou erro não são desfechos.
type Observar func(context.Context, Tentativa) (Evidencia, error)

// ComCustodia fornece a observação e a releitura do pin da tentativa. Deve
// manter a trava do pin durante toda a chamada síncrona de uso, inclusive fsync.
type ComCustodia func(ctx context.Context, t Tentativa, uso func(Observar, func() error) error) error

// Aplicar é síncrono; seu retorno não comprova que o efeito foi aplicado.
type Aplicar func(context.Context, Tentativa) error

// AutorizarEAplicar confere a autoridade atual e chama o efeito imediatamente,
// de forma síncrona. Só pode ser usado uma vez pelo aplicador da mesma tentativa.
type AutorizarEAplicar func(efeito func() error) error

// GuardasCompostas exige a mesma autoridade antes da migração e da partida.
// A partida continua de uso único, ao contrário da conferência de escrita.
type GuardasCompostas struct {
	ConferirEscrita func(context.Context) error
	Partir          AutorizarEAplicar
}

// OperacaoPreparada vincula os efeitos e a sua verificação ao pedido persistido.
type OperacaoPreparada struct {
	Pedido               Pedido
	Aplicar              Aplicar
	AplicarComAutoridade func(context.Context, Tentativa, GuardasCompostas) error
	Observar             Observar
	ComCustodia          ComCustodia
	// ConferirAntesDaIntencao pode recusar a publicação sem deixar pendência.
	// É somente leitura e roda sob a trava, após reconferir a autoridade.
	ConferirAntesDaIntencao func() error
}

// TravaExterna permite que o candidato use uma trava adquirida e mantida
// por um processo custodiante. O executor não recebe o descritor da trava.
type TravaExterna interface {
	Adquirir(context.Context) (io.Closer, error)
	Conferir(context.Context) error
}

type Configuracao struct {
	Alvo        string
	RaizTrava   string
	RaizJournal string
	// Fixada na adoção. O motor não inicializa nem recria a âncora.
	AncoraQualificacaoSHA256 string
	// Pin da chave pública do custodiante, fixado fora da prova recebida.
	// Vazio mantém a conciliação composta desabilitada.
	ChaveEncerramentoCompostoSHA256 string
	// ConferirLegado retorna o alvo efetivamente observado, apenas se os
	// marcadores, o journal legado e a autoridade vigente permitirem continuar.
	// É obrigatório, somente leitura e chamado com a trava adquirida.
	ConferirLegado func(context.Context) (string, error)
	// TravaExterna vazio mantém o flock local histórico.
	TravaExterna TravaExterna
	// JournalCompartilhado aceita journal 0750 para leitura do custodiante.
	JournalCompartilhado bool
	// EscritorJournal vazio mantém a escrita local histórica. No candidato é
	// o lançador privilegiado quem publica intenção e desfecho.
	EscritorJournal EscritorJournal
}

type Motor struct {
	cfg         Configuracao
	trava       trava
	raizJournal os.FileInfo
}

func Abrir(cfg Configuracao) (*Motor, error) {
	if !hashValido(cfg.Alvo) || !caminhoCanonico(cfg.RaizTrava) || !caminhoCanonico(cfg.RaizJournal) || cfg.ConferirLegado == nil ||
		(cfg.AncoraQualificacaoSHA256 != "" && !hashValido(cfg.AncoraQualificacaoSHA256)) ||
		(cfg.ChaveEncerramentoCompostoSHA256 != "" && !hashValido(cfg.ChaveEncerramentoCompostoSHA256)) ||
		strings.HasPrefix(cfg.RaizTrava+"/", cfg.RaizJournal+"/") || strings.HasPrefix(cfg.RaizJournal+"/", cfg.RaizTrava+"/") {
		return nil, ErrConfiguracao
	}
	var t trava
	var err error
	if cfg.TravaExterna == nil {
		t, err = conhecerTrava(cfg.RaizTrava, cfg.Alvo)
		if err != nil {
			return nil, err
		}
	}
	r, info, err := abrirRaizPrivadaCom(cfg.RaizJournal, cfg.JournalCompartilhado)
	if err != nil {
		return nil, ErrJournal
	}
	r.Close()
	if cfg.TravaExterna == nil && os.SameFile(t.raiz, info) {
		return nil, ErrConfiguracao
	}
	return &Motor{cfg: cfg, trava: t, raizJournal: info}, nil
}

func hashValido(s string) bool { return len(s) == 64 && strings.Trim(s, "0123456789abcdef") == "" }

func (p Pedido) valido() bool {
	switch p.Acao {
	case BackupBanco, Restaurar, Reter, Atualizar, Migrar, AtualizarComMigracao:
		return hashValido(p.PlanoSHA256)
	}
	return false
}

func (m *Motor) abrirJournal() (*os.Root, error) {
	r, info, err := abrirRaizPrivadaCom(m.cfg.RaizJournal, m.cfg.JournalCompartilhado)
	if err != nil {
		return nil, ErrJournal
	}
	if !os.SameFile(info, m.raizJournal) {
		r.Close()
		return nil, ErrJournal
	}
	return r, nil
}

func (m *Motor) conferirContinuidade(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if m.cfg.TravaExterna != nil {
		if err := m.cfg.TravaExterna.Conferir(ctx); err != nil {
			return ErrTrava
		}
	} else if err := m.trava.conferir(); err != nil {
		return err
	}
	r, err := m.abrirJournal()
	if err != nil {
		return err
	}
	return r.Close()
}

func (m *Motor) trancado(ctx context.Context, op func(journal, estadoJournal) (Evidencia, error)) (Evidencia, error) {
	return m.trancadoComAdocao(ctx, nil, op)
}

func (m *Motor) trancadoComAdocao(ctx context.Context, adotada *IdentidadeArquivo, op func(journal, estadoJournal) (Evidencia, error)) (Evidencia, error) {
	var f *os.File
	var fechar io.Closer
	var err error
	if m.cfg.TravaExterna != nil {
		fechar, err = m.cfg.TravaExterna.Adquirir(ctx)
	} else {
		f, err = m.trava.adquirir(ctx)
		fechar = f
	}
	if err != nil {
		if fechar != nil {
			_ = fechar.Close()
		}
		return Evidencia{}, err
	}
	if fechar == nil {
		return Evidencia{}, ErrTrava
	}
	defer fechar.Close()
	if adotada != nil {
		if f == nil {
			return Evidencia{}, ErrTrava
		}
		i, err := f.Stat()
		if err != nil || identidade(i) != *adotada || !arquivoPrivado(i) {
			return Evidencia{}, ErrTrava
		}
	}
	if err := ctx.Err(); err != nil {
		return Evidencia{}, err
	}
	if alvo, err := m.cfg.ConferirLegado(ctx); err != nil || alvo != m.cfg.Alvo {
		return Evidencia{}, ErrLegado
	}
	if m.cfg.TravaExterna != nil {
		if err := m.cfg.TravaExterna.Conferir(ctx); err != nil {
			return Evidencia{}, ErrTrava
		}
	} else if err := m.trava.conferir(); err != nil {
		return Evidencia{}, err
	}
	if err := ctx.Err(); err != nil {
		return Evidencia{}, err
	}
	r, err := m.abrirJournal()
	if err != nil {
		return Evidencia{}, err
	}
	defer r.Close()
	j := journal{raiz: r, alvo: m.cfg.Alvo, ancora: m.cfg.AncoraQualificacaoSHA256, compartilhado: m.cfg.JournalCompartilhado, escritor: m.cfg.EscritorJournal}
	j.contextoRetrato = ctx // Limita a leitura operacional sem dispensar o fsync.
	estado, err := j.lerEstado(nil)
	if err != nil {
		return Evidencia{}, err
	}
	return op(j, estado)
}

func (m *Motor) Executar(ctx context.Context, pedido Pedido, aplicar Aplicar, observar Observar) (Evidencia, error) {
	if m == nil || !pedido.valido() || aplicar == nil || observar == nil {
		return Evidencia{}, ErrConfiguracao
	}
	return m.ExecutarPreparado(ctx, m.cfg.Alvo, func(context.Context) (OperacaoPreparada, error) {
		return OperacaoPreparada{Pedido: pedido, Aplicar: aplicar, Observar: observar}, nil
	})
}

// ExecutarPreparado prepara sem mutação sob a trava do alvo, após conferir a
// autoridade legada e a ausência de pendência. Uma recusa de preparo não escreve
// intenção. Somente o motor grava a intenção e chama o aplicador e o observacao.
func (m *Motor) ExecutarPreparado(ctx context.Context, alvo string, preparar func(context.Context) (OperacaoPreparada, error)) (Evidencia, error) {
	if preparar == nil {
		return Evidencia{}, ErrConfiguracao
	}
	return m.executar(ctx, alvo, nil, func(ctx context.Context) (OperacaoPreparada, ExpectativaQualificacao, recuperacao.Comprovada, error) {
		op, err := preparar(ctx)
		return op, ExpectativaQualificacao{}, recuperacao.Comprovada{}, err
	})
}

func (m *Motor) executar(ctx context.Context, alvo string, prova *provaQualificacao, preparar prepararOperacao) (Evidencia, error) {
	if ctx == nil || m == nil || !hashValido(alvo) || m.cfg.Alvo != alvo || preparar == nil {
		return Evidencia{}, ErrConfiguracao
	}
	return m.trancado(ctx, func(j journal, estado estadoJournal) (Evidencia, error) {
		if err := estado.exigirVaga(); err != nil {
			return Evidencia{}, err
		}
		if prova != nil && j.ancora == "" {
			return Evidencia{}, ErrQualificacao
		}
		if err := m.conferirContinuidade(ctx); err != nil {
			return Evidencia{}, err
		}
		op, esperado, comprovada, err := preparar(ctx)
		if err != nil {
			return Evidencia{}, err
		}
		composta := op.Pedido.Acao == AtualizarComMigracao
		if !op.Pedido.valido() || composta != (op.AplicarComAutoridade != nil) || composta != (op.ComCustodia != nil) ||
			composta == (op.Aplicar != nil) || composta == (op.Observar != nil) {
			return Evidencia{}, ErrConfiguracao
		}
		if err := m.conferirContinuidade(ctx); err != nil {
			return Evidencia{}, err
		}
		var consumo *ConsumoQualificacao
		var backup *recuperacao.Vinculo
		var validade vigencia
		aplicacao := ctx
		if prova != nil {
			if op.Pedido.Acao != prova.acao {
				return Evidencia{}, ErrConfiguracao
			}
			if prova.acao.requerBackup() {
				v := comprovada.Vinculo(alvo, esperado.Vinculo.Base)
				if !v.Valido() || v.DumpSHA256 != esperado.Vinculo.BackupSHA256 || esperado.Vinculo.PlanoSHA256 != op.Pedido.PlanoSHA256 {
					return Evidencia{}, ErrQualificacao
				}
				backup = &v
			}
			var registro ConsumoQualificacao
			registro, validade, err = j.qualificar(*prova, esperado, estado.ultimo)
			if err != nil {
				return Evidencia{}, err
			}
			consumo = &registro
			var cancelar context.CancelFunc
			aplicacao, cancelar = context.WithDeadline(ctx, validade.fim)
			defer cancelar()
			if aplicacao.Err() != nil {
				return Evidencia{}, ErrQualificacao
			}
		} else if op.Pedido.Acao.requerBackup() || (j.ancora != "" && op.Pedido.Acao == Atualizar) {
			return Evidencia{}, ErrQualificacao
		}
		t, bytesIntencao, err := j.prepararIntencao(op.Pedido, consumo, backup)
		if err != nil {
			return Evidencia{}, err
		}
		if m.cfg.ConferirLegado != nil {
			// O preparo pode demorar. Revogação antes da intenção não deixa
			// pendência em nenhum modo, inclusive no backup manual.
			if observado, err := m.cfg.ConferirLegado(aplicacao); err != nil || observado != alvo {
				return Evidencia{}, ErrLegado
			}
			if err := m.conferirContinuidade(ctx); err != nil {
				return Evidencia{}, err
			}
		}
		if op.ConferirAntesDaIntencao != nil {
			if err := op.ConferirAntesDaIntencao(); err != nil {
				return Evidencia{}, err
			}
		}
		if prova != nil && (aplicacao.Err() != nil || !validade.ativa()) {
			return Evidencia{}, ErrQualificacao
		}
		if err := j.publicarIntencao(t, bytesIntencao); err != nil {
			return Evidencia{}, errors.Join(ErrIncerta, err)
		}
		if err := m.conferirContinuidade(aplicacao); err != nil {
			return Evidencia{}, errors.Join(ErrIncerta, err)
		}
		if consumo != nil && !validade.ativa() {
			return Evidencia{}, ErrIncerta
		}
		if composta {
			if err := m.conferirAutoridade(aplicacao, j, t); err != nil || !validade.ativa() {
				return Evidencia{}, ErrIncerta
			}
			return sobCustodia(aplicacao, t, op.ComCustodia, func(observar Observar, conferirPin func() error) (Evidencia, error) {
				if err := m.aplicarComAutoridade(aplicacao, j, t, validade, op, conferirPin); err != nil || aplicacao.Err() != nil {
					return Evidencia{}, ErrIncerta
				}
				return m.concluirComposto(ctx, j, t, observar, conferirPin)
			})
		}
		if err := op.Aplicar(aplicacao, t); err != nil || aplicacao.Err() != nil {
			return Evidencia{}, ErrIncerta
		}
		return m.concluir(ctx, j, t, op.Observar)
	})
}

func (m *Motor) conferirAutoridade(ctx context.Context, j journal, t Tentativa) error {
	return m.conferirAutoridadeAberto(ctx, j, t)
}

func (m *Motor) conferirAutoridadeAberto(ctx context.Context, j journal, t Tentativa) error {
	if err := m.conferirContinuidade(ctx); err != nil {
		return err
	}
	// Releitura somente de observação, sem sincronizar nem concluir a intenção.
	j.retrato = true
	j.contextoRetrato = ctx
	estado, err := j.lerEstado(nil)
	// A tentativa qualificada precisa ser também o último elo de consumo.
	// Uma ação simples sem qualificação só precisa ser a pendência corrente.
	if err != nil || estado.pendente != t || (t.Qualificacao != (ConsumoQualificacao{}) && estado.ultimo != t) {
		return ErrJournal
	}
	if alvo, err := m.cfg.ConferirLegado(ctx); err != nil || alvo != t.Alvo {
		return ErrLegado
	}
	return m.conferirContinuidade(ctx)
}

// ConferirAutoridade revalida a tentativa e a autoridade legada sob a trava já
// adquirida. É próprio para Aplicar e para a guarda anterior ao COMMIT; não
// readquire a trava.
func (m *Motor) ConferirAutoridade(ctx context.Context, t Tentativa) error {
	if m == nil || ctx == nil || ctx.Err() != nil || t.Alvo != m.cfg.Alvo {
		return ErrConfiguracao
	}
	if m.cfg.TravaExterna != nil {
		if err := m.cfg.TravaExterna.Conferir(ctx); err != nil {
			return ErrTrava
		}
	} else if err := m.trava.conferir(); err != nil {
		return err
	}
	r, err := m.abrirJournal()
	if err != nil {
		return err
	}
	defer r.Close()
	j := journal{raiz: r, alvo: m.cfg.Alvo, ancora: m.cfg.AncoraQualificacaoSHA256, compartilhado: m.cfg.JournalCompartilhado, escritor: m.cfg.EscritorJournal}
	return m.conferirAutoridadeAberto(ctx, j, t)
}

func (m *Motor) aplicarComAutoridade(ctx context.Context, j journal, t Tentativa, validade vigencia, op OperacaoPreparada, conferirPin func() error) error {
	ctx, cancelar := context.WithCancel(ctx)
	defer cancelar()
	conferir := func(ctx context.Context) error {
		if ctx.Err() != nil || !validade.ativa() {
			return ErrIncerta
		}
		if err := conferirPin(); err != nil {
			return err
		}
		if err := m.conferirAutoridade(ctx, j, t); err != nil {
			return err
		}
		if ctx.Err() != nil || !validade.ativa() {
			return ErrIncerta
		}
		return nil
	}
	usada, efetuada := false, false
	partir := func(efeito func() error) error {
		if usada {
			return ErrIncerta
		}
		usada = true
		if efeito == nil {
			return ErrIncerta
		}
		if err := conferir(ctx); err != nil {
			return err
		}
		errEfeito := efeito()
		efetuada = errEfeito == nil
		return errEfeito
	}
	err := op.AplicarComAutoridade(ctx, t, GuardasCompostas{ConferirEscrita: conferir, Partir: partir})
	if !efetuada {
		return ErrIncerta
	}
	return err
}

// Retomar só registra o desfecho da tentativa pendente. Não tem acesso a um
// aplicador, mesmo quando a evidência comprova que não houve efeito.
func (m *Motor) Retomar(ctx context.Context, observar Observar) (Evidencia, error) {
	if ctx == nil || m == nil || observar == nil {
		return Evidencia{}, ErrConfiguracao
	}
	return m.trancado(ctx, func(j journal, estado estadoJournal) (Evidencia, error) {
		pendente := estado.pendente
		if pendente.Operacao == "" {
			return Evidencia{}, ErrSemPendencia
		}
		if pendente.Pedido.Acao.requerBackup() {
			return Evidencia{}, ErrIncerta
		}
		return m.concluir(ctx, j, pendente, observar)
	})
}

func (m *Motor) concluir(ctx context.Context, j journal, t Tentativa, observar Observar) (Evidencia, error) {
	var conferir func() error
	if t.Pedido.Acao == Atualizar && t.Qualificacao != (ConsumoQualificacao{}) {
		conferir = func() error { return m.conferirAutoridade(ctx, j, t) }
	}
	return m.publicarDesfecho(ctx, j, t, observar, conferir)
}

func (m *Motor) concluirComposto(ctx context.Context, j journal, t Tentativa, observar Observar, conferirPin func() error) (Evidencia, error) {
	return m.publicarDesfecho(ctx, j, t, observar, func() error {
		if err := conferirPin(); err != nil {
			return err
		}
		return m.conferirAutoridade(ctx, j, t)
	})
}

func (m *Motor) publicarDesfecho(ctx context.Context, j journal, t Tentativa, observar Observar, conferir func() error) (Evidencia, error) {
	if err := m.conferirContinuidade(ctx); err != nil {
		return Evidencia{}, errors.Join(ErrIncerta, err)
	}
	e, err := observar(ctx, t)
	if err != nil || !e.confirma(t) {
		return Evidencia{}, ErrIncerta
	}
	if err := m.conferirContinuidade(ctx); err != nil {
		return Evidencia{}, errors.Join(ErrIncerta, err)
	}
	if err := j.concluir(t, e, conferir); err != nil {
		return Evidencia{}, errors.Join(ErrIncerta, err)
	}
	return e, nil
}

// O motor não considera sucesso uma custódia que não chamou a operação.
func sobCustodia(ctx context.Context, t Tentativa, custodiar ComCustodia, usar func(Observar, func() error) (Evidencia, error)) (Evidencia, error) {
	var e Evidencia
	errUso := ErrIncerta
	usada := false
	err := custodiar(ctx, t, func(observar Observar, conferirPin func() error) error {
		if usada || observar == nil || conferirPin == nil {
			return ErrIncerta
		}
		usada = true
		e, errUso = usar(observar, conferirPin)
		return errUso
	})
	if err != nil || errUso != nil {
		return Evidencia{}, errors.Join(ErrIncerta, err, errUso)
	}
	return e, nil
}
