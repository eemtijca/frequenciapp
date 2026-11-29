// Ensaia duas gerações assinadas através do coordenador, com PostgreSQL e GPG descartáveis.
package ciclomanutencao_test

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/agenda"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/ciclomanutencao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

const (
	pg          = "/usr/lib/postgresql/17/bin/"
	gpg         = "/usr/bin/gpg"
	alvoSelecao = "frequenciapp/qa"
	pedidoProva = "PROVAR "
)

func TestCicloPostgres17QA(t *testing.T) {
	if os.Getenv("FREQUENCIAPP_CICLO_PG17_QA") != "1" {
		t.Skip("Ensaio opt-in com PostgreSQL 17 e dois ELFs assinados.")
	}
	conferirSandbox(t)
	q := prepararPostgres(t)
	selecao := q.dir("selecao")
	precisa(t, os.WriteFile(filepath.Join(selecao, "trava"), nil, 0600))
	pub, chave, err := ed25519.GenerateKey(nil)
	precisa(t, err)
	s, err := geracoes.Abrir(selecao, geracoes.Politica{Alvo: alvoSelecao, Contrato: 1, Chave: pub}, provarNoProcessoIrmao)
	precisa(t, err)
	defer func() { precisa(t, s.Fechar()) }()
	p1, m1 := pacote(t, chave, 1)
	p2, m2 := pacote(t, chave, 2)
	p3, _ := pacote(t, chave, 3)
	if m1.SHA256 == m2.SHA256 {
		t.Fatal("Gerações devem ter bytes distintos.")
	}
	precisa(t, s.Inicializar(q.ctx, p1))

	// A autoridade conhece o manifesto esperado, o modo e o alvo por fora do motor.
	// Verificar os dois flocks no ponto de autorização, inclusive após a intenção.
	lockOp, err := os.Open(filepath.Join(q.a.RaizTrava, "operacoes-"+q.a.Alvo+".lock"))
	precisa(t, err)
	defer lockOp.Close()
	lockSel, err := os.Open(filepath.Join(selecao, "trava"))
	precisa(t, err)
	defer lockSel.Close()
	inicio, err := lockOp.Stat()
	precisa(t, err)
	autoridade := func(esperada geracoes.Manifesto, modo rotina.Modo, revogar bool) ciclomanutencao.Conferir {
		return func(ctx context.Context, m geracoes.Manifesto, pedido rotina.Modo, a rotina.Adocao) error {
			if m != esperada || pedido != modo || a != q.a {
				return rotina.ErrAutoridade
			}
			for _, f := range []*os.File{lockSel, lockOp} {
				if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); !errors.Is(err, syscall.EWOULDBLOCK) {
					if err == nil {
						_ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
					}
					t.Fatalf("A trava %s não está com o coordenador: %v", filepath.Base(f.Name()), err)
				}
			}
			atual, err := os.Stat(lockOp.Name())
			if err != nil || !os.SameFile(inicio, atual) {
				return rotina.ErrAutoridade
			}
			j, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, "")
			if err != nil || (revogar && j.Pendente != "") {
				return rotina.ErrAutoridade
			}
			return ctx.Err()
		}
	}
	disparar := func(modo rotina.Modo, autor ciclomanutencao.Conferir) (ciclomanutencao.Resultado, error) {
		return ciclomanutencao.Backup(q.ctx, s, modo, q.a, autor)
	}
	negar := func(modo rotina.Modo, autor ciclomanutencao.Conferir, esperado error) {
		t.Helper()
		r, err := disparar(modo, autor)
		if !errors.Is(err, esperado) || r.Geracao.Versao != 0 || r.Backup.Conjunto.Base != "" {
			t.Fatalf("Esperava recusa %v sem conjunto: %+v / %v", esperado, r, err)
		}
	}
	negar(rotina.Agendado, nil, rotina.ErrAutoridade)
	primeiro, err := disparar(rotina.Agendado, autoridade(m1, rotina.Agendado, false))
	precisa(t, err)
	q.conferirCopia(primeiro, m1, "testemunha-primeiro")
	j1 := q.snapshot()
	if len(j1) != 2 {
		t.Fatal("Primeiro ciclo não registrou uma intenção e um desfecho.")
	}

	precisa(t, s.Promover(q.ctx, p2))
	if err := s.Promover(q.ctx, p3); !errors.Is(err, geracoes.ErrProva) || errors.Is(err, geracoes.ErrPublicacao) {
		t.Fatalf("ELF incompatível não foi recusado pelo diagnóstico: %v", err)
	}
	estado, err := s.Estado()
	precisa(t, err)
	if estado.Ativa == nil || *estado.Ativa != m2 || estado.Piso != 3 || estado.Pendente != nil {
		t.Fatalf("Seleção após a recusa: %+v", estado)
	}
	negar(rotina.Agendado, autoridade(m1, rotina.Agendado, false), execucao.ErrLegado)
	// Mesmo com a geração nova e uma prova válida, não há segundo disparo agendado no dia.
	diario, err := disparar(rotina.Agendado, autoridade(m2, rotina.Agendado, false))
	precisa(t, err)
	if diario.Geracao != m2 || diario.Backup.Decisao != agenda.Encerrada || diario.Backup.Conjunto.Base != "" {
		t.Fatalf("Trocar geração contornou a agenda: %+v", diario)
	}
	comparar(t, j1, q.snapshot())

	// Segundo ciclo elegível no mesmo dia é manual e exige outra autorização.
	q.sql("UPDATE public.medidas SET valor = 'testemunha-segundo'")
	negar(rotina.Manual, autoridade(m2, rotina.Agendado, false), execucao.ErrLegado)
	segundo, err := disparar(rotina.Manual, autoridade(m2, rotina.Manual, false))
	precisa(t, err)
	q.conferirCopia(segundo, m2, "testemunha-segundo")
	if primeiro.Backup.Conjunto.Base == segundo.Backup.Conjunto.Base {
		t.Fatal("O segundo ciclo reutilizou o primeiro conjunto.")
	}
	j2 := q.snapshot()
	if len(j2) != 4 {
		t.Fatal("O segundo ciclo não deixou um par durável distinto.")
	}
	for nome, b := range j1 {
		if j2[nome] != b {
			t.Fatal("O segundo ciclo reescreveu o journal anterior.")
		}
	}

	// Adulteração do ELF ativo deve falhar fechada, sem cair para a anterior.
	caminho := filepath.Join(selecao, "motor-"+m2.SHA256)
	precisa(t, os.Remove(caminho))
	precisa(t, os.WriteFile(caminho, []byte("bytes divergentes"), 0400))
	negar(rotina.Manual, autoridade(m2, rotina.Manual, false), geracoes.ErrRelease)
	comparar(t, j2, q.snapshot())
	precisa(t, os.Remove(caminho))
	precisa(t, os.WriteFile(caminho, p2.Binario, 0400))

	// Cancelar a autoridade após a intenção conserva a pendência. Nem voltar à
	// versão anterior nem a autorização restaurada permitem iniciar outro efeito.
	negar(rotina.Manual, autoridade(m2, rotina.Manual, true), execucao.ErrIncerta)
	antes := q.snapshot()
	j, err := execucao.InspecionarRetrato(q.a.RaizJournal, q.a.Alvo, "")
	precisa(t, err)
	if len(antes) != 5 || j.Encerradas != 2 || j.Pendente == "" {
		t.Fatalf("Pendência não preservada: %+v", j)
	}
	precisa(t, s.Reverter())
	negar(rotina.Manual, autoridade(m1, rotina.Manual, false), execucao.ErrPendente)
	comparar(t, antes, q.snapshot())
	itens, err := os.ReadDir(q.a.DiretorioCopia)
	precisa(t, err)
	if len(itens) != 3 || itens[0].Name() != ".copia.lock" {
		t.Fatal("As recusas criaram artefatos além dos dois backups.")
	}
	t.Log("Dois backups PostgreSQL 17/GPG confirmados com testemunhas distintas; os dois flocks, a agenda e a pendência sobreviveram à troca de geração.")
}

func pacote(t *testing.T, chave ed25519.PrivateKey, versao uint64) (geracoes.Pacote, geracoes.Manifesto) {
	t.Helper()
	b, err := os.ReadFile(fmt.Sprintf("/runtime/motor-%d", versao))
	precisa(t, err)
	m := geracoes.Manifesto{Formato: 1, Papel: "motor-manutencao", Alvo: alvoSelecao, Contrato: 1, Versao: versao, SHA256: hash(b)}
	dados, err := json.Marshal(m)
	precisa(t, err)
	return geracoes.Pacote{Manifesto: dados, Assinatura: ed25519.Sign(chave, dados), Binario: b}, m
}

// O namespace PostgreSQL não pode criar outro userns no host de ensaio. O
// probador irmão executa só ELFs conhecidos, em seu próprio Bubblewrap. Nenhum
// caminho, comando, credencial ou resultado operacional cruza o canal.
func provarNoProcessoIrmao(ctx context.Context, _, m *geracoes.Manifesto, r io.Reader) error {
	h := sha256.New()
	if _, err := io.Copy(h, r); err != nil || fmt.Sprintf("%x", h.Sum(nil)) != m.SHA256 {
		return geracoes.ErrRelease
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if _, err := fmt.Fprintf(os.Stdout, "%s%d %s\n", pedidoProva, m.Versao, m.SHA256); err != nil {
		return err
	}
	var resposta [1]byte
	if _, err := io.ReadFull(os.Stdin, resposta[:]); err != nil || resposta[0] != '+' {
		return geracoes.ErrProva
	}
	return ctx.Err()
}

func conferirSandbox(t *testing.T) {
	t.Helper()
	for _, p := range []string{"/home/ubuntu", "/opt/frequenciapp", "/etc/frequenciapp", "/run/docker.sock", "/var/run/docker.sock"} {
		if _, err := os.Lstat(p); !os.IsNotExist(err) {
			t.Fatalf("Caminho externo visível: %s", p)
		}
	}
	redes, err := net.Interfaces()
	precisa(t, err)
	status, err := os.ReadFile("/proc/self/status")
	precisa(t, err)
	var fs syscall.Statfs_t
	precisa(t, syscall.Statfs("/tmp", &fs))
	if len(redes) != 1 || redes[0].Flags&net.FlagLoopback == 0 || fs.Type != 0x01021994 || os.Getuid() == 0 || os.Getuid() != os.Geteuid() ||
		!bytes.Contains(status, []byte("CapEff:\t0000000000000000\n")) || !bytes.Contains(status, []byte("NoNewPrivs:\t1\n")) {
		t.Fatal("Isolamento do banco não comprovado.")
	}
}

type postgresQA struct {
	t                       *testing.T
	ctx                     context.Context
	raiz, chaveiro, usuario string
	a                       rotina.Adocao
}

func prepararPostgres(t *testing.T) *postgresQA {
	t.Helper()
	raiz, err := os.MkdirTemp("/tmp", "ciclo-")
	precisa(t, err)
	t.Cleanup(func() { precisa(t, os.RemoveAll(raiz)) })
	q := &postgresQA{t: t, ctx: t.Context(), raiz: raiz}
	passwd, err := os.ReadFile("/etc/passwd")
	precisa(t, err)
	for _, linha := range strings.Split(string(passwd), "\n") {
		campos := strings.Split(linha, ":")
		if len(campos) == 7 && campos[2] == fmt.Sprint(os.Geteuid()) {
			q.usuario = campos[0]
			break
		}
	}
	if q.usuario == "" {
		t.Fatal("UID do PostgreSQL sem conta sintética.")
	}
	q.chaveiro = q.dir("chaves")
	a := rotina.Adocao{Alvo: hash([]byte("alvo descartável")), RevisaoSHA256: hash([]byte("adoção descartável")),
		RaizTrava: q.dir("trava"), RaizJournal: q.dir("journal"), DiretorioCopia: q.dir("backup"), Schema: "public",
		Janela:            agenda.Politica{InicioMinuto: 0, FimMinuto: 1440, Tentativas: 1, Intervalo: time.Minute},
		DiretorioPostgres: strings.TrimSuffix(pg, "/"), BinarioGPG: gpg, ChaveiroGPG: q.dir("publico"),
		Banco: copia.Banco{Socket: q.dir("socket"), Porta: 54317, Usuario: q.usuario, Nome: "postgres"}}
	q.a = a
	precisa(t, os.WriteFile(filepath.Join(a.RaizTrava, "operacoes-"+a.Alvo+".lock"), nil, 0600))
	dados := filepath.Join(raiz, "dados")
	q.rodar(q.ctx, nil, pg+"initdb", "-D", dados, "--no-locale", "--encoding=UTF8", "--auth-local=peer", "--auth-host=reject", "--username="+q.usuario)
	q.rodar(q.ctx, nil, pg+"pg_ctl", "-D", dados, "-w", "-t", "8", "-l", filepath.Join(raiz, "postgres.log"),
		"-o", fmt.Sprintf("-k %s -p %d -c listen_addresses='' -c shared_buffers=16MB", a.Banco.Socket, a.Banco.Porta), "start")
	t.Cleanup(func() {
		ctx, cancelar := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancelar()
		q.rodar(ctx, nil, pg+"pg_ctl", "-D", dados, "-w", "-t", "5", "stop", "-m", "fast")
	})
	if q.sql("SELECT current_setting('server_version_num')::int BETWEEN 170000 AND 179999 AND inet_server_addr() IS NULL AND current_setting('listen_addresses') = '' AND current_setting('data_directory') = '"+dados+"'") != "t" {
		t.Fatal("Origem não é o PostgreSQL 17 sintético pelo socket privado.")
	}
	q.a.Banco.Cluster = q.sql("SELECT system_identifier FROM pg_control_system()")
	q.sql("CREATE TABLE public.medidas (valor text NOT NULL); INSERT INTO public.medidas VALUES ('testemunha-primeiro')")
	chavePrimaria := func(linhas string) string {
		for _, linha := range strings.Split(linhas, "\n") {
			partes := strings.Split(linha, ":")
			if len(partes) > 9 && partes[0] == "fpr" {
				return partes[9]
			}
		}
		t.Fatal("Chave sintética sem identificador.")
		return ""
	}
	q.cifra(q.chaveiro, nil, "--quick-generate-key", "Ciclo QA <ciclo@example.invalid>", "ed25519", "cert", "0")
	primaria := chavePrimaria(string(q.cifra(q.chaveiro, nil, "--with-colons", "--list-keys")))
	q.cifra(q.chaveiro, nil, "--quick-add-key", primaria, "cv25519", "encr", "0")
	fingerprints := strings.Split(string(q.cifra(q.chaveiro, nil, "--with-colons", "--list-keys")), "\nsub:")
	if len(fingerprints) != 2 {
		t.Fatal("Subchave sintética não comprovada.")
	}
	q.a.DestinatarioGPG = chavePrimaria(fingerprints[1])
	q.cifra(q.a.ChaveiroGPG, q.cifra(q.chaveiro, nil, "--export", primaria), "--import")
	return q
}

func (q *postgresQA) dir(nome string) string {
	d := filepath.Join(q.raiz, nome)
	precisa(q.t, os.Mkdir(d, 0700))
	return d
}

func (q *postgresQA) rodar(ctx context.Context, entrada []byte, caminho string, args ...string) []byte {
	q.t.Helper()
	cmd := exec.CommandContext(ctx, caminho, args...)
	cmd.Dir = q.raiz
	cmd.Env = []string{"PATH=/usr/bin:/bin", "LANG=C", "LC_ALL=C", "TZ=UTC", "HOME=/tmp"}
	cmd.Stdin = bytes.NewReader(entrada)
	cmd.WaitDelay = 2 * time.Second
	b, err := cmd.Output()
	if err != nil {
		var falha *exec.ExitError
		if errors.As(err, &falha) {
			q.t.Fatalf("%s: %v: %s", filepath.Base(caminho), err, falha.Stderr)
		}
		q.t.Fatal(err)
	}
	return b
}

func (q *postgresQA) sql(s string) string {
	b := q.a.Banco
	return strings.TrimSpace(string(q.rodar(q.ctx, nil, pg+"psql", "-XwqAt", "-h", b.Socket, "-p", fmt.Sprint(b.Porta), "-U", b.Usuario, "-d", b.Nome, "-v", "ON_ERROR_STOP=1", "-c", s)))
}

func (q *postgresQA) cifra(home string, entrada []byte, args ...string) []byte {
	return q.rodar(q.ctx, entrada, gpg, append([]string{"--homedir", home, "--batch", "--yes", "--pinentry-mode", "loopback", "--passphrase", ""}, args...)...)
}

func (q *postgresQA) conferirCopia(r ciclomanutencao.Resultado, m geracoes.Manifesto, valor string) {
	q.t.Helper()
	c := r.Backup.Conjunto
	if r.Geracao != m || r.Backup.Decisao != agenda.Executar || c.Base == "" || q.sql("SELECT valor FROM public.medidas") != valor {
		q.t.Fatalf("Ciclo %d sem backup ou sem testemunho independente.", m.Versao)
	}
	base := filepath.Join(q.a.DiretorioCopia, c.Base, c.Base)
	recibo, err := os.ReadFile(base + ".confirmado.json")
	precisa(q.t, err)
	if hash(recibo) != c.ReciboSHA256 {
		q.t.Fatal("Recibo não corresponde ao conjunto.")
	}
	confirmado := 0
	journal := q.snapshot()
	for nome, b := range journal {
		if filepath.Base(nome) != "desfecho.json" {
			continue
		}
		var r struct{ Evidencia execucao.Evidencia }
		precisa(q.t, json.Unmarshal([]byte(b), &r))
		intencao, ok := journal[filepath.Join(filepath.Dir(nome), "intencao.json")]
		if ok && r.Evidencia.IntencaoSHA256 == hash([]byte(intencao)) &&
			r.Evidencia.Desfecho == execucao.Aplicado && r.Evidencia.ProvaSHA256 == hash(recibo) {
			confirmado++
		}
	}
	claro := q.cifra(q.chaveiro, nil, "--decrypt", base+".dump.gpg")
	dados := q.rodar(q.ctx, claro, pg+"pg_restore", "--data-only", "--schema=public", "--table=medidas", "--file=-")
	if confirmado != 1 || !bytes.Contains(dados, []byte("\n"+valor+"\n")) {
		q.t.Fatal("Falta confirmação única ou a testemunha no dump cifrado.")
	}
}

func (q *postgresQA) snapshot() map[string]string {
	r := make(map[string]string)
	precisa(q.t, filepath.WalkDir(q.a.RaizJournal, func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, err := os.ReadFile(p)
		if err == nil {
			r[p] = string(b)
		}
		return err
	}))
	return r
}

func comparar(t *testing.T, antes, depois map[string]string) {
	t.Helper()
	if len(antes) != len(depois) {
		t.Fatal("Uma recusa alterou a quantidade de registros.")
	}
	for p, b := range antes {
		if depois[p] != b {
			t.Fatal("Uma recusa alterou o journal.")
		}
	}
}

func hash(b []byte) string { return fmt.Sprintf("%x", sha256.Sum256(b)) }
