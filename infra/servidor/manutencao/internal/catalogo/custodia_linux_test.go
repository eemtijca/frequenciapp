// Exercita a custódia separada, a trava externa e a publicação atômica.
package catalogo

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/adocao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/guardiao"
)

func TestCustodianteSeguraTravaEPublicaSemSobrescrita(t *testing.T) {
	raiz := t.TempDir()
	if err := os.Chmod(raiz, 0700); err != nil {
		t.Fatal(err)
	}
	criar := func(nome string) string {
		d := filepath.Join(raiz, nome)
		if err := os.Mkdir(d, 0700); err != nil {
			t.Fatal(err)
		}
		return d
	}
	catalogoDir, journal := criar("catalogo"), criar("journal")
	if err := os.Chmod(journal, 0750); err != nil {
		t.Fatal(err)
	}
	trava := filepath.Join(raiz, "operacoes.lock")
	if err := os.WriteFile(trava, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(trava, 0640); err != nil {
		t.Fatal(err)
	}
	socket := filepath.Join(raiz, "custodia.sock")
	publica, privada, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	chaveCatalogo := filepath.Join(raiz, "catalogo.key")
	if err := os.WriteFile(chaveCatalogo, privada, 0600); err != nil {
		t.Fatal(err)
	}
	chaveGuardiao := filepath.Join(raiz, "guardiao.key")
	publicaGuardiao, privadaGuardiao, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(chaveGuardiao, privadaGuardiao, 0600); err != nil {
		t.Fatal(err)
	}
	guardaSocket := filepath.Join(raiz, "guardiao.sock")
	guardaListener, err := net.ListenUnix("unix", &net.UnixAddr{Name: guardaSocket, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	guarda, err := guardiao.AbrirServidor(guardiao.Configuracao{
		Socket: guardaSocket, Trava: trava, Estado: filepath.Join(raiz, "perda.json"), Pino: pinoDe(trava),
		UIDProprio: uint32(os.Geteuid()), GIDProprio: uint32(os.Getegid()),
		UIDCliente: uint32(os.Geteuid()), GIDCliente: uint32(os.Getegid()),
		ChavePrivada: chaveGuardiao,
	}, nil, guardaListener)
	if err != nil {
		t.Fatal(err)
	}
	defer guarda.Fechar()
	ctxGuarda, pararGuarda := context.WithCancel(t.Context())
	defer pararGuarda()
	go func() { _ = guarda.Servir(ctxGuarda) }()
	cfg := ConfiguracaoServidor{
		Socket: socket, Catalogo: catalogoDir, Journal: journal,
		Destino:    "ns:123/copias",
		UIDCliente: uint32(os.Geteuid()), GIDCliente: uint32(os.Getegid()),
		UIDCustodiante: uint32(os.Geteuid()), GIDCustodiante: uint32(os.Getegid()),
		PinoCatalogo: pinoDe(catalogoDir), PinoJournal: pinoDe(journal), PinoTrava: pinoDe(trava),
		Guardiao: guardaSocket, ChaveGuardiao: base64.StdEncoding.EncodeToString(publicaGuardiao),
		ChavePrivada:    chaveCatalogo,
		MinimoConjuntos: 30,
	}
	s, err := AbrirServidor(cfg)
	if err != nil {
		t.Fatal(err)
	}
	s.escrita = true
	defer s.Fechar()
	a, cat := cenarioCatalogo(t)
	cat.Manifesto.Membros[0], cat.Manifesto.Membros[2] = cat.Manifesto.Membros[2], cat.Manifesto.Membros[0]
	id := "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
	intencao := []byte(`{"versao":1,"operacao":"` + id + `","alvo":"` + a.Alvo + `","pedido":{"acao":"backup-banco","planoSha256":"` + a.RevisaoSHA256 + `"},"em":"2026-12-06T12:00:00Z"}` + "\n")
	soma := sha256.Sum256(intencao)
	shaIntencao := fmt.Sprintf("%x", soma)
	registro, err := registroCatalogo(shaIntencao, cat)
	if err != nil {
		t.Fatal(err)
	}
	dependencia := []byte("dependência descartável conferida pela autoridade de ensaio\n")
	custodia := criar("dependencia")
	if err := os.WriteFile(filepath.Join(custodia, id+".json"), dependencia, 0640); err != nil {
		t.Fatal(err)
	}
	s.custodia, err = os.OpenRoot(custodia)
	if err != nil {
		t.Fatal(err)
	}
	s.vinculo = adocao.VinculoBackup{Versao: 1, Alvo: a.Alvo, GeracaoSHA256: a.Alvo,
		PerfilSHA256: a.Alvo, PinosSHA256: a.Alvo, ComposicaoSHA256: a.Alvo, PinosComposicaoSHA256: a.Alvo,
		DestinosSHA256: a.Alvo, CatalogoSHA256: a.Alvo, PlanoSHA256: a.RevisaoSHA256}
	corte, chaveCorte, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	pubAssinador, chaveAssinador, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	var autoriza atomic.Bool
	var revogaNoLink atomic.Bool
	var consultas atomic.Int32
	var temporarioConferido atomic.Bool
	assinador, err := adocao.NovoAssinadorCatalogo(chaveAssinador, corte, func(_ context.Context, q adocao.ConsultaCatalogo, desafio [32]byte) (adocao.AtestacaoCatalogo, error) {
		consultas.Add(1)
		if q.Fase != adocao.PublicarCatalogo || q.Vinculo != s.vinculo || q.Tentativa != id || q.IntencaoSHA256 != shaIntencao ||
			q.RegistroSHA256 != fmt.Sprintf("%x", sha256.Sum256(registro)) || q.CustodiaSHA256 != fmt.Sprintf("%x", sha256.Sum256(dependencia)) {
			return adocao.AtestacaoCatalogo{}, adocao.ErrCorteCatalogo
		}
		vigente := autoriza.Load()
		if !vigente || revogaNoLink.Load() {
			entradas, err := os.ReadDir(catalogoDir)
			if err != nil {
				return adocao.AtestacaoCatalogo{}, err
			}
			for _, entrada := range entradas {
				if strings.HasPrefix(entrada.Name(), "."+cat.Conjunto.Base+".tmp-") {
					temporarioConferido.Store(true)
					vigente = false
				}
			}
		}
		agora := time.Now().UnixMilli()
		at := adocao.AtestacaoCatalogo{Consulta: q, DesafioAssinador: desafio, Estado: adocao.EstadoCorteCatalogo{
			CorteVigente: vigente, LegadoRevogado: true, LegadoDrenado: true,
			Epoca: 1, PisoSHA256: a.Alvo, InicioMS: agora, FimMS: agora + 5000, JanelaInicioMS: agora, JanelaFimMS: agora + 60000}}
		copy(at.Assinatura[:], ed25519.Sign(chaveCorte, at.Mensagem()))
		return at, nil
	}, func(ctx context.Context, vinculo adocao.VinculoBackup) error {
		if vinculo != s.vinculo {
			return adocao.ErrCorteCatalogo
		}
		return s.guarda.ConferirCom(ctx, cfg.PinoTrava)
	})
	if err != nil {
		t.Fatal(err)
	}
	s.publicacao, err = adocao.NovoVerificadorCatalogo(pubAssinador, corte, assinador.Autorizar)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancelar := context.WithCancel(t.Context())
	defer cancelar()
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: socket, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(socket, 0660); err != nil {
		t.Fatal(err)
	}
	go func() { _ = s.ServirListener(ctx, l) }()
	esperarSocket(t, socket)
	cliente, err := AbrirCliente(socket, uint32(os.Geteuid()), uint32(os.Getegid()), cfg.PinoTrava, cfg.Destino, publica)
	if err != nil {
		t.Fatal(err)
	}
	defer cliente.Close()
	outra, _, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	if intruso, err := AbrirCliente(socket, uint32(os.Geteuid()), uint32(os.Getegid()), cfg.PinoTrava, cfg.Destino, outra); err == nil {
		_ = intruso.Close()
		t.Fatal("respondente com chave não pinada foi aceito")
	}
	idHistorico := "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
	historico := filepath.Join(journal, idHistorico)
	if err := os.Mkdir(historico, 0750); err != nil {
		t.Fatal(err)
	}
	intencaoHistorico := []byte(`{"versao":1,"operacao":"` + idHistorico + `","alvo":"` + a.Alvo + `","pedido":{"acao":"backup-banco","planoSha256":"` + strings.Repeat("9", 64) + `"},"em":"2026-12-05T12:00:00Z"}` + "\n")
	if err := os.WriteFile(filepath.Join(historico, "intencao.json"), intencaoHistorico, 0640); err != nil {
		t.Fatal(err)
	}
	somaHistorico := sha256.Sum256(intencaoHistorico)
	desfechoParcial := fmt.Sprintf(`{"versao":1,"evidencia":{"intencaoSha256":"%x","desfecho":"aplicado","provaSha256":"%s"}}`, somaHistorico, strings.Repeat("8", 64))
	caminhoDesfechoHistorico := filepath.Join(historico, "desfecho.json")
	if err := os.WriteFile(caminhoDesfechoHistorico, []byte(desfechoParcial), 0640); err != nil {
		t.Fatal(err)
	}
	cliente.DefinirPlano(a.RevisaoSHA256)
	lease, err := cliente.Adquirir(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer lease.Close()
	if err := cliente.Conferir(t.Context()); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(journal, id)
	if err := os.Mkdir(dir, 0750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "intencao.json"), intencao, 0640); err != nil {
		t.Fatal(err)
	}
	if _, err := cliente.PublicarIntegral(t.Context(), a, cat, shaIntencao); err == nil || consultas.Load() != 0 {
		t.Fatalf("histórico não canônico não foi recusado antes da consulta: %v", err)
	}
	desfechoHistorico := strings.TrimSuffix(desfechoParcial, "}") + `,"em":"2026-12-05T12:01:00Z"}` + "\n"
	if err := os.WriteFile(caminhoDesfechoHistorico, []byte(desfechoHistorico), 0640); err != nil {
		t.Fatal(err)
	}
	arquivoExtra := filepath.Join(historico, "extra")
	if err := os.WriteFile(arquivoExtra, []byte("extra"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := cliente.PublicarIntegral(t.Context(), a, cat, shaIntencao); err == nil || consultas.Load() != 0 {
		t.Fatalf("histórico com entrada extra não foi recusado antes da consulta: %v", err)
	}
	if err := os.Remove(arquivoExtra); err != nil {
		t.Fatal(err)
	}
	reservaAnterior := filepath.Join(catalogoDir, ".publicacao-"+id)
	bytesReservaAnterior := shaIntencao + "\n" + fmt.Sprintf("%x", sha256.Sum256(registro)) + "\n"
	if err := os.WriteFile(reservaAnterior, []byte(bytesReservaAnterior), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := cliente.PublicarIntegral(t.Context(), a, cat, shaIntencao); err == nil || consultas.Load() != 0 {
		t.Fatalf("a reserva do formato anterior não barrou a nova consulta: %v", err)
	}
	if b, err := os.ReadFile(reservaAnterior); err != nil || string(b) != bytesReservaAnterior {
		t.Fatalf("reserva anterior alterada: %v", err)
	}
	// O controle retira apenas a reserva sintética para testar a próxima guarda.
	if err := os.Remove(reservaAnterior); err != nil {
		t.Fatal(err)
	}
	// A primeira publicação precisa de espaço para a pasta de reservas e
	// para os dois nomes que coexistem entre o link e a remoção do temporário.
	residuos := make([]string, 0, limiteVarredura-2)
	for i := 0; i < cap(residuos); i++ {
		nome := filepath.Join(catalogoDir, fmt.Sprintf(".residuo-%d", i))
		if err := os.WriteFile(nome, nil, 0600); err != nil {
			t.Fatal(err)
		}
		residuos = append(residuos, nome)
	}
	if _, err := cliente.PublicarIntegral(t.Context(), a, cat, shaIntencao); err == nil || consultas.Load() != 0 {
		t.Fatalf("escritor sem espaço para todos os nomes alcançou a autoridade: %v", err)
	}
	if err := os.Remove(residuos[len(residuos)-1]); err != nil {
		t.Fatal(err)
	}
	if _, err := cliente.PublicarIntegral(t.Context(), a, cat, shaIntencao); err == nil || consultas.Load() != 1 {
		t.Fatalf("escritor com espaço não alcançou a autoridade sintética que recusa: %v", err)
	}
	for _, nome := range residuos[:len(residuos)-1] {
		if err := os.Remove(nome); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := cliente.PublicarIntegral(t.Context(), a, cat, shaIntencao); err == nil || consultas.Load() != 2 || temporarioConferido.Load() {
		t.Fatalf("publicação sem decisão aceita ou sem consulta à fonte: %v", err)
	}
	if entradas, err := os.ReadDir(catalogoDir); err != nil || len(entradas) != 0 {
		t.Fatalf("recusa deixou arquivos no catálogo: %v, %v", entradas, err)
	}
	autoriza.Store(true)
	revogaNoLink.Store(true)
	if _, err := cliente.PublicarIntegral(t.Context(), a, cat, shaIntencao); err == nil || !temporarioConferido.Load() {
		t.Fatalf("revogação antes do link não recusou após observar o temporário: %v", err)
	}
	if entradas, err := os.ReadDir(catalogoDir); err != nil || len(entradas) != 0 {
		t.Fatalf("revogação antes do link deixou arquivos: %v, %v", entradas, err)
	}
	revogaNoLink.Store(false)
	digest, err := cliente.PublicarIntegral(t.Context(), a, cat, shaIntencao)
	if err != nil || len(digest) != 64 {
		t.Fatalf("publicação recusada: %s, %v", digest, err)
	}
	if _, err := os.Stat(filepath.Join(catalogoDir, cat.Conjunto.Base+".catalogo.json")); err != nil {
		t.Fatal(err)
	}
	reserva, err := os.ReadFile(filepath.Join(catalogoDir, pastaReservas, id))
	if err != nil || string(reserva) != shaIntencao+"\n"+digest+"\n" {
		t.Fatalf("reserva não vinculada à intenção e ao catálogo publicado: %v", err)
	}
	if _, err := cliente.PublicarIntegral(t.Context(), a, cat, shaIntencao); err == nil {
		t.Fatal("segunda publicação aceita")
	}
	if err := lease.Close(); err != nil {
		t.Fatal(err)
	}
	// A reserva não pertence à sessão e deve bloquear mesmo outra base.
	baseAnterior := cat.Conjunto.Base
	cat.Conjunto.Base = "frequenciapp-20260115T000000Z-00000002"
	cat.Manifesto.Base = cat.Conjunto.Base
	for i := range cat.Manifesto.Membros {
		m := &cat.Manifesto.Membros[i]
		m.Nome = cat.Conjunto.Base + strings.TrimPrefix(m.Nome, baseAnterior)
	}
	dump := cat.Manifesto.Membros[2]
	linha := dump.SHA256 + "  " + dump.Nome + "\n"
	cat.Manifesto.Membros[1].SHA256 = fmt.Sprintf("%x", sha256.Sum256([]byte(linha)))
	cat.Manifesto.Membros[1].Bytes = int64(len(linha))
	if !catalogoValido(cat) {
		t.Fatal("a outra base deve ser admissível pelo formato")
	}
	ocorreu := consultas.Load()
	novaSessao := &sessaoServidor{adquirido: true}
	p := pedido{Versao: versaoCustodia, Acao: "publicar", Trava: cfg.PinoTrava, IntencaoSHA256: shaIntencao,
		PlanoSHA256: a.RevisaoSHA256, Destino: cfg.Destino, Catalogo: &cat}
	if _, err := novaSessao.executar(s, t.Context(), p); err == nil || consultas.Load() != ocorreu {
		t.Fatalf("o segundo catálogo não foi bloqueado pela reserva da tentativa: %v", err)
	}
	if _, err := os.Stat(filepath.Join(catalogoDir, cat.Conjunto.Base+".catalogo.json")); !os.IsNotExist(err) {
		t.Fatalf("outra base apareceu: %v", err)
	}
}

func TestClientePublicaApenasManifestoDoDestinoConfigurado(t *testing.T) {
	a, cat := cenarioCatalogo(t)
	endereco := &net.UnixAddr{Name: filepath.Join(t.TempDir(), "custodia.sock"), Net: "unix"}
	l, err := net.ListenUnix("unix", endereco)
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	conn, err := net.DialUnix("unix", nil, endereco)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	servidor, err := l.AcceptUnix()
	if err != nil {
		t.Fatal(err)
	}
	defer servidor.Close()
	ctx, cancelar := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancelar()
	fim, _ := ctx.Deadline()
	if err := servidor.SetDeadline(fim); err != nil {
		t.Fatal(err)
	}
	recebido := make(chan pedido, 1)
	go func() {
		defer close(recebido)
		var p pedido
		if lerMensagem(servidor, &p) == nil && escreverMensagem(servidor, resposta{
			Versao: versaoCustodia, OK: true, Digest: strings.Repeat("1", 64),
		}) == nil {
			recebido <- p
		}
	}()
	c := &Cliente{conn: conn, destino: cat.Manifesto.Destino}
	for _, destino := range []string{"", " ns:123/copias", "ns:123/alternativo"} {
		invalido := cat
		invalido.Manifesto.Destino = destino
		if _, err := c.PublicarIntegral(ctx, a, invalido, strings.Repeat("e", 64)); err == nil {
			t.Fatal("manifesto inválido ou divergente chegou ao socket")
		}
	}
	if _, err := c.PublicarIntegral(ctx, a, cat, strings.Repeat("e", 64)); err != nil {
		t.Fatal(err)
	}
	if p, ok := <-recebido; !ok || p.Catalogo == nil || p.Catalogo.Manifesto.Destino != cat.Manifesto.Destino {
		t.Fatal("o controle com destino correto não chegou ao socket")
	}
}

func pinoDe(caminho string) Pino {
	i, err := os.Stat(caminho)
	if err != nil {
		panic(err)
	}
	st := i.Sys().(*syscall.Stat_t)
	return Pino{Dispositivo: st.Dev, Inode: st.Ino}
}

func esperarSocket(t *testing.T, caminho string) {
	t.Helper()
	limite := time.Now().Add(2 * time.Second)
	for time.Now().Before(limite) {
		if _, err := os.Stat(caminho); err == nil {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("socket do custodiante não apareceu")
}

func TestVerificarRegistroIndependente(t *testing.T) {
	raiz := t.TempDir()
	if err := os.Chmod(raiz, 0700); err != nil {
		t.Fatal(err)
	}
	journal := filepath.Join(raiz, "journal")
	catalogoDir := filepath.Join(raiz, "catalogo")
	for _, d := range []string{journal, catalogoDir} {
		if err := os.Mkdir(d, 0700); err != nil {
			t.Fatal(err)
		}
	}
	operacao := "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
	alvo := strings.Repeat("a", 64)
	plano := strings.Repeat("b", 64)
	dir := filepath.Join(journal, operacao)
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	em := "2026-12-06T12:00:00Z"
	intencao := []byte(`{"versao":1,"operacao":"` + operacao + `","alvo":"` + alvo + `","pedido":{"acao":"backup-banco","planoSha256":"` + plano + `"},"em":"` + em + `"}`)
	if err := os.WriteFile(filepath.Join(dir, "intencao.json"), intencao, 0600); err != nil {
		t.Fatal(err)
	}
	_, cat := cenarioCatalogo(t)
	cat.Manifesto.Membros[0], cat.Manifesto.Membros[2] = cat.Manifesto.Membros[2], cat.Manifesto.Membros[0]
	registro, err := registroCatalogo(fmt.Sprintf("%x", sha256.Sum256(intencao)), cat)
	if err != nil {
		t.Fatal(err)
	}
	digest := fmt.Sprintf("%x", sha256.Sum256(registro))
	desfecho := []byte(`{"versao":1,"evidencia":{"intencaoSha256":"` + fmt.Sprintf("%x", sha256.Sum256(intencao)) + `","desfecho":"aplicado","provaSha256":"` + digest + `"},"em":"` + em + `"}`)
	if err := os.WriteFile(filepath.Join(dir, "desfecho.json"), desfecho, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(catalogoDir, cat.Conjunto.Base+".catalogo.json"), registro, 0600); err != nil {
		t.Fatal(err)
	}
	v, err := VerificarRegistro(journal, catalogoDir, operacao, alvo, plano)
	if err != nil || v.Base != cat.Conjunto.Base || v.Digest != digest || v.Plano != plano {
		t.Fatalf("registro independente recusado: %+v, %v", v, err)
	}
	if _, err := VerificarRegistro(journal, catalogoDir, operacao, alvo, strings.Repeat("c", 64)); err == nil {
		t.Fatal("plano divergente aceito")
	}
}

func TestServidorCatalogoRecusaEscritaSemCapacidade(t *testing.T) {
	srv := &Servidor{escrita: false}
	sessao := &sessaoServidor{}
	_, err := sessao.executar(srv, t.Context(), pedido{Acao: "publicar"})
	if err == nil {
		t.Fatal("publicação aceita sem capacidade de escrita")
	}
}
