// Exercita a rotina de recuperação com PostgreSQL 17, GPG e age reais.
package rotina_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

func TestRestauracaoLocalPostgres17(t *testing.T) {
	if os.Getenv("FREQUENCIAPP_RESTAURACAO_LOCAL_QA") != "1" {
		t.Skip("Ensaio opt-in em namespace descartável.")
	}
	exigirSandbox(t)
	for _, cifra := range []string{"gpg", "age"} {
		t.Run(cifra, func(t *testing.T) { provarRestauracaoLocal(t, cifra) })
	}
}

func provarRestauracaoLocal(t *testing.T, cifra string) {
	t.Helper()
	ctx, cancelar := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancelar()
	raiz := t.TempDir()
	o := instalacao(t, raiz)
	pg := func(nome string) string { return filepath.Join(o.DiretorioPostgres, nome) }
	rodar := func(ctx context.Context, bin string, entrada []byte, args ...string) string {
		t.Helper()
		cmd := exec.CommandContext(ctx, bin, args...)
		cmd.Env = []string{"PATH=/usr/bin:/bin", "TZ=UTC", "LC_ALL=C", "HOME=/tmp"}
		cmd.Stdin = bytes.NewReader(entrada)
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		b, err := cmd.Output()
		if err != nil {
			t.Fatalf("Primitiva sintética %s: %v (%s)", filepath.Base(bin), err, stderr.Bytes())
		}
		return string(b)
	}
	dir := func(nome string) string {
		t.Helper()
		p := filepath.Join(raiz, nome)
		if err := os.Mkdir(p, 0700); err != nil {
			t.Fatal(err)
		}
		return p
	}
	consulta := func(b copia.Banco, nome, sql string) string {
		t.Helper()
		return strings.TrimSpace(rodar(ctx, pg("psql"), nil, "-XwqAt", "-h", b.Socket, "-p", fmt.Sprint(b.Porta), "-U", b.Usuario,
			"-d", nome, "-v", "ON_ERROR_STOP=1", "-c", sql))
	}
	iniciar := func(b copia.Banco, nome string) copia.Banco {
		t.Helper()
		dados := filepath.Join(raiz, nome)
		rodar(ctx, pg("initdb"), nil, "-D", dados, "--no-locale", "--encoding=UTF8", "--auth-local=peer", "--auth-host=reject", "--username="+b.Usuario)
		opcoes := fmt.Sprintf("-k %s -p %d -c listen_addresses='' -c shared_buffers=16MB -c max_connections=6", b.Socket, b.Porta)
		rodar(ctx, pg("pg_ctl"), nil, "-D", dados, "-w", "-t", "10", "-l", filepath.Join(raiz, nome+".log"), "-o", opcoes, "start")
		t.Cleanup(func() {
			parar, cancel := context.WithTimeout(context.Background(), 8*time.Second)
			defer cancel()
			rodar(parar, pg("pg_ctl"), nil, "-D", dados, "-w", "-t", "5", "stop", "-m", "fast")
			for _, caminho := range []string{filepath.Join(dados, "postmaster.pid"), filepath.Join(b.Socket, fmt.Sprintf(".s.PGSQL.%d", b.Porta))} {
				if _, err := os.Lstat(caminho); !os.IsNotExist(err) {
					t.Error("Encerramento do PostgreSQL descartável não comprovado.")
				}
			}
		})
		if consulta(b, "postgres", "SHOW data_directory") != dados || consulta(b, "postgres", "SELECT inet_server_addr() IS NULL AND current_setting('listen_addresses') = '' AND current_setting('server_version_num')::int BETWEEN 170000 AND 179999") != "t" {
			t.Fatal("Conexão fora do PostgreSQL 17 sintético por socket privado.")
		}
		b.Cluster = consulta(b, "postgres", "SELECT system_identifier::text FROM pg_control_system()")
		consulta(b, "postgres", "CREATE DATABASE qa TEMPLATE template0")
		return b
	}
	if o.Banco.Usuario != "ensaio" || o.Banco.Nome != "qa" {
		t.Fatal("Configuração inesperada na fixture.")
	}
	destino := o.Banco
	destino.Socket, destino.Porta = dir("dest-sock"), 55432
	o.Banco, destino = iniciar(o.Banco, "origem"), iniciar(destino, "destino")
	if o.Banco.Cluster == destino.Cluster {
		t.Fatal("Os dois postmasters devem ter clusters distintos.")
	}
	consulta(o.Banco, "qa", `CREATE TABLE public.medidas (id serial PRIMARY KEY, valor text UNIQUE NOT NULL);
INSERT INTO public.medidas(valor) VALUES ('alfa QA'), ('beta QA');
CREATE TABLE public._prisma_migrations (id text PRIMARY KEY, checksum text NOT NULL);
INSERT INTO public._prisma_migrations VALUES ('ensaio', repeat('a', 64));
SELECT pg_catalog.setval('public.medidas_id_seq', 17, true);`)
	const retrato = `BEGIN READ ONLY;
SELECT row_to_json(m) FROM public.medidas m ORDER BY id;
SELECT row_to_json(m) FROM public._prisma_migrations m ORDER BY id;
SELECT last_value, is_called FROM public.medidas_id_seq;
SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'public.medidas'::regclass ORDER BY conname;
COMMIT;`
	antes := consulta(o.Banco, "qa", retrato)
	if !strings.Contains(antes, "beta QA") || !strings.Contains(antes, "17|t") {
		t.Fatal("Retrato independente da origem incompleto.")
	}
	// O arquivo de referência nasce antes do backup e de qualquer restauração.
	referencia := filepath.Join(dir("testemunha"), "retrato")
	gravar := func(p string, b []byte) {
		t.Helper()
		if err := os.WriteFile(p, b, 0600); err != nil {
			t.Fatal(err)
		}
	}
	ler := func(p string) []byte {
		t.Helper()
		b, err := os.ReadFile(p)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	gravar(referencia, []byte(antes))
	a := rotina.AdocaoRecuperacao{Banco: destino}
	var c copia.Conjunto
	baseEncerradas := 0
	if cifra == "age" {
		d := dir("age")
		cfg := copia.ConfiguracaoAge{Binario: "/usr/bin/age", BinarioKeygen: "/usr/bin/age-keygen", Identidade: filepath.Join(d, "identidade"), Destinatarios: filepath.Join(d, "destinatarios")}
		rodar(ctx, cfg.BinarioKeygen, nil, "-o", cfg.Identidade)
		pub := rodar(ctx, cfg.BinarioKeygen, nil, "-y", cfg.Identidade)
		gravar(cfg.Destinatarios, []byte(pub))
		a.Age = rotina.CifraRecuperacaoAge{Configuracao: cfg, DestinatarioSHA256: hash(pub)}
		o.BinarioGPG, o.ChaveiroGPG, o.DestinatarioGPG = "", "", ""
		gerador := copia.Motor{DiretorioPostgres: o.DiretorioPostgres, Age: &copia.ConfiguracaoAge{Binario: cfg.Binario, Destinatarios: cfg.Destinatarios}}
		var err error
		c, err = gerador.Gerar(ctx, o.Banco, o.Schema, o.DiretorioCopia, a.Age.DestinatarioSHA256)
		if err != nil {
			t.Fatal(err)
		}
	} else {
		a.ChaveiroRecuperacao = dir("privado")
		gpg := func(d string, input []byte, args ...string) string {
			return rodar(ctx, o.BinarioGPG, input, append([]string{"--no-options", "--batch", "--no-tty", "--homedir", d, "--pinentry-mode", "loopback", "--passphrase", "", "--disable-dirmngr"}, args...)...)
		}
		fpr := func(tipo string) string {
			anterior := ""
			for _, l := range strings.Split(gpg(a.ChaveiroRecuperacao, nil, "--with-colons", "--list-keys"), "\n") {
				campos := strings.Split(l, ":")
				if len(campos) > 9 && campos[0] == "fpr" && anterior == tipo {
					return campos[9]
				}
				anterior = campos[0]
			}
			t.Fatalf("Fingerprint sintético ausente: %s.", tipo)
			return ""
		}
		gpg(a.ChaveiroRecuperacao, nil, "--quick-generate-key", "Recuperacao QA <recuperacao@example.invalid>", "ed25519", "cert", "0")
		primaria := fpr("pub")
		gpg(a.ChaveiroRecuperacao, nil, "--quick-add-key", primaria, "cv25519", "encr", "0")
		o.DestinatarioGPG = fpr("sub")
		gpg(o.ChaveiroGPG, []byte(gpg(a.ChaveiroRecuperacao, nil, "--export", primaria)), "--import")
		o.ArquivoAmbiente = filepath.Join(dir("ambiente"), "app.env")
		gravar(o.ArquivoAmbiente, []byte("FREQUENCIAPP_QA=apenas-cifrar\n"))
		pino := o
		r, err := rotina.Executar(ctx, rotina.Manual, o, func(_ context.Context, atual rotina.Adocao) error {
			if atual != pino || consulta(o.Banco, "qa", "SELECT system_identifier::text FROM pg_control_system()") != pino.Banco.Cluster {
				return errors.New("origem da cópia não confirmada")
			}
			return nil
		})
		if err != nil || r.Conjunto.Base == "" {
			t.Fatalf("Backup local GPG pela rotina não confirmado: %v.", err)
		}
		c, baseEncerradas = r.Conjunto, 1
	}
	a.Origem = o
	pinos, recibo := a, c.ReciboSHA256 // Catálogo da fixture, fora do armazenamento lido na recuperação.
	journal := func(adocao rotina.Adocao) execucao.Retrato {
		t.Helper()
		r, err := execucao.InspecionarRetrato(adocao.RaizJournal, adocao.Alvo, "")
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	base := journal(o)
	if base.Encerradas != baseEncerradas || base.Pendente != "" {
		t.Fatal("Estado inesperado do journal antes da restauração.")
	}
	f, err := os.Open(caminhoTrava(o))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	flock := func() {
		t.Helper()
		if !errors.Is(syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB), syscall.EWOULDBLOCK) {
			t.Fatal("Restauração não mantém a trava física adotada.")
		}
	}
	vazioSQL := func() bool { return consulta(destino, "qa", "SELECT to_regclass('public.medidas') IS NULL") == "t" }
	validar := func(_ context.Context, atual rotina.AdocaoRecuperacao, recebido string) error {
		flock()
		if atual != pinos || recebido != recibo || consulta(atual.Banco, atual.Banco.Nome, "SELECT system_identifier::text FROM pg_control_system()") != pinos.Banco.Cluster {
			return errors.New("pin de recuperação não confirmado")
		}
		return nil
	}
	observacoes := 0
	observar := func(_ context.Context, b copia.Banco, schema string) (string, error) {
		flock()
		observacoes++
		if b != destino || schema != "public" || consulta(b, "qa", retrato) != string(ler(referencia)) {
			return "", errors.New("destino não equivale ao retrato anterior ao backup")
		}
		return hash(antes), nil
	}
	recusarAntes := func(adocao rotina.AdocaoRecuperacao, conjunto copia.Conjunto) {
		t.Helper()
		if e, err := rotina.RestaurarLocal(ctx, adocao, conjunto, validar, observar); err == nil || e != (execucao.Evidencia{}) || journal(o) != base || !vazioSQL() || observacoes != 0 {
			t.Fatalf("A recusa deveria deixar journal e destino intactos: %v.", err)
		}
	}
	if !vazioSQL() {
		t.Fatal("Destino inicial não está vazio.")
	}
	mesmoCluster := a
	mesmoCluster.Banco = o.Banco
	recusarAntes(mesmoCluster, c)
	errada := c
	errada.ReciboSHA256 = hash("pin divergente")
	recusarAntes(a, errada)
	nome := filepath.Join(o.DiretorioCopia, c.Base, c.Base+".dump."+cifra)
	original := ler(nome)
	if err := os.Rename(nome, nome+".fixture"); err != nil {
		t.Fatal(err)
	}
	recusarAntes(a, c)
	if err := os.Rename(nome+".fixture", nome); err != nil {
		t.Fatal(err)
	}
	adulterado := bytes.Clone(original)
	adulterado[len(adulterado)-1] ^= 1
	gravar(nome, adulterado)
	recusarAntes(a, c)
	gravar(nome, original)

	// A terceira verificação é o gate após decifrar e observar o alvo vazio.
	// O journal separado representa outra adoção sintética, sob o mesmo inode.
	revogada := a
	revogada.Origem.RaizJournal = dir("journal-revogado")
	pinos = revogada
	leituras := 0
	if e, err := rotina.RestaurarLocal(ctx, revogada, c, func(ctx context.Context, a rotina.AdocaoRecuperacao, pin string) error {
		if err := validar(ctx, a, pin); err != nil {
			return err
		}
		leituras++
		if leituras == 3 {
			if journal(revogada.Origem).Pendente == "" || !vazioSQL() {
				t.Fatal("A escrita alcançou o destino antes do gate final.")
			}
			return errors.New("autoridade revogada no gate final")
		}
		return nil
	}, observar); !errors.Is(err, execucao.ErrIncerta) || e != (execucao.Evidencia{}) || leituras != 3 || observacoes != 0 || !vazioSQL() || journal(revogada.Origem).Pendente == "" {
		t.Fatalf("A revogação tardia deveria bloquear a escrita e preservar a pendência: %v (%d leituras).", err, leituras)
	}

	pinos = a
	var operacao string
	e, err := rotina.RestaurarLocal(ctx, a, c, validar, func(ctx context.Context, b copia.Banco, schema string) (string, error) {
		operacao = journal(o).Pendente
		if operacao == "" {
			t.Fatal("Intenção de restauração não visível na observação.")
		}
		return observar(ctx, b, schema)
	})
	if err != nil || e.Desfecho != execucao.Aplicado || operacao == "" || observacoes != 1 || journal(o) != (execucao.Retrato{Encerradas: base.Encerradas + 1}) {
		t.Fatalf("Restauração local não confirmada: %v.", err)
	}
	var intencao struct{ Pedido execucao.Pedido }
	var fim struct{ Evidencia execucao.Evidencia }
	p := filepath.Join(o.RaizJournal, operacao)
	i := ler(filepath.Join(p, "intencao.json"))
	prova, _ := json.Marshal(struct{ Recibo, Observacao string }{recibo, hash(antes)})
	if json.Unmarshal(i, &intencao) != nil || intencao.Pedido.Acao != execucao.Restaurar || hash(string(i)) != e.IntencaoSHA256 ||
		json.Unmarshal(ler(filepath.Join(p, "desfecho.json")), &fim) != nil || fim.Evidencia != e || e.ProvaSHA256 != hash(string(prova)) {
		t.Fatal("O desfecho não vincula a intenção, o recibo local e o retrato independente.")
	}
	if _, err := rotina.RestaurarLocal(ctx, a, c, validar, observar); !errors.Is(err, execucao.ErrIncerta) {
		t.Fatalf("Destino ocupado não recusado: %v.", err)
	}
	pendente := journal(o)
	if pendente.Pendente == "" || pendente.Encerradas != base.Encerradas+1 || observacoes != 1 {
		t.Fatal("Destino ocupado não preservou a pendência sem novo desfecho.")
	}
	if _, err := rotina.RestaurarLocal(ctx, a, c, validar, observar); !errors.Is(err, execucao.ErrPendente) || journal(o) != pendente {
		t.Fatalf("Reabertura não bloqueou a reaplicação: %v.", err)
	}
	if consulta(o.Banco, "qa", retrato) != antes || consulta(destino, "qa", retrato) != antes || !bytes.Equal(ler(nome), original) {
		t.Fatal("Origem, destino restaurado ou cópia foram alterados depois das recusas.")
	}

	// Outro banco vazio no cluster descartável exercita a falha da observação
	// depois de PostgreSQL confirmar a sua transação, sem repetir a escrita.
	consulta(destino, "postgres", "CREATE DATABASE qa_incerta TEMPLATE template0")
	incerta := a
	incerta.Banco.Nome, incerta.Origem.RaizJournal = "qa_incerta", dir("journal-incerto")
	pinos = incerta
	semProva := func(_ context.Context, b copia.Banco, schema string) (string, error) {
		flock()
		if b != incerta.Banco || schema != "public" || consulta(b, b.Nome, retrato) != antes {
			t.Fatal("Falha de observação não atingiu a fase posterior à escrita.")
		}
		return "", errors.New("testemunho final indisponível")
	}
	if e, err := rotina.RestaurarLocal(ctx, incerta, c, validar, semProva); !errors.Is(err, execucao.ErrIncerta) || e != (execucao.Evidencia{}) {
		t.Fatalf("Ausência do testemunho deveria impedir o desfecho: %v.", err)
	}
	r := journal(incerta.Origem)
	if r.Pendente == "" || r.Encerradas != 0 || consulta(incerta.Banco, incerta.Banco.Nome, retrato) != antes {
		t.Fatal("Efeito sem testemunho não preservou dados e intenção pendente.")
	}
	if _, err := rotina.RestaurarLocal(ctx, incerta, c, validar, observar); !errors.Is(err, execucao.ErrPendente) || journal(incerta.Origem) != r {
		t.Fatalf("A restauração incerta foi admitida novamente: %v.", err)
	}
	t.Logf("%s: retrato independente confirmado, desfecho ligado ao recibo e recusas verificadas sem nova escrita.", cifra)
}
