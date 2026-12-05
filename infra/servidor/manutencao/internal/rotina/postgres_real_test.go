// Exercita a entrada agendada com PostgreSQL 17, GPG e o journal reais.
package rotina_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/agenda"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

func exigirSandbox(t *testing.T) {
	t.Helper()
	for _, caminho := range []string{"/home/ubuntu", "/opt/frequenciapp", "/run/docker.sock", "/var/run/docker.sock"} {
		if _, err := os.Lstat(caminho); !os.IsNotExist(err) {
			t.Fatal("Sandbox sem isolamento de arquivos.")
		}
	}
	status, err := os.ReadFile("/proc/self/status")
	interfaces, redeErr := net.Interfaces()
	if err != nil || redeErr != nil || len(interfaces) != 1 || interfaces[0].Flags&net.FlagLoopback == 0 || os.Getuid() == 0 || os.Getuid() != os.Geteuid() ||
		!bytes.Contains(status, []byte("CapEff:\t0000000000000000\n")) || !bytes.Contains(status, []byte("NoNewPrivs:\t1\n")) {
		t.Fatal("Sandbox sem isolamento de rede ou privilégios.")
	}
	if rotas, err := os.ReadFile("/proc/net/route"); err != nil || bytes.Count(rotas, []byte("\n")) != 1 {
		t.Fatal("Sandbox possui rota IPv4.")
	}
}

func TestEntradaAgendadaProduzBackupPostgres17(t *testing.T) {
	if os.Getenv("FREQUENCIAPP_ROTINA_QA") != "1" {
		t.Skip("Ensaio opt-in em namespace descartável.")
	}
	exigirSandbox(t)
	raiz, err := os.MkdirTemp("/tmp", "rotina-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(raiz) })
	a := instalacao(t, raiz)
	a.Banco.Usuario = "ensaio"
	ctx, cancel := context.WithTimeout(t.Context(), 40*time.Second)
	defer cancel()
	rodar := func(ctx context.Context, bin string, entrada []byte, args ...string) []byte {
		t.Helper()
		cmd := exec.CommandContext(ctx, bin, args...)
		cmd.Env = []string{"PATH=/usr/bin:/bin", "TZ=UTC", "LC_ALL=C", "HOME=/tmp"}
		cmd.Stdin = bytes.NewReader(entrada)
		var erros bytes.Buffer
		cmd.Stderr = &erros
		b, err := cmd.Output()
		if err != nil {
			t.Fatalf("Primitiva sintética %s: %v (%s)", filepath.Base(bin), err, erros.Bytes())
		}
		return b
	}
	pg := func(nome string) string { return filepath.Join(a.DiretorioPostgres, nome) }
	dados := filepath.Join(raiz, "origem")
	rodar(ctx, pg("initdb"), nil, "-D", dados, "--no-locale", "--encoding=UTF8", "--auth-local=peer", "--auth-host=reject", "--username="+a.Banco.Usuario)
	opcoes := fmt.Sprintf("-k %s -p %d -c listen_addresses='' -c shared_buffers=16MB -c max_connections=6", a.Banco.Socket, a.Banco.Porta)
	rodar(ctx, pg("pg_ctl"), nil, "-D", dados, "-w", "-t", "10", "-l", filepath.Join(raiz, "origem.log"), "-o", opcoes, "start")
	t.Cleanup(func() {
		parar, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		rodar(parar, pg("pg_ctl"), nil, "-D", dados, "-w", "-t", "5", "stop", "-m", "fast")
		for _, caminho := range []string{filepath.Join(dados, "postmaster.pid"), filepath.Join(a.Banco.Socket, fmt.Sprintf(".s.PGSQL.%d", a.Banco.Porta))} {
			if _, err := os.Lstat(caminho); !os.IsNotExist(err) {
				t.Error("Encerramento do PostgreSQL descartável não comprovado.")
			}
		}
	})
	consulta := func(banco, sql string) string {
		return strings.TrimSpace(string(rodar(ctx, pg("psql"), nil, "-XwqAt", "-h", a.Banco.Socket, "-p", fmt.Sprint(a.Banco.Porta), "-U", a.Banco.Usuario,
			"-d", banco, "-v", "ON_ERROR_STOP=1", "-c", sql)))
	}
	if consulta("postgres", "SELECT current_setting('data_directory') LIKE '/tmp/rotina-%/origem' AND inet_server_addr() IS NULL AND current_setting('listen_addresses') = ''") != "t" {
		t.Fatal("Conexão fora do PostgreSQL sintético.")
	}
	a.Banco.Cluster = consulta("postgres", "SELECT system_identifier::text FROM pg_control_system()")
	consulta("postgres", "CREATE DATABASE qa TEMPLATE template0")
	consulta("qa", "CREATE TABLE public.medidas (id int PRIMARY KEY, valor text NOT NULL); INSERT INTO public.medidas VALUES (17, 'testemunha-rotina-qa')")

	privado := filepath.Join(raiz, "privado")
	if err := os.Mkdir(privado, 0700); err != nil {
		t.Fatal(err)
	}
	gpg := func(homedir string, entrada []byte, args ...string) []byte {
		return rodar(ctx, a.BinarioGPG, entrada, append([]string{"--no-options", "--batch", "--no-tty", "--homedir", homedir, "--pinentry-mode", "loopback", "--passphrase", "", "--disable-dirmngr"}, args...)...)
	}
	gpg(privado, nil, "--quick-generate-key", "Rotina QA <rotina@example.invalid>", "ed25519", "cert", "0")
	fingerprint := func(tipo string) string {
		anterior := ""
		for _, linha := range strings.Split(string(gpg(privado, nil, "--with-colons", "--list-keys")), "\n") {
			campos := strings.Split(linha, ":")
			if len(campos) > 9 && anterior == tipo && campos[0] == "fpr" {
				return campos[9]
			}
			anterior = campos[0]
		}
		t.Fatalf("Chave sintética sem fingerprint %s.", tipo)
		return ""
	}
	primaria := fingerprint("pub")
	gpg(privado, nil, "--quick-add-key", primaria, "cv25519", "encr", "0")
	a.DestinatarioGPG = fingerprint("sub")
	gpg(a.ChaveiroGPG, gpg(privado, nil, "--export", primaria), "--import")
	pinos := a // A autoridade deste ensaio não vem do recibo do próprio backup.
	confirmacoes := 0
	confirmar := func(_ context.Context, atual rotina.Adocao) error {
		confirmacoes++
		if atual != pinos || consulta("qa", "SELECT system_identifier::text FROM pg_control_system()") != pinos.Banco.Cluster {
			return fmt.Errorf("identidade sintética divergente")
		}
		if confirmacoes == 2 {
			// A intenção deve estar visível antes de qualquer artefato.
			r, err := execucao.InspecionarRetrato(pinos.RaizJournal, pinos.Alvo, "")
			if err != nil || r.Pendente == "" || r.Encerradas != 0 {
				t.Fatalf("Intenção anterior ao efeito não comprovada: %v, %v", r, err)
			}
			vazio(t, pinos.DiretorioCopia)
		}
		return nil
	}
	r, err := rotina.Executar(ctx, rotina.Agendado, a, confirmar)
	if err != nil || r.Decisao != agenda.Executar || r.Conjunto.Base == "" || confirmacoes != 2 {
		t.Fatalf("A entrada agendada não publicou o conjunto: %v, %v", r.Decisao, err)
	}
	journal, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, "")
	if err != nil || journal.Pendente != "" || journal.Encerradas != 1 {
		t.Fatalf("Desfecho não confirmado pelo journal: %v, %v", journal, err)
	}
	entradas, err := os.ReadDir(a.RaizJournal)
	if err != nil || len(entradas) != 1 {
		t.Fatal("Journal sem a tentativa única.")
	}
	b, err := os.ReadFile(filepath.Join(a.RaizJournal, entradas[0].Name(), "desfecho.json"))
	var fim struct{ Evidencia execucao.Evidencia }
	if err != nil || json.Unmarshal(b, &fim) != nil || fim.Evidencia.Desfecho != execucao.Aplicado || fim.Evidencia.ProvaSHA256 != r.Conjunto.ReciboSHA256 {
		t.Fatal("Desfecho sem vínculo com o recibo da cópia.")
	}
	// Um consumidor independente abre a cifra e confere a testemunha do dump.
	dump := filepath.Join(a.DiretorioCopia, r.Conjunto.Base, r.Conjunto.Base+".dump.gpg")
	claro := gpg(privado, nil, "--decrypt", dump)
	dml := rodar(ctx, pg("pg_restore"), claro, "--data-only", "--schema=public", "--table=medidas", "--file=-")
	if !bytes.Contains(dml, []byte("17\ttestemunha-rotina-qa\n")) {
		t.Fatal("O dump cifrado não continha a linha sintética esperada.")
	}
	deNovo, err := rotina.Executar(ctx, rotina.Agendado, a, confirmar)
	if err != nil || deNovo.Decisao != agenda.Encerrada || deNovo.Conjunto.Base != "" || confirmacoes != 3 {
		t.Fatalf("Segundo disparo não foi recusado pelo journal: %v, %v", deNovo.Decisao, err)
	}
	if depois, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, ""); err != nil || depois != journal {
		t.Fatal("Segundo disparo modificou o journal.")
	}
	t.Log("Dump PostgreSQL 17 cifrado e relido, desfecho ligado ao recibo, segundo disparo recusado sem nova intenção.")
}
