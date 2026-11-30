// Executa a emissão na referência e a implantação real na adoção descartável.
package runtimecompose

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"os/exec"
	"reflect"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retratoapp"
)

func TestTrocaSeladaRecusaPerimetroNaoAutorizado(t *testing.T) {
	for _, nome := range []string{"TestTrocaSeladaEngineDescartavel", "TestEmitirNoEngineDeReferencia", "TestTrocasSucessivasEngineDescartavel", "TestEmitirTrocasSucessivasNaReferencia", "TestTrocaComDDLDoCompose"} {
		t.Run(nome, func(t *testing.T) {
			ctx, cancelar := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancelar()
			exe, err := os.Executable()
			if err != nil {
				t.Fatal("binário do ensaio ausente")
			}
			c := exec.CommandContext(ctx, exe, "-test.run=^"+nome+"$")
			c.Env = []string{"FA_QA_ENGINE=1"}
			b, err := c.CombinedOutput()
			var saida *exec.ExitError
			if !errors.As(err, &saida) || saida.ExitCode() != 1 || !bytes.Contains(b, []byte("perímetro descartável não comprovado")) {
				t.Fatal("a variável isolada não produziu a recusa esperada")
			}
		})
	}
}

func TestTrocaSeladaEngineDescartavel(t *testing.T) {
	exigirPerimetroQA(t, false)
	ctx, cancelar := context.WithTimeout(t.Context(), 8*time.Minute)
	defer cancelar()
	t.Cleanup(func() {
		if !t.Failed() {
			t.Log(`{"engines":2,"emissao":"confirmada","consumo":"confirmado","recusas":3,"bancos_preservados":true,"limpeza":"confirmada"}`)
		}
	})
	vigiarSocketPadraoQA(t)
	e := iniciarEngineQA(t, ctx, adocaoQA)
	imgs, cfg, base := e.provisionarQA(t, ctx)
	motor, alvo, journal, ancora := motorQA(t)
	p := pedidoQA(t, cfg, base.esperado, alvo)
	pubConfig, chaveConfig, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal("chave efêmera de configuração indisponível")
	}
	pubRecibo, chaveRecibo, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal("chave efêmera de qualificação indisponível")
	}
	executor := e.executorQA(t)
	i := entradaQA(base.esperado, base.esperado, cfg, imgs)
	if emitida, err := EmitirEmReferencia(ctx, p, i, chaveConfig, chaveRecibo, executor); err == nil || !reflect.DeepEqual(emitida, Emissao{}) {
		t.Fatal("o Engine adotado pôde atestar a si próprio")
	}
	exigirIntacta := func() {
		t.Helper()
		base.exigirEstado(t, ctx, imgs.Base, revisaoBaseQA)
		exigirJournalQA(t, journal, alvo, ancora, 0)
	}
	exigirIntacta()
	prova := emitirEmOutroNamespaceQA(t, ctx, insumosReferenciaQA{base.esperado, alvo, chaveConfig, chaveRecibo})
	exigirIntacta()
	p.Qualificacao = implantacao.Qualificacao{Politica: autoridade.Politica{ChavePublica: pubRecibo, Epoca: i.Epoca, ValidadeMaxima: i.Validade}, Pacote: prova.Recibo, ImagemAlvo: imgs.Alvo.Identidade, PerfilSHA256: i.PerfilSHA256}
	c := Configuracao{Chave: pubConfig, Prova: prova.Prova, Assinatura: prova.Assinatura, Executor: executor}
	alterar := func(b []byte) []byte {
		if len(b) != ed25519.SignatureSize {
			t.Fatal("assinatura incompleta")
		}
		copia := bytes.Clone(b)
		copia[0] ^= 1
		return copia
	}
	invalida := c
	invalida.Assinatura = alterar(c.Assinatura)
	exigirResultadoQA(t, Implantar(ctx, p, invalida, motor), implantacao.Deferido, "prova_de_configuracao_nao_confirmada")
	exigirIntacta()
	pedidoInvalido := p
	pedidoInvalido.Qualificacao.Pacote.Assinatura = alterar(p.Qualificacao.Pacote.Assinatura)
	exigirResultadoQA(t, Implantar(ctx, pedidoInvalido, c, motor), implantacao.Deferido, "qualificacao_nao_confirmada")
	exigirIntacta()
	exigirResultadoQA(t, Implantar(ctx, p, c, motor), implantacao.Confirmado, "app_atualizado")
	exigirJournalQA(t, journal, alvo, ancora, 1)
	base.remover(t, ctx, base.exigirEstado(t, ctx, imgs.Alvo, revisaoAlvoQA))
}

type insumosReferenciaQA struct {
	Adocao                     retratoapp.Esperado
	Alvo                       string
	Configuracao, Qualificacao ed25519.PrivateKey
}

func emitirEmOutroNamespaceQA(t *testing.T, ctx context.Context, i insumosReferenciaQA) Emissao {
	t.Helper()
	arq, err := os.CreateTemp(raizQA, "emissao-")
	if err != nil {
		t.Fatal("transporte privado indisponível")
	}
	defer arq.Close()
	if os.Remove(arq.Name()) != nil {
		t.Fatal("transporte privado não isolado")
	}
	cmd := comandoReferenciaQA(t, ctx, "TestEmitirNoEngineDeReferencia", "5m")
	cmd.Stdin, cmd.ExtraFiles = bytes.NewReader(jsonQA(t, i)), []*os.File{arq}
	var saida bytes.Buffer
	cmd.Stdout, cmd.WaitDelay = limiteQA{&saida}, 2*time.Second
	if err := cmd.Run(); err != nil {
		t.Fatalf("ensaio na referência falhou:\n%s", saida.String())
	}
	if _, err := arq.Seek(0, io.SeekStart); err != nil {
		t.Fatal("emissão privada indisponível")
	}
	b, err := io.ReadAll(io.LimitReader(arq, 4*limiteProva))
	var prova Emissao
	if err != nil || json.Unmarshal(b, &prova) != nil || len(prova.Prova) == 0 || len(prova.Recibo.Manifesto) == 0 {
		t.Fatal("provas da referência indisponíveis")
	}
	return prova
}

func comandoReferenciaQA(t *testing.T, ctx context.Context, teste, prazo string) *exec.Cmd {
	t.Helper()
	var pais []string
	for _, classe := range []string{"mnt", "net", "pid"} {
		p, err := os.Readlink("/proc/self/ns/" + classe)
		if err != nil {
			t.Fatal("namespace da adoção não comprovado")
		}
		pais = append(pais, p)
	}
	cmd := exec.CommandContext(ctx, "/usr/bin/unshare", "--mount", "--net", "--pid", "--fork", "--kill-child", "--mount-proc", "--propagation", "private", "/usr/bin/bash", "-euc", `
  test "$$" = 1
  test "$(readlink /proc/self/ns/mnt)" != "$1"
  test "$(readlink /proc/self/ns/net)" != "$2"
  test "$(readlink /proc/self/ns/pid)" != "$3"
  umask 077
  mount -t tmpfs -o size=2g,mode=0700 tmpfs "$4"
  ip link set dev lo up
  FA_QA_ENGINE=1 /mnt/fa-go-qa/ensaio -test.run="^$5$" -test.timeout="$6"
 `, "bash", pais[0], pais[1], pais[2], raizQA, teste, prazo)
	cmd.Env = []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin"}
	cmd.Dir = "/"
	return cmd
}

func TestEmitirNoEngineDeReferencia(t *testing.T) {
	exigirPerimetroQA(t, true)
	// O descritor da emissão não deve chegar ao daemon nem a seus filhos.
	syscall.CloseOnExec(3)
	arq := os.NewFile(3, "emissao")
	if arq == nil {
		t.Fatal("transporte privado indisponível")
	}
	var i insumosReferenciaQA
	if json.NewDecoder(io.LimitReader(os.Stdin, 64<<10)).Decode(&i) != nil || i.Adocao.Engine.Raiz != adocaoQA+"/dados" || i.Adocao.Engine.Socket.Caminho != adocaoQA+"/engine.sock" || !chaveValida(i.Configuracao) || !chaveValida(i.Qualificacao) {
		t.Fatal("insumos privados da referência indisponíveis")
	}
	if _, err := os.Lstat(i.Adocao.Engine.Socket.Caminho); !os.IsNotExist(err) {
		t.Fatal("o socket da adoção está visível na referência")
	}
	ctx, cancelar := context.WithTimeout(t.Context(), 4*time.Minute)
	defer cancelar()
	var prova Emissao
	t.Cleanup(func() {
		defer arq.Close()
		if !t.Failed() {
			if json.NewEncoder(arq).Encode(prova) != nil {
				t.Error("emissão não transportada")
			}
		}
	})
	e := iniciarEngineQA(t, ctx, referenciaQA)
	imgs, cfg, ref := e.provisionarQA(t, ctx)
	if i.Adocao.Engine.Redes[redeQA] == ref.esperado.Engine.Redes[redeQA] ||
		i.Adocao.Engine.Socket.Dispositivo == ref.esperado.Engine.Socket.Dispositivo ||
		i.Adocao.Banco.Socket.Dispositivo == ref.esperado.Banco.Socket.Dispositivo {
		t.Fatal("rede ou armazenamento compartilhado na referência")
	}
	p := pedidoQA(t, cfg, i.Adocao, i.Alvo)
	var err error
	prova, err = EmitirEmReferencia(ctx, p, entradaQA(i.Adocao, ref.esperado, cfg, imgs), i.Configuracao, i.Qualificacao, e.executorQA(t))
	if err != nil {
		t.Fatal("emissão em referência não confirmada:", err)
	}
	ref.remover(t, ctx, ref.exigirEstado(t, ctx, imgs.Alvo, revisaoAlvoQA))
}

func exigirPerimetroQA(t *testing.T, ref bool) {
	t.Helper()
	if os.Getenv("FA_QA_ENGINE") == "" {
		t.Skip("exige o lançador do runner hospedado")
	}
	if os.Getenv("FA_QA_ENGINE") != "1" || !perimetroQA(ref) {
		t.Fatal("perímetro descartável não comprovado")
	}
}

func entradaQA(a, r retratoapp.Esperado, cfg implantacao.Configuracao, imgs ImagensSeladas) EntradaEmissao {
	return EntradaEmissao{Adocao: a, Referencia: r, Modelos: cfg, Imagens: imgs, PerfilSHA256: shaQA([]byte("perfil da fixture sintética")), Epoca: 1, Sequencia: 1, Validade: 5 * time.Minute}
}

func pedidoQA(t *testing.T, cfg implantacao.Configuracao, base retratoapp.Esperado, alvo string) implantacao.Pedido {
	t.Helper()
	plano, err := implantacao.Preparar(cfg)
	if err != nil {
		t.Fatal("modelos do ensaio recusados:", err)
	}
	entradas := []lote.Entrada{{Caminho: "prisma/migrations", Modo: "040000"}, {Caminho: "prisma/migrations/" + sqlHistoricoQA, Modo: "040000"}, {Caminho: "prisma/migrations/" + sqlHistoricoQA + "/migration.sql", Modo: "100644", Conteudo: sqlTabelaQA}}
	return pedidoInventariosQA(t, plano, base, alvo, lote.Inventario{Revisao: cfg.Base, Entradas: entradas}, lote.Inventario{Revisao: cfg.Alvo, PrimeiroPai: cfg.Base, Entradas: entradas})
}

func pedidoInventariosQA(t *testing.T, plano implantacao.Plano, base retratoapp.Esperado, alvo string, anterior, candidata lote.Inventario) implantacao.Pedido {
	t.Helper()
	v, e := plano.Dados(), base.Engine
	app, db := e.Servicos["app"], e.Servicos["db"]
	return implantacao.Pedido{AlvoOperacional: alvo, Plano: plano, Identidade: implantacao.Identidade{Daemon: e.Daemon, Projeto: projetoQA, Banco: assinaturaBancoQA(t, base.Banco), Redes: e.Redes, Preservados: map[string]implantacao.Instancia{"db": {ID: db.ID, Inicio: db.Inicio}}}, AppBase: implantacao.App{Instancia: implantacao.Instancia{ID: app.ID, Inicio: app.Inicio}, ImagemID: e.ImagemAppID, Revisao: v.Base, RevisaoSaude: v.Base, SHA256Modelo: v.SHA256ModeloBase, Saudavel: true}, MigracoesBase: anterior, MigracoesAlvo: candidata}
}

func exigirResultadoQA(t *testing.T, r implantacao.Resultado, estado implantacao.Estado, motivo string) {
	t.Helper()
	if r.Estado != estado || r.Motivo != motivo {
		t.Fatalf("resultado da troca: %s/%s; esperado %s/%s", r.Estado, r.Motivo, estado, motivo)
	}
}

func vigiarSocketPadraoQA(t *testing.T) {
	t.Helper()
	d, err := net.ListenUnix("unix", &net.UnixAddr{Name: "/run/docker.sock", Net: "unix"})
	if err != nil {
		t.Fatal("controle do socket padrão indisponível")
	}
	var usou atomic.Bool
	fim := make(chan struct{})
	go func() {
		defer close(fim)
		for {
			c, err := d.Accept()
			if err != nil {
				return
			}
			usou.Store(true)
			_ = c.Close()
		}
	}()
	t.Cleanup(func() {
		_ = d.Close()
		<-fim
		if usou.Load() {
			t.Error("um cliente alcançou o socket padrão em vez do socket fixado")
		}
	})
}
