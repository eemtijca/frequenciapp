// Exercita a entrada Go com PostgreSQL 17 real, GPG e provedor Dropbox em TLS sintético.
package espelho_test

import (
	"bytes"
	"context"
	"crypto/sha256"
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

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/agenda"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

func TestDropboxRecuperacaoPostgres17(t *testing.T) {
	if os.Getenv("FREQUENCIAPP_DROPBOX_QA") != "1" {
		t.Skip("Ensaio opt-in em namespace descartável.")
	}
	for _, caminho := range []string{"/home/ubuntu", "/opt/frequenciapp", "/run/docker.sock", "/var/run/docker.sock"} {
		if _, err := os.Lstat(caminho); !os.IsNotExist(err) {
			t.Fatal("Sandbox sem isolamento de arquivos.")
		}
	}
	status, err := os.ReadFile("/proc/self/status")
	interfaces, redeErr := net.Interfaces()
	rotas, rotaErr := os.ReadFile("/proc/net/route")
	if err != nil || redeErr != nil || rotaErr != nil || len(interfaces) != 1 || interfaces[0].Flags&net.FlagLoopback == 0 ||
		os.Geteuid() == 0 || bytes.Count(rotas, []byte("\n")) != 1 || !bytes.Contains(status, []byte("CapEff:\t0000000000000000\n")) ||
		!bytes.Contains(status, []byte("NoNewPrivs:\t1\n")) {
		t.Fatal("Sandbox sem isolamento de rede ou privilégios.")
	}
	ctx, cancelar := context.WithTimeout(t.Context(), 75*time.Second)
	defer cancelar()
	raiz := t.TempDir()
	dir := func(n string) string {
		t.Helper()
		p := filepath.Join(raiz, n)
		if err := os.Mkdir(p, 0700); err != nil {
			t.Fatal(err)
		}
		return p
	}
	rodar := func(ctx context.Context, bin string, entrada string, args ...string) string {
		t.Helper()
		cmd := exec.CommandContext(ctx, bin, args...)
		cmd.Env = []string{"PATH=/usr/bin:/bin", "TZ=UTC", "LC_ALL=C", "HOME=/tmp"}
		cmd.Stdin = strings.NewReader(entrada)
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		b, err := cmd.Output()
		if err != nil {
			t.Fatalf("Primitiva sintética %s: %v (%s)", filepath.Base(bin), err, stderr.Bytes())
		}
		return strings.TrimSpace(string(b))
	}
	const pg = "/usr/lib/postgresql/17/bin/"
	const gpg = "/usr/bin/gpg"
	consulta := func(b copia.Banco, banco, sql string) string {
		return rodar(ctx, pg+"psql", "", "-XwqAt", "-h", b.Socket, "-p", fmt.Sprint(b.Porta), "-U", b.Usuario, "-d", banco, "-v", "ON_ERROR_STOP=1", "-c", sql)
	}
	iniciar := func(nome string, porta int) copia.Banco {
		t.Helper()
		b := copia.Banco{Socket: dir("s-" + nome), Porta: porta, Usuario: "ensaio", Nome: "qa"}
		dados := filepath.Join(raiz, nome)
		rodar(ctx, pg+"initdb", "", "-D", dados, "--no-locale", "--encoding=UTF8", "--auth-local=peer", "--auth-host=reject", "--username=ensaio")
		rodar(ctx, pg+"pg_ctl", "", "-D", dados, "-w", "-t", "10", "-l", filepath.Join(raiz, nome+".log"), "-o",
			fmt.Sprintf("-k %s -p %d -c listen_addresses='' -c shared_buffers=16MB -c max_connections=6", b.Socket, b.Porta), "start")
		t.Cleanup(func() {
			parar, cancel := context.WithTimeout(context.Background(), 8*time.Second)
			defer cancel()
			rodar(parar, pg+"pg_ctl", "", "-D", dados, "-w", "-t", "5", "stop", "-m", "fast")
			if _, err := os.Lstat(filepath.Join(dados, "postmaster.pid")); !os.IsNotExist(err) {
				t.Error("Encerramento do PostgreSQL descartável não comprovado.")
			}
		})
		if consulta(b, "postgres", "SELECT current_setting('server_version_num')::int / 10000 = 17 AND inet_server_addr() IS NULL AND current_setting('listen_addresses') = ''") != "t" {
			t.Fatal("Conexão fora do PostgreSQL 17 sintético.")
		}
		b.Cluster = consulta(b, "postgres", "SELECT system_identifier::text FROM pg_control_system()")
		consulta(b, "postgres", "CREATE DATABASE qa TEMPLATE template0")
		return b
	}
	origem, destino := iniciar("origem", 55431), iniciar("destino", 55432)
	consulta(origem, "qa", "CREATE TABLE public.medidas (id int PRIMARY KEY, valor text NOT NULL); INSERT INTO public.medidas VALUES (17,'testemunha-dropbox'),(21,'segunda linha')")
	const retrato = "SELECT json_agg(m ORDER BY id) FROM public.medidas m"
	antes := consulta(origem, "qa", retrato)
	if !strings.Contains(antes, "testemunha-dropbox") || origem.Cluster == destino.Cluster {
		t.Fatal("Massa de origem ou distinção dos clusters não comprovada.")
	}
	publico, privado := dir("publico"), dir("recuperacao")
	chaves := func(dir, entrada string, args ...string) string {
		return rodar(ctx, gpg, entrada, append([]string{"--no-options", "--batch", "--no-tty", "--homedir", dir, "--pinentry-mode", "loopback", "--passphrase", "", "--disable-dirmngr"}, args...)...)
	}
	chaves(privado, "", "--quick-generate-key", "Dropbox QA <qa@example.invalid>", "ed25519", "cert", "0")
	fingerprint := func(tipo string) string {
		t.Helper()
		var anterior string
		for _, linha := range strings.Split(chaves(privado, "", "--with-colons", "--list-keys"), "\n") {
			c := strings.Split(linha, ":")
			if len(c) > 9 && c[0] == "fpr" && anterior == tipo {
				return c[9]
			}
			anterior = c[0]
		}
		t.Fatalf("Chave sintética sem fingerprint: %s", tipo)
		return ""
	}
	primaria := fingerprint("pub")
	chaves(privado, "", "--quick-add-key", primaria, "cv25519", "encr", "0")
	chaves(publico, chaves(privado, "", "--armor", "--export", primaria), "--import")
	d, adocao, modoTLS, antesUpload, contagem := espelho.CenarioTLS(t)
	soma := func(v string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(v))) }
	a := rotina.Adocao{Alvo: soma("alvo sintético"), RevisaoSHA256: soma("adoção sintética"), RaizTrava: dir("trava"), RaizJournal: dir("journal"),
		DiretorioCopia: dir("backup"), Banco: origem, Schema: "public", DiretorioPostgres: filepath.Clean(pg), BinarioGPG: gpg,
		ChaveiroGPG: publico, DestinatarioGPG: fingerprint("sub"), Dropbox: adocao,
		Janela: agenda.Politica{InicioMinuto: 0, FimMinuto: 1440, Tentativas: 1, Intervalo: time.Minute}}
	trava := filepath.Join(a.RaizTrava, "operacoes-"+a.Alvo+".lock")
	if err := os.WriteFile(trava, nil, 0600); err != nil {
		t.Fatal(err)
	}
	confirmar := func(_ context.Context, atual rotina.Adocao) error {
		if atual != a || consulta(origem, "qa", "SELECT system_identifier::text FROM pg_control_system()") != origem.Cluster {
			return rotina.ErrAutoridade
		}
		return nil
	}
	lerJournal := func(a rotina.Adocao, fechadas int, pendente bool) {
		t.Helper()
		r, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, "")
		if err != nil || r.Encerradas != fechadas || (r.Pendente != "") != pendente {
			t.Errorf("Journal não confirma o estado esperado: %v, %v", r, err)
		}
	}
	antesUpload(func() {
		lerJournal(a, 0, true)
		f, err := os.Open(trava)
		if err != nil {
			t.Error(err)
			return
		}
		defer f.Close()
		if !errors.Is(syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB), syscall.EWOULDBLOCK) {
			t.Error("Escrita remota sem trava operacional.")
		}
	})
	if _, err := rotina.Executar(ctx, rotina.Manual, a, confirmar); !errors.Is(err, rotina.ErrAutoridade) {
		t.Fatal("Adoção Dropbox aceitou fallback local.")
	}
	revogada := a
	revogada.Dropbox.PastaID = "id:outra"
	if _, err := rotina.ExecutarComDropbox(ctx, rotina.Manual, revogada, confirmar, d); !errors.Is(err, rotina.ErrAutoridade) {
		t.Fatal("Adaptador fora da adoção foi aceito.")
	}
	if pedidos, _ := contagem(); pedidos != 0 {
		t.Fatal("Dropbox autenticado antes de conferir autoridade.")
	}
	r, err := rotina.ExecutarComDropbox(ctx, rotina.Agendado, a, confirmar, d)
	if err != nil || r.CatalogoDropbox == nil || r.CatalogoDropbox.Conjunto != r.Conjunto {
		t.Fatalf("Backup sem catálogo confirmado: %v", err)
	}
	lerJournal(a, 1, false)
	registros, err := os.ReadDir(a.RaizJournal)
	if err != nil || len(registros) != 1 {
		t.Fatal("Tentativa única de backup não comprovada.")
	}
	b, err := os.ReadFile(filepath.Join(a.RaizJournal, registros[0].Name(), "desfecho.json"))
	var fim struct{ Evidencia execucao.Evidencia }
	if err != nil || json.Unmarshal(b, &fim) != nil || fim.Evidencia.Desfecho != execucao.Aplicado ||
		fim.Evidencia.ProvaSHA256 != r.CatalogoDropbox.SHA256(a) || fim.Evidencia.ProvaSHA256 == r.Conjunto.ReciboSHA256 {
		t.Fatal("Journal sem prova da cópia dupla adotada.")
	}
	prova := fim.Evidencia.ProvaSHA256
	// Retira a fonte de recuperação local: a restauração deve baixar os três membros.
	if err := os.Rename(a.DiretorioCopia, filepath.Join(raiz, "backup-fora")); err != nil {
		t.Fatal(err)
	}
	rec := rotina.AdocaoRecuperacao{Origem: a, Banco: destino, DiretorioEstagio: dir("estagio"), ChaveiroRecuperacao: privado}
	conferir := func(_ context.Context, atual rotina.AdocaoRecuperacao, pin string) error {
		if atual != rec || pin != prova || consulta(destino, "qa", "SELECT system_identifier::text FROM pg_control_system()") != destino.Cluster {
			return rotina.ErrAutoridade
		}
		return nil
	}
	observar := func(_ context.Context, b copia.Banco, schema string) (string, error) {
		if b != destino || schema != "public" || consulta(b, "qa", retrato) != antes || consulta(origem, "qa", retrato) != antes {
			return "", errors.New("Retrato pós-restauração divergente.")
		}
		return soma(antes), nil
	}
	pedidos, envios := contagem()
	if _, err := rotina.RestaurarDropbox(ctx, rec, *r.CatalogoDropbox, soma("digest adulterado"), d, conferir, observar); !errors.Is(err, rotina.ErrAutoridade) {
		t.Fatal("Recuperou sem pin independente.")
	}
	if atuais, _ := contagem(); atuais != pedidos {
		t.Fatal("Catálogo inválido chegou ao Dropbox.")
	}
	lerJournal(a, 1, false)
	e, err := rotina.RestaurarDropbox(ctx, rec, *r.CatalogoDropbox, prova, d, conferir, observar)
	if err != nil || e.Desfecho != execucao.Aplicado || e.IntencaoSHA256 == fim.Evidencia.IntencaoSHA256 {
		t.Fatalf("Recuperação não confirmada: %v", err)
	}
	lerJournal(a, 2, false)
	if atuais, enviados := contagem(); atuais <= pedidos || enviados != envios || envios != 3 {
		t.Fatal("Recuperação não usou só leitura dos três membros publicados.")
	}
	consulta(destino, "qa", "DROP TABLE public.medidas")
	modoTLS("bytes")
	if _, err := rotina.RestaurarDropbox(ctx, rec, *r.CatalogoDropbox, prova, d, conferir, observar); !errors.Is(err, execucao.ErrIncerta) ||
		consulta(destino, "qa", "SELECT to_regclass('public.medidas') IS NULL") != "t" {
		t.Fatal("Dropbox adulterado não foi bloqueado antes da escrita.")
	}
	lerJournal(a, 2, true)
	if itens, err := os.ReadDir(rec.DiretorioEstagio); err != nil || len(itens) != 0 {
		t.Fatal("Estágio de restauração não ficou vazio.")
	}
	pedidos, _ = contagem()
	if _, err := rotina.ExecutarComDropbox(ctx, rotina.Manual, a, confirmar, d); !errors.Is(err, execucao.ErrPendente) {
		t.Fatal("Tentativa pendente não bloqueou novo backup.")
	}
	if atuais, _ := contagem(); atuais != pedidos {
		t.Fatal("Pendência foi ignorada no transporte.")
	}

	// Exercita perda de resposta do primeiro upload em outra adoção descartável.
	d2, adotado2, modo2, antes2, contar2 := espelho.CenarioTLS(t)
	modo2("resposta-perdida")
	a2 := a
	a2.Dropbox, a2.RaizJournal, a2.DiretorioCopia = adotado2, dir("journal-incerto"), dir("backup-incerto")
	antes2(func() { lerJournal(a2, 0, true) })
	conferir2 := func(_ context.Context, atual rotina.Adocao) error {
		if atual != a2 {
			return rotina.ErrAutoridade
		}
		return nil
	}
	if r, err := rotina.ExecutarComDropbox(ctx, rotina.Manual, a2, conferir2, d2); !errors.Is(err, execucao.ErrIncerta) || r.CatalogoDropbox != nil {
		t.Fatal("Upload incerto foi promovido a cópia confirmada.")
	}
	lerJournal(a2, 0, true)
	if i, err := os.Stat(adotado2.Trava + ".upload.json"); err != nil || i.Mode() != 0600 {
		t.Fatal("Marcador da publicação incerta não preservado.")
	}
	pendente, err := execucao.InspecionarRetrato(a2.RaizJournal, a2.Alvo, "")
	if err != nil || pendente.Pendente == "" {
		t.Fatal("Intenção durável não encontrada.")
	}
	intencao, err := os.ReadFile(filepath.Join(a2.RaizJournal, pendente.Pendente, "intencao.json"))
	b, ler := os.ReadFile(adotado2.Trava + ".upload.json")
	var marcador struct{ IntencaoSHA256 string }
	if err != nil || ler != nil || json.Unmarshal(b, &marcador) != nil || marcador.IntencaoSHA256 != soma(string(intencao)) {
		t.Fatal("A intenção Dropbox não corresponde à tentativa pendente do journal comum.")
	}
	pedidos, envios = contar2()
	if _, err := rotina.ExecutarComDropbox(ctx, rotina.Manual, a2, conferir2, d2); !errors.Is(err, execucao.ErrPendente) {
		t.Fatal("Publicação incerta foi repetida.")
	}
	if atuais, enviados := contar2(); atuais != pedidos || enviados != envios || enviados != 1 {
		t.Fatal("O transporte repetiu ou reparou upload incerto.")
	}
	t.Log("Backup GPG e recuperação em outro PostgreSQL 17 por Dropbox TLS sintético; desfechos ligados ao catálogo e pendências preservadas.")
}
