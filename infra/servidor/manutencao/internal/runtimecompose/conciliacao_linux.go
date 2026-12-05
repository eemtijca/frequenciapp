// Observa só a fase alvo da transição, sem carregar um executor Compose.
package runtimecompose

import (
	"bytes"
	"context"
	"crypto/ed25519"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retratoapp"
)

// ConfiguracaoConciliacao recebe os pins administrativos originais e o atestado
// do custodiante independente de que nenhuma escrita delegada ainda é possível.
// As duas chaves são fixadas pela autoridade local, nunca por dados do candidato.
type ConfiguracaoConciliacao struct {
	Chave             ed25519.PublicKey
	Prova, Assinatura []byte
	Encerramento      execucao.EncerramentoComposto
}

// ConciliarComMigracao autentica a prova original de configuração e usa apenas
// os observadores da fase alvo. Não recebe executor nem exige recibo vigente.
func ConciliarComMigracao(ctx context.Context, p implantacao.Pedido, c ConfiguracaoConciliacao, m *execucao.Motor, tr implantacao.Transicao) implantacao.Resultado {
	if ctx == nil || ctx.Err() != nil || m == nil {
		return implantacao.Resultado{Estado: implantacao.Deferido, Motivo: "runtime_indisponivel"}
	}
	if len(c.Encerramento.Chave) != ed25519.PublicKeySize || bytes.Equal(c.Chave, c.Encerramento.Chave) ||
		bytes.Equal(c.Encerramento.Chave, p.Qualificacao.Politica.ChavePublica) {
		return implantacao.Resultado{Estado: implantacao.Inconclusivo, Motivo: "encerramento_dos_executores_nao_comprovado"}
	}
	prova, sha, ok := autenticarPapel(Configuracao{Chave: c.Chave, Prova: c.Prova, Assinatura: c.Assinatura}, p,
		PapelProvaTransicao, ContextoAssinaturaTransicao)
	if !ok {
		return implantacao.Resultado{Estado: implantacao.Inconclusivo, Motivo: "prova_da_transicao_nao_confirmada"}
	}
	p.Evidencia = prova.Evidencia
	tr.Ensaio.Destino.SocketEsperado = prova.Base.Banco.Socket
	return implantacao.ConciliarComMigracao(ctx, p, observadorTransicao{prova}, m, tr, sha, c.Encerramento)
}

type observadorTransicao struct{ prova ProvaConfiguracao }

func (o observadorTransicao) ObservarAlvo(ctx context.Context, p implantacao.Plano) (implantacao.Observacao, error) {
	if ctx == nil || ctx.Err() != nil || p.Dados() != o.prova.Evidencia.Vinculo {
		return implantacao.Observacao{}, errRetrato
	}
	return observarFase(ctx, retratoapp.Observar, o.prova.faseAlvo(), o.prova.ImpressaoBanco, o.prova.Evidencia.SHA256ModeloAlvo)
}

func (o observadorTransicao) ConferirDestinoMigracao(ctx context.Context, d migrador.Destino, i migrador.Identidade) error {
	return conferirDestinoMigracao(ctx, o.prova.Base.Banco, d, i)
}
