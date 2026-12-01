// Autentica a configuração da transição com DDL e liga os dois leitores ao mesmo banco.
package runtimecompose

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"path/filepath"
	"slices"
	"strconv"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retratoapp"
)

const (
	PapelProvaTransicao         = "configuracao-transicao-app-com-migracao"
	ContextoAssinaturaTransicao = "frequenciapp/configuracao-transicao-app-com-migracao/v1"
)

func somaProva(b []byte) string {
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}

// ImplantarComMigracao exige a prova administrativa de um ensaio combinado. A
// prova exclusiva do app não serve. Não há emissão implícita, adaptação da
// prova sem DDL ou autorização na instalação real.
func ImplantarComMigracao(ctx context.Context, p implantacao.Pedido, c Configuracao, m *execucao.Motor, tr implantacao.Transicao) implantacao.Resultado {
	return implantarTransicao(ctx, p, c, m, tr, false, conferirReciboTransicao, implantacao.ImplantarComMigracao)
}

// AdmissaoAditiva fixa a evidência esperada da referência, antes de recebê-la
// no consumidor. Sequência e digest são conferidos além do plano assinado.
type AdmissaoAditiva struct {
	Historico    []lote.Registro
	Sequencia    uint64
	ReciboSHA256 string
}

// ImplantarComMigracaoAditiva autentica as duas assinaturas e o vínculo com a
// referência antes de chamar o motor; não tenta a exceção histórica.
func ImplantarComMigracaoAditiva(ctx context.Context, p implantacao.Pedido, c Configuracao, m *execucao.Motor, tr implantacao.Transicao, adm AdmissaoAditiva) implantacao.Resultado {
	adm.Historico = slices.Clone(adm.Historico)
	p.Qualificacao.Pacote.Manifesto = bytes.Clone(p.Qualificacao.Pacote.Manifesto)
	p.Qualificacao.Pacote.Assinatura = bytes.Clone(p.Qualificacao.Pacote.Assinatura)
	return implantarTransicao(ctx, p, c, m, tr, true,
		func(p implantacao.Pedido, plano migracaooperacional.Plano, sha string) bool {
			return conferirReciboAditivo(p, plano, sha, adm)
		},
		func(ctx context.Context, p implantacao.Pedido, r implantacao.RuntimeTransicao, m *execucao.Motor, tr implantacao.Transicao, sha string) implantacao.Resultado {
			return implantacao.ImplantarComMigracaoAditiva(ctx, p, r, m, tr, sha, adm.Historico)
		})
}

func implantarTransicao(ctx context.Context, p implantacao.Pedido, c Configuracao, m *execucao.Motor, tr implantacao.Transicao,
	pinObrigatorio bool, conferirRecibo func(implantacao.Pedido, migracaooperacional.Plano, string) bool,
	implantar func(context.Context, implantacao.Pedido, implantacao.RuntimeTransicao, *execucao.Motor, implantacao.Transicao, string) implantacao.Resultado) implantacao.Resultado {
	if ctx == nil || ctx.Err() != nil || m == nil || c.Executor == nil {
		return implantacao.Resultado{Estado: implantacao.Deferido, Motivo: "runtime_indisponivel"}
	}
	if len(c.Chave) == ed25519.PublicKeySize && bytes.Equal(c.Chave, p.Qualificacao.Politica.ChavePublica) {
		return implantacao.Resultado{Estado: implantacao.Deferido, Motivo: "qualificacao_nao_confirmada"}
	}
	prova, sha, ok := autenticarPapel(c, p, PapelProvaTransicao, ContextoAssinaturaTransicao)
	if !ok {
		return implantacao.Resultado{Estado: implantacao.Deferido, Motivo: "prova_da_transicao_nao_confirmada"}
	}
	p.Evidencia = prova.Evidencia
	if tr.Plano.Vinculo.AlvoOperacional != p.AlvoOperacional {
		return implantacao.Resultado{Estado: implantacao.Deferido, Motivo: "entrada_indisponivel"}
	}
	if !conferirRecibo(p, tr.Plano, sha) {
		return implantacao.Resultado{Estado: implantacao.Deferido, Motivo: "qualificacao_nao_confirmada"}
	}
	r := &runtime{prova: prova, executor: c.Executor}
	if pinObrigatorio {
		if c.ObservadorAditivo == nil {
			return implantacao.Resultado{Estado: implantacao.Deferido, Motivo: "observador_aditivo_indisponivel"}
		}
		r.observarAditiva, r.provaAditivaSHA256 = c.ObservadorAditivo, sha
	} else {
		r.observar = retratoapp.Observar
	}
	// A conferência do caminho por si só não autoriza a próxima conexão.
	// Ambos os usos de Destino recebem o pin da prova já autenticada.
	if pinObrigatorio && tr.Ensaio.Destino.SocketEsperado != prova.Base.Banco.Socket {
		return implantacao.Resultado{Estado: implantacao.Deferido, Motivo: "destino_da_migracao_divergente"}
	}
	tr.Ensaio.Destino.SocketEsperado = prova.Base.Banco.Socket
	return implantar(ctx, p, r, m, tr, sha)
}

func conferirReciboAditivo(p implantacao.Pedido, plano migracaooperacional.Plano, sha string, adm AdmissaoAditiva) bool {
	if adm.Sequencia == 0 || !hashValido.MatchString(adm.ReciboSHA256) || somaProva(p.Qualificacao.Pacote.Manifesto) != adm.ReciboSHA256 {
		return false
	}
	e, err := implantacao.CalcularExpectativaAditiva(p, adm.Historico, plano, sha)
	if err != nil {
		return false
	}
	v, err := autoridade.Preparar(p.Qualificacao.Politica, autoridade.Esperado{Vinculo: e.Vinculo, Lote: e.Lote})
	if err != nil {
		return false
	}
	a, err := v.Verificar(p.Qualificacao.Pacote, time.Now())
	manifesto, digest := a.Dados()
	return err == nil && manifesto.Sequencia == adm.Sequencia && digest == adm.ReciboSHA256
}

var _ implantacao.RuntimeTransicao = (*runtime)(nil)

func (r *runtime) ConferirDestinoMigracao(ctx context.Context, d migrador.Destino, i migrador.Identidade) error {
	return conferirDestinoMigracao(ctx, r.prova.Base.Banco, d, i)
}

func conferirDestinoMigracao(ctx context.Context, b retratoapp.BancoEsperado, d migrador.Destino, i migrador.Identidade) error {
	if ctx == nil || ctx.Err() != nil || d.Socket != filepath.Dir(b.Socket.Caminho) || d.Porta != int(b.Porta) ||
		filepath.Base(b.Socket.Caminho) != ".s.PGSQL."+strconv.Itoa(d.Porta) ||
		d.Banco != b.Nome || !identidadeConfere(b, i) || d.Usuario != i.Usuario || b.Socket.Conferir() != nil {
		return errRetrato
	}
	return nil
}

func identidadeConfere(b retratoapp.BancoEsperado, i migrador.Identidade) bool {
	return i.Banco == b.Nome && i.Schema == b.Schema && i.Cluster == b.Cluster && i.BancoOID == b.BancoOID && i.SchemaOID == b.SchemaOID
}
