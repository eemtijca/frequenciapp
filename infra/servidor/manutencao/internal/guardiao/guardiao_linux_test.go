package guardiao

import (
	"context"
	"crypto/ed25519"
	"errors"
	"net"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

func cenario(t *testing.T) (Configuracao, *net.UnixListener, ed25519.PublicKey) {
	t.Helper()
	base, err := os.MkdirTemp("", "guardiao-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(base) })
	_ = os.Chmod(base, 0700)
	trava := filepath.Join(base, "trava")
	if err := os.WriteFile(trava, nil, 0600); err != nil {
		t.Fatal(err)
	}
	i, err := os.Stat(trava)
	if err != nil {
		t.Fatal(err)
	}
	st := i.Sys().(*syscall.Stat_t)
	publica, privada, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	chave := filepath.Join(base, "guardiao.key")
	if err := os.WriteFile(chave, privada, 0600); err != nil {
		t.Fatal(err)
	}
	socket := filepath.Join(base, "guardiao.sock")
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: socket, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	return Configuracao{
		Socket: socket, Trava: trava, Estado: filepath.Join(base, "perda.json"),
		Pino:       Pino{uint64(st.Dev), st.Ino},
		UIDProprio: uint32(os.Geteuid()), GIDProprio: uint32(os.Getegid()),
		UIDCliente: uint32(os.Geteuid()), GIDCliente: uint32(os.Getegid()),
		ChavePrivada: chave,
	}, l, publica
}

func TestGuardiaoMantemTravaEAutenticaCliente(t *testing.T) {
	cfg, l, publica := cenario(t)
	s, err := AbrirServidor(cfg, nil, l)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Fechar()
	ctx, cancelar := context.WithCancel(t.Context())
	defer cancelar()
	go func() { _ = s.Servir(ctx) }()
	cliente, err := AbrirCliente(cfg.Socket, cfg.UIDCliente, cfg.GIDCliente, publica)
	if err != nil {
		t.Fatal(err)
	}
	defer cliente.Close()
	if err := cliente.ConferirCom(t.Context(), cfg.Pino); err != nil {
		t.Fatal(err)
	}
	if err := cliente.ConferirCom(t.Context(), Pino{Dispositivo: cfg.Pino.Dispositivo, Inode: cfg.Pino.Inode + 1}); err == nil {
		t.Fatal("pino divergente aceito")
	}
	// Uma segunda abertura não adquire o mesmo flock.
	f, err := os.OpenFile(cfg.Trava, os.O_RDONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); !errors.Is(err, syscall.EWOULDBLOCK) {
		t.Fatalf("segunda aquisição deveria falhar, veio %v", err)
	}
}

func TestGuardiaoRegistraPerdaDaUltimaReferencia(t *testing.T) {
	cfg, l, publica := cenario(t)
	s, err := AbrirServidor(cfg, nil, l)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Fechar()
	ctx, cancelar := context.WithCancel(t.Context())
	defer cancelar()
	go func() { _ = s.Servir(ctx) }()
	cliente, err := AbrirCliente(cfg.Socket, cfg.UIDCliente, cfg.GIDCliente, publica)
	if err != nil {
		t.Fatal(err)
	}
	defer cliente.Close()
	if err := cliente.Conferir(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := s.trava.Close(); err != nil {
		t.Fatal(err)
	}
	s.trava = nil
	if err := cliente.Conferir(t.Context()); err == nil {
		t.Fatal("conferência deveria falhar após a perda da última referência")
	}
	if !s.PerdaContinuidade() {
		t.Fatal("perda não registrada em memória")
	}
	if _, err := os.Stat(cfg.Estado); err != nil {
		t.Fatalf("estado durável ausente: %v", err)
	}
}

func TestFalhaDeAutenticacaoDoRespondente(t *testing.T) {
	cfg, l, _ := cenario(t)
	s, err := AbrirServidor(cfg, nil, l)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Fechar()
	ctx, cancelar := context.WithCancel(t.Context())
	defer cancelar()
	go func() { _ = s.Servir(ctx) }()
	outra, _, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	cliente, err := AbrirCliente(cfg.Socket, cfg.UIDCliente, cfg.GIDCliente, outra)
	if err == nil {
		_ = cliente.Close()
		t.Fatal("respondente com outra chave foi aceito")
	}
}

func TestGuardiaoNaoReadquireAposContinuidadePerdida(t *testing.T) {
	cfg, l, _ := cenario(t)
	if err := os.WriteFile(cfg.Estado, []byte(`{"versao":1,"estado":"continuidade-perdida","em":"2026-12-06T12:00:00Z"}`), 0600); err != nil {
		t.Fatal(err)
	}
	s, err := AbrirServidor(cfg, nil, l)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Fechar()
	if !s.PerdaContinuidade() {
		t.Fatal("estado durável de perda não foi reconhecido")
	}
	f, err := os.OpenFile(cfg.Trava, os.O_RDONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		t.Fatalf("guardião readquiriu a trava após perda durável: %v", err)
	}
}

func TestDecodificaEntradaDoFileDescriptorStore(t *testing.T) {
	raw := []byte(`["trava",33152,8,1,4242,0,0,"/run/teste",2]`)
	e, err := decodificarEntrada(raw)
	if err != nil || e.Nome != "trava" || e.Modo != 33152 || e.MajorDev != 8 || e.MinorDev != 1 || e.Inode != 4242 {
		t.Fatalf("entrada inesperada: %+v, %v", e, err)
	}
	if _, err := decodificarEntrada([]byte(`["trava"]`)); err == nil {
		t.Fatal("entrada incompleta aceita")
	}
}

func TestGuardiaoAtestaSomenteOperacional(t *testing.T) {
	cfg, l, publica := cenario(t)
	s, err := AbrirServidor(cfg, nil, l)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Fechar()
	ctx, cancelar := context.WithCancel(t.Context())
	defer cancelar()
	go func() { _ = s.Servir(ctx) }()
	cliente, err := AbrirCliente(cfg.Socket, cfg.UIDCliente, cfg.GIDCliente, publica)
	if err != nil {
		t.Fatal(err)
	}
	defer cliente.Close()
	assinatura, err := cliente.Atestar(t.Context(), []byte("tentativa"))
	if err != nil || len(assinatura) != 64 {
		t.Fatalf("atestação recusada: %v", err)
	}
}

func cenarioEstado(t *testing.T) (Configuracao, *net.UnixListener, ed25519.PublicKey) {
	cfg, l, publica := cenario(t)
	dir := filepath.Dir(cfg.Trava)
	cfg.Autorizacao = filepath.Join(dir, "autorizacao")
	cfg.Sessao = filepath.Join(dir, "sessao.json")
	cfg.Preparacao = filepath.Join(dir, "preparacao.json")
	if err := os.WriteFile(cfg.Autorizacao, []byte("autorizacao sintetica\n"), 0600); err != nil {
		t.Fatal(err)
	}
	return cfg, l, publica
}

func TestAquisicaoGravaPreparacaoAntesDoFlock(t *testing.T) {
	cfg, l, _ := cenarioEstado(t)
	s, err := AbrirServidor(cfg, nil, l)
	if err != nil {
		t.Fatal(err)
	}
	if !s.preparacao || s.PerdaContinuidade() {
		t.Fatal("primeira aquisição não ficou em preparação")
	}
	if _, err := os.Stat(cfg.Preparacao); err != nil {
		t.Fatalf("preparação não foi gravada: %v", err)
	}
	if _, err := os.Stat(cfg.Sessao); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("sessão foi estabelecida antes da retenção")
	}
	if err := s.estabelecerSessao(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(cfg.Sessao); err != nil {
		t.Fatal("sessão não foi gravada")
	}
	if _, err := os.Stat(cfg.Preparacao); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("preparação não foi removida após a sessão")
	}
	if _, err := os.Stat(cfg.Autorizacao); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("autorização não foi consumida")
	}
	_ = s.Fechar()
}

func TestPreparacaoSobreviveSemSessaoEBloqueiaNovaAquisicao(t *testing.T) {
	cfg, l, _ := cenarioEstado(t)
	s, err := AbrirServidor(cfg, nil, l)
	if err != nil {
		t.Fatal(err)
	}
	_ = s.Fechar()
	s2, err := AbrirServidor(cfg, nil, l)
	if err != nil {
		t.Fatal(err)
	}
	defer s2.Fechar()
	if !s2.PerdaContinuidade() {
		t.Fatal("preparação órfã não bloqueou nova aquisição")
	}
	f, err := os.OpenFile(cfg.Trava, os.O_RDONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		t.Fatalf("nova aquisição ocorreu após preparação órfã: %v", err)
	}
}

func TestSessaoSemDescritorBloqueiaNovaAquisicao(t *testing.T) {
	cfg, l, _ := cenarioEstado(t)
	if err := gravarRegistro(cfg.Sessao, registroAquisicao{
		Versao: versaoGuardiao, Tipo: "sessao", Unidade: cfg.Unidade, Pino: cfg.Pino,
		Nonce: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", Em: time.Now().UTC(),
	}); err != nil {
		t.Fatal(err)
	}
	s, err := AbrirServidor(cfg, nil, l)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Fechar()
	if !s.PerdaContinuidade() {
		t.Fatal("sessão sem descritor não bloqueou nova aquisição")
	}
}

func TestSessaoComDescritorHerdadoContinua(t *testing.T) {
	cfg, l, _ := cenarioEstado(t)
	if err := gravarRegistro(cfg.Sessao, registroAquisicao{
		Versao: versaoGuardiao, Tipo: "sessao", Unidade: cfg.Unidade, Pino: cfg.Pino,
		Nonce: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", Em: time.Now().UTC(),
	}); err != nil {
		t.Fatal(err)
	}
	f, err := os.OpenFile(cfg.Trava, os.O_RDWR, 0)
	if err != nil {
		t.Fatal(err)
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		t.Fatal(err)
	}
	s, err := AbrirServidor(cfg, f, l)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Fechar()
	if s.PerdaContinuidade() {
		t.Fatal("sessão com descritor herdado foi tratada como perda")
	}
	outro, err := os.OpenFile(cfg.Trava, os.O_RDONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer outro.Close()
	if err := syscall.Flock(int(outro.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != syscall.EWOULDBLOCK {
		t.Fatalf("concorrente adquiriu a trava durante continuidade: %v", err)
	}
}
