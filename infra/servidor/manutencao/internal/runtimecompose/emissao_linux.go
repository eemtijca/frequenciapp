// Emite as duas provas somente após uma troca observada em referência independente.
package runtimecompose

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retratoapp"
)

var (
	errEmissao    = errors.New("insumos protegidos da emissão não conferidos")
	errReferencia = errors.New("ensaio de referência não confirmado")
)

// EntradaEmissao é configuração local de um supervisor, não um envelope vindo
// da candidata. Adocao vem do cadastro protegido e Referencia do provisionador
// isolado. Os pins de Config e HostConfig de ambas são ignorados na emissão.
// Modelos, inventários Git, identidades OCI e perfil são aprovados previamente.
// O chamador conserva as entradas imutáveis e a exclusão de escritores.
type EntradaEmissao struct {
	Adocao, Referencia                      retratoapp.Esperado
	Modelos                                 implantacao.Configuracao
	Imagens                                 ImagensSeladas
	PerfilSHA256, PlanoSHA256, BackupSHA256 string
	Epoca, Sequencia                        uint64
	Validade                                time.Duration
}

type trocaReferencia func(context.Context, observador.SocketEsperado, implantacao.Plano) error

type medirReferencia func(context.Context, observador.Esperado, string, string, string) (observador.PinsReferencia, error)

// Emissao contém apenas os bytes a transportar. Identidade de chaves,
// política, sequência e expectativas são estabelecidas fora do pacote.
type Emissao struct {
	Prova, Assinatura []byte
	Recibo            autoridade.Pacote
}

// EmitirEmReferencia não acessa a instalação adotada, não abre o journal e não
// entrega executor ou política na prova emitida. Cabe ao consumidor obter as chaves
// públicas por configuração protegida, não confiar nas chaves do pacote recebido.
// O supervisor cria a base a partir de Modelos.BaseJSON, confirma as versões e
// defaults do Engine e Compose e fecha o perímetro sintético antes de chamar.
// O executor fixa exclusivamente o daemon descartável da referência. Nem o
// daemon nem os sockets podem ser acessíveis ao código da candidata. Não use
// modelos com dados ou credenciais reais nesta interface de ensaio.
func EmitirEmReferencia(ctx context.Context, p implantacao.Pedido, i EntradaEmissao, chaveConfig, chaveQualificacao ed25519.PrivateKey, executor *ExecutorLinux) (Emissao, error) {
	if executor == nil || executor.socket != i.Referencia.Engine.Socket || executor.socket == i.Adocao.Engine.Socket {
		return Emissao{}, errEmissao
	}
	conf, qual, err := emitirReferencia(ctx, p, i, chaveConfig, chaveQualificacao, time.Now, partidaReferencia(executor), observador.MedirPinsReferencia, retratoapp.Observar)
	if err != nil {
		return Emissao{}, err
	}
	return Emissao{Prova: conf.Prova, Assinatura: conf.Assinatura, Recibo: qual.Pacote}, nil
}

func partidaReferencia(executor *ExecutorLinux) trocaReferencia {
	return func(ctx context.Context, pin observador.SocketEsperado, p implantacao.Plano) error {
		ctx, cancelar := context.WithTimeout(ctx, 110*time.Second)
		defer cancelar()
		cmd, err := p.ComandoReferencia(ctx)
		if err != nil {
			return errReferencia
		}
		return executor.executarPartida(ctx, pin, cmd)
	}
}

func emitirReferencia(ctx context.Context, p implantacao.Pedido, i EntradaEmissao, chaveConfig, chaveQualificacao ed25519.PrivateKey,
	relogio func() time.Time, trocar trocaReferencia, medir medirReferencia, observar observarRetrato) (Configuracao, implantacao.Qualificacao, error) {
	if ctx == nil || ctx.Err() != nil || trocar == nil || !chaveValida(chaveConfig) || !chaveValida(chaveQualificacao) || bytes.Equal(chaveConfig, chaveQualificacao) {
		return Configuracao{}, implantacao.Qualificacao{}, errEmissao
	}
	hostnameDB, ok := i.validar(p)
	if !ok || p.MigracoesAlvo.PrimeiroPai != p.Plano.Dados().Base {
		return Configuracao{}, implantacao.Qualificacao{}, errEmissao
	}
	v := p.Plano.Dados()
	base := i.Referencia
	refBase, refAlvo, refDB := i.Imagens.Base.Identidade.Referencia, i.Imagens.Alvo.Identidade.Referencia, i.Imagens.Banco.Identidade.Referencia
	pinsBase, antes, err := observarReferencia(ctx, base, refBase, refDB, hostnameDB, medir, observar)
	if err != nil || antes.Fisico.App.ID != base.Engine.Servicos["app"].ID || antes.ImpressaoBanco == p.Identidade.Banco ||
		lote.Classificar(p.MigracoesBase, p.MigracoesAlvo, antes.Historico).Classe != lote.SemMigracoesNovas {
		return Configuracao{}, implantacao.Qualificacao{}, errReferencia
	}
	prova := ProvaConfiguracao{Formato: FormatoProva, Papel: PapelProva, AlvoOperacional: p.AlvoOperacional, ImpressaoBanco: p.Identidade.Banco,
		Evidencia: implantacao.EvidenciaAtestada{Vinculo: v, ImagemBaseID: i.Imagens.Base.Identidade.ID, ImagemAlvoID: i.Imagens.Alvo.Identidade.ID}, Base: comPins(i.Adocao, pinsBase),
		Alvo: PinsApp{Config: pinsBase.ConfigApp, HostConfig: pinsBase.HostConfigApp}}
	if !prova.confere(p) {
		return Configuracao{}, implantacao.Qualificacao{}, errEmissao
	}
	if ctx.Err() != nil || base.Engine.Socket.Conferir() != nil || trocar(ctx, base.Engine.Socket, p.Plano) != nil || ctx.Err() != nil {
		return Configuracao{}, implantacao.Qualificacao{}, errReferencia
	}
	alvo := base
	alvo.Engine.Servicos = maps.Clone(base.Engine.Servicos)
	app := alvo.Engine.Servicos["app"]
	app.ID, app.Inicio = "", ""
	alvo.Engine.Servicos["app"] = app
	alvo.Engine.RevisaoApp, alvo.Engine.ImagemAppID = v.Alvo, i.Imagens.Alvo.Identidade.ID
	pinsAlvo, depois, err := observarReferencia(ctx, alvo, refAlvo, refDB, hostnameDB, medir, observar)
	if err != nil || antes.Fisico.App.ID == depois.Fisico.App.ID || antes.ImpressaoBanco != depois.ImpressaoBanco ||
		!maps.Equal(antes.Fisico.Preservados, depois.Fisico.Preservados) || !maps.Equal(antes.Fisico.Redes, depois.Fisico.Redes) ||
		!slices.Equal(antes.Historico, depois.Historico) || pinsBase.ConfigDB != pinsAlvo.ConfigDB || pinsBase.HostConfigDB != pinsAlvo.HostConfigDB {
		return Configuracao{}, implantacao.Qualificacao{}, errReferencia
	}
	prova.Alvo = PinsApp{Config: pinsAlvo.ConfigApp, HostConfig: pinsAlvo.HostConfigApp}
	if !prova.confere(p) {
		return Configuracao{}, implantacao.Qualificacao{}, errEmissao
	}
	return i.assinar(ctx, prova, antes.Historico, relogio(), chaveConfig, chaveQualificacao)
}

func (i EntradaEmissao) validar(p implantacao.Pedido) (string, bool) {
	base, ref := i.Adocao.Engine, i.Referencia.Engine
	img := i.Imagens
	v := p.Plano.Dados()
	if i.Epoca == 0 || i.Sequencia == 0 || i.Validade < time.Second || i.Validade%time.Second != 0 || !hashValido.MatchString(i.PerfilSHA256) ||
		(i.PlanoSHA256 != "" && !hashValido.MatchString(i.PlanoSHA256)) || (i.BackupSHA256 != "" && !hashValido.MatchString(i.BackupSHA256)) ||
		base.Daemon == "" || ref.Daemon == "" || base.Daemon == ref.Daemon || base.Raiz == ref.Raiz ||
		!socketsSeparados(base.Socket, ref.Socket) || !socketsSeparados(i.Adocao.Banco.Socket, i.Referencia.Banco.Socket) ||
		i.Adocao.Banco.Cluster == "" || i.Referencia.Banco.Cluster == "" || i.Adocao.Banco.Cluster == i.Referencia.Banco.Cluster ||
		base.VolumeBanco.Origem == ref.VolumeBanco.Origem || base.Qualificacao == nil || ref.Qualificacao == nil ||
		ref.Projeto != base.Projeto || base.RevisaoApp != v.Base || ref.RevisaoApp != v.Base || p.MigracoesBase.Revisao != v.Base ||
		p.MigracoesAlvo.Revisao != v.Alvo ||
		base.ImagemAppID != img.Base.Identidade.ID || ref.ImagemAppID != base.ImagemAppID ||
		base.ImagemCandidataID != img.Alvo.Identidade.ID || ref.ImagemCandidataID != base.ImagemCandidataID ||
		base.Qualificacao.ImagemDB != img.Banco.Identidade.ID || ref.Qualificacao.ImagemDB != base.Qualificacao.ImagemDB ||
		v.Referencia != img.Alvo.Identidade.Referencia || base.ReferenciaCandidata != v.Referencia || ref.ReferenciaCandidata != v.Referencia ||
		img.Base.Identidade.ID == img.Alvo.Identidade.ID || !img.Base.conferir(true) || !img.Alvo.conferir(true) || !img.Banco.conferir(false) {
		return "", false
	}
	q, r := base.Qualificacao, ref.Qualificacao
	if q.Banco != r.Banco || q.Schema != r.Schema || q.UsuarioApp != r.UsuarioApp || q.PortaDB != r.PortaDB || ref.Servicos["app"].ID == "" ||
		base.RedeBanco != ref.RedeBanco || base.VolumeBanco.Nome != ref.VolumeBanco.Nome || base.VolumeBanco.Destino != ref.VolumeBanco.Destino ||
		!maps.EqualFunc(base.Servicos, ref.Servicos, func(a, b observador.ServicoEsperado) bool { return slices.Equal(a.Redes, b.Redes) && a.ID != b.ID }) {
		return "", false
	}
	plano, err := implantacao.Preparar(i.Modelos)
	if err != nil || plano.Dados() != v {
		return "", false
	}
	// Modelo-base comparável omite imagem e revisão do app. Confira também o
	// insumo de adoção exato que o provisionador usou para criar a referência.
	var doc struct {
		Services map[string]struct{ Image, Hostname string }
	}
	if json.Unmarshal([]byte(i.Modelos.BaseJSON), &doc) != nil || doc.Services["app"].Image != img.Base.Identidade.Referencia ||
		doc.Services["db"].Image != img.Banco.Identidade.Referencia || doc.Services["db"].Hostname == "" {
		return "", false
	}
	return doc.Services["db"].Hostname, true
}

func socketsSeparados(a, b observador.SocketEsperado) bool {
	return a.Caminho != "" && b.Caminho != "" && a.Caminho != b.Caminho && a.Inode != 0 && b.Inode != 0 &&
		(a.Dispositivo != b.Dispositivo || a.Inode != b.Inode)
}

func comPins(e retratoapp.Esperado, p observador.PinsReferencia) retratoapp.Esperado {
	q := *e.Engine.Qualificacao
	q.ConfigApp, q.HostConfigApp, q.ConfigDB, q.HostConfigDB = p.ConfigApp, p.HostConfigApp, p.ConfigDB, p.HostConfigDB
	q.HostnameAppAutomatico = true
	e.Engine.Qualificacao = &q
	return e
}

func observarReferencia(ctx context.Context, e retratoapp.Esperado, refApp, refDB, hostnameDB string, medir medirReferencia, observar observarRetrato) (observador.PinsReferencia, retratoapp.Retrato, error) {
	semPins := e.Engine
	semPins.Qualificacao = nil
	pins, err := medir(ctx, semPins, refApp, refDB, hostnameDB)
	if err != nil {
		return observador.PinsReferencia{}, retratoapp.Retrato{}, errReferencia
	}
	r, err := observar(ctx, comPins(e, pins))
	if err != nil || ctx.Err() != nil || r.Fisico.RevisaoApp != e.Engine.RevisaoApp || r.RevisaoSaude != e.Engine.RevisaoApp ||
		r.Fisico.ImagemAppID != e.Engine.ImagemAppID || r.Fisico.ImagemCandidataID != e.Engine.ImagemCandidataID || r.Historico == nil {
		return observador.PinsReferencia{}, retratoapp.Retrato{}, errReferencia
	}
	return pins, r, nil
}

func chaveValida(chave ed25519.PrivateKey) bool {
	return len(chave) == ed25519.PrivateKeySize && bytes.Equal(chave, ed25519.NewKeyFromSeed(chave[:ed25519.SeedSize]))
}

func (i EntradaEmissao) assinar(ctx context.Context, prova ProvaConfiguracao, historico []lote.Registro, agora time.Time,
	chaveConfig, chaveQualificacao ed25519.PrivateKey) (Configuracao, implantacao.Qualificacao, error) {
	v := prova.Evidencia
	q := implantacao.Qualificacao{Politica: autoridade.Politica{ChavePublica: chaveQualificacao.Public().(ed25519.PublicKey), Epoca: i.Epoca, ValidadeMaxima: i.Validade},
		ImagemAlvo: i.Imagens.Alvo.Identidade, PerfilSHA256: i.PerfilSHA256, PlanoSHA256: i.PlanoSHA256, BackupSHA256: i.BackupSHA256}
	vinculo := autoridade.Vinculo{AlvoOperacional: prova.AlvoOperacional, Base: v.Base, Alvo: v.Alvo, ImagemBaseID: v.ImagemBaseID, ImagemAlvo: q.ImagemAlvo,
		ModeloBaseSHA256: v.SHA256ModeloBase, ModeloAlvoSHA256: v.SHA256ModeloAlvo, PerfilSHA256: q.PerfilSHA256, PlanoSHA256: q.PlanoSHA256, BackupSHA256: q.BackupSHA256}
	l := autoridade.Lote{Anteriores: make([]autoridade.Migracao, 0, len(historico)), Novas: []autoridade.Migracao{}}
	for _, m := range historico {
		l.Anteriores = append(l.Anteriores, autoridade.Migracao{Nome: m.Nome, SHA256: m.SHA256})
	}
	var err error
	q.Pacote, err = i.assinarRecibo(ctx, vinculo, l, autoridade.Ensaios{App: true}, agora, chaveQualificacao)
	if err != nil {
		return Configuracao{}, implantacao.Qualificacao{}, errEmissao
	}
	c, err := assinarProva(ctx, prova, ContextoAssinatura, chaveConfig)
	if err != nil {
		return Configuracao{}, implantacao.Qualificacao{}, err
	}
	return c, q, nil
}

func (i EntradaEmissao) assinarRecibo(ctx context.Context, vinculo autoridade.Vinculo, l autoridade.Lote, ensaios autoridade.Ensaios,
	agora time.Time, chave ed25519.PrivateKey) (autoridade.Pacote, error) {
	politica := autoridade.Politica{ChavePublica: chave.Public().(ed25519.PublicKey), Epoca: i.Epoca, ValidadeMaxima: i.Validade}
	ver, err := autoridade.Preparar(politica, autoridade.Esperado{Vinculo: vinculo, Lote: l})
	if err != nil || agora.Unix() <= 0 || ctx.Err() != nil {
		return autoridade.Pacote{}, errEmissao
	}
	manifesto := autoridade.Manifesto{Formato: autoridade.Formato, Papel: autoridade.Papel, Aplicativo: autoridade.Aplicativo,
		Epoca: i.Epoca, Sequencia: i.Sequencia, EmitidaEm: agora.Unix(), ExpiraEm: agora.Add(i.Validade).Unix(), Vinculo: vinculo, Lote: l, Ensaios: ensaios}
	m, err := json.Marshal(manifesto)
	if err != nil {
		return autoridade.Pacote{}, errEmissao
	}
	sigRecibo, err := chave.Sign(nil, m, &ed25519.Options{Context: autoridade.ContextoAssinatura})
	if err != nil {
		return autoridade.Pacote{}, errEmissao
	}
	pacote := autoridade.Pacote{Manifesto: m, Assinatura: sigRecibo}
	if _, err := ver.Verificar(pacote, agora); err != nil || ctx.Err() != nil {
		return autoridade.Pacote{}, errEmissao
	}
	return pacote, nil
}

func assinarProva(ctx context.Context, prova ProvaConfiguracao, contexto string, chave ed25519.PrivateKey) (Configuracao, error) {
	b, err := json.Marshal(prova)
	if err != nil || len(b) > limiteProva || ctx.Err() != nil {
		return Configuracao{}, errEmissao
	}
	sigConfig, err := chave.Sign(nil, b, &ed25519.Options{Context: contexto})
	if err != nil || ctx.Err() != nil {
		return Configuracao{}, errEmissao
	}
	return Configuracao{Prova: b, Assinatura: sigConfig, Chave: chave.Public().(ed25519.PublicKey)}, nil
}
