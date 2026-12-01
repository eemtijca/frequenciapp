// Emite a prova composta somente após observar o DDL e a troca na referência descartável.
package runtimecompose

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retratoapp"
)

// EntradaEmissaoTransicao separa os pins do destino dos insumos usados para
// executar o ensaio. PlanoAdotado contém apenas pins da autoridade, sem acesso
// ao conjunto de backup adotado. PedidoDDL é para o banco da referência.
// Os digests opcionais de EntradaEmissao devem ficar vazios neste caminho.
type EntradaEmissaoTransicao struct {
	EntradaEmissao
	PlanoAdotado migracaooperacional.Plano
	PedidoDDL    migrador.Pedido
	DestinoDDL   migrador.Destino
	Marcador     string // Nome absoluto da autorização no supervisor da referência.
	DadosSHA256  string // Pin independente da massa testemunha, incluindo a chave da linha.
}

// AtorDDLReferencia pertence ao supervisor, nunca à candidata. Aplicar executa
// apenas o pedido conferido em perímetro descartável, cria a autorização só no
// Marcador cadastrado, recolhe o ator e revoga a autorização antes de retornar.
// MedirDados lê a massa sintética no banco fixado, em sessão somente leitura,
// independentemente do aplicador e do app. O retorno de Aplicar não prova commit.
type AtorDDLReferencia struct {
	Aplicar    func(ctx context.Context, destino migrador.Destino, pedido migrador.Pedido, marcador string) error
	MedirDados func(context.Context, retratoapp.BancoEsperado) (string, error)
}

// LeitorCatalogoReferencia é instalado pelo supervisor, não pelo aplicador.
// Deve recolher um processo confiável sob o UID do socket, em perímetro de
// leitura, sem autorização, chaves, Engine ou destino adotado. O processo
// preserva o dispositivo/inode e a identidade SQL, usando o psql pinado.
// Apenas a observação concluída com sucesso pode devolver um estado exato.
type LeitorCatalogoReferencia func(context.Context, migrador.Destino, migrador.Pedido) (migrador.Estado, error)

// EmitirTransicaoEmReferencia assina somente depois de observar a base, o mesmo
// app após o commit e a revogação, e o novo app com o mesmo banco migrado. O
// supervisor mantém a exclusão de escritores e protege o marcador, os clientes
// e os sockets em namespaces descartáveis, sem projetar a instalação adotada.
// Falha retorna envelopes vazios; não repete, compensa nem concilia efeitos.
func EmitirTransicaoEmReferencia(ctx context.Context, p implantacao.Pedido, i EntradaEmissaoTransicao,
	chaveConfig, chaveQualificacao ed25519.PrivateKey, executor *ExecutorLinux, ator AtorDDLReferencia, lerCatalogo LeitorCatalogoReferencia) (Emissao, error) {
	if executor == nil || executor.socket != i.Referencia.Engine.Socket || executor.socket == i.Adocao.Engine.Socket {
		return Emissao{}, errEmissao
	}
	return emitirTransicaoReferencia(ctx, p, i, chaveConfig, chaveQualificacao, ator,
		partidaReferencia(executor), observador.MedirPinsReferencia, retratoapp.Observar, lerCatalogo)
}

// EmitirAditivaEmReferencia usa a política de primeiro pai explicitamente. O
// histórico é o observado na adoção antes da cópia, não o declarado no recibo.
func EmitirAditivaEmReferencia(ctx context.Context, p implantacao.Pedido, i EntradaEmissaoTransicao, historico []lote.Registro,
	chaveConfig, chaveQualificacao ed25519.PrivateKey, executor *ExecutorLinux, ator AtorDDLReferencia, lerCatalogo LeitorCatalogoReferencia) (Emissao, error) {
	if executor == nil || executor.socket != i.Referencia.Engine.Socket || executor.socket == i.Adocao.Engine.Socket {
		return Emissao{}, errEmissao
	}
	return emitirTransicao(ctx, p, i, chaveConfig, chaveQualificacao, ator, partidaReferencia(executor),
		observador.MedirPinsReferencia, retratoapp.Observar, lerCatalogo, &primeiroPaiReferencia{historico: slices.Clone(historico)})
}

type primeiroPaiReferencia struct{ historico []lote.Registro }

func emitirTransicaoReferencia(ctx context.Context, p implantacao.Pedido, i EntradaEmissaoTransicao,
	chaveConfig, chaveQualificacao ed25519.PrivateKey, ator AtorDDLReferencia,
	trocar trocaReferencia, medir medirReferencia, observar observarRetrato, lerCatalogo LeitorCatalogoReferencia) (Emissao, error) {
	return emitirTransicao(ctx, p, i, chaveConfig, chaveQualificacao, ator, trocar, medir, observar, lerCatalogo, nil)
}

func emitirTransicao(ctx context.Context, p implantacao.Pedido, i EntradaEmissaoTransicao,
	chaveConfig, chaveQualificacao ed25519.PrivateKey, ator AtorDDLReferencia,
	trocar trocaReferencia, medir medirReferencia, observar observarRetrato, lerCatalogo LeitorCatalogoReferencia, aditiva *primeiroPaiReferencia) (Emissao, error) {
	if ctx == nil || ctx.Err() != nil || ator.Aplicar == nil || ator.MedirDados == nil || trocar == nil || lerCatalogo == nil ||
		!chaveValida(chaveConfig) || !chaveValida(chaveQualificacao) || bytes.Equal(chaveConfig, chaveQualificacao) {
		return Emissao{}, errEmissao
	}
	hostnameDB, ok := i.validar(p)
	validarDDL := migrador.ValidarTransicao
	if aditiva != nil {
		validarDDL = migrador.ValidarAditiva
	}
	if !ok || !i.vinculosDDL(validarDDL) || conferirDestinoMigracao(ctx, i.Referencia.Banco, i.DestinoDDL, i.PedidoDDL.Aprovacao.Identidade) != nil {
		return Emissao{}, errEmissao
	}
	v, imgs := p.Plano.Dados(), i.Imagens
	prova := ProvaConfiguracao{Formato: FormatoProva, Papel: PapelProvaTransicao, AlvoOperacional: p.AlvoOperacional, ImpressaoBanco: p.Identidade.Banco,
		Evidencia: implantacao.EvidenciaAtestada{Vinculo: v, ImagemBaseID: imgs.Base.Identidade.ID, ImagemAlvoID: imgs.Alvo.Identidade.ID}}
	if p.Evidencia != (implantacao.EvidenciaAtestada{}) && p.Evidencia != prova.Evidencia {
		return Emissao{}, errEmissao
	}
	p.Evidencia = prova.Evidencia
	p.Qualificacao = implantacao.Qualificacao{ImagemAlvo: imgs.Alvo.Identidade, PerfilSHA256: i.PerfilSHA256}
	a := i.PlanoAdotado.Aprovacao
	l := loteTransicao(a)
	calcularVinculo := func(sha string) (autoridade.Vinculo, error) {
		if aditiva == nil {
			return implantacao.VinculoTransicao(p, i.PlanoAdotado, sha)
		}
		e, err := implantacao.CalcularExpectativaAditiva(p, aditiva.historico, i.PlanoAdotado, sha)
		return e.Vinculo, err
	}
	if aditiva != nil {
		arquivos, err := migracaooperacional.ConferirLoteAditivo(migracaooperacional.PrimeiroPaiAditivo{
			Base: p.MigracoesBase, Alvo: p.MigracoesAlvo, Historico: aditiva.historico,
		}, a)
		if err != nil || !slices.Equal(arquivos, i.PedidoDDL.Arquivos) {
			return Emissao{}, errEmissao
		}
	}
	// Valida os vínculos e o inventário da adoção antes de qualquer efeito.
	// O digest real substitui este valor somente depois das observações.
	vinculo, err := calcularVinculo(somaProva(nil))
	if err != nil {
		return Emissao{}, errEmissao
	}
	if _, err := autoridade.Preparar(autoridade.Politica{ChavePublica: chaveQualificacao.Public().(ed25519.PublicKey), Epoca: i.Epoca, ValidadeMaxima: i.Validade},
		autoridade.Esperado{Vinculo: vinculo, Lote: l}); err != nil {
		return Emissao{}, errEmissao
	}
	semMarcador, fechar, err := abrirMarcadorReferencia(i.Marcador)
	if err != nil {
		return Emissao{}, err
	}
	defer fechar()
	if !semMarcador() {
		return Emissao{}, errReferencia
	}

	base := i.Referencia
	d, ddl := i.DestinoDDL, i.PedidoDDL
	conferirBanco := func(estado migrador.Estado) bool {
		if ctx.Err() != nil || !semMarcador() || conferirDestinoMigracao(ctx, base.Banco, d, ddl.Aprovacao.Identidade) != nil {
			return false
		}
		atual, err := lerCatalogo(ctx, d, ddl)
		if err != nil || atual != estado || ctx.Err() != nil || !semMarcador() || base.Banco.Socket.Conferir() != nil {
			return false
		}
		dados, err := ator.MedirDados(ctx, base.Banco)
		return err == nil && dados == i.DadosSHA256 && ctx.Err() == nil && semMarcador() && base.Banco.Socket.Conferir() == nil
	}
	refBase, refAlvo, refDB := imgs.Base.Identidade.Referencia, imgs.Alvo.Identidade.Referencia, imgs.Banco.Identidade.Referencia
	pins, antes, err := observarReferencia(ctx, base, refBase, refDB, hostnameDB, medir, observar)
	if err != nil || antes.Fisico.App.ID != base.Engine.Servicos["app"].ID || antes.Fisico.App.Inicio != base.Engine.Servicos["app"].Inicio ||
		!hashValido.MatchString(antes.ImpressaoBanco) || antes.ImpressaoBanco == p.Identidade.Banco || !historicoExato(antes.Historico, l.Anteriores) {
		return Emissao{}, errReferencia
	}
	prova.Base = comPins(i.Adocao, pins)
	prova.Alvo = PinsApp{Config: pins.ConfigApp, HostConfig: pins.HostConfigApp}
	if !prova.confere(p) {
		return Emissao{}, errEmissao
	}
	if !conferirBanco(migrador.SemCommit) || base.Engine.Socket.Conferir() != nil || ator.Aplicar(ctx, d, ddl, i.Marcador) != nil || ctx.Err() != nil || !semMarcador() {
		return Emissao{}, errReferencia
	}

	completo := slices.Concat(l.Anteriores, l.Novas)
	pinsMeio, meio, err := observarReferencia(ctx, base, refBase, refDB, hostnameDB, medir, observar)
	if err != nil || pinsMeio != pins || meio.Fisico.App != antes.Fisico.App || !preservadaReferencia(antes, meio) ||
		!historicoExato(meio.Historico, completo) || !conferirBanco(migrador.JaAplicado) ||
		base.Engine.Socket.Conferir() != nil || trocar(ctx, base.Engine.Socket, p.Plano) != nil || ctx.Err() != nil {
		return Emissao{}, errReferencia
	}
	alvo := base
	alvo.Engine.Servicos = maps.Clone(base.Engine.Servicos)
	app := alvo.Engine.Servicos["app"]
	app.ID, app.Inicio = "", ""
	alvo.Engine.Servicos["app"] = app
	alvo.Engine.RevisaoApp, alvo.Engine.ImagemAppID = v.Alvo, imgs.Alvo.Identidade.ID
	pinsAlvo, depois, err := observarReferencia(ctx, alvo, refAlvo, refDB, hostnameDB, medir, observar)
	if err != nil || depois.Fisico.App.ID == "" || depois.Fisico.App.ID == antes.Fisico.App.ID || depois.Fisico.App.Inicio == "" ||
		!preservadaReferencia(antes, depois) || !historicoExato(depois.Historico, completo) ||
		pins.ConfigDB != pinsAlvo.ConfigDB || pins.HostConfigDB != pinsAlvo.HostConfigDB || !conferirBanco(migrador.JaAplicado) {
		return Emissao{}, errReferencia
	}

	prova.Alvo = PinsApp{Config: pinsAlvo.ConfigApp, HostConfig: pinsAlvo.HostConfigApp}
	if !prova.confere(p) || base.Engine.Socket.Conferir() != nil {
		return Emissao{}, errEmissao
	}
	conf, err := assinarProva(ctx, prova, ContextoAssinaturaTransicao, chaveConfig)
	if err != nil {
		return Emissao{}, err
	}
	vinculo, err = calcularVinculo(somaProva(conf.Prova))
	if err != nil {
		return Emissao{}, errEmissao
	}
	recibo, err := i.assinarRecibo(ctx, vinculo, l, autoridade.Ensaios{App: true, Migracoes: true}, time.Now(), chaveQualificacao)
	if err != nil {
		return Emissao{}, err
	}
	return Emissao{Prova: conf.Prova, Assinatura: conf.Assinatura, Recibo: recibo}, nil
}

func (i EntradaEmissaoTransicao) vinculosDDL(validar func(migrador.Pedido) error) bool {
	a, r := i.PlanoAdotado.Aprovacao, i.PedidoDDL.Aprovacao
	adocao, ref, d := i.Adocao.Banco, i.Referencia.Banco, i.DestinoDDL
	return i.PlanoSHA256 == "" && i.BackupSHA256 == "" && hashValido.MatchString(i.PlanoAdotado.TestemunhoSHA256) &&
		hashValido.MatchString(i.PlanoAdotado.AmbienteSHA256) && hashValido.MatchString(i.PlanoAdotado.CustodiaSHA256) &&
		hashValido.MatchString(i.DadosSHA256) && a.BackupSHA256 != r.BackupSHA256 &&
		identidadeConfere(adocao, a.Identidade) && identidadeConfere(ref, r.Identidade) &&
		strings.HasPrefix(ref.Nome, "qa_") && d.Usuario == "ensaio" && d.PSQL == "/usr/lib/postgresql/17/bin/psql" && d.SocketEsperado == ref.Socket &&
		socketsSeparados(i.Adocao.Engine.Socket, ref.Socket) && socketsSeparados(i.Referencia.Engine.Socket, adocao.Socket) &&
		socketsSeparados(i.Referencia.Engine.Socket, ref.Socket) && a.Base == r.Base && a.Alvo == r.Alvo &&
		a.ImpressaoBase == r.ImpressaoBase && a.ImpressaoAlvo == r.ImpressaoAlvo &&
		slices.Equal(a.Anteriores, r.Anteriores) && slices.Equal(a.Novas, r.Novas) &&
		i.PedidoDDL.Autorizacao == nil && i.PedidoDDL.IntencaoSHA256 == "" && validar(i.PedidoDDL) == nil
}

func preservadaReferencia(antes, atual retratoapp.Retrato) bool {
	return antes.ImpressaoBanco == atual.ImpressaoBanco && antes.Fisico.Daemon == atual.Fisico.Daemon && antes.Fisico.Projeto == atual.Fisico.Projeto &&
		maps.Equal(antes.Fisico.Preservados, atual.Fisico.Preservados) && maps.Equal(antes.Fisico.Redes, atual.Fisico.Redes)
}

func historicoExato(h []lote.Registro, esperado []autoridade.Migracao) bool {
	return slices.EqualFunc(h, esperado, func(r lote.Registro, m autoridade.Migracao) bool {
		return r == (lote.Registro{Nome: m.Nome, SHA256: m.SHA256, Completa: true})
	})
}

func abrirMarcadorReferencia(caminho string) (ausente func() bool, fechar func() error, err error) {
	if !filepath.IsAbs(caminho) || filepath.Clean(caminho) != caminho || caminho == "/" {
		return nil, nil, errEmissao
	}
	pasta, nome := filepath.Dir(caminho), filepath.Base(caminho)
	if real, err := filepath.EvalSymlinks(pasta); err != nil || real != pasta {
		return nil, nil, errEmissao
	}
	r, err := os.OpenRoot(pasta)
	if err != nil {
		return nil, nil, errEmissao
	}
	info, err := r.Stat(".")
	if err != nil || info.Mode() != os.ModeDir|0700 {
		r.Close()
		return nil, nil, errEmissao
	}
	return func() bool {
		atual, err := os.Lstat(pasta)
		if err != nil || atual.Mode() != info.Mode() || !os.SameFile(info, atual) {
			return false
		}
		_, err = r.Lstat(nome)
		return errors.Is(err, os.ErrNotExist)
	}, r.Close, nil
}
