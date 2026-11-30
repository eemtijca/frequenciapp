// Vincula o expurgo plano à trava adotada e à intenção durável do motor.
package execucao

import (
	"context"
	"errors"
	"os"
)

// OrigemRetencao identifica o journal e o inode da trava comuns cadastrados
// antes da operação. Não pode ser preenchida pela descoberta do motor.
type OrigemRetencao struct {
	RaizTrava, RaizJournal, AncoraSHA256 string
	Trava                                IdentidadeArquivo
}

// EtapaRetencao distingue cada tipo de escrita do expurgo plano.
type EtapaRetencao uint8

const (
	GravarIntencaoRetencao EtapaRetencao = iota + 1
	CriarQuarentenaRetencao
	MoverMembroRetencao
	ExcluirMembroRetencao
	RemoverQuarentenaRetencao
	GravarDesfechoRetencao
)

// FronteiraRetencao identifica uma escrita. Membro é a posição, a partir de
// um, na intenção vinculada ao plano; vale zero nas outras etapas.
type FronteiraRetencao struct {
	Etapa  EtapaRetencao
	Membro uint8
}

// RetencaoPreparada mantém o efeito sob a guarda da mesma tentativa. Confirmar
// usa uma decisão síncrona e conjunta das autoridades do motor e do expurgo.
// O aplicador chama a guarda após as releituras e antes de cada escrita.
type RetencaoPreparada struct {
	PlanoSHA256     string
	ConferirRetrato func() error
	Confirmar       func(context.Context, FronteiraRetencao, Tentativa) error
	ConferirFisico  func(Tentativa) error
	Aplicar         func(context.Context, Tentativa, func(FronteiraRetencao) error) error
	Observar        Observar
}

// ExecutarRetencaoAdotada prepara e executa somente uma retenção, sem retomar
// tentativas. A mesma trava permanece adquirida até o fsync do desfecho.
func (m *Motor) ExecutarRetencaoAdotada(ctx context.Context, alvo string, origem OrigemRetencao, preparar func(context.Context) (RetencaoPreparada, error)) (Evidencia, error) {
	if ctx == nil || m == nil || preparar == nil || alvo != m.cfg.Alvo || origem.RaizTrava != m.cfg.RaizTrava ||
		origem.RaizJournal != m.cfg.RaizJournal || origem.AncoraSHA256 != m.cfg.AncoraQualificacaoSHA256 {
		return Evidencia{}, ErrConfiguracao
	}
	if origem.Trava.Ino == 0 || identidade(m.trava.arquivo) != origem.Trava {
		return Evidencia{}, ErrTrava
	}
	return m.trancadoComAdocao(ctx, &origem.Trava, func(j journal, estado estadoJournal) (Evidencia, error) {
		if estado.pendente.Operacao != "" {
			return Evidencia{}, errors.Join(ErrIncerta, ErrPendente)
		}
		// A trava já está adquirida e não será solta antes do desfecho.
		// Uma vaga comporta intenção e desfecho no mesmo diretório.
		if estado.encerradas >= limiteTentativasJournal {
			return Evidencia{}, ErrJournal
		}
		op, err := preparar(ctx)
		if err != nil {
			return Evidencia{}, err
		}
		if !hashValido(op.PlanoSHA256) || op.ConferirRetrato == nil || op.Confirmar == nil ||
			op.ConferirFisico == nil || op.Aplicar == nil || op.Observar == nil {
			return Evidencia{}, ErrConfiguracao
		}
		if err := op.ConferirRetrato(); err != nil {
			return Evidencia{}, err
		}
		t, bytesIntencao, err := j.prepararIntencao(Pedido{Acao: Reter, PlanoSHA256: op.PlanoSHA256}, nil, nil)
		if err != nil {
			return Evidencia{}, err
		}
		if err := m.conferirRetencao(ctx, FronteiraRetencao{Etapa: GravarIntencaoRetencao}, Tentativa{}, op, nil); err != nil {
			return Evidencia{}, err
		}
		if err := op.ConferirFisico(Tentativa{}); err != nil {
			return Evidencia{}, err
		}
		if err := j.publicarIntencao(t, bytesIntencao); err != nil {
			return Evidencia{}, errors.Join(ErrIncerta, err)
		}
		conferirIntencao, err := fixarIntencaoRetencao(j, t)
		if err != nil {
			return Evidencia{}, errors.Join(ErrIncerta, err)
		}
		conferir := func(f FronteiraRetencao) error { return m.conferirRetencao(ctx, f, t, op, conferirIntencao) }
		if err := op.Aplicar(ctx, t, conferir); err != nil {
			return Evidencia{}, errors.Join(ErrIncerta, err)
		}
		return m.publicarDesfecho(ctx, j, t, op.Observar, func() error {
			if err := conferir(FronteiraRetencao{Etapa: GravarDesfechoRetencao}); err != nil {
				return err
			}
			return op.ConferirFisico(t)
		})
	})
}

// Só há uma decisão externa na fronteira. Depois dela, restam apenas guardas
// locais de continuidade, identidade da intenção e prazo.
func (m *Motor) conferirRetencao(ctx context.Context, f FronteiraRetencao, t Tentativa, op RetencaoPreparada, intencao func() error) error {
	if err := m.conferirContinuidade(ctx); err != nil {
		return err
	}
	if intencao != nil {
		if err := intencao(); err != nil {
			return err
		}
	}
	if err := op.Confirmar(ctx, f, t); err != nil {
		return err
	}
	if err := m.conferirContinuidade(ctx); err != nil {
		return err
	}
	if intencao != nil {
		if err := intencao(); err != nil {
			return err
		}
	}
	return ctx.Err()
}

func fixarIntencaoRetencao(j journal, t Tentativa) (func() error, error) {
	pasta, arquivo, err := observarIntencaoRetencao(j, t)
	if err != nil {
		return nil, err
	}
	return func() error {
		p, a, err := observarIntencaoRetencao(j, t)
		if err != nil || !os.SameFile(pasta, p) || !mesmoArquivoPrivado(arquivo, a) {
			return ErrJournal
		}
		return nil
	}, nil
}

func observarIntencaoRetencao(j journal, t Tentativa) (os.FileInfo, os.FileInfo, error) {
	dir, err := j.abrirTentativa(t.Operacao)
	if err != nil {
		return nil, nil, err
	}
	defer dir.Close()
	j.retrato = true // A intenção já foi sincronizada; esta guarda só observa.
	atual, final, err := j.lerTentativa(dir, t.Operacao)
	if err != nil || final || atual != t {
		return nil, nil, ErrJournal
	}
	pasta, err := dir.Stat(".")
	if err != nil {
		return nil, nil, ErrJournal
	}
	arquivo, err := dir.Lstat(nomeIntencao)
	if err != nil || !arquivoPrivado(arquivo) {
		return nil, nil, ErrJournal
	}
	return pasta, arquivo, nil
}
