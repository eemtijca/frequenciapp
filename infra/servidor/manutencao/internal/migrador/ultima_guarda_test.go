// Prova que a guarda final recusa a transação antes de qualquer COMMIT.
package migrador

import (
	"context"
	"errors"
	"testing"
)

type sessaoFalsa struct {
	comandos []string
	socket   bool
}

func (s *sessaoFalsa) socketAtual(Destino) bool { return s.socket }

func (s *sessaoFalsa) confirmar(sql string) error {
	s.comandos = append(s.comandos, sql)
	return nil
}

func TestUltimaGuardaRecusaAntesDoCommit(t *testing.T) {
	revogada := errors.New("autoridade revogada durante a releitura")
	for nome, cenario := range map[string]struct {
		conferir func(context.Context) error
		socket   bool
		erro     error
	}{
		"releitura recusa": {
			conferir: func(context.Context) error { return revogada },
			socket:   true,
			erro:     revogada,
		},
		"socket trocado": {
			conferir: func(context.Context) error { return nil },
			socket:   false,
			erro:     ErrDestino,
		},
		"marcador ausente": {
			conferir: func(context.Context) error { return nil },
			socket:   true,
			erro:     ErrAutorizacao,
		},
	} {
		t.Run(nome, func(t *testing.T) {
			s := &sessaoFalsa{socket: cenario.socket}
			err := ultimaGuarda(t.Context(), s, Destino{}, Pedido{}, cenario.conferir)
			if !errors.Is(err, cenario.erro) {
				t.Fatalf("erro = %v; esperado %v", err, cenario.erro)
			}
			if len(s.comandos) != 1 || s.comandos[0] != "ROLLBACK;" {
				t.Fatalf("comandos = %v; esperado apenas ROLLBACK", s.comandos)
			}
		})
	}
}

func TestUltimaGuardaSemCallbackNaoConfirmaNemReverte(t *testing.T) {
	s := &sessaoFalsa{socket: true}
	if err := ultimaGuarda(t.Context(), s, Destino{}, Pedido{}, nil); err != nil {
		t.Fatalf("execução sem vínculo recusada: %v", err)
	}
	if len(s.comandos) != 0 {
		t.Fatalf("comandos = %v; esperado nenhum", s.comandos)
	}
}
