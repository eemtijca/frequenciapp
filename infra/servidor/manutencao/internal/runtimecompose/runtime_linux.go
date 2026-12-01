// Liga a implantação exclusiva do app à prova administrativa e ao retrato verificado.
package runtimecompose

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"maps"
	"os/exec"
	"regexp"
	"strconv"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retratoapp"
)

const (
	FormatoProva       = 1
	PapelProva         = "configuracao-troca-app"
	ContextoAssinatura = "frequenciapp/configuracao-troca-app/v1"
	limiteProva        = 64 << 10
)

// PinsApp contém os hashes efetivos de Config e HostConfig, não os do Compose.
type PinsApp struct{ Config, HostConfig string }

// ProvaConfiguracao é assinada em JSON canônico (json.Marshal desta struct)
// com Ed25519ctx e ContextoAssinatura.
// O produtor independente atesta a correspondência de ambos os modelos
// selados com os pins efetivos, incluindo os defaults das imagens. A fase
// alvo só troca a imagem, a revisão, os pins e a instância do app.
type ProvaConfiguracao struct {
	Formato                int
	Papel, AlvoOperacional string
	Evidencia              implantacao.EvidenciaAtestada
	ImpressaoBanco         string
	Base                   retratoapp.Esperado
	Alvo                   PinsApp
}

// Executor é o supervisor administrativo confiável do transporte de escrita.
// ConferirSocket atesta que o caminho literal do comando, no namespace efetivo
// do cliente, aponta ao mesmo socket físico fixado pelo observador. ExecutarCompose
// revalida e mantém esse vínculo durante toda a execução, incluindo a identidade
// do peer, sem reabrir um caminho substituível. Também protege binário e plugin.
// Deve executar somente o comando da Partida, síncrono, sem alterações, saída
// externa ou retentativa. A Partida não autoriza comandos Compose arbitrários.
// Uma comparação de nomes ou um stat no namespace do chamador não basta.
type Executor interface {
	ConferirSocket(context.Context, observador.SocketEsperado) error
	ExecutarCompose(context.Context, observador.SocketEsperado, implantacao.Partida) error
}

// Configuracao é fornecida pela autoridade administrativa. A chave e o executor
// são confiáveis por configuração local, nunca selecionados pela prova recebida.
// O chamador não modifica os bytes durante Implantar.
type Configuracao struct {
	Chave             ed25519.PublicKey
	Prova, Assinatura []byte
	Executor          Executor
	ObservadorAditivo ObservadorAditivo
}

type observarRetrato func(context.Context, retratoapp.Esperado) (retratoapp.Retrato, error)

// Implantar autentica a prova e usa o mesmo motor, trava e journal da implantação.
// Nenhum executor padrão é fornecido. Sem supervisor, não há partida nem sondas.
func Implantar(ctx context.Context, p implantacao.Pedido, c Configuracao, m *execucao.Motor) implantacao.Resultado {
	return implantar(ctx, p, c, m, retratoapp.Observar)
}

func implantar(ctx context.Context, p implantacao.Pedido, c Configuracao, m *execucao.Motor, observar observarRetrato) implantacao.Resultado {
	if ctx == nil || ctx.Err() != nil || m == nil || c.Executor == nil {
		return implantacao.Resultado{Estado: implantacao.Deferido, Motivo: "runtime_indisponivel"}
	}
	if len(c.Chave) == ed25519.PublicKeySize && bytes.Equal(c.Chave, p.Qualificacao.Politica.ChavePublica) {
		return implantacao.Resultado{Estado: implantacao.Deferido, Motivo: "qualificacao_nao_confirmada"}
	}
	prova, ok := autenticar(c, p)
	if !ok {
		return implantacao.Resultado{Estado: implantacao.Deferido, Motivo: "prova_de_configuracao_nao_confirmada"}
	}
	p.Evidencia = prova.Evidencia
	r := &runtime{prova: prova, executor: c.Executor, observar: observar}
	return implantacao.Implantar(ctx, p, r, m)
}

var (
	hashValido = regexp.MustCompile(`^[a-f0-9]{64}$`)
	errRetrato = errors.New("retrato da fase não confirmado")
	errPartida = errors.New("partida Compose não confirmada")
)

func autenticar(c Configuracao, p implantacao.Pedido) (ProvaConfiguracao, bool) {
	prova, _, ok := autenticarPapel(c, p, PapelProva, ContextoAssinatura)
	return prova, ok
}

func autenticarPapel(c Configuracao, p implantacao.Pedido, papel, contexto string) (ProvaConfiguracao, string, bool) {
	if len(c.Chave) != ed25519.PublicKeySize || len(c.Assinatura) != ed25519.SignatureSize || len(c.Prova) == 0 || len(c.Prova) > limiteProva {
		return ProvaConfiguracao{}, "", false
	}
	b := bytes.Clone(c.Prova)
	var prova ProvaConfiguracao
	if ed25519.VerifyWithOptions(c.Chave, b, c.Assinatura, &ed25519.Options{Context: contexto}) != nil || json.Unmarshal(b, &prova) != nil {
		return ProvaConfiguracao{}, "", false
	}
	canonico, err := json.Marshal(prova)
	if err != nil || !bytes.Equal(canonico, b) || prova.Papel != papel || !prova.confere(p) {
		return ProvaConfiguracao{}, "", false
	}
	return prova, somaProva(b), true
}

func (s ProvaConfiguracao) confere(p implantacao.Pedido) bool {
	v := p.Plano.Dados()
	e := s.Base.Engine
	app := e.Servicos["app"]
	q := e.Qualificacao
	if s.Formato != FormatoProva || !hashValido.MatchString(s.AlvoOperacional) || s.AlvoOperacional != p.AlvoOperacional ||
		s.Evidencia.Vinculo != v || (p.Evidencia != (implantacao.EvidenciaAtestada{}) && p.Evidencia != s.Evidencia) ||
		!hashValido.MatchString(v.SHA256ModeloBase) || !hashValido.MatchString(v.SHA256ModeloAlvo) ||
		s.ImpressaoBanco != p.Identidade.Banco || !hashValido.MatchString(s.ImpressaoBanco) ||
		e.Projeto != v.Projeto || e.Projeto != p.Identidade.Projeto || e.Daemon != p.Identidade.Daemon ||
		e.ReferenciaCandidata != v.Referencia || e.ImagemCandidataID != s.Evidencia.ImagemAlvoID ||
		e.RevisaoApp != v.Base || e.ImagemAppID != s.Evidencia.ImagemBaseID || e.ImagemAppID != p.AppBase.ImagemID ||
		app.ID == "" || app.Inicio == "" || app.ID != p.AppBase.ID || app.Inicio != p.AppBase.Inicio ||
		!maps.Equal(e.Redes, p.Identidade.Redes) || len(e.Servicos) != len(p.Identidade.Preservados)+1 ||
		q == nil || !hashValido.MatchString(q.ConfigApp) || !hashValido.MatchString(q.HostConfigApp) ||
		!hashValido.MatchString(q.ConfigDB) || !hashValido.MatchString(q.HostConfigDB) ||
		!hashValido.MatchString(s.Alvo.Config) || !hashValido.MatchString(s.Alvo.HostConfig) {
		return false
	}
	for nome, instancia := range p.Identidade.Preservados {
		if adotada, ok := e.Servicos[nome]; !ok || nome == "app" || adotada.ID != instancia.ID || adotada.Inicio != instancia.Inicio {
			return false
		}
	}
	return true
}

func (s ProvaConfiguracao) faseAlvo() retratoapp.Esperado {
	e := s.Base
	e.Engine.RevisaoApp = s.Evidencia.Alvo
	e.Engine.ImagemAppID = s.Evidencia.ImagemAlvoID
	e.Engine.Servicos = maps.Clone(e.Engine.Servicos)
	app := e.Engine.Servicos["app"]
	app.ID, app.Inicio = "", ""
	e.Engine.Servicos["app"] = app
	q := *e.Engine.Qualificacao
	q.ConfigApp, q.HostConfigApp = s.Alvo.Config, s.Alvo.HostConfig
	e.Engine.Qualificacao = &q
	return e
}

type runtime struct {
	prova                   ProvaConfiguracao
	executor                Executor
	observar                observarRetrato
	observarAditiva         ObservadorAditivo
	provaAditivaSHA256      string
	baseOK, tentou, aplicou bool
}

var _ implantacao.Runtime = (*runtime)(nil)

func (r *runtime) Observar(ctx context.Context, p implantacao.Plano) (implantacao.Observacao, error) {
	if ctx == nil || ctx.Err() != nil || p.Dados() != r.prova.Evidencia.Vinculo || (r.tentou && !r.aplicou) {
		return implantacao.Observacao{}, errRetrato
	}
	e, modelo := r.prova.Base, r.prova.Evidencia.SHA256ModeloBase
	if r.aplicou {
		e, modelo = r.prova.faseAlvo(), r.prova.Evidencia.SHA256ModeloAlvo
	} else {
		r.baseOK = false
	}
	if r.conferirSocket(ctx, e.Engine.Socket) != nil {
		return implantacao.Observacao{}, errRetrato
	}
	var atual implantacao.Observacao
	var err error
	if r.observarAditiva != nil {
		fase := ObservarAppBase
		if r.aplicou {
			fase = ObservarAppAlvo
		}
		atual, err = r.retratoAditivo(ctx, fase, modelo)
	} else {
		atual, err = observarFase(ctx, r.observar, e, r.prova.ImpressaoBanco, modelo)
	}
	if err != nil || (r.aplicou && atual.App.ID == r.prova.Base.Engine.Servicos["app"].ID) {
		return implantacao.Observacao{}, errRetrato
	}
	r.baseOK = !r.aplicou
	return atual, nil
}

func (r *runtime) conferirSocket(ctx context.Context, pin observador.SocketEsperado) error {
	if ctx.Err() != nil || (r.observarAditiva == nil && pin.Conferir() != nil) || r.executor.ConferirSocket(ctx, pin) != nil || ctx.Err() != nil {
		return errRetrato
	}
	return nil
}

func observarFase(ctx context.Context, observar observarRetrato, e retratoapp.Esperado, banco, modelo string) (implantacao.Observacao, error) {
	retrato, err := observar(ctx, e)
	if err != nil || ctx.Err() != nil || retrato.ImpressaoBanco != banco || retrato.Historico == nil {
		return implantacao.Observacao{}, errRetrato
	}
	// O SHA do modelo é o vínculo autenticado para os pins efetivos que o
	// retrato acabou de verificar, não uma projeção inventada de inspect.
	f := retrato.Fisico
	preservados := make(map[string]implantacao.Instancia, len(f.Preservados))
	for nome, i := range f.Preservados {
		preservados[nome] = implantacao.Instancia{ID: i.ID, Inicio: i.Inicio}
	}
	return implantacao.Observacao{
		Identidade: implantacao.Identidade{Daemon: f.Daemon, Projeto: f.Projeto, Banco: retrato.ImpressaoBanco,
			Redes: maps.Clone(f.Redes), Preservados: preservados},
		App: implantacao.App{Instancia: implantacao.Instancia{ID: f.App.ID, Inicio: f.App.Inicio}, ImagemID: f.ImagemAppID,
			Revisao: f.RevisaoApp, RevisaoSaude: retrato.RevisaoSaude, SHA256Modelo: modelo, Saudavel: true},
		ImagemCandidataID: f.ImagemCandidataID, Historico: retrato.Historico,
	}, nil
}

func (r *runtime) AplicarApp(ctx context.Context, partida implantacao.Partida) error {
	if ctx == nil || ctx.Err() != nil || !r.baseOK || r.tentou {
		return errPartida
	}
	r.tentou = true
	pin := r.prova.Base.Engine.Socket
	if r.conferirSocket(ctx, pin) != nil {
		return errPartida
	}
	if err := r.executor.ExecutarCompose(ctx, pin, partida); err != nil {
		var saida *exec.ExitError
		if errors.As(err, &saida) && saida.ProcessState != nil {
			return erroSaida(saida.ExitCode())
		}
		return errPartida
	}
	if ctx.Err() != nil || (r.observarAditiva == nil && pin.Conferir() != nil) ||
		(r.observarAditiva != nil && r.conferirSocket(ctx, pin) != nil) {
		return errPartida
	}
	r.aplicou = true
	return nil
}

type erroSaida int

func (c erroSaida) Error() string { return "partida Compose saiu com código " + strconv.Itoa(int(c)) }
