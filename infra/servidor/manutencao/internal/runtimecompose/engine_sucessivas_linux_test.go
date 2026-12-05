// Ensaia duas trocas exclusivas do app sem reprovisionar a referência nem a adoção.
package runtimecompose

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"maps"
	"os"
	"slices"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retratoapp"
)

// SaltoQA entrega somente os insumos da adoção já fixada e as provas da referência.
type SaltoQA struct {
	Indice                             int
	Alvo, Journal, Ancora, Raiz, Trava string
	ManifestoQualificacaoSHA256        string
	Modelos                            implantacao.Configuracao
	Troca                              implantacao.Pedido
	Compose                            Configuracao
	Historico                          []lote.Registro
	Origem, Receptor                   copia.Banco
	ConferirBancos                     func(context.Context) error
	ObservarRecuperacao                func(context.Context, copia.Banco, string) (string, error)
}

// EnsaiarTrocasSucessivasQA reutiliza dois Engines e delega um disparo ao teste externo por salto.
func EnsaiarTrocasSucessivasQA(t *testing.T, disparar func(context.Context, SaltoQA) implantacao.Resultado) {
	exigirPerimetroQA(t, false)
	ctx, cancelar := context.WithTimeout(t.Context(), 9*time.Minute)
	defer cancelar()
	t.Cleanup(func() {
		if !t.Failed() {
			t.Log(`{"engines":2,"disparos_confirmados":2,"backups_recuperados":2,"trocas_confirmadas":2,"sqls_historicos_preservados":57,"migracoes_aplicadas_na_origem":0,"limpeza":"confirmada"}`)
		}
	})
	vigiarSocketPadraoQA(t)
	g := lerGenealogiaQA(t, ctx, ferramentasQA+"/genealogia.git")
	e := iniciarEngineQA(t, ctx, adocaoQA)
	imgs, configs, pilha := e.provisionarSucessivasQA(t, ctx, g)
	_, alvo, journal, ancora := motorQA(t)
	trava := adocaoQA + "/trava"
	// O espelho e seus sockets de teste ficam no tmpfs privado, nunca no /tmp da VM.
	t.Setenv("TMPDIR", adocaoQA)
	bancoTestemunha, pinVolume := prepararSocketCopiaQA(t, ctx, e, pilha.esperado.Engine.Servicos["db"].ID,
		pilha.esperado.Engine.VolumeBanco.Origem+"/copia", pilha.esperado.Banco.Cluster)
	origem, pinOrigem, desmontar := projetarSocketCopiaQA(t, bancoTestemunha, pinVolume)
	pubConfig, privConfig, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal("chave efêmera de configuração indisponível")
	}
	pubRecibo, privRecibo, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal("chave efêmera de qualificação indisponível")
	}
	executor := e.executorQA(t)
	canal, encerrar := abrirReferenciaSucessivaQA(t, ctx)
	var primeira Emissao
	clusters := []string{origem.Cluster}
	exigirJournalQA(t, journal, alvo, ancora, 0)
	for n, cfg := range configs {
		p := g.pedidoQA(t, n, cfg, pilha.esperado, alvo)
		i := entradaQA(pilha.esperado, retratoapp.Esperado{}, cfg, imgs[n])
		receptor, pinReceptor, remover := prepararReceptorQA(t, ctx, e, imgs[n].Banco, n)
		if slices.Contains(clusters, receptor.Cluster) {
			t.Fatal("receptor não é um novo cluster descartável")
		}
		clusters = append(clusters, receptor.Cluster)
		retrato := retratoCopiaQA(t, ctx, bancoTestemunha, pilha.historico)
		prova := canal(insumosReferenciaQA{pilha.esperado, alvo, privConfig, privRecibo})
		// Fixa os bytes assinados recebidos da referência, sem recodificar o manifesto.
		manifestoSHA256 := shaQA(prova.Recibo.Manifesto)
		var recibo autoridade.Manifesto
		if json.Unmarshal(prova.Recibo.Manifesto, &recibo) != nil || recibo.Epoca != i.Epoca || recibo.Sequencia != uint64(n+1) {
			t.Fatal("sequência inesperada na emissão de referência")
		}
		p.Qualificacao = implantacao.Qualificacao{Politica: autoridade.Politica{ChavePublica: pubRecibo, Epoca: i.Epoca, ValidadeMaxima: i.Validade}, Pacote: prova.Recibo, ImagemAlvo: imgs[n].Alvo.Identidade, PerfilSHA256: i.PerfilSHA256}
		c := Configuracao{Chave: pubConfig, Prova: prova.Prova, Assinatura: prova.Assinatura, Executor: executor}
		if n == 0 {
			primeira = prova
		} else {
			antiga := Configuracao{Chave: pubConfig, Prova: primeira.Prova, Assinatura: primeira.Assinatura, Executor: executor}
			if _, ok := autenticar(antiga, p); ok {
				t.Fatal("a prova anterior autenticou outro salto")
			}
		}
		pilha.exigirEstado(t, ctx, imgs[n].Base, cfg.Base)
		exigirJournalQA(t, journal, alvo, ancora, 3*n)
		conferirBancos := func(context.Context) error {
			for _, pin := range []observador.SocketEsperado{pinOrigem, pinVolume, pinReceptor, pilha.esperado.Banco.Socket} {
				if err := pin.Conferir(); err != nil {
					return err
				}
			}
			return nil
		}
		observar := func(ctx context.Context, b copia.Banco, schema string) (string, error) {
			return observarCopiaQA(ctx, b, schema, receptor, retrato, conferirBancos)
		}
		r := disparar(ctx, SaltoQA{Indice: n, Alvo: alvo, Journal: journal, Ancora: ancora, Raiz: adocaoQA, Trava: trava,
			ManifestoQualificacaoSHA256: manifestoSHA256, Modelos: cfg, Troca: p, Compose: c, Historico: g.historico, Origem: origem, Receptor: receptor,
			ConferirBancos: conferirBancos, ObservarRecuperacao: observar})
		exigirResultadoQA(t, r, implantacao.Confirmado, "app_atualizado")
		exigirJournalQA(t, journal, alvo, ancora, 3*(n+1))
		pilha.avancarAppQA(t, ctx, imgs[n], cfg.Alvo)
		remover()
		if n+1 < len(configs) {
			pilha.fixarCandidataQA(imgs[n+1].Alvo)
		}
	}
	encerrar()
	desmontar()
	pilha.remover(t, ctx, pilha.esperado.Engine.Servicos["app"].ID)
}

func TestEmitirTrocasSucessivasNaReferencia(t *testing.T) {
	exigirPerimetroQA(t, true)
	// A resposta privada não deve ser herdada pelo daemon nem pelo app.
	syscall.CloseOnExec(3)
	saida := os.NewFile(3, "emissoes")
	if saida == nil {
		t.Fatal("transporte privado indisponível")
	}
	defer saida.Close()
	entrada := bufio.NewReaderSize(os.Stdin, limiteProva)
	ctx, cancelar := context.WithTimeout(t.Context(), 8*time.Minute)
	defer cancelar()
	g := lerGenealogiaQA(t, ctx, ferramentasQA+"/genealogia.git")
	e := iniciarEngineQA(t, ctx, referenciaQA)
	imgs, configs, pilha := e.provisionarSucessivasQA(t, ctx, g)
	executor := e.executorQA(t)
	var inicial insumosReferenciaQA
	for n, cfg := range configs {
		var i insumosReferenciaQA
		lerQuadroQA(t, entrada, &i)
		a, r := i.Adocao, pilha.esperado
		if a.Engine.Raiz != adocaoQA+"/dados" || a.Engine.Socket.Caminho != adocaoQA+"/engine.sock" ||
			a.Engine.Redes[redeQA] == r.Engine.Redes[redeQA] || a.Engine.Socket.Dispositivo == r.Engine.Socket.Dispositivo ||
			a.Banco.Socket.Dispositivo == r.Banco.Socket.Dispositivo || !chaveValida(i.Configuracao) || !chaveValida(i.Qualificacao) {
			t.Fatal("insumos privados ou separação da referência não confirmados")
		}
		if _, err := os.Lstat(a.Engine.Socket.Caminho); !os.IsNotExist(err) {
			t.Fatal("o socket da adoção está visível na referência")
		}
		if n == 0 {
			inicial = i
		} else if i.Alvo != inicial.Alvo || a.Banco != inicial.Adocao.Banco || a.Engine.Socket != inicial.Adocao.Engine.Socket ||
			a.Engine.Daemon != inicial.Adocao.Engine.Daemon || a.Engine.VolumeBanco != inicial.Adocao.Engine.VolumeBanco ||
			!maps.Equal(a.Engine.Redes, inicial.Adocao.Engine.Redes) || a.Engine.Servicos["db"].ID != inicial.Adocao.Engine.Servicos["db"].ID ||
			a.Engine.Servicos["db"].Inicio != inicial.Adocao.Engine.Servicos["db"].Inicio || a.Engine.Servicos["app"].ID == inicial.Adocao.Engine.Servicos["app"].ID ||
			!bytes.Equal(i.Configuracao, inicial.Configuracao) || !bytes.Equal(i.Qualificacao, inicial.Qualificacao) {
			t.Fatal("a adoção não preservou a instalação entre os saltos")
		}
		p := g.pedidoQA(t, n, cfg, a, i.Alvo)
		insumos := entradaQA(a, r, cfg, imgs[n])
		insumos.Sequencia = uint64(n + 1)
		prova, err := EmitirEmReferencia(ctx, p, insumos, i.Configuracao, i.Qualificacao, executor)
		if err != nil {
			t.Fatal("troca na referência não confirmada:", err)
		}
		pilha.avancarAppQA(t, ctx, imgs[n], cfg.Alvo)
		if n+1 < len(configs) {
			pilha.fixarCandidataQA(imgs[n+1].Alvo)
		} else {
			pilha.remover(t, ctx, pilha.esperado.Engine.Servicos["app"].ID)
		}
		if json.NewEncoder(saida).Encode(prova) != nil {
			t.Fatal("emissão de referência não transportada")
		}
	}
}

func abrirReferenciaSucessivaQA(t *testing.T, ctx context.Context) (func(insumosReferenciaQA) Emissao, func()) {
	t.Helper()
	cmd := comandoReferenciaQA(t, ctx, "TestEmitirTrocasSucessivasNaReferencia", "9m")
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal("canal de provas indisponível")
	}
	t.Cleanup(func() { _ = r.Close(); _ = w.Close() })
	pedidos, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal("canal de pedidos indisponível")
	}
	t.Cleanup(func() { _ = pedidos.Close() })
	var log bytes.Buffer
	cmd.Stdout, cmd.WaitDelay = limiteQA{&log}, 2*time.Second
	cmd.ExtraFiles = []*os.File{w}
	if cmd.Start() != nil {
		t.Fatal("processo de referência não iniciado")
	}
	_ = w.Close()
	fim := make(chan error, 1)
	go func() { fim <- cmd.Wait() }()
	go func() {
		<-ctx.Done()
		_ = r.Close() // Desbloqueia a leitura mesmo se algum descritor sobreviver ao prazo.
	}()
	encerrado := false
	encerrar := func() {
		t.Helper()
		if encerrado {
			return
		}
		encerrado = true
		_ = pedidos.Close()
		if err := <-fim; err != nil {
			t.Errorf("referência não encerrou normalmente:\n%s", log.String())
		}
	}
	t.Cleanup(encerrar)
	enviar := json.NewEncoder(pedidos)
	receber := bufio.NewReaderSize(r, 4*limiteProva)
	return func(i insumosReferenciaQA) Emissao {
		t.Helper()
		if enviar.Encode(i) != nil {
			encerrar()
			t.Fatal("pedido não chegou à referência")
		}
		var prova Emissao
		lerQuadroQA(t, receber, &prova)
		return prova
	}, encerrar
}

func lerQuadroQA(t *testing.T, r *bufio.Reader, destino any) {
	t.Helper()
	b, err := r.ReadSlice('\n')
	if err != nil || json.Unmarshal(b, destino) != nil {
		t.Fatal("quadro privado inválido ou indisponível")
	}
}

func (g genealogiaQA) pedidoQA(t *testing.T, n int, cfg implantacao.Configuracao, base retratoapp.Esperado, alvo string) implantacao.Pedido {
	t.Helper()
	plano, err := implantacao.Preparar(cfg)
	if err != nil {
		t.Fatal("modelos da troca sucessiva recusados:", err)
	}
	return pedidoInventariosQA(t, plano, base, alvo, g.inventarios[n], g.inventarios[n+1])
}

func (e *engineQA) provisionarSucessivasQA(t *testing.T, ctx context.Context, g genealogiaQA) ([2]ImagensSeladas, [2]implantacao.Configuracao, pilhaQA) {
	t.Helper()
	r := registroQA{}
	banco := r.carregarPostgres(t, ferramentasQA+"/postgres")
	var apps [3]ImagemSelada
	ids := make(map[string]bool)
	for n, i := range g.inventarios {
		apps[n] = r.empacotarAppQA(t, i.Revisao, camadaQA{})
		if ids[apps[n].Identidade.ID] {
			t.Fatal("duas revisões têm a mesma identidade OCI")
		}
		ids[apps[n].Identidade.ID] = true
	}
	e.importarQA(t, ctx, r, apps[0], apps[1], apps[2], banco)
	var imagens [2]ImagensSeladas
	var configs [2]implantacao.Configuracao
	for n := range imagens {
		imagens[n] = ImagensSeladas{Base: apps[n], Alvo: apps[n+1], Banco: banco}
		configs[n] = e.modelosComSocketQA(t, ctx, imagens[n], g.inventarios[n].Revisao, g.inventarios[n+1].Revisao, ","+pgDadosQA+"/copia")
	}
	return imagens, configs, e.subirPilhaComSocketQA(t, ctx, imagens[0], configs[0], g.historico, "copia")
}

func (p *pilhaQA) avancarAppQA(t *testing.T, ctx context.Context, imagem ImagensSeladas, revisao string) {
	t.Helper()
	app := p.observarEstadoQA(t, ctx, imagem.Alvo, revisao)
	p.esperado.Engine.Servicos["app"] = app
	p.esperado.Engine.RevisaoApp, p.esperado.Engine.ImagemAppID = revisao, imagem.Alvo.Identidade.ID
}

func (p *pilhaQA) fixarCandidataQA(alvo ImagemSelada) {
	p.esperado.Engine.ReferenciaCandidata, p.esperado.Engine.ImagemCandidataID = alvo.Identidade.Referencia, alvo.Identidade.ID
}
