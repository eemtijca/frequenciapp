// Liga a projeção selada do app ao lote fixado e ao PostgreSQL conferido.
package implantacao

import (
	"context"

	"slices"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

// Transicao reúne os pins protegidos do PostgreSQL e da recuperação. Os SQLs
// vêm dos mesmos inventários Git usados para calcular a troca, não do recibo.
type Transicao struct {
	Ensaio migracaooperacional.Ensaio
	Plano  migracaooperacional.Plano
}

// RuntimeTransicao confirma, sem autenticar no banco, que o destino da escrita
// coincide fisicamente com o PostgreSQL esperado pela prova administrativa.
type RuntimeTransicao interface {
	Runtime
	ConferirDestinoMigracao(context.Context, migrador.Destino, migrador.Identidade) error
}

// VinculoTransicao calcula a expectativa para o qualificador independente, a
// partir da base adotada e da prova de configuração já autenticada. Não assina
// nem afirma que o ensaio ocorreu. ImplantarComMigracao reconfere a base viva.
func VinculoTransicao(p Pedido, m migracaooperacional.Plano, provaConfiguracaoSHA256 string) (autoridade.Vinculo, error) {
	if !hashValido.MatchString(provaConfiguracaoSHA256) {
		return autoridade.Vinculo{}, execucao.ErrQualificacao
	}
	base := registros(m.Aprovacao.Anteriores)
	if _, err := arquivosTransicao(p, base, m.Aprovacao); err != nil {
		return autoridade.Vinculo{}, err
	}
	antes := Observacao{Identidade: p.Identidade, App: p.AppBase, ImagemCandidataID: p.Evidencia.ImagemAlvoID, Historico: base}
	sha, err := vincularTroca(p, antes, m, provaConfiguracaoSHA256)
	if err != nil {
		return autoridade.Vinculo{}, err
	}
	return m.VinculoAtualizacao(sha), nil
}

func vincularTroca(p Pedido, antes Observacao, m migracaooperacional.Plano, prova string) (string, error) {
	e, err := p.expectativaQualificacao(antes)
	if err != nil || e.Vinculo != m.Vinculo || e.Vinculo.PlanoSHA256 != "" || e.Vinculo.BackupSHA256 != "" {
		return "", execucao.ErrQualificacao
	}
	return hashRegistros(struct {
		Vinculo                 Vinculo
		ProvaConfiguracaoSHA256 string
	}{p.Evidencia.Vinculo, prova}, antes, p.MigracoesBase, p.MigracoesAlvo)
}

// ImplantarComMigracao é uma entrada interna para o recorte descartável. A
// prova de configuração autenticada é distinta da qualificação do plano todo.
func ImplantarComMigracao(ctx context.Context, p Pedido, r RuntimeTransicao, m *execucao.Motor, tr Transicao, provaConfiguracaoSHA256 string) Resultado {
	return implantarComMigracao(ctx, p, r, m, tr, provaConfiguracaoSHA256, nil)
}

// ImplantarComMigracaoAditiva é a entrada explícita de ensaio para primeiro
// pai. Recebe a prova de configuração já autenticada, objetos Git e histórico
// independente; o runtime reconfere a mesma base viva sob a trava do motor.
func ImplantarComMigracaoAditiva(ctx context.Context, p Pedido, r RuntimeTransicao, m *execucao.Motor, tr Transicao,
	provaConfiguracaoSHA256 string, historico []lote.Registro) Resultado {
	p.MigracoesBase.Entradas = slices.Clone(p.MigracoesBase.Entradas)
	p.MigracoesAlvo.Entradas = slices.Clone(p.MigracoesAlvo.Entradas)
	p.Identidade = p.Identidade.retrato()
	tr.Plano.Aprovacao.Anteriores = slices.Clone(tr.Plano.Aprovacao.Anteriores)
	tr.Plano.Aprovacao.Novas = slices.Clone(tr.Plano.Aprovacao.Novas)
	i := primeiroPaiAditivo(p, slices.Clone(historico))
	return implantarComMigracao(ctx, p, r, m, tr, provaConfiguracaoSHA256, &i)
}

func implantarComMigracao(ctx context.Context, p Pedido, r RuntimeTransicao, m *execucao.Motor, tr Transicao,
	provaConfiguracaoSHA256 string, aditiva *migracaooperacional.PrimeiroPaiAditivo) Resultado {
	if ctx == nil || ctx.Err() != nil || r == nil || m == nil || p.Plano.modelo == "" ||
		!hashValido.MatchString(p.AlvoOperacional) || !hashValido.MatchString(provaConfiguracaoSHA256) ||
		tr.Plano.Vinculo.AlvoOperacional != p.AlvoOperacional {
		return Resultado{Deferido, "entrada_indisponivel"}
	}
	a := tr.Plano.Aprovacao
	base := registros(a.Anteriores)
	alvo := slices.Concat(base, registros(a.Novas))
	var arquivos []migrador.Arquivo
	var esperado ExpectativaAditiva
	var err error
	if aditiva == nil {
		arquivos, err = arquivosTransicao(p, base, a)
	} else {
		esperado, err = CalcularExpectativaAditiva(p, aditiva.Historico, tr.Plano, provaConfiguracaoSHA256)
	}
	if err != nil {
		return resultado(err, "", "")
	}
	conferir := func(ctx context.Context, historico []lote.Registro) (Observacao, error) {
		if err := r.ConferirDestinoMigracao(ctx, tr.Ensaio.Destino, a.Identidade); err != nil {
			return Observacao{}, recusa("destino_da_migracao_divergente")
		}
		atual, err := conferirBaseFisica(ctx, p, r)
		if err != nil {
			return Observacao{}, err
		}
		if atual.Historico == nil || !slices.Equal(atual.Historico, historico) {
			return Observacao{}, recusa("historico_ou_migracoes_divergentes")
		}
		return atual, nil
	}
	motivo := "migracao_nao_confirmada"
	q := p.Qualificacao
	preparar := func(ctx context.Context) (migracaooperacional.TrocaPreparada, error) {
		antes, err := conferir(ctx, base)
		if err != nil {
			return migracaooperacional.TrocaPreparada{}, err
		}
		sha, err := vincularTroca(p, antes, tr.Plano, provaConfiguracaoSHA256)
		if err != nil {
			return migracaooperacional.TrocaPreparada{}, err
		}
		if aditiva != nil && tr.Plano.VinculoAtualizacao(sha) != esperado.Vinculo {
			return migracaooperacional.TrocaPreparada{}, execucao.ErrQualificacao
		}
		return migracaooperacional.TrocaPreparada{
			VinculoSHA256: sha,
			Conferir: func(ctx context.Context) error {
				_, err := conferir(ctx, base)
				return err
			},
			Aplicar: func(ctx context.Context, autorizar execucao.AutorizarEAplicar) error {
				motivo = "migracao_confirmada_troca_nao_confirmada"
				if _, err := conferir(ctx, alvo); err != nil {
					return err
				}
				if err := autorizar(func() error {
					partida, cancelar := context.WithTimeout(ctx, 2*time.Minute)
					defer cancelar()
					if err := r.AplicarApp(partida, Partida{plano: p.Plano}); err != nil || partida.Err() != nil {
						return recusa(motivo)
					}
					return nil
				}); err != nil {
					return err
				}
				motivo = "estado_final_da_transicao_nao_confirmado"
				return nil
			},
			Observar: func(ctx context.Context) (string, error) {
				depois, err := conferirFinalComHistorico(ctx, p, r, antes, alvo)
				if err != nil {
					return "", err
				}
				return hashRegistros(execucao.AtualizarComMigracao, depois)
			},
		}, nil
	}
	if aditiva == nil {
		_, err = migracaooperacional.Atualizar(ctx, m, tr.Ensaio, tr.Plano, arquivos, q.Politica, q.Pacote, preparar)
	} else {
		_, err = migracaooperacional.AtualizarAditiva(ctx, m, tr.Ensaio, tr.Plano, *aditiva, q.Politica, q.Pacote, preparar)
	}
	return resultado(err, motivo, "migracao_e_app_confirmados")
}

func registros(ms []migrador.Migracao) []lote.Registro {
	r := make([]lote.Registro, len(ms))
	for i, m := range ms {
		r[i] = lote.Registro{Nome: m.Nome, SHA256: m.SHA256, Completa: true}
	}
	return r
}

func arquivosTransicao(p Pedido, base []lote.Registro, a migrador.Aprovacao) ([]migrador.Arquivo, error) {
	d := lote.Classificar(p.MigracoesBase, p.MigracoesAlvo, base)
	// A política genérica pode recusar o primeiro pai ou o subconjunto de
	// SQL. A única exceção é o par pinado em migrador.ValidarTransicao.
	if d.Classe != lote.RequerEnsaio && d.Classe != lote.ForaDaPolitica {
		return nil, recusa("historico_ou_migracoes_divergentes")
	}
	arqs, err := migracaooperacional.ConferirArquivos(p.MigracoesAlvo, d, a)
	if err != nil {
		return nil, recusa("historico_ou_migracoes_divergentes")
	}
	if err := migrador.ValidarTransicao(migrador.Pedido{Base: d.Base, Alvo: d.Alvo, Aprovacao: a, Arquivos: arqs}); err != nil {
		return nil, recusa("lote_fora_da_transicao_qualificada")
	}
	return arqs, nil
}
