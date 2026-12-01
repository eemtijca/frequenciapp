// Projeta a adoção descartável num ator sem autoridade sobre o Engine ou o cofre.
package runtimecompose

import (
	"bytes"
	"context"
	"errors"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/custodiadigital"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retratoapp"
)

const (
	socketAdocaoPrimeiroPaiQA    = dirAtorSocketQA + "/" + nomeSocketQA
	cofreAdocaoPrimeiroPaiQA     = "/tmp/cofre-adocao"
	autorizarAdocaoPrimeiroPaiQA = "/tmp/autorizar-adocao"
	entradaAdocaoPrimeiroPaiQA   = "/entrada-ator"
)

// Os verificadores pertencem ao provisionador. A conferência lê o terminal
// da intenção exata. A limpeza confere o inventário provisionado antes da
// remoção e observa novamente o resíduo antes de confirmar.
type finalizarAdocaoPrimeiroPaiQA struct {
	conferir func(context.Context, string) error
	limpar   func(context.Context) error
}

// Os motivos de recolhimento são locais; não propagam erros de processos ou callbacks.
type etapaRecolhimentoPrimeiroPaiQA string

func (e etapaRecolhimentoPrimeiroPaiQA) Error() string { return "etapa=" + string(e) }
func (e etapaRecolhimentoPrimeiroPaiQA) Unwrap() error { return errAtorPrimeiroPaiQA }

const errTerminalPrimeiroPaiQA = etapaRecolhimentoPrimeiroPaiQA("terminal")

func (f finalizarAdocaoPrimeiroPaiQA) recolher(ctx context.Context, intencao string, ator, broker error) error {
	switch {
	case ctx.Err() != nil:
		return etapaRecolhimentoPrimeiroPaiQA("contexto")
	case ator != nil:
		return etapaRecolhimentoPrimeiroPaiQA("ator")
	case broker != nil:
		return etapaRecolhimentoPrimeiroPaiQA("broker")
	case !hashValido.MatchString(intencao):
		return etapaRecolhimentoPrimeiroPaiQA("intencao")
	case f.conferir == nil || f.limpar == nil:
		return etapaRecolhimentoPrimeiroPaiQA("finalizador")
	}
	if err := f.conferir(ctx, intencao); err == errTerminalPrimeiroPaiQA {
		return errTerminalPrimeiroPaiQA
	} else if err != nil || ctx.Err() != nil {
		return etapaRecolhimentoPrimeiroPaiQA("confirmacao")
	}
	if err := f.limpar(ctx); err != nil || ctx.Err() != nil {
		return etapaRecolhimentoPrimeiroPaiQA("descarte")
	}
	return nil
}

// A rodada só devolve sucesso depois de recolher o ator e o canal. Não tenta
// reexecutar uma partida cujo resultado se perdeu.
func executarAtorAdocaoQA(t *testing.T, ctx context.Context, a retratoapp.Esperado, fonte observador.SocketEsperado,
	pidPG int32, cofre string, plano implantacao.Plano, broker supervisorPartidaPrimeiroPaiQA, final finalizarAdocaoPrimeiroPaiQA) error {
	t.Helper()
	if ctx == nil || ctx.Err() != nil || broker.engine != a.Engine.Socket || broker.modelo != plano.Dados().SHA256ModeloAlvo ||
		broker.conferirPartida == nil || broker.observar == nil || final.conferir == nil || final.limpar == nil {
		return errAtorPrimeiroPaiQA
	}
	ctx, cancelar := context.WithTimeout(ctx, 8*time.Minute)
	defer cancelar()
	pai, filho, err := parAtorPrimeiroPaiQA()
	if err != nil {
		return errAtorPrimeiroPaiQA
	}
	defer pai.Close()
	defer filho.Close()
	cmd, fechar := comandoAtorAdocaoQA(t, ctx, a, fonte, pidPG, cofre, plano, filho, nil)
	defer fechar()
	if cmd.Start() != nil {
		return errAtorPrimeiroPaiQA
	}
	_ = filho.Close()
	var intencao string
	conferirPartida := broker.conferirPartida
	broker.conferirPartida = func(ctx context.Context, pid int32, digest, recibo string) error {
		if err := conferirPartida(ctx, pid, digest, recibo); err != nil {
			return err
		}
		intencao = digest
		return nil
	}
	fim := make(chan error, 1)
	go func() {
		err := broker.servir(ctx, pai)
		if err != nil {
			cancelar()
		}
		fim <- err
	}()
	err = cmd.Wait()
	if err != nil {
		cancelar()
	}
	errBroker := <-fim
	return final.recolher(ctx, intencao, err, errBroker)
}

type pinoAtorPrimeiroPaiQA struct{ Dev, Ino uint64 }

type entradaAdocaoQA struct {
	PG                        observador.SocketEsperado
	Engine                    observador.SocketEsperado
	Cofre                     pinoAtorPrimeiroPaiQA
	Banco, ModeloSHA256       string
	RedePai, MountPai, PIDPai string
}

func projetarPinPGAdoQA(ctx context.Context, a retratoapp.Esperado, fonte observador.SocketEsperado, pid int32) (*os.File, error) {
	alias := fonte
	alias.Caminho = socketAdocaoPrimeiroPaiQA
	if a.Banco.Socket != alias || alias.UID != uidAtorSocketQA || fonte.Caminho != filepath.Join(a.Engine.VolumeBanco.Origem, "socket", nomeSocketQA) {
		return nil, errAtorPrimeiroPaiQA
	}
	return fonte.Fixar(ctx, pid)
}

func abrirDirAtorQA(nome string, uid uint32) (*os.File, pinoAtorPrimeiroPaiQA, error) {
	var zero pinoAtorPrimeiroPaiQA
	if real, err := filepath.EvalSymlinks(nome); err != nil || real != nome {
		return nil, zero, errAtorPrimeiroPaiQA
	}
	fd, err := syscall.Open(nome, syscall.O_DIRECTORY|syscall.O_RDONLY|syscall.O_CLOEXEC|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return nil, zero, errAtorPrimeiroPaiQA
	}
	var st syscall.Stat_t
	var fs syscall.Statfs_t
	if syscall.Fstat(fd, &st) != nil || st.Mode != syscall.S_IFDIR|0700 || st.Uid != uid ||
		syscall.Fstatfs(fd, &fs) != nil || fs.Type != 0x01021994 {
		_ = syscall.Close(fd)
		return nil, zero, errAtorPrimeiroPaiQA
	}
	return os.NewFile(uintptr(fd), "diretorio-ator"), pinoAtorPrimeiroPaiQA{uint64(st.Dev), st.Ino}, nil
}

// O executável é o binário de teste pinado do lançador. O ator não vê os
// diretórios do provisionador, Docker, PGDATA ou o socket padrão. O diretório
// do alias é vazio, exceto pelo ponto de montagem do socket autenticado.
func comandoAtorAdocaoQA(t *testing.T, ctx context.Context, a retratoapp.Esperado, fonte observador.SocketEsperado,
	pidPG int32, cofre string, plano implantacao.Plano, canal *os.File, rodada *projecaoRodadaPrimeiroPaiQA) (*exec.Cmd, func()) {
	t.Helper()
	if !perimetroOrigemPrimeiroPaiQA(a) || cofre != adocaoQA+"/custodia" || plano.Dados().Base != a.Engine.RevisaoApp ||
		!hashValido.MatchString(plano.Dados().SHA256ModeloAlvo) || canal == nil {
		t.Fatal(errAtorPrimeiroPaiQA)
	}
	pg, err := projetarPinPGAdoQA(ctx, a, fonte, pidPG)
	if err != nil {
		t.Fatal(errAtorPrimeiroPaiQA)
	}
	t.Cleanup(func() { _ = pg.Close() })
	vault, pinCofre, err := abrirDirAtorQA(cofre, uidAtorSocketQA)
	if err != nil {
		t.Fatal(errAtorPrimeiroPaiQA)
	}
	t.Cleanup(func() { _ = vault.Close() })
	i := entradaAdocaoQA{PG: a.Banco.Socket, Engine: a.Engine.Socket, Cofre: pinCofre, Banco: a.Banco.Nome, ModeloSHA256: plano.Dados().SHA256ModeloAlvo}
	return projetarComandoAtorAdocaoQA(t, ctx, i, pg, vault, canal, rodada, adocaoQA, ferramentasQA+"/ensaio", false)
}

func projetarComandoAtorAdocaoQA(t *testing.T, ctx context.Context, i entradaAdocaoQA, pg, vault, canal *os.File,
	rodada *projecaoRodadaPrimeiroPaiQA, raiz, binario string, contato bool) (*exec.Cmd, func()) {
	t.Helper()
	for classe, p := range map[string]*string{"net": &i.RedePai, "mnt": &i.MountPai, "pid": &i.PIDPai} {
		ns, err := os.Readlink("/proc/self/ns/" + classe)
		if err != nil || ns == "" {
			t.Fatal(errAtorPrimeiroPaiQA)
		}
		*p = ns
	}
	pasta, err := os.MkdirTemp(raiz, "ator-")
	if err != nil {
		t.Fatal(errAtorPrimeiroPaiQA)
	}
	t.Cleanup(func() { _ = os.RemoveAll(pasta) })
	exe, entrada, alias := pasta+"/ator", pasta+"/entrada", pasta+"/alias"
	b, err := os.ReadFile(binario)
	if err != nil || os.WriteFile(exe, b, 0555) != nil || os.Chmod(exe, 0555) != nil ||
		os.WriteFile(entrada, jsonQA(t, i), 0444) != nil || os.Chmod(entrada, 0444) != nil || os.Mkdir(alias, 0700) != nil ||
		os.WriteFile(filepath.Join(alias, nomeSocketQA), nil, 0400) != nil || os.Chown(alias, uidAtorSocketQA, uidAtorSocketQA) != nil {
		t.Fatal(errAtorPrimeiroPaiQA)
	}
	// argsSandboxSocketQA monta o alias como bind somente leitura. O ponto
	// já existe, de modo que bwrap não cria arquivo no bind nem na origem PG.
	cliente := clientePGQA
	if contato {
		// Mantém o alvo do bind, sem projetar programa SQL nem permitir sua execução.
		cliente = pasta + "/cliente-inerte"
		if os.WriteFile(cliente, nil, 0400) != nil {
			t.Fatal(errAtorPrimeiroPaiQA)
		}
	}
	args := argsSandboxSocketComClienteQA(exe, alias, cliente)

	args = append(args, "--ro-bind-fd", "3", socketAdocaoPrimeiroPaiQA, "--ro-bind-fd", "4", cofreAdocaoPrimeiroPaiQA,
		"--ro-bind", entrada, entradaAdocaoPrimeiroPaiQA, "--setenv", "FA_QA_ATOR_ADOCAO", "1")
	fds := []*os.File{pg, vault}
	teste := "TestAtorAdocaoPrimeiroPaiFilho"
	if rodada != nil {
		args, fds = rodada.projetar(t, ctx, args, fds)
		teste = "TestAtorRodadaPrimeiroPaiFilho"
	}
	prazo := "8m45s"
	if contato {
		args = append(args, "--setenv", "FA_QA_CONTATO_CGROUP_FILHO", "1")
		teste = "TestContatoCgroupPrimeiroPaiFilho"
		prazo = "12s"
	}
	args = append(args, "--chdir", "/", "--remount-ro", "/")
	args = append(args, argsUIDSocketQA()...)
	args = append(args, "/ator", "-test.run=^"+teste+"$", "-test.v", "-test.timeout="+prazo)
	cmd := exec.CommandContext(ctx, "/usr/bin/bwrap", args...)
	cmd.Env, cmd.Stdin, cmd.ExtraFiles, cmd.WaitDelay = []string{}, canal, fds, 2*time.Second
	return cmd, func() {
		for _, fd := range fds {
			_ = fd.Close()
		}
	}
}

func (i entradaAdocaoQA) abrir(ctx context.Context, c *net.UnixConn, registrar func(string)) (migracaooperacional.Ensaio, *executorAtorPrimeiroPaiQA, error) {
	var zero migracaooperacional.Ensaio
	registrar("perimetro-pin-montagens")
	if !perimetroAtorSocketQA(i.RedePai) || i.PG.Caminho != socketAdocaoPrimeiroPaiQA || i.PG.UID != uidAtorSocketQA ||
		i.PG.Conferir() != nil || !hashValido.MatchString(i.ModeloSHA256) || !somenteLeituraAtorQA(dirAtorSocketQA) || !somenteLeituraAtorQA(cofreAdocaoPrimeiroPaiQA) {
		return zero, nil, errAtorPrimeiroPaiQA
	}
	registrar("namespaces")
	for classe, pai := range map[string]string{"mnt": i.MountPai, "pid": i.PIDPai} {
		if ns, err := os.Readlink("/proc/self/ns/" + classe); err != nil || pai == "" || ns == pai {
			return zero, nil, errAtorPrimeiroPaiQA
		}
	}
	registrar("credencial-supervisor")
	g, err := os.Getgroups()
	status, stErr := os.ReadFile("/proc/self/status")
	if err != nil || len(g) != 0 || stErr != nil || !bytes.Contains(status, []byte("\nCapBnd:\t0000000000000000\n")) || !supervisorDoAtorQA(c) {
		return zero, nil, errAtorPrimeiroPaiQA
	}
	registrar("cofre-autorizacao")
	leitura, err := custodiadigital.AbrirLeitura(cofreAdocaoPrimeiroPaiQA)
	if err != nil {
		return zero, nil, errAtorPrimeiroPaiQA
	}
	dev, ino := leitura.Identidade()
	_ = leitura.Close()
	if i.Cofre != (pinoAtorPrimeiroPaiQA{dev, ino}) || !raizAutorizacaoAtorQA() {
		return zero, nil, errAtorPrimeiroPaiQA
	}
	a := &executorAtorPrimeiroPaiQA{canal: c, engine: i.Engine, manifesto: i.ModeloSHA256}
	e := migracaooperacional.Ensaio{RaizAutorizacao: autorizarAdocaoPrimeiroPaiQA, RedeDoHost: i.RedePai,
		Destino:  migrador.Destino{PSQL: clientePGQA, Socket: dirAtorSocketQA, Porta: 5432, Banco: i.Banco, Usuario: "ensaio", SocketEsperado: i.PG},
		Custodia: migracaooperacional.CustodiaComposta{Raiz: cofreAdocaoPrimeiroPaiQA, Solicitar: a.solicitar}}
	// Valor de conferência antes de o coordenador fornecer a origem efetiva.
	e.Backup.Diretorio = "/tmp/backup-nao-projetado"
	registrar("ambiente-composto")
	if e.AmbienteCompostoSHA256() == "" {
		return zero, nil, errAtorPrimeiroPaiQA
	}
	registrar("primeiro-conferir")
	if a.ConferirSocket(ctx, i.Engine) != nil {
		return zero, nil, errAtorPrimeiroPaiQA
	}
	e.Backup.Diretorio = ""
	return e, a, nil
}

func somenteLeituraAtorQA(raiz string) bool {
	var fs syscall.Statfs_t
	if syscall.Statfs(raiz, &fs) != nil || fs.Type != 0x01021994 || fs.Flags&1 == 0 {
		return false
	}
	b, err := os.ReadFile("/proc/self/mountinfo")
	if err != nil {
		return false
	}
	for linha := range strings.SplitSeq(string(b), "\n") {
		f := strings.Fields(linha)
		if len(f) > 6 && strings.HasPrefix(f[4], raiz+"/") && !strings.HasPrefix(f[5]+",", "ro,") {
			return false
		}
	}
	return true
}

func supervisorDoAtorQA(c *net.UnixConn) bool {
	if c == nil {
		return false
	}
	raw, err := c.SyscallConn()
	if err != nil {
		return false
	}
	var peer *syscall.Ucred
	var credErr error
	return raw.Control(func(fd uintptr) {
		peer, credErr = syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
	}) == nil && credErr == nil && peer != nil && peer.Uid == 0 && peer.Gid == 0
}

func raizAutorizacaoAtorQA() bool {
	if os.Getenv("FA_QA_RODADA_PRIMEIRO_PAI") == "1" {
		// Bind do provisionador: só o ator escreve; o supervisor lê a retirada.
		st, err := os.Lstat(autorizarAdocaoPrimeiroPaiQA)
		return err == nil && st.Mode() == os.ModeDir|0700 && st.Sys().(*syscall.Stat_t).Uid == uidAtorSocketQA
	}
	return os.Mkdir(autorizarAdocaoPrimeiroPaiQA, 0700) == nil
}

func TestAtorAdocaoPrimeiroPaiFilho(t *testing.T) {
	servirAtorAdocaoPrimeiroPaiQA(t, nil)
}

func servirAtorAdocaoPrimeiroPaiQA(t *testing.T, executar func(migracaooperacional.Ensaio, *executorAtorPrimeiroPaiQA)) {
	t.Helper()
	servirAtorAdocaoComEtapasQA(t, executar, func(string) {})
}

func servirAtorAdocaoComEtapasQA(t *testing.T, executar func(migracaooperacional.Ensaio, *executorAtorPrimeiroPaiQA), registrar func(string)) {
	t.Helper()
	if os.Getenv("FA_QA_ATOR_ADOCAO") != "1" {
		t.Skip("filho da adoção hospedada de primeiro pai")
	}
	// Não iniciar clientes antes da separação dos papéis.
	registrar("uid-gid")
	if os.Geteuid() != uidAtorSocketQA || os.Getegid() != uidAtorSocketQA {
		t.Fatal("UID ou GID do ator recusado antes da autenticação")
	}
	registrar("entrada")
	f, err := os.Open(entradaAdocaoPrimeiroPaiQA)
	if err != nil {
		t.Fatal(errAtorPrimeiroPaiQA)
	}
	i, err := lerQuadroPrimeiroPaiQA[entradaAdocaoQA](f, limiteAtorPrimeiroPaiQA)
	_ = f.Close()
	if err != nil {
		t.Fatal(errAtorPrimeiroPaiQA)
	}
	registrar("stdin-unixpacket")
	syscall.CloseOnExec(0)
	c, err := abrirCanalAtorQA(os.Stdin)
	_ = os.Stdin.Close()
	if err != nil {
		t.Fatal(errAtorPrimeiroPaiQA)
	}
	defer c.Close()
	ensaio, ator, err := i.abrir(t.Context(), c, registrar)
	if err != nil {
		t.Fatal(err)
	}
	registrar("ack-recebido")
	for _, p := range []string{dirAtorSocketQA, cofreAdocaoPrimeiroPaiQA} {
		if err := os.WriteFile(p+"/sonda-inerte", nil, 0600); !errors.Is(err, syscall.EROFS) {
			t.Fatal("escrita na projeção não foi recusada pelo kernel")
		}
	}
	t.Log("ator UID " + strconv.Itoa(os.Geteuid()) + ": identidade, alias e projeção somente leitura confirmados")
	if executar != nil {
		executar(ensaio, ator)
	}
}
