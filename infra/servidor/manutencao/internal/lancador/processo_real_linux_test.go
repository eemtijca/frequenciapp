// Verifica o processo de supervisão com PostgreSQL 17 e GPG em sandbox opt-in.
package lancador

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

func TestProcessoSupervisorQA(t *testing.T) {
	if os.Getenv("FREQUENCIAPP_SUPERVISOR_QA") != "1" {
		t.Skip("Ensaio opt-in em namespace descartável.")
	}
	precisa(t, sandboxQA(false))
	q := prepararQA(t)
	chamar := func(codigo int, esperado string, args ...string) resposta {
		t.Helper()
		cmd := exec.CommandContext(q.ctx, "/runtime/lancador.test", append([]string{"-test.run=^TestFilhoSupervisorQA$", "--"}, args...)...)
		cmd.Dir = q.raiz
		// Marcadores inofensivos do operador nunca substituem a fonte ou o socket.
		cmd.Env = append(ambienteQA(), "FREQUENCIAPP_SUPERVISOR_QA=1", "FREQUENCIAPP_MANUTENCAO_CONFIG=/outro", "PGHOST=/outro", "PGDATABASE=outra")
		return conferirProcesso(t, cmd, codigo, esperado)
	}
	vazio := func() {
		t.Helper()
		for _, d := range []string{q.p.RaizJournal, q.p.DiretorioCopia} {
			itens, err := os.ReadDir(d)
			precisa(t, err)
			if len(itens) != 0 {
				t.Fatal("Uma recusa antes da intenção deixou escrita operacional.")
			}
		}
	}
	chamar(0, "retrato_sem_autoridade", "status")
	chamar(3, "autoridade_nao_comprovada", "backup", "manual")
	vazio()
	gravar(t, filepath.Join(q.raiz, "revisao-qa"), []byte(q.revisao))
	chamar(2, "comando_invalido", "backup", "manual", "--config=/outro")
	precisa(t, syscall.Flock(int(q.trava.Fd()), syscall.LOCK_EX|syscall.LOCK_NB))
	chamar(3, "trava_ocupada", "backup", "manual")
	precisa(t, os.Rename(q.trava.Name(), q.trava.Name()+".antiga"))
	gravar(t, q.trava.Name(), nil)
	chamar(3, "autoridade_nao_comprovada", "backup", "manual")
	precisa(t, os.Rename(q.trava.Name()+".antiga", q.trava.Name()))
	precisa(t, syscall.Flock(int(q.trava.Fd()), syscall.LOCK_UN))
	vazio()
	r := chamar(0, "backup_confirmado", "backup", "agendado")
	if r.Conjunto == nil {
		t.Fatal("Operação não devolveu o conjunto confirmado.")
	}
	base := filepath.Join(q.p.DiretorioCopia, r.Conjunto.Base, r.Conjunto.Base)
	recibo, err := os.ReadFile(base + ".confirmado.json")
	precisa(t, err)
	journal, err := os.ReadDir(q.p.RaizJournal)
	precisa(t, err)
	if len(journal) != 1 || hashBytes(recibo) != r.Conjunto.ReciboSHA256 {
		t.Fatal("Ausência de tentativa única ou de vínculo com o recibo.")
	}
	fim, err := os.ReadFile(filepath.Join(q.p.RaizJournal, journal[0].Name(), "desfecho.json"))
	precisa(t, err)
	var d struct{ Evidencia execucao.Evidencia }
	precisa(t, json.Unmarshal(fim, &d))
	if d.Evidencia.Desfecho != execucao.Aplicado || d.Evidencia.ProvaSHA256 != r.Conjunto.ReciboSHA256 {
		t.Fatal("O journal não confirmou os bytes publicados do recibo.")
	}
	claro := q.gpg(q.privado, nil, "--decrypt", base+".dump.gpg")
	dml := q.rodar(q.pg("pg_restore"), claro, "--data-only", "--schema=public", "--table=medidas", "--file=-")
	if !bytes.Contains(dml, []byte("17\ttestemunha-supervisor-qa\n")) {
		t.Fatal("O dump cifrado não contém a testemunha do PostgreSQL descartável.")
	}
	chamar(0, "encerrada_no_dia", "backup", "agendado")
	status := chamar(0, "retrato_sem_autoridade", "status")
	if status.Journal == nil || status.Journal.Encerradas != 1 || status.Journal.Pendente {
		t.Fatal("O segundo disparo alterou o histórico ou o status não o leu.")
	}
	revogacao := filepath.Join(q.raiz, "revogar-depois-da-intencao")
	gravar(t, revogacao, nil)
	chamar(3, "operacao_incerta", "backup", "manual")
	chamar(3, "autoridade_nao_comprovada", "backup", "agendado")
	precisa(t, os.Remove(revogacao))
	chamar(3, "operacao_incerta", "backup", "agendado")
	status = chamar(3, "pendencia_sem_autoridade", "status")
	conjuntos, err := os.ReadDir(q.p.DiretorioCopia)
	precisa(t, err)
	if status.Journal == nil || status.Journal.Encerradas != 1 || !status.Journal.Pendente || len(conjuntos) != 2 || conjuntos[0].Name() != ".copia.lock" || conjuntos[1].Name() != r.Conjunto.Base {
		t.Fatal("Revogação tardia não preservou a pendência e a cópia anterior sem novo conjunto.")
	}
	t.Log("Processo one-shot conferiu o inode, gerou e releu PostgreSQL 17/GPG, encerrou a agenda do dia e expôs a pendência após revogação.")
}

// Só o binário compilado por go test tem esse emissor sintético de prova.
// Nem a raiz da fixture nem um arquivo favorável se tornam autoridade no binário estável.
func TestFilhoSupervisorQA(t *testing.T) {
	if os.Getenv("FREQUENCIAPP_SUPERVISOR_QA") != "1" || len(os.Args) < 4 || os.Args[2] != "--" {
		return
	}
	precisa(t, sandboxQA(false))
	raiz, err := os.Getwd()
	precisa(t, err)
	if filepath.Dir(raiz) != "/tmp" || !strings.HasPrefix(filepath.Base(raiz), "supervisor-qa-") {
		t.Fatal("Raiz fora da fixture descartável.")
	}
	uid := uint32(os.Geteuid())
	prova := func(ctx context.Context, a rotina.Adocao) error {
		if err := sandboxQA(false); err != nil {
			return err
		}
		f, _, err := abrirProtegido(raiz, uid, diretorioPrivado)
		if err != nil {
			return err
		}
		defer f.Close()
		b, _, err := lerAdministrativo(f, "revisao-qa", uid)
		if err != nil || string(b) != a.RevisaoSHA256 || a.Alvo != novoPerfil().Alvo || a.Banco.Nome != "qa" || a.Banco.Socket != filepath.Join(raiz, "socket") ||
			a.RaizJournal != filepath.Join(raiz, "journal") || a.DiretorioCopia != filepath.Join(raiz, "backup") {
			return rotina.ErrAutoridade
		}
		j, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, "")
		if err != nil || j.Encerradas > 1 {
			return rotina.ErrAutoridade
		}
		if _, err := os.Lstat(filepath.Join(raiz, "revogar-depois-da-intencao")); j.Pendente != "" && !os.IsNotExist(err) {
			return rotina.ErrAutoridade
		}
		return ctx.Err()
	}
	os.Exit(executar(t.Context(), os.Args[3:], os.Stdout, fonte{filepath.Join(raiz, "admin"), uid}, &autoridade{conferir: prova}))
}

func TestBinarioEstavelSemAutoridadeQA(t *testing.T) {
	if os.Getenv("FREQUENCIAPP_SUPERVISOR_ESTATICO_QA") != "1" {
		t.Skip("Ensaio opt-in do binário estável em namespace descartável.")
	}
	precisa(t, sandboxQA(true))
	for _, caminho := range []string{"/etc", "/tmp"} {
		var fs syscall.Statfs_t
		if syscall.Statfs(caminho, &fs) != nil || fs.Type != 0x01021994 { // TMPFS_MAGIC
			t.Fatal("Diretório administrativo do ensaio não está em tmpfs.")
		}
	}
	if _, err := os.Lstat("/etc/frequenciapp"); !os.IsNotExist(err) {
		t.Fatal("Diretório administrativo do ensaio precisa começar vazio.")
	}
	precisa(t, os.MkdirAll(raizAdministrativa, 0700))
	p := novoPerfil()
	p.RaizJournal = "/tmp/qa/journal"
	precisa(t, os.MkdirAll(p.RaizJournal, 0700))
	b := serializar(t, p)
	gravar(t, filepath.Join(raizAdministrativa, "perfil.json"), b)
	pins := pinosSinteticos(p, hashBytes(b))
	id, err := observarRecurso(p.recursos()["journal"], 0)
	precisa(t, err)
	pins.Recursos["journal"] = id
	gravar(t, filepath.Join(raizAdministrativa, "pinos.json"), serializar(t, pins))
	base, sha := "frequenciapp-20261129T040000Z-01234567", strings.Repeat("b", 64)
	for _, args := range [][]string{
		{"backup", "manual"}, {"backup", "agendado"}, {"status"},
		{"restaurar", "local", base, sha}, {"restaurar", "legado", base, sha},
	} {
		cmd := exec.CommandContext(t.Context(), "/runtime/frequenciapp-manutencao-supervisor", args...)
		cmd.Env = append(ambienteQA(), "FREQUENCIAPP_SUPERVISOR_QA=1", "FREQUENCIAPP_MANUTENCAO_CONFIG=/alternativa", "FREQUENCIAPP_BACKUP_AUTORIZADO=1")
		if args[0] == "status" {
			conferirProcesso(t, cmd, 0, "retrato_sem_autoridade")
		} else {
			conferirProcesso(t, cmd, 3, "autoridade_nao_comprovada")
		}
	}
	itens, err := os.ReadDir(p.RaizJournal)
	precisa(t, err)
	if len(itens) != 0 {
		t.Fatal("O binário estável escreveu sem prova de autoridade.")
	}
}

func conferirProcesso(t *testing.T, cmd *exec.Cmd, codigo int, esperado string) resposta {
	t.Helper()
	cmd.WaitDelay = 2 * time.Second
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	b, err := cmd.Output()
	var saida *exec.ExitError
	if (codigo == 0 && err != nil) || (codigo != 0 && (!errors.As(err, &saida) || saida.ExitCode() != codigo)) {
		t.Fatalf("Esperava %d/%s: %v, %s%s", codigo, esperado, err, b, stderr.Bytes())
	}
	r := formatoJSON(t, b)
	if r.Resultado != esperado || strings.Contains(string(b), "/tmp/") || stderr.Len() != 0 {
		t.Fatalf("Esperava relatório sanitizado %s: %s%s", esperado, b, stderr.Bytes())
	}
	return r
}

func sandboxQA(uidZero bool) error {
	for _, nome := range []string{"/home/ubuntu", "/opt/frequenciapp", "/run/docker.sock", "/var/run/docker.sock"} {
		if _, err := os.Lstat(nome); !os.IsNotExist(err) {
			return errors.New("Arquivos externos visíveis no ensaio.")
		}
	}
	status, err := os.ReadFile("/proc/self/status")
	interfaces, redeErr := net.Interfaces()
	rotas, rotasErr := os.ReadFile("/proc/net/route")
	if err != nil || redeErr != nil || rotasErr != nil || len(interfaces) != 1 || interfaces[0].Flags&net.FlagLoopback == 0 ||
		bytes.Count(rotas, []byte("\n")) != 1 || (os.Getuid() == 0) != uidZero || os.Getuid() != os.Geteuid() ||
		!bytes.Contains(status, []byte("CapEff:\t0000000000000000\n")) || !bytes.Contains(status, []byte("NoNewPrivs:\t1\n")) {
		return errors.New("Isolamento de rede, UID ou privilégios não comprovado.")
	}
	return nil
}

func ambienteQA() []string { return []string{"PATH=/usr/bin:/bin", "TZ=UTC", "LC_ALL=C", "HOME=/tmp"} }

type fixtureQA struct {
	t                      *testing.T
	ctx                    context.Context
	p                      perfil
	raiz, privado, revisao string
	trava                  *os.File
}

func prepararQA(t *testing.T) *fixtureQA {
	return prepararInstalacaoQA(t, novoPerfil(), false)
}

func prepararInstalacaoQA(t *testing.T, perfilQA perfil, corte bool) *fixtureQA {
	t.Helper()
	raiz, err := os.MkdirTemp("/tmp", "supervisor-qa-")
	precisa(t, err)
	t.Cleanup(func() { precisa(t, os.RemoveAll(raiz)) })
	ctx, cancelar := context.WithTimeout(t.Context(), 60*time.Second)
	t.Cleanup(cancelar)
	q := &fixtureQA{t: t, ctx: ctx, raiz: raiz, p: perfilQA}
	dir := func(n string) string { d := filepath.Join(raiz, n); precisa(t, os.Mkdir(d, 0700)); return d }
	p := &q.p
	if !corte {
		p.RaizTrava, p.RaizJournal, p.DiretorioCopia = dir("trava"), dir("journal"), dir("backup")
		p.Socket, p.ChaveiroGPG = dir("socket"), dir("publico")
	}
	q.privado = dir("privado")
	admin := "/perfil"
	if !corte {
		admin = dir("admin")
	}
	dados := filepath.Join(raiz, "origem")
	arquivoTrava := p.recursos()["trava"].caminho
	if !corte {
		gravar(t, arquivoTrava, nil)
	}
	q.trava, err = os.Open(arquivoTrava)
	precisa(t, err)
	t.Cleanup(func() { precisa(t, q.trava.Close()) })
	q.rodar(q.pg("initdb"), nil, "-D", dados, "--no-locale", "--encoding=UTF8", "--auth-local=peer", "--auth-host=reject", "--username="+p.Usuario)
	opcoes := fmt.Sprintf("-k %s -p %d -c listen_addresses='' -c shared_buffers=16MB -c max_connections=6", p.Socket, p.Porta)
	q.rodar(q.pg("pg_ctl"), nil, "-D", dados, "-w", "-t", "10", "-l", filepath.Join(raiz, "origem.log"), "-o", opcoes, "start")
	t.Cleanup(func() {
		ctx, cancelar := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancelar()
		runQA(t, ctx, q.pg("pg_ctl"), nil, "-D", dados, "-w", "-t", "5", "stop", "-m", "fast")
		if _, err := os.Lstat(filepath.Join(dados, "postmaster.pid")); !os.IsNotExist(err) {
			t.Error("Encerramento da origem descartável não comprovado.")
		}
	})
	consulta := func(banco, sql string) string {
		return strings.TrimSpace(string(q.rodar(q.pg("psql"), nil, "-XwqAt", "-h", p.Socket, "-p", fmt.Sprint(p.Porta), "-U", p.Usuario, "-d", banco, "-v", "ON_ERROR_STOP=1", "-c", sql)))
	}
	if consulta("postgres", "SELECT current_setting('data_directory') LIKE '/tmp/supervisor-qa-%/origem' AND inet_server_addr() IS NULL AND current_setting('listen_addresses') = ''") != "t" {
		t.Fatal("Origem PostgreSQL fora do ensaio.")
	}
	p.Cluster = consulta("postgres", "SELECT system_identifier::text FROM pg_control_system()")
	consulta("postgres", "CREATE DATABASE qa TEMPLATE template0")
	consulta("qa", "CREATE TABLE public.medidas (id int PRIMARY KEY, valor text NOT NULL); INSERT INTO public.medidas VALUES (17, 'testemunha-supervisor-qa')")
	q.gpg(q.privado, nil, "--quick-generate-key", "Supervisor QA <supervisor@example.invalid>", "ed25519", "cert", "0")
	primaria := q.fingerprint("pub")
	q.gpg(q.privado, nil, "--quick-add-key", primaria, "cv25519", "encr", "0")
	p.DestinatarioGPG = q.fingerprint("sub")
	q.gpg(p.ChaveiroGPG, q.gpg(q.privado, nil, "--export", primaria), "--import")
	b := serializar(t, p)
	q.revisao = hashBytes(b)
	pins := pinos{1, q.revisao, make(map[string]pino)}
	for nome, r := range p.recursos() {
		pins.Recursos[nome], err = observarRecurso(r, uint32(os.Geteuid()))
		if err != nil {
			t.Fatalf("Sem pino físico para %s: %v", nome, err)
		}
	}
	gravar(t, filepath.Join(admin, "perfil.json"), b)
	gravar(t, filepath.Join(admin, "pinos.json"), serializar(t, pins))
	return q
}

func (q *fixtureQA) pg(nome string) string { return filepath.Join(q.p.DiretorioPostgres, nome) }

func (q *fixtureQA) rodar(bin string, entrada []byte, args ...string) []byte {
	return runQA(q.t, q.ctx, bin, entrada, args...)
}

func runQA(t *testing.T, ctx context.Context, bin string, entrada []byte, args ...string) []byte {
	t.Helper()
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Env = ambienteQA()
	cmd.Stdin = bytes.NewReader(entrada)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	cmd.WaitDelay = 2 * time.Second
	b, err := cmd.Output()
	if err != nil {
		t.Fatalf("Primitiva sintética %s: %v (%s)", filepath.Base(bin), err, stderr.Bytes())
	}
	return b
}

func (q *fixtureQA) gpg(chaveiro string, entrada []byte, args ...string) []byte {
	return q.rodar(q.p.BinarioGPG, entrada, append([]string{"--no-options", "--batch", "--no-tty", "--homedir", chaveiro, "--pinentry-mode", "loopback", "--passphrase", "", "--disable-dirmngr"}, args...)...)
}

func (q *fixtureQA) fingerprint(tipo string) string {
	anterior := ""
	for _, linha := range strings.Split(string(q.gpg(q.privado, nil, "--with-colons", "--list-keys")), "\n") {
		campos := strings.Split(linha, ":")
		if len(campos) > 9 && anterior == tipo && campos[0] == "fpr" {
			return campos[9]
		}
		anterior = campos[0]
	}
	q.t.Fatal("Chave sintética sem fingerprint.")
	return ""
}
