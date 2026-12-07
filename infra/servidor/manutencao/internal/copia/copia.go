// Orquestra o dump em fluxo, a publicação do conjunto e o ensaio de recuperação.
package copia

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/limites"
)

// Motor recebe os binários confiáveis do ensaio. Age não nulo seleciona age;
// caso contrário, usa GPG com chaveiro privado. Não há fallback entre cifras.
// A geração usa só a chave pública; a restauração exige a identidade privada
// sintética sem interação. O isolamento é responsabilidade do lançador.
type Motor struct {
	DiretorioPostgres, BinarioGPG, ChaveiroGPG string
	Age                                        *ConfiguracaoAge
	// LimiteDump é o teto do dump claro. Zero usa o padrão de 4 GiB.
	LimiteDump int64
}

// Conjunto identifica um recibo cujo hash deve ser guardado fora do armazenamento.
type Conjunto struct {
	Base         string `json:"base"`
	ReciboSHA256 string `json:"reciboSha256"`
}

const limiteCifraLegado = 8 << 30

// limiteLista é o orçamento próprio da listagem de pg_restore, independente
// do tamanho permitido para o dump.
const limiteLista = 64 << 20

var (
	errListagem = errors.New("Listagem do dump excede o orçamento de 64 MiB.")

	// ErrAntesDoEfeito marca falhas de validação, recibo, cifra ou destino
	// ocorridas antes de pg_restore escrever no banco.
	ErrAntesDoEfeito = errors.New("falha antes do efeito da restauração")
	// ErrRestauracaoIncerta marca falha depois que pg_restore começou.
	ErrRestauracaoIncerta = errors.New("restauração com efeito incerto")
)

const prazo = 5 * time.Minute

func (m Motor) limiteDump() int64 {
	if m.LimiteDump <= 0 {
		return limites.Dump
	}
	return m.LimiteDump
}

func (m Motor) limiteDumpValido() bool {
	return m.LimiteDump >= 0 && m.LimiteDump <= limites.Dump
}

func (m Motor) limiteCifra() int64 {
	return m.limiteDump() + limites.CifraMargem
}

var (
	padraoBase   = regexp.MustCompile(`^frequenciapp-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}$`)
	padraoHash   = regexp.MustCompile(`^[0-9a-f]{64}$`)
	padraoChave  = regexp.MustCompile(`^(?:[A-F0-9]{40}|[A-F0-9]{64})$`)
	padraoSchema = regexp.MustCompile(`^[a-z_][a-z0-9_]{0,62}$`)
	// O catálogo pg_namespace tem OID 2615. O dono é o último campo e pode ter espaços.
	entradaPublic = regexp.MustCompile(`(?m)^[1-9][0-9]*; 2615 [1-9][0-9]* SCHEMA - public `)
)

type escritaLimitada struct {
	w        io.Writer
	restante int64
	erro     error
}

func (l *escritaLimitada) Write(p []byte) (int, error) {
	if int64(len(p)) > l.restante {
		if l.erro != nil {
			return 0, l.erro
		}
		return 0, errors.New("Limite de bytes do ensaio excedido.")
	}
	n, err := l.w.Write(p)
	l.restante -= int64(n)
	return n, err
}

func (m Motor) cifra() string {
	if m.Age != nil {
		return "age"
	}
	return "gpg"
}

func (m Motor) pinValido(chave string) bool {
	if m.Age != nil {
		return m.BinarioGPG == "" && m.ChaveiroGPG == "" && padraoHash.MatchString(chave)
	}
	return padraoChave.MatchString(chave)
}

func (m Motor) validar(schema, chave string) error {
	if !m.limiteDumpValido() {
		return errors.New("Limite do dump fora do contrato de custódia.")
	}
	if !caminhoAbsoluto(m.DiretorioPostgres) || !padraoSchema.MatchString(schema) || !m.pinValido(chave) ||
		(m.Age == nil && (!caminhoAbsoluto(m.BinarioGPG) || !diretorioPrivado(m.ChaveiroGPG))) ||
		(m.Age != nil && !caminhoAbsoluto(m.Age.Binario)) {
		return errors.New("Configuração inválida para o ensaio de cópia.")
	}
	return nil
}

func (m Motor) gpg(ctx context.Context, args ...string) *exec.Cmd {
	return comando(ctx, m.BinarioGPG, append([]string{"--no-options", "--homedir", m.ChaveiroGPG, "--batch", "--no-tty",
		"--disable-dirmngr", "--no-auto-key-retrieve", "--pinentry-mode", "error", "--output", "-"}, args...)...)
}

func (m Motor) cifrador(ctx context.Context, destinatario string) *exec.Cmd {
	if m.Age != nil {
		return comando(ctx, m.Age.Binario, "--encrypt", "--recipient", destinatario)
	}
	return m.gpg(ctx, "--trust-model", "always", "--recipient", destinatario+"!", "--encrypt")
}

func sobTrava(diretorio string) (*os.Root, *os.File, error) {
	falha := errors.New("Armazenamento privado ou trava indisponível para a cópia.")
	if !diretorioPrivado(diretorio) {
		return nil, nil, falha
	}
	raiz, err := os.OpenRoot(diretorio)
	if err != nil {
		return nil, nil, falha
	}
	f, err := raiz.OpenFile(".copia.lock", os.O_RDWR|os.O_CREATE|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0600)
	if err == nil {
		if i, err := f.Stat(); err == nil && i.Mode().IsRegular() && i.Mode().Perm() == 0600 && donoAtual(i) && syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) == nil {
			return raiz, f, nil
		}
		_ = f.Close()
	}
	_ = raiz.Close()
	return nil, nil, falha
}

// Sessao fixa a raiz de dados e um descritor de trava já adquirido. Ela permite
// que uma coordenação externa mantenha uma única aquisição de flock enquanto o
// motor lê/publica no diretório, sem reabrir o mesmo inode.
type sessaoValidade struct {
	mu        sync.Mutex
	ativa     bool
	operacoes int
}

type Sessao struct {
	Raiz   *os.Root
	Trava  *os.File
	estado *sessaoValidade
	dona   bool
}

// Valida informa se a sessão dona ainda mantém a aquisição compartilhada.
func (s *Sessao) Valida() bool {
	if s == nil || s.Raiz == nil || s.Trava == nil || s.estado == nil {
		return false
	}
	s.estado.mu.Lock()
	defer s.estado.mu.Unlock()
	return s.estado.ativa
}

func (s *Sessao) iniciarOperacao() error {
	if s == nil || s.estado == nil {
		return errors.New("Sessão de exclusão inválida.")
	}
	s.estado.mu.Lock()
	defer s.estado.mu.Unlock()
	if !s.estado.ativa {
		return errors.New("Sessão de exclusão inválida.")
	}
	s.estado.operacoes++
	return nil
}

func (s *Sessao) encerrarOperacao() {
	if s == nil || s.estado == nil {
		return
	}
	s.estado.mu.Lock()
	if s.estado.operacoes > 0 {
		s.estado.operacoes--
	}
	s.estado.mu.Unlock()
}

// Derivar mantém a mesma trava e troca apenas a raiz para o estágio remoto.
func (s *Sessao) Derivar(raiz *os.Root) (*Sessao, error) {
	if !s.Valida() || raiz == nil {
		return nil, errors.New("Sessão de exclusão inválida para derivação.")
	}
	return &Sessao{Raiz: raiz, Trava: s.Trava, estado: s.estado, dona: false}, nil
}

// AbrirSessao abre uma raiz privada e adquire a trava existente no caminho
// indicado. O arquivo de trava não é criado por esta função.
func AbrirSessao(diretorio, trava string) (*Sessao, error) {
	falha := errors.New("Sessão de cópia indisponível.")
	if !diretorioPrivado(diretorio) || !caminhoAbsoluto(trava) ||
		filepath.Dir(trava) != diretorio || filepath.Base(trava) != ".copia.lock" {
		return nil, falha
	}
	raiz, err := os.OpenRoot(diretorio)
	if err != nil {
		return nil, falha
	}
	f, err := raiz.OpenFile(".copia.lock", os.O_RDWR|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		_ = raiz.Close()
		return nil, falha
	}
	i, err := f.Stat()
	if err != nil || !i.Mode().IsRegular() || i.Mode().Perm() != 0600 || !donoAtual(i) ||
		syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil {
		_ = f.Close()
		_ = raiz.Close()
		return nil, falha
	}
	return &Sessao{Raiz: raiz, Trava: f, estado: &sessaoValidade{ativa: true}, dona: true}, nil
}

// Fechar invalida a sessão dona, encerra a trava e fecha a raiz. Uma sessão
// derivada só fecha a própria raiz e nunca libera a trava compartilhada.
func (s *Sessao) Fechar() error {
	if s == nil {
		return nil
	}
	if s.estado != nil {
		s.estado.mu.Lock()
		if s.estado.operacoes > 0 {
			s.estado.mu.Unlock()
			return errors.New("Sessão em uso; aguarde o fim da operação.")
		}
		if s.dona {
			s.estado.ativa = false
		}
		s.estado.mu.Unlock()
	}
	if !s.dona {
		if s.Raiz != nil {
			return s.Raiz.Close()
		}
		return nil
	}
	var errs []error
	if s.Trava != nil {
		errs = append(errs, s.Trava.Close())
	}
	if s.Raiz != nil {
		errs = append(errs, s.Raiz.Close())
	}
	return errors.Join(errs...)
}

// Gerar publica no diretório privado um conjunto v1 local, sem ponteiro global.
// chave é o fingerprint da subchave GPG ou o SHA-256 independente dos
// bytes do arquivo de destinatário age. A listagem não comprova recuperação.
func (m Motor) Gerar(ctx context.Context, origem Banco, schema, diretorio, chave string) (Conjunto, error) {
	return m.GerarComVinculo(ctx, origem, schema, diretorio, chave, nil)
}

// GerarComVinculo permite persistir o vínculo do conjunto antes de publicá-lo.
func (m Motor) GerarComVinculo(ctx context.Context, origem Banco, schema, diretorio, chave string, vincular func(Conjunto) error) (Conjunto, error) {
	raiz, trava, err := sobTrava(diretorio)
	if err != nil {
		return Conjunto{}, err
	}
	s := &Sessao{Raiz: raiz, Trava: trava, estado: &sessaoValidade{ativa: true}, dona: true}
	defer s.Fechar()
	return m.GerarSessaoComVinculo(ctx, origem, schema, diretorio, chave, s, vincular)
}

// GerarSessao usa uma sessão já travada. O chamador mantém a sessão até o fim
// da publicação e do estado associado.
func (m Motor) GerarSessao(ctx context.Context, origem Banco, schema, diretorio, chave string, s *Sessao) (Conjunto, error) {
	return m.GerarSessaoComVinculo(ctx, origem, schema, diretorio, chave, s, nil)
}

// GerarSessaoComVinculo persiste o vínculo antes do rename que publica o conjunto.
func (m Motor) GerarSessaoComVinculo(ctx context.Context, origem Banco, schema, diretorio, chave string, s *Sessao, vincular func(Conjunto) error) (Conjunto, error) {
	if !s.Valida() || s.Raiz.Name() != diretorio {
		return Conjunto{}, errors.New("Sessão de cópia inválida ou fora da raiz validada.")
	}
	if err := s.iniciarOperacao(); err != nil {
		return Conjunto{}, err
	}
	defer s.encerrarOperacao()
	return m.gerarComRaiz(ctx, origem, schema, diretorio, chave, "", s.Raiz, vincular)
}

func (m Motor) gerarComRaiz(ctx context.Context, origem Banco, schema, diretorio, chave, ambiente string, raiz *os.Root, vincular func(Conjunto) error) (Conjunto, error) {
	var zero Conjunto
	if err := m.validar(schema, chave); err != nil {
		return zero, err
	}
	ctx, cancel := context.WithTimeout(ctx, prazo)
	defer cancel()
	destinatario := chave
	var fonte *os.File
	var err error
	if ambiente != "" {
		fonte, err = abrirAmbiente(ambiente)
		if err != nil {
			return zero, err
		}
		defer fonte.Close()
	}
	if m.Age != nil {
		destinatario, err = m.Age.destinatario(chave)
		if err != nil {
			return zero, err
		}
	}
	antes, socket, err := m.observar(ctx, origem, schema, false)
	if err != nil || !antes.Schema {
		return zero, errors.New("Origem e schema do dump não comprovados.")
	}
	var sufixo [4]byte
	if _, err := rand.Read(sufixo[:]); err != nil {
		return zero, errors.New("Não foi possível identificar o conjunto.")
	}
	agora := time.Now().UTC()
	base := fmt.Sprintf("frequenciapp-%s-%x", agora.Format("20060102T150405Z"), sufixo)
	etapa := ".parcial-" + base
	falha := errors.New("Não foi possível persistir o conjunto de backup.")
	if err := raiz.Mkdir(etapa, 0700); err != nil {
		return zero, falha
	}
	defer raiz.RemoveAll(etapa)
	nome := base + ".dump." + m.cifra()
	dump, err := raiz.OpenFile(filepath.Join(etapa, nome), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return zero, falha
	}
	h := sha256.New()
	err = m.gerarFluxo(ctx, origem, schema, destinatario, io.MultiWriter(dump, h))
	sinc, fechou := dump.Sync(), dump.Close()
	if err != nil {
		return zero, err
	}
	if sinc != nil || fechou != nil {
		return zero, falha
	}
	depois, final, err := m.observar(ctx, origem, schema, false)
	if err != nil || antes != depois || !os.SameFile(socket, final) {
		return zero, errors.New("Origem do dump mudou durante a geração.")
	}
	sha := fmt.Sprintf("%x", h.Sum(nil))
	checksum := checksumDoDump(sha, nome)
	r := novoRecibo(base, agora, origem, schema, m.cifra(), chave, nome, sha, checksum)
	if fonte != nil {
		nome := nomeAmbiente(base, m.cifra())
		sha, err := m.cifrarAmbiente(ctx, raiz, etapa, nome, destinatario, fonte)
		if err != nil {
			return zero, err
		}
		checksum := checksumDoDump(sha, nome)
		if err := gravar(raiz, filepath.Join(etapa, nome+".sha256"), checksum); err != nil {
			return zero, falha
		}
		r.Artefatos = append(r.Artefatos, artefato{nome, sha}, artefato{nome + ".sha256", hash(checksum)})
	}
	recibo, err := json.Marshal(r)
	if err != nil {
		return zero, falha
	}
	recibo = append(recibo, '\n')
	if err := gravar(raiz, filepath.Join(etapa, nome+".sha256"), checksum); err != nil {
		return zero, falha
	}
	if err := gravar(raiz, filepath.Join(etapa, base+".confirmado.json"), recibo); err != nil {
		return zero, falha
	}
	if ctx.Err() != nil {
		return zero, errors.New("Geração cancelada antes da publicação.")
	}
	if _, err := raiz.Lstat(base); !errors.Is(err, os.ErrNotExist) {
		return zero, falha
	}
	if err := sincronizar(raiz, etapa); err != nil {
		return zero, falha
	}
	conjunto := Conjunto{base, hash(recibo)}
	if vincular != nil {
		if err := vincular(conjunto); err != nil {
			return zero, err
		}
	}
	if ctx.Err() != nil {
		return zero, errors.New("Geração cancelada antes da publicação.")
	}
	if err := raiz.Rename(etapa, base); err != nil {
		return zero, falha
	}
	if err := sincronizar(raiz, "."); err != nil {
		return zero, errors.New("Conjunto preservado; durabilidade da publicação incerta.")
	}
	return conjunto, nil
}

func (m Motor) gerarFluxo(ctx context.Context, origem Banco, schema, destinatario string, destino io.Writer) error {
	// A listagem para no catálogo. Mantemos o leitor até EOF para não truncar a cifra.
	rc, wc, err := os.Pipe()
	falha := errors.New("Falha ao gerar, listar ou cifrar o dump PostgreSQL.")
	if err != nil {
		return falha
	}
	defer rc.Close()
	defer wc.Close()
	rl, wl, err := os.Pipe()
	if err != nil {
		return falha
	}
	defer rl.Close()
	defer wl.Close()
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	limiteDumpBytes, limiteCifraBytes := m.limiteDump(), m.limiteCifra()
	cifra := m.cifrador(ctx, destinatario)
	limitada := &escritaLimitada{w: destino, restante: limiteCifraBytes}
	cifra.Stdin, cifra.Stdout = rc, limitada
	lista := comando(ctx, filepath.Join(m.DiretorioPostgres, "pg_restore"), "--list")
	lista.Stdin = rl
	if schema == "public" {
		// O produtor usa o mesmo orçamento da restauração para não confirmar
		// uma cópia cuja listagem não caberá no caminho de recuperação.
		lista.Stdout = &escritaLimitada{w: io.Discard, restante: limiteLista, erro: errListagem}
	}
	cifrou, listou := make(chan error, 1), make(chan error, 1)
	go func() {
		err := cifra.Run()
		_ = rc.Close()
		if err != nil {
			cancel()
		}
		cifrou <- err
	}()
	go func() {
		err := lista.Run()
		if err != nil {
			cancel()
		} else {
			_, err = io.Copy(io.Discard, rl)
		}
		_ = rl.Close()
		listou <- err
	}()
	dump := m.postgres(ctx, origem, "pg_dump", "--no-password", "--format=custom", "--no-publications", "--no-subscriptions",
		"--strict-names", "--lock-wait-timeout=30s", "--schema="+schema)
	dump.Stdout = &escritaLimitada{w: io.MultiWriter(wc, wl), restante: limiteDumpBytes}
	produziu := dump.Run()
	_ = wc.Close()
	_ = wl.Close()
	if produziu != nil {
		cancel()
	}
	a, b := <-cifrou, <-listou
	if produziu != nil || a != nil || b != nil || limitada.restante == limiteCifraBytes || ctx.Err() != nil {
		if errors.Is(b, errListagem) {
			return errListagem
		}
		return falha
	}
	return nil
}

// Restaurar só escreve em um cluster descartável distinto, previamente vazio.
// Em falha após iniciar pg_restore, não repete nem executa rollback externo.
func (m Motor) Restaurar(ctx context.Context, origem, destino Banco, schema, diretorio string, c Conjunto, chave string) error {
	raiz, trava, err := sobTrava(diretorio)
	if err != nil {
		return err
	}
	s := &Sessao{Raiz: raiz, Trava: trava, estado: &sessaoValidade{ativa: true}, dona: true}
	defer s.Fechar()
	return m.RestaurarSessao(ctx, origem, destino, schema, diretorio, c, chave, s)
}

// RestaurarAutorizado revalida a autorização de escrita após conferir e decifrar
// o dump, sem usá-la para dispensar a guarda do socket e do destino vazio.
func (m Motor) RestaurarAutorizado(ctx context.Context, origem, destino Banco, schema, diretorio string, c Conjunto, chave string, autorizar func(context.Context) error) error {
	if autorizar == nil {
		return errors.New("Autoridade da restauração não confirmada.")
	}
	raiz, trava, err := sobTrava(diretorio)
	if err != nil {
		return err
	}
	s := &Sessao{Raiz: raiz, Trava: trava, estado: &sessaoValidade{ativa: true}, dona: true}
	defer s.Fechar()
	return m.RestaurarAutorizadoSessao(ctx, origem, destino, schema, diretorio, c, chave, autorizar, s)
}

// RestaurarSessao usa uma raiz/sessão já travada pelo chamador.
func (m Motor) RestaurarSessao(ctx context.Context, origem, destino Banco, schema, diretorio string, c Conjunto, chave string, s *Sessao) error {
	return m.RestaurarAutorizadoSessao(ctx, origem, destino, schema, diretorio, c, chave, nil, s)
}

// RestaurarAutorizadoSessao usa uma sessão já travada e mantém a autorização
// final de escrita do contrato de restauração.
func (m Motor) RestaurarAutorizadoSessao(ctx context.Context, origem, destino Banco, schema, diretorio string, c Conjunto, chave string, autorizar func(context.Context) error, s *Sessao) (err error) {
	defer func() {
		if err != nil && !errors.Is(err, ErrAntesDoEfeito) && !errors.Is(err, ErrRestauracaoIncerta) {
			err = fmt.Errorf("%w: %w", ErrAntesDoEfeito, err)
		}
	}()
	if err := m.validar(schema, chave); err != nil {
		return err
	}
	if !s.Valida() || s.Raiz.Name() != diretorio {
		return errors.New("Sessão de restauração inválida ou fora da raiz validada.")
	}
	if err := s.iniciarOperacao(); err != nil {
		return err
	}
	defer s.encerrarOperacao()
	if !origem.valido() || !destino.valido() || origem.Cluster == destino.Cluster || !padraoBase.MatchString(c.Base) || !padraoHash.MatchString(c.ReciboSHA256) {
		return errors.New("Origem, conjunto ou destino descartável inválido ou não distinto.")
	}
	ctx, cancel := context.WithTimeout(ctx, prazo)
	defer cancel()
	li, _, err := conferirRecibo(s.Raiz, c, origem, schema, m.cifra(), chave)
	if err != nil {
		return err
	}
	cifra, err := abrirArtefato(s.Raiz, filepath.Join(c.Base, li.Nome), m.limiteCifra())
	if err != nil {
		return err
	}
	defer cifra.Close()
	return m.restaurarDump(ctx, destino, schema, chave, cifra, li.SHA256, autorizar)
}

func (m Motor) restaurarDump(ctx context.Context, destino Banco, schema, chave string, cifra io.Reader, sha string, autorizar func(context.Context) error) (err error) {
	efeito := false
	defer func() {
		if err != nil && !efeito && !errors.Is(err, ErrAntesDoEfeito) && !errors.Is(err, ErrRestauracaoIncerta) {
			err = fmt.Errorf("%w: %w", ErrAntesDoEfeito, err)
		}
	}()
	// Nada do texto claro sai para pg_restore até a decifra terminar e o hash dos
	// mesmos bytes consumidos conferir. Um decrypt que falha tarde não escreve no banco.
	h := sha256.New()
	entrada := &io.LimitedReader{R: io.TeeReader(cifra, h), N: m.limiteCifra() + 1}
	pasta, err := os.MkdirTemp("", "fa-restauracao-")
	if err != nil {
		return errors.New("Diretório temporário da restauração indisponível.")
	}
	defer os.RemoveAll(pasta)
	claro, err := os.OpenFile(filepath.Join(pasta, "dump"), os.O_RDWR|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return errors.New("Arquivo temporário da restauração indisponível.")
	}
	defer claro.Close()
	// Desvincula o nome imediatamente: o descritor continua válido para a
	// leitura, mas uma interrupção abrupta não deixa o texto claro nomeado.
	if err := os.Remove(filepath.Join(pasta, "dump")); err != nil {
		return errors.New("Arquivo temporário da restauração não pôde ser desvinculado.")
	}
	saida := &escritaLimitada{w: claro, restante: m.limiteDump()}
	if err := m.decifrar(ctx, chave, entrada, saida); err != nil {
		return err
	}
	info, err := claro.Stat()
	if err != nil || entrada.N == 0 || fmt.Sprintf("%x", h.Sum(nil)) != sha || info.Size() == 0 || info.Size() > m.limiteDump() {
		return errors.New("A cifra, o checksum ou o destinatário do dump não conferem.")
	}
	if errors.Join(claro.Sync(), seekInicio(claro)) != nil {
		return errors.New("O dump decifrado não pôde ser preparado para leitura.")
	}
	lista := comando(ctx, filepath.Join(m.DiretorioPostgres, "pg_restore"), "--list")
	lista.Stdin = claro
	var toc bytes.Buffer
	if schema == "public" {
		lista.Stdout = &escritaLimitada{w: &toc, restante: limiteLista, erro: errListagem}
	}
	if err := lista.Run(); err != nil {
		if errors.Is(err, errListagem) {
			return errListagem
		}
		return errors.New("O dump decifrado não passou na listagem PostgreSQL.")
	}
	antes, socket, err := m.observar(ctx, destino, schema, true)
	if err != nil || !antes.Vazio {
		return errors.New("Banco descartável distinto e vazio não comprovado.")
	}
	var selecao []byte
	if schema == "public" && antes.Schema {
		entradas := entradaPublic.FindAllIndex(toc.Bytes(), 2)
		if len(entradas) > 1 {
			return errors.New("Listagem do schema public ambígua; restauração não iniciada.")
		}
		if len(entradas) == 1 {
			// Comenta só a entrada do contêiner, não as dos objetos do schema.
			selecao = toc.Bytes()
			selecao[entradas[0][0]] = ';'
		}
	}
	if autorizar != nil {
		if err := autorizar(ctx); err != nil {
			return err
		}
	}
	atual, err := destino.infoSocket()
	if err != nil || !os.SameFile(socket, atual) || ctx.Err() != nil {
		return errors.New("Alvo de restauração mudou antes da escrita.")
	}
	if err := seekInicio(claro); err != nil {
		return errors.New("O dump decifrado não pôde ser relido para a escrita.")
	}
	aplicar := m.postgres(ctx, destino, "pg_restore", "--no-password", "--dbname="+destino.Nome, "--clean", "--if-exists",
		"--single-transaction", "--exit-on-error", "--no-owner", "--no-acl")
	aplicar.Stdin = claro
	iniciou, err := executarRestore(aplicar, selecao)
	if err != nil {
		if !iniciou {
			return err
		}
		efeito = true
		return fmt.Errorf("%w: a restauração iniciou sem confirmação de sucesso", ErrRestauracaoIncerta)
	}
	efeito = true
	depois, final, err := m.observar(ctx, destino, schema, false)
	if err != nil || !depois.Schema || antes.Inicio != depois.Inicio || !os.SameFile(socket, final) {
		return fmt.Errorf("%w: o destino não pôde ser confirmado", ErrRestauracaoIncerta)
	}
	return nil
}

func seekInicio(f *os.File) error {
	_, err := f.Seek(0, io.SeekStart)
	return err
}

func executarRestore(cmd *exec.Cmd, selecao []byte) (bool, error) {
	if len(selecao) == 0 {
		if err := cmd.Start(); err != nil {
			return false, err
		}
		return true, cmd.Wait()
	}
	leitura, escrita, err := os.Pipe()
	if err != nil {
		return false, err
	}
	defer leitura.Close()
	cmd.Args = append(cmd.Args, "--use-list=/proc/self/fd/3")
	cmd.ExtraFiles = []*os.File{leitura}
	pronto := make(chan error, 1)
	go func() {
		_, err := escrita.Write(selecao)
		pronto <- errors.Join(err, escrita.Close())
	}()
	if err := cmd.Start(); err != nil {
		_ = escrita.Close()
		<-pronto
		return false, err
	}
	err = cmd.Wait()
	// O filho lê até EOF antes de aplicar. Fechar no pai após Wait também
	// libera a escrita se o prazo cancelar o comando.
	_ = escrita.Close()
	return true, errors.Join(err, <-pronto)
}

func (m Motor) decifrar(ctx context.Context, chave string, entrada io.Reader, saida io.Writer) error {
	if m.Age != nil {
		return m.Age.decifrar(ctx, chave, entrada, saida)
	}
	var status bytes.Buffer
	cmd := m.gpg(ctx, "--status-fd", "2", "--decrypt")
	cmd.Stdin, cmd.Stdout = entrada, saida
	cmd.Stderr = &escritaLimitada{w: &status, restante: 64 << 10}
	if cmd.Run() != nil || !decifraConferida(status.String(), chave) {
		return errors.New("A cifra, o checksum ou o destinatário do dump não conferem.")
	}
	return nil
}

func decifraConferida(status, chave string) bool {
	certa, ok := false, false
	for _, l := range strings.Split(status, "\n") {
		p := strings.Fields(l)
		if len(p) < 2 || p[0] != "[GNUPG:]" {
			continue
		}
		switch p[1] {
		case "DECRYPTION_KEY":
			if len(p) < 3 || p[2] != chave || certa {
				return false
			}
			certa = true
		case "DECRYPTION_OKAY":
			if ok {
				return false
			}
			ok = true
		}
	}
	return certa && ok
}
