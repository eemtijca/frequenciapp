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
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

func TestProcessoSupervisorQA(t *testing.T) {
	if os.Getenv("FREQUENCIAPP_SUPERVISOR_QA") != "1" {
		t.Skip("Ensaio opt-in em namespace descartável.")
	}
	precisa(t, sandboxQA(false))
	q := prepararQA(t)
	raizSelecao := filepath.Join(q.raiz, "geracoes")
	chave, primeira := selecaoQA(t, raizSelecao)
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
	manifestoEsperado := filepath.Join(q.raiz, "manifesto-qa")
	gravar(t, manifestoEsperado, primeira.Manifesto)
	chamar(2, "comando_invalido", "backup", "manual", "--config=/outro")
	travaSelecao, err := os.Open(filepath.Join(raizSelecao, "trava"))
	precisa(t, err)
	defer travaSelecao.Close()
	precisa(t, syscall.Flock(int(travaSelecao.Fd()), syscall.LOCK_EX|syscall.LOCK_NB))
	chamar(3, "selecao_ocupada", "backup", "manual")
	chamar(0, "retrato_sem_autoridade", "status")
	precisa(t, syscall.Flock(int(travaSelecao.Fd()), syscall.LOCK_UN))
	vazio()
	s := abrirSelecaoQA(t, raizSelecao)
	defer s.Fechar()
	if err := s.Promover(q.ctx, pacoteSelecaoQA(t, chave, 2, []byte("sem contrato de diagnóstico"))); !errors.Is(err, geracoes.ErrProva) {
		t.Fatalf("Candidata assinada incompatível não foi recusada: %v", err)
	}
	vazio()
	precisa(t, syscall.Flock(int(q.trava.Fd()), syscall.LOCK_EX|syscall.LOCK_NB))
	chamar(3, "trava_ocupada", "backup", "manual")
	precisa(t, os.Rename(q.trava.Name(), q.trava.Name()+".antiga"))
	gravar(t, q.trava.Name(), nil)
	chamar(3, "autoridade_nao_comprovada", "backup", "manual")
	precisa(t, os.Rename(q.trava.Name()+".antiga", q.trava.Name()))
	precisa(t, syscall.Flock(int(q.trava.Fd()), syscall.LOCK_UN))
	vazio()
	segunda := pacoteSelecaoQA(t, chave, 3, diagnosticoQA(3))
	gravar(t, manifestoEsperado, segunda.Manifesto)
	chamar(3, "autoridade_nao_comprovada", "backup", "manual")
	vazio()
	gravar(t, manifestoEsperado, primeira.Manifesto)
	modoEsperado := filepath.Join(q.raiz, "modo-qa")
	gravar(t, modoEsperado, []byte(rotina.Agendado))
	chamar(3, "autoridade_nao_comprovada", "backup", "manual")
	precisa(t, os.Remove(modoEsperado))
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
	pastaPrimeira := filepath.Join(q.p.RaizJournal, journal[0].Name())
	caminhoIntencao := filepath.Join(pastaPrimeira, "intencao.json")
	caminhoDesfecho := filepath.Join(pastaPrimeira, "desfecho.json")
	preservados := map[string][]byte{base + ".confirmado.json": recibo}
	for _, caminho := range []string{caminhoIntencao, caminhoDesfecho, base + ".dump.gpg", base + ".dump.gpg.sha256"} {
		preservados[caminho], err = os.ReadFile(caminho)
		precisa(t, err)
	}
	var d struct{ Evidencia execucao.Evidencia }
	precisa(t, json.Unmarshal(preservados[caminhoDesfecho], &d))
	if d.Evidencia.Desfecho != execucao.Aplicado || d.Evidencia.ProvaSHA256 != r.Conjunto.ReciboSHA256 || d.Evidencia.IntencaoSHA256 != hashBytes(preservados[caminhoIntencao]) {
		t.Fatal("O journal não confirmou os bytes publicados do recibo.")
	}
	const primeiraLinha = "17	testemunha-supervisor-qa"
	verificarDumpQA(t, q, base, primeiraLinha)
	precisa(t, s.Promover(q.ctx, segunda))
	gravar(t, manifestoEsperado, segunda.Manifesto)
	var m2 geracoes.Manifesto
	precisa(t, json.Unmarshal(segunda.Manifesto, &m2))
	binario := filepath.Join(raizSelecao, "motor-"+m2.SHA256)
	precisa(t, os.Rename(binario, binario+".integro"))
	gravar(t, binario, []byte("bytes divergentes"))
	chamar(3, "geracao_nao_verificada", "backup", "manual")
	precisa(t, os.Rename(binario+".integro", binario))
	chamar(0, "encerrada_no_dia", "backup", "agendado")
	status := chamar(0, "retrato_sem_autoridade", "status")
	if status.Journal == nil || status.Journal.Encerradas != 1 || status.Journal.Pendente {
		t.Fatal("A mudança de geração perdeu o agendamento ou a adulteração alterou o journal.")
	}
	c, err := (fonte{filepath.Join(q.raiz, "admin"), uint32(os.Geteuid())}).carregar()
	precisa(t, err)
	banco := c.adocao().Banco
	q.consultarDespacho(banco, banco.Nome, "UPDATE public.medidas SET id = 23, valor = 'testemunha-supervisor-segunda-qa' WHERE id = 17")
	const segundaLinha = "23	testemunha-supervisor-segunda-qa"
	if observado := q.consultarDespacho(banco, banco.Nome, `SELECT id::text || chr(9) || valor FROM public.medidas ORDER BY id`); observado != segundaLinha {
		t.Fatalf("A segunda testemunha não foi persistida na origem: %q", observado)
	}
	r2 := chamar(0, "backup_confirmado", "backup", "manual")
	if r2.Conjunto == nil || r2.Conjunto.Base == r.Conjunto.Base || r2.Conjunto.ReciboSHA256 == r.Conjunto.ReciboSHA256 {
		t.Fatal("Disparos não produziram conjuntos distintos.")
	}
	base2 := filepath.Join(q.p.DiretorioCopia, r2.Conjunto.Base, r2.Conjunto.Base)
	recibo2, err := os.ReadFile(base2 + ".confirmado.json")
	precisa(t, err)
	if hashBytes(recibo2) != r2.Conjunto.ReciboSHA256 {
		t.Fatal("Segundo recibo não confere com a saída do supervisor.")
	}
	verificarDumpQA(t, q, base2, segundaLinha)
	verificarContinuidadeQA(t, q, pastaPrimeira, preservados, r2)
	status = chamar(0, "retrato_sem_autoridade", "status")
	if status.Journal == nil || status.Journal.Encerradas != 2 || status.Journal.Pendente {
		t.Fatal("Segundo processo não concluiu no mesmo journal.")
	}
	revogacao := filepath.Join(q.raiz, "revogar-depois-da-intencao")
	gravar(t, revogacao, nil)
	chamar(3, "operacao_incerta", "backup", "manual")
	chamar(3, "autoridade_nao_comprovada", "backup", "agendado")
	precisa(t, os.Remove(revogacao))
	precisa(t, s.Reverter())
	gravar(t, manifestoEsperado, primeira.Manifesto)
	chamar(3, "operacao_incerta", "backup", "manual")
	status = chamar(3, "pendencia_sem_autoridade", "status")
	conjuntos, err := os.ReadDir(q.p.DiretorioCopia)
	precisa(t, err)
	if status.Journal == nil || status.Journal.Encerradas != 2 || !status.Journal.Pendente || len(conjuntos) != 3 || conjuntos[0].Name() != ".copia.lock" {
		t.Fatal("Revogação tardia não preservou a pendência e a cópia anterior sem novo conjunto.")
	}
	verificarContinuidadeQA(t, q, pastaPrimeira, preservados, r2)
	t.Log("Dois processos one-shot confirmaram testemunhas PostgreSQL 17/GPG distintas. O primeiro conjunto ficou intacto e o retorno preservou a pendência.")
}

func verificarDumpQA(t *testing.T, q *fixtureQA, base, esperado string) {
	t.Helper()
	claro := q.gpg(q.privado, nil, "--decrypt", base+".dump.gpg")
	dml := q.rodar(q.pg("pg_restore"), claro, "--data-only", "--schema=public", "--table=medidas", "--file=-")
	_, dados, temInicio := strings.Cut(string(dml), "COPY public.medidas (id, valor) FROM stdin;\n")
	linhas, _, temFim := strings.Cut(dados, "\n\\.\n")
	if !temInicio || !temFim || linhas != esperado {
		t.Fatalf("Testemunha divergente no dump cifrado: esperada %q, obtida %q", esperado, linhas)
	}
}

func verificarContinuidadeQA(t *testing.T, q *fixtureQA, pasta string, preservados map[string][]byte, segundo resposta) {
	t.Helper()
	for caminho, esperado := range preservados {
		atual, err := os.ReadFile(caminho)
		if err != nil || !bytes.Equal(atual, esperado) {
			t.Fatalf("A primeira operação não preservou %s byte a byte: %v", filepath.Base(caminho), err)
		}
	}
	original, err := q.trava.Stat()
	precisa(t, err)
	atual, err := os.Stat(q.trava.Name())
	precisa(t, err)
	if !os.SameFile(original, atual) {
		t.Fatal("O inode da trava foi substituído.")
	}
	ops, err := os.ReadDir(q.p.RaizJournal)
	precisa(t, err)
	for _, op := range ops {
		dir := filepath.Join(q.p.RaizJournal, op.Name())
		if dir == pasta {
			continue
		}
		b, err := os.ReadFile(filepath.Join(dir, "desfecho.json"))
		if os.IsNotExist(err) {
			continue // Pendência posterior ao segundo desfecho.
		}
		precisa(t, err)
		var d struct{ Evidencia execucao.Evidencia }
		precisa(t, json.Unmarshal(b, &d))
		i, err := os.ReadFile(filepath.Join(dir, "intencao.json"))
		precisa(t, err)
		if d.Evidencia.Desfecho == execucao.Aplicado && d.Evidencia.IntencaoSHA256 == hashBytes(i) && d.Evidencia.ProvaSHA256 == segundo.Conjunto.ReciboSHA256 {
			return
		}
	}
	t.Fatal("O segundo desfecho não vincula a intenção ao novo recibo.")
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
	raizSelecao := filepath.Join(raiz, "geracoes")
	selecao := abrirSelecaoQA(t, raizSelecao)
	prova := func(ctx context.Context, m geracoes.Manifesto, op operacao, a rotina.Adocao) error {
		if err := sandboxQA(false); err != nil {
			return err
		}
		f, _, err := abrirProtegido(raiz, uid, diretorioPrivado)
		if err != nil {
			return err
		}
		defer f.Close()
		esperado, _, err := lerAdministrativo(f, "manifesto-qa", uid)
		if err != nil || !bytes.Equal(esperado, serializar(t, m)) || op.restauracao != (pedidoRestauracao{}) ||
			(op.modo != rotina.Manual && op.modo != rotina.Agendado) || !travaOcupadaQA(filepath.Join(raizSelecao, "trava")) {
			return rotina.ErrAutoridade
		}
		if modo, _, err := lerAdministrativo(f, "modo-qa", uid); !os.IsNotExist(err) && (err != nil || string(modo) != string(op.modo)) {
			return rotina.ErrAutoridade
		}
		b, _, err := lerAdministrativo(f, "revisao-qa", uid)
		if err != nil || string(b) != a.RevisaoSHA256 || a.Alvo != novoPerfil().Alvo || a.Banco.Nome != "qa" || a.Banco.Socket != filepath.Join(raiz, "socket") ||
			a.RaizJournal != filepath.Join(raiz, "journal") || a.DiretorioCopia != filepath.Join(raiz, "backup") ||
			!travaOcupadaQA(filepath.Join(raiz, "trava", "operacoes-"+a.Alvo+".lock")) {
			return rotina.ErrAutoridade
		}
		j, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, "")
		if err != nil || j.Encerradas > 2 {
			return rotina.ErrAutoridade
		}
		if _, err := os.Lstat(filepath.Join(raiz, "revogar-depois-da-intencao")); j.Pendente != "" && !os.IsNotExist(err) {
			return rotina.ErrAutoridade
		}
		return ctx.Err()
	}
	codigo := executar(t.Context(), os.Args[3:], os.Stdout, fonte{filepath.Join(raiz, "admin"), uid}, &autoridade{selecao: selecao, conferir: prova})
	precisa(t, selecao.Fechar())
	os.Exit(codigo)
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
		{"atualizar", "manual"}, {"atualizar", "agendado"},
		{"restaurar", "local", base, sha}, {"restaurar", "legado", base, sha},
	} {
		cmd := exec.CommandContext(t.Context(), "/runtime/frequenciapp-manutencao-supervisor", args...)
		cmd.Env = append(ambienteQA(), "FREQUENCIAPP_SUPERVISOR_QA=1", "FREQUENCIAPP_MANUTENCAO_CONFIG=/alternativa", "FREQUENCIAPP_BACKUP_AUTORIZADO=1", "FREQUENCIAPP_ATUALIZACAO_AUTORIZADA=1")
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
