// Transporta os pins da cópia nova e a observação do receptor pelo canal do ator.
package runtimecompose

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net"
	"os"
	"reflect"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
)

// MaterialCanalPrimeiroPaiQA leva apenas os vínculos do preparo validado.
type MaterialCanalPrimeiroPaiQA struct {
	Plano                                         migracaooperacional.Plano
	Base, Recibo, Catalogo, Destinatario, Destino string
	Backup, Recuperacao                           execucao.Evidencia
}

func (s supervisorPartidaPrimeiroPaiQA) responderPreparo(ctx context.Context, c *net.UnixConn, pid int32, q quadroAtorPrimeiroPaiQA) error {
	var resp any
	if s.conferirSocket(ctx, s.engine) != nil {
		s.marco("pin-do-preparo-recusado")
		return errAtorPrimeiroPaiQA
	}
	switch q.Acao {
	case "emitir":
		s.marco("pedido-emissao-recebido")
		if q.Material == nil || s.emitir == nil || q != (quadroAtorPrimeiroPaiQA{Acao: q.Acao, Material: q.Material}) {
			s.marco("pedido-emissao-invalido")
			return errAtorPrimeiroPaiQA
		}
		p, err := s.emitir(ctx, pid, *q.Material)
		if err != nil || !emissaoCompletaPrimeiroPaiQA(p) {
			s.marco("emissao-sem-envelopes-validos")
			return errAtorPrimeiroPaiQA
		}
		resp = p
		s.marco("emissao-preparada")
	case "recuperacao":
		if s.recuperacao == nil || q != (quadroAtorPrimeiroPaiQA{Acao: q.Acao}) {
			return errAtorPrimeiroPaiQA
		}
		h, err := s.recuperacao(ctx)
		if err != nil || !hashValido.MatchString(h) {
			return errAtorPrimeiroPaiQA
		}
		resp = h
	default:
		return errAtorPrimeiroPaiQA
	}
	dados, err := json.Marshal(resp)
	emissao := q.Acao == "emitir"
	if err != nil || len(dados) > limiteRetratoAtorQA || ctx.Err() != nil {
		if emissao {
			s.marco("resposta-emissao-nao-admitida")
		}
		return errAtorPrimeiroPaiQA
	}
	if c.SetWriteDeadline(time.Now().Add(3*time.Second)) != nil {
		if emissao {
			s.marco("prazo-de-envio-nao-fixado")
		}
		return errAtorPrimeiroPaiQA
	}
	if n, err := c.Write(dados); err != nil || n != len(dados) {
		if emissao {
			s.marco("envio-emissao-nao-confirmado")
		}
		return errAtorPrimeiroPaiQA
	}
	if emissao {
		s.marco("resposta-emissao-enviada")
	}
	return c.SetWriteDeadline(time.Time{})
}

func (a *executorAtorPrimeiroPaiQA) pedirEmissao(ctx context.Context, m MaterialCanalPrimeiroPaiQA) (Emissao, string, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	b := make([]byte, limiteRetratoAtorQA)
	n, err := a.trocarComPrazo(ctx, quadroAtorPrimeiroPaiQA{Acao: "emitir", Material: &m}, b, 5*time.Minute)
	if err != nil {
		return Emissao{}, "", err
	}
	prova, err := lerQuadroPrimeiroPaiQA[Emissao](bytes.NewReader(b[:n]), limiteRetratoAtorQA)
	if err != nil || !emissaoCompletaPrimeiroPaiQA(prova) {
		a.marco("envelope-emissao-recusado")
		return Emissao{}, "", errAtorPrimeiroPaiQA
	}
	a.marco("envelope-emissao-decodificado")
	return prova, shaQA(prova.Recibo.Manifesto), nil
}

func (a *executorAtorPrimeiroPaiQA) relerReceptor(ctx context.Context) (string, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	var b [128]byte
	n, err := a.trocar(ctx, quadroAtorPrimeiroPaiQA{Acao: "recuperacao"}, b[:])
	if err != nil {
		return "", err
	}
	h, err := lerQuadroPrimeiroPaiQA[string](bytes.NewReader(b[:n]), int64(len(b)))
	if err != nil || !hashValido.MatchString(h) {
		return "", errAtorPrimeiroPaiQA
	}
	return h, nil
}

func TestDDLPrimeiroPaiCanalDoPreparo(t *testing.T) {
	if os.Geteuid() != uidAtorSocketQA || os.Getegid() != uidAtorSocketQA {
		t.Skip("canal de teste exige UID e GID do sandbox")
	}
	ctx, cancelar := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancelar()
	pai, filho, err := parAtorPrimeiroPaiQA()
	if err != nil {
		t.Fatal(err)
	}
	defer pai.Close()
	canal, err := abrirCanalAtorQA(filho)
	_ = filho.Close()
	if err != nil {
		t.Fatal(err)
	}
	defer canal.Close()
	esperado := MaterialCanalPrimeiroPaiQA{
		Plano: migracaooperacional.Plano{Vinculo: autoridade.Vinculo{AlvoOperacional: id("1")}, TestemunhoSHA256: id("2"), AmbienteSHA256: id("3"), CustodiaSHA256: id("4")},
		Base:  "frequenciapp-20260101T000000Z-01234567", Recibo: id("5"), Catalogo: id("6"), Destinatario: "chave-sintetica", Destino: "espelho-sintetico",
		Backup:      execucao.Evidencia{IntencaoSHA256: id("7"), Desfecho: execucao.Aplicado, ProvaSHA256: id("8")},
		Recuperacao: execucao.Evidencia{IntencaoSHA256: id("9"), Desfecho: execucao.Aplicado, ProvaSHA256: id("a")},
	}
	emitido := make(chan MaterialCanalPrimeiroPaiQA, 1)
	// Os envelopes são bytes sentinela para testar o transporte, não uma
	// assinatura aceita. Nenhum callback permite fixar ou partir.
	assinatura := bytes.Repeat([]byte{1}, 64)
	prova := Emissao{Prova: []byte("configuração sintética"), Assinatura: assinatura,
		Recibo: autoridade.Pacote{Manifesto: []byte("manifesto sintético"), Assinatura: assinatura}}
	s := supervisorPartidaPrimeiroPaiQA{engine: observador.SocketEsperado{Caminho: "/engine-ausente", Inode: 1}, modelo: id("b"),
		conferirSocket: func(context.Context, observador.SocketEsperado) error { return nil },
		recuperacao:    func(context.Context) (string, error) { return id("c"), nil },
		emitir: func(_ context.Context, pid int32, recebido MaterialCanalPrimeiroPaiQA) (Emissao, error) {
			if pid != int32(os.Getpid()) || !reflect.DeepEqual(esperado, recebido) {
				return Emissao{}, errAtorPrimeiroPaiQA
			}
			emitido <- recebido
			return prova, nil
		},
		fixar: func(context.Context, int32, string, string) error {
			t.Error("houve fixação")
			return errAtorPrimeiroPaiQA
		},
		conferirPartida: func(context.Context, int32, string, string) error {
			t.Error("houve partida")
			return errAtorPrimeiroPaiQA
		},
		partir: func(context.Context) error { t.Error("houve efeito"); return errAtorPrimeiroPaiQA },
	}
	fim := make(chan error, 1)
	go func() { fim <- s.servir(ctx, pai) }()
	a := &executorAtorPrimeiroPaiQA{canal: canal, engine: s.engine, manifesto: s.modelo}
	h, err := a.relerReceptor(ctx)
	if err != nil || h != id("c") {
		t.Fatal("prova independente da recuperação não chegou ao ator")
	}
	e, pin, err := a.pedirEmissao(ctx, esperado)
	if err != nil || !reflect.DeepEqual(e, prova) || pin != shaQA(prova.Recibo.Manifesto) || len(emitido) != 1 {
		t.Fatal("plano da cópia ou bytes da resposta divergentes")
	}
	_ = canal.Close()
	if err := <-fim; !errors.Is(err, errAtorPrimeiroPaiQA) {
		t.Fatal("EOF sem fixação e partida foi tomado como sucesso")
	}
}
