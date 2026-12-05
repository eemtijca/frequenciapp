// Liga as leituras aditivas ao canal privado, sem dar ao ator um destino de rede.
package runtimecompose

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/json"
	"net"
	"reflect"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retratoapp"
)

const limiteRetratoAtorQA = 64 << 10

// Configuração inicial para PedidoComposto; a emissão entrega as duas provas,
// mas não pode escolher ou substituir o transporte de observação.
func (a *executorAtorPrimeiroPaiQA) composeAditivo(chave ed25519.PublicKey) Configuracao {
	return Configuracao{Chave: chave, Executor: a, ObservadorAditivo: a.observar}
}

func (a *executorAtorPrimeiroPaiQA) observar(ctx context.Context, fase FaseAditiva) (RetratoAditivo, error) {
	if fase != ObservarAppBase && fase != ObservarAppAlvo {
		return RetratoAditivo{}, errObservacaoPrimeiroPaiQA
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	b := make([]byte, limiteRetratoAtorQA)
	n, err := a.trocar(ctx, quadroAtorPrimeiroPaiQA{Acao: "observar", Fase: fase}, b)
	if err != nil {
		return RetratoAditivo{}, errObservacaoPrimeiroPaiQA
	}
	r, err := lerQuadroPrimeiroPaiQA[RetratoAditivo](bytes.NewReader(b[:n]), limiteRetratoAtorQA)
	if err != nil || r.Fase != fase || !hashValido.MatchString(r.ProvaSHA256) || ctx.Err() != nil {
		_ = a.canal.Close()
		return RetratoAditivo{}, errObservacaoPrimeiroPaiQA
	}
	return r, nil
}

func (s supervisorPartidaPrimeiroPaiQA) responderObservacao(ctx context.Context, canal *net.UnixConn, fase FaseAditiva) error {
	ctx, cancelar := context.WithTimeout(ctx, 30*time.Second)
	defer cancelar()
	if s.observar == nil || s.conferirSocket(ctx, s.engine) != nil || ctx.Err() != nil {
		return errObservacaoPrimeiroPaiQA
	}
	r, err := s.observar(ctx, fase)
	if err != nil || r.Fase != fase || !hashValido.MatchString(r.ProvaSHA256) || r.Estado.Historico == nil ||
		ctx.Err() != nil || s.conferirSocket(ctx, s.engine) != nil || ctx.Err() != nil {
		return errObservacaoPrimeiroPaiQA
	}
	b, err := json.Marshal(r)
	if err != nil || len(b) > limiteRetratoAtorQA {
		return errObservacaoPrimeiroPaiQA
	}
	d, _ := ctx.Deadline()
	if canal.SetWriteDeadline(d) != nil {
		return errObservacaoPrimeiroPaiQA
	}
	if n, err := canal.Write(b); err != nil || n != len(b) || ctx.Err() != nil {
		return errObservacaoPrimeiroPaiQA
	}
	return canal.SetWriteDeadline(time.Time{})
}

// Pedido, chave e pins físicos são provisionados no supervisor. A configuração
// assinada sai diretamente da referência; o quadro do ator não alimenta o leitor.
// O supervisor comprova o peer físico. O retrato abre a primeira conexão pelo
// descritor do mesmo inode, com alias local ao cliente PostgreSQL.
func observadorAdocaoPrimeiroPaiQA(p implantacao.Pedido, c Configuracao, adotada retratoapp.Esperado,
	fonte observador.SocketEsperado, pidPG int32) (ObservadorAditivo, error) {
	if !perimetroOrigemPrimeiroPaiQA(adotada) || adotada.Engine.Qualificacao == nil {
		return nil, errObservacaoPrimeiroPaiQA
	}
	prova, sha, ok := autenticarPapel(c, p, PapelProvaTransicao, ContextoAssinaturaTransicao)
	if !ok {
		return nil, errObservacaoPrimeiroPaiQA
	}
	q := prova.Base.Engine.Qualificacao
	pins := observador.PinsReferencia{ConfigApp: q.ConfigApp, HostConfigApp: q.HostConfigApp, ConfigDB: q.ConfigDB, HostConfigDB: q.HostConfigDB}
	if !reflect.DeepEqual(comPins(adotada, pins), prova.Base) {
		return nil, errObservacaoPrimeiroPaiQA
	}
	return func(ctx context.Context, fase FaseAditiva) (RetratoAditivo, error) {
		if ctx == nil || ctx.Err() != nil {
			return RetratoAditivo{}, errObservacaoPrimeiroPaiQA
		}
		var e retratoapp.Esperado
		var modelo string
		switch fase {
		case ObservarAppBase:
			e, modelo = prova.Base, prova.Evidencia.SHA256ModeloBase
		case ObservarAppAlvo:
			e, modelo = prova.faseAlvo(), prova.Evidencia.SHA256ModeloAlvo
		default:
			return RetratoAditivo{}, errObservacaoPrimeiroPaiQA
		}
		pg, err := projetarPinPGAdoQA(ctx, e, fonte, pidPG)
		if err != nil {
			return RetratoAditivo{}, errObservacaoPrimeiroPaiQA
		}
		defer pg.Close()
		e.Banco.Socket = fonte
		r, err := observarFase(ctx, retratoapp.Observar, e, prova.ImpressaoBanco, modelo)
		if err != nil || ctx.Err() != nil {
			return RetratoAditivo{}, errObservacaoPrimeiroPaiQA
		}
		return RetratoAditivo{Fase: fase, ProvaSHA256: sha, Estado: r}, nil
	}, nil
}
