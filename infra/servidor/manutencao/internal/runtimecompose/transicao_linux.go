// Autentica a configuração da transição com DDL e liga os dois leitores ao mesmo banco.
package runtimecompose

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"path/filepath"
	"strconv"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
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
	if !conferirReciboTransicao(p, tr.Plano, sha) {
		return implantacao.Resultado{Estado: implantacao.Deferido, Motivo: "qualificacao_nao_confirmada"}
	}
	// A conferência do caminho por si só não autoriza a próxima conexão.
	// Ambos os usos de Destino recebem o pin da prova já autenticada.
	tr.Ensaio.Destino.SocketEsperado = prova.Base.Banco.Socket
	r := &runtime{prova: prova, executor: c.Executor, observar: retratoapp.Observar}
	return implantacao.ImplantarComMigracao(ctx, p, r, m, tr, sha)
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
