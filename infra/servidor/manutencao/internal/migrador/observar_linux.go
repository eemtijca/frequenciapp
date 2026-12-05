// Confere a base ou o alvo da transição por uma sessão sem permissão de escrita.
package migrador

import (
	"context"
	"slices"
	"time"
)

// ValidarTransicao só verifica o inventário fechado da exceção fixada, sem I/O.
func ValidarTransicao(p Pedido) error {
	if !p.Aprovacao.pedeTransicao() {
		return ErrLote
	}
	_, err := preparar(p)
	return err
}

// ObservarTransicao exige identidade, schema, histórico e ausência de outra
// sessão do migrador. Deve ser usado sob exclusão do supervisor, após revogar
// a autorização e confirmar o encerramento do aplicador local.
func ObservarTransicao(ctx context.Context, d Destino, p Pedido) (Estado, error) {
	if err := ValidarTransicao(p); err != nil {
		return Incerto, err
	}
	a := p.Aprovacao
	if d.Banco != a.Identidade.Banco || d.Usuario != a.Identidade.Usuario {
		return Incerto, ErrDestino
	}
	ctx, cancelar := context.WithTimeout(ctx, 10*time.Second)
	defer cancelar()
	s, err := conectar(ctx, d, a.Identidade)
	if err != nil {
		return Incerto, err
	}
	defer s.fechar()
	if s.confirmar("SET search_path = pg_catalog; SET statement_timeout = '5s'; BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;") != nil {
		return Incerto, ErrSessao
	}
	if err := conferirIdentidade(s, a.Identidade); err != nil {
		return Incerto, err
	}
	var quieto bool
	if s.consulta(`SELECT to_json(NOT EXISTS (SELECT FROM pg_stat_activity WHERE datname=current_database()
	 AND pid<>pg_backend_pid() AND application_name='frequenciapp-migrador-go'));`, &quieto) != nil || !quieto {
		return Incerto, ErrConcorrencia
	}
	completas := slices.Concat(a.Anteriores, a.Novas)
	r, err := lerHistorico(s, id(a.Identidade.Schema)+`._prisma_migrations`, len(completas)+1)
	if err != nil {
		return Incerto, err
	}
	var estado Estado
	var esperada string
	switch {
	case confereHistorico(r, completas):
		estado, esperada = JaAplicado, a.ImpressaoAlvo
	case confereHistorico(r, a.Anteriores):
		estado, esperada = SemCommit, a.ImpressaoBase
	default:
		return Incerto, ErrHistorico
	}
	impressao, err := imprimirTransicao(s, a.Identidade.Schema, estado == JaAplicado)
	if err != nil || impressao != esperada {
		return Incerto, ErrImpressao
	}
	if err := s.confirmar("ROLLBACK;"); err != nil {
		return Incerto, err
	}
	if !s.socketAtual(d) {
		return Incerto, ErrDestino
	}
	return estado, nil
}
