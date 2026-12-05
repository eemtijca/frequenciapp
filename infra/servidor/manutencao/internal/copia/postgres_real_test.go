// Exercita a cópia cifrada e a recuperação com dois PostgreSQL 17 descartáveis.
package copia

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

func TestCopiaCifradaPostgres17(t *testing.T) {
	if os.Getenv("FREQUENCIAPP_COPIA_QA") != "1" {
		t.Skip("Ensaio opt-in em namespace descartável.")
	}
	provarCopiaPostgres17(t, "gpg", false)
}

func TestCopiaAgePostgres17(t *testing.T) {
	if os.Getenv("FREQUENCIAPP_COPIA_AGE_QA") != "1" {
		t.Skip("Ensaio opt-in em namespace descartável com age.")
	}
	provarCopiaPostgres17(t, "age", false)
}

func TestCopiaLegadoPostgres17(t *testing.T) {
	if os.Getenv("FREQUENCIAPP_COPIA_LEGADO_QA") != "1" {
		t.Skip("Ensaio opt-in em namespace descartável com o produtor legado.")
	}
	provarCopiaPostgres17(t, "age", true)
}

func provarCopiaPostgres17(t *testing.T, cifra string, legado bool) {
	t.Helper()
	for _, caminho := range []string{"/home/ubuntu", "/opt/frequenciapp", "/run/docker.sock", "/var/run/docker.sock"} {
		if _, err := os.Lstat(caminho); !os.IsNotExist(err) {
			t.Fatal("Sandbox sem isolamento de arquivos.")
		}
	}
	caps, err := os.ReadFile("/proc/self/status")
	interfaces, redeErr := net.Interfaces()
	if err != nil || redeErr != nil || len(interfaces) != 1 || interfaces[0].Flags&net.FlagLoopback == 0 || os.Geteuid() == 0 || !strings.Contains(string(caps), "CapEff:\t0000000000000000\n") || !strings.Contains(string(caps), "NoNewPrivs:\t1\n") {
		t.Fatal("Sandbox sem isolamento de rede ou privilégios.")
	}
	if rotas, err := os.ReadFile("/proc/net/route"); err != nil || strings.Count(string(rotas), "\n") != 1 {
		t.Fatal("Sandbox possui rota IPv4.")
	}
	ctx, cancelar := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancelar()
	const pgb = "/usr/lib/postgresql/17/bin"
	p := t.TempDir()
	backup := filepath.Join(p, "backup")
	remoto, estagioPai := filepath.Join(p, "espelho"), filepath.Join(p, "estagio")
	for _, d := range []string{backup, remoto, estagioPai} {
		if err := os.Mkdir(d, 0700); err != nil {
			t.Fatal(err)
		}
	}
	transporte, err := espelho.AbrirLocal("/usr/bin/rclone", remoto)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = transporte.Close() })
	rodar := func(bin string, entrada []byte, args ...string) string {
		t.Helper()
		cmd := exec.CommandContext(ctx, bin, args...)
		cmd.Env = []string{"PATH=/usr/bin:/bin", "TZ=UTC", "LC_ALL=C", "HOME=/tmp"}
		if entrada != nil {
			cmd.Stdin = strings.NewReader(string(entrada))
		}
		b, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("%s: %v (%s)", filepath.Base(bin), err, b)
		}
		return string(b)
	}
	iniciar := func(nome string, porta int) Banco {
		t.Helper()
		dados, socket := filepath.Join(p, nome), filepath.Join(p, fmt.Sprintf("s%d", porta))
		if err := os.Mkdir(socket, 0700); err != nil {
			t.Fatal(err)
		}
		rodar(pgb+"/initdb", nil, "-D", dados, "--no-locale", "--encoding=UTF8", "--auth-local=peer", "--auth-host=reject", "--username=ensaio")
		opcoes := fmt.Sprintf("-k %s -p %d -c listen_addresses='' -c shared_buffers=16MB -c max_connections=6", socket, porta)
		t.Cleanup(func() {
			parar, cancelar := context.WithTimeout(context.Background(), 8*time.Second)
			defer cancelar()
			if b, err := exec.CommandContext(parar, pgb+"/pg_ctl", "-D", dados, "-w", "-t", "5", "stop", "-m", "fast").CombinedOutput(); err != nil {
				t.Errorf("Parada do PostgreSQL descartável: %v (%s)", err, b)
			}
			app := exec.CommandContext(parar, pgb+"/pg_ctl", "-D", dados, "status")
			if err := app.Run(); app.ProcessState == nil || app.ProcessState.ExitCode() != 3 || err == nil {
				t.Error("Encerramento não comprovado.")
			}
			for _, arq := range []string{filepath.Join(dados, "postmaster.pid"), filepath.Join(socket, fmt.Sprintf(".s.PGSQL.%d", porta))} {
				if _, err := os.Lstat(arq); !os.IsNotExist(err) {
					t.Error("Artefato de postmaster ainda presente.")
				}
			}
		})
		rodar(pgb+"/pg_ctl", nil, "-D", dados, "-w", "-t", "10", "-l", filepath.Join(p, nome+".log"), "-o", opcoes, "start")
		return Banco{Socket: socket, Porta: porta, Usuario: "ensaio", Nome: "qa"}
	}
	consulta := func(b Banco, banco, sql string) string {
		t.Helper()
		return strings.TrimSpace(rodar(pgb+"/psql", nil, "-XwqAt", "-h", b.Socket, "-p", fmt.Sprint(b.Porta), "-U", b.Usuario, "-d", banco, "-v", "ON_ERROR_STOP=1", "-c", sql))
	}
	origem, destino := iniciar("origem", 55431), iniciar("destino", 55432)
	for _, b := range []*Banco{&origem, &destino} {
		if consulta(*b, "postgres", "SELECT current_setting('data_directory') LIKE '/tmp/%' AND inet_server_addr() IS NULL AND current_setting('listen_addresses') = ''") != "t" {
			t.Fatal("Conexão fora do alvo sintético.")
		}
		b.Cluster = consulta(*b, "postgres", "SELECT system_identifier::text FROM pg_control_system()")
		consulta(*b, "postgres", "CREATE DATABASE qa TEMPLATE template0")
	}
	if origem.Cluster == destino.Cluster {
		t.Fatal("Os clusters não são distintos.")
	}
	consulta(origem, "qa", "CREATE TABLE public.medidas (id bigint PRIMARY KEY, descricao text NOT NULL); INSERT INTO public.medidas VALUES (1,'sintético alfa'),(2,'sintético beta')")
	var motor, recuperador Motor
	var chave string
	var recusarChaveErrada func(Conjunto)
	if cifra == "age" {
		motor, recuperador, chave = motoresAgeQA(t, p, pgb, rodar)
		identidadeErrada := filepath.Join(filepath.Dir(recuperador.Age.Identidade), "outra-identidade")
		rodar("/usr/bin/age-keygen", nil, "-o", identidadeErrada)
		recusarChaveErrada = func(c Conjunto) {
			age := *recuperador.Age
			age.Identidade = identidadeErrada
			errado := Motor{DiretorioPostgres: pgb, Age: &age}
			if err := errado.Restaurar(ctx, origem, destino, "public", backup, c, chave); err == nil || !strings.Contains(err.Error(), "Identidade age X25519") {
				t.Fatalf("A identidade age incorreta não foi recusada pelo vínculo ao destinatário: %v", err)
			}
			if consulta(destino, "qa", "SELECT to_regclass('public.medidas') IS NULL") != "t" {
				t.Fatal("A recusa de identidade age modificou o banco de destino.")
			}
		}
	} else {
		motor, recuperador, chave = motoresGPGQA(t, p, pgb, rodar)
	}
	if legado {
		provarLegadoPostgres17(t, ctx, backup, origem, destino, motor, recuperador, chave, consulta)
		return
	}
	consulta(origem, "qa", `CREATE TABLE public.public (id text PRIMARY KEY);
INSERT INTO public.public VALUES ('testemunha');
CREATE TABLE public._prisma_migrations (migration_name text PRIMARY KEY);
INSERT INTO public._prisma_migrations VALUES ('base_sintetica');`)
	consulta(destino, "qa", `CREATE ROLE qa_leitura;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO qa_leitura;
ALTER DEFAULT PRIVILEGES GRANT SELECT ON TABLES TO qa_leitura;`)
	const estadoSchema = `SELECT oid, nspowner::regrole, nspacl,
has_schema_privilege('qa_leitura', oid, 'USAGE'), has_schema_privilege('qa_leitura', oid, 'CREATE')
FROM pg_namespace WHERE nspname = 'public'`
	schemaAntes := consulta(destino, "qa", estadoSchema)
	if !strings.HasSuffix(schemaAntes, "|t|f") {
		t.Fatal("Permissões do schema receptor não comprovadas antes do restore.")
	}
	const retrato = `SELECT (SELECT json_agg(m ORDER BY id) FROM public.medidas m),
(SELECT id FROM public.public), (SELECT migration_name FROM public._prisma_migrations)`
	antes := consulta(origem, "qa", retrato)
	if !strings.Contains(antes, "sintético beta") || !strings.HasSuffix(antes, "|testemunha|base_sintetica") {
		t.Fatal("Massa original não comprovada.")
	}
	raizJournal, raizTrava := filepath.Join(p, "journal"), filepath.Join(p, "locks")
	for _, d := range []string{raizJournal, raizTrava} {
		if err := os.Mkdir(d, 0700); err != nil {
			t.Fatal(err)
		}
	}
	alvo := hash([]byte("instalação sintética do ensaio"))
	if err := os.WriteFile(filepath.Join(raizTrava, "operacoes-"+alvo+".lock"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	coordenador, err := execucao.Abrir(execucao.Configuracao{
		Alvo: alvo, RaizTrava: raizTrava, RaizJournal: raizJournal,
		ConferirLegado: func(ctx context.Context) (string, error) {
			if _, _, err := motor.observar(ctx, origem, "public", false); err != nil {
				return "", err
			}
			return alvo, nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	var conjunto Conjunto
	var manifesto espelho.Manifesto
	const conteudoAmbiente = "FREQUENCIAPP_QA=fixture-sem-segredos\n"
	appEnv := filepath.Join(p, "ambiente-qa.env")
	if err := os.WriteFile(appEnv, []byte(conteudoAmbiente), 0600); err != nil {
		t.Fatal(err)
	}
	pedidoBackup := execucao.Pedido{Acao: execucao.BackupBanco, PlanoSHA256: hash([]byte(origem.Cluster + ":qa:public:" + chave + ":" + remoto))}
	if e, err := coordenador.Executar(ctx, pedidoBackup, func(ctx context.Context, _ execucao.Tentativa) error {
		var err error
		conjunto, err = motor.GerarComAmbiente(ctx, origem, "public", backup, chave, appEnv)
		if err != nil {
			return err
		}
		manifesto, err = motor.ConferirManifesto(origem, "public", backup, conjunto, chave, remoto)
		if err != nil || len(manifesto.Membros) != 5 {
			return fmt.Errorf("manifesto do ensaio não contém os cinco membros: %v", err)
		}
		return transporte.Publicar(ctx, filepath.Join(backup, conjunto.Base), manifesto)
	}, func(ctx context.Context, tentativa execucao.Tentativa) (execucao.Evidencia, error) {
		if err := motor.Conferir(origem, "public", backup, conjunto, chave); err != nil {
			return execucao.Evidencia{}, err
		}
		if err := transporte.Verificar(ctx, manifesto); err != nil {
			return execucao.Evidencia{}, err
		}
		return execucao.Evidencia{IntencaoSHA256: tentativa.IntencaoSHA256, Desfecho: execucao.Aplicado, ProvaSHA256: conjunto.ReciboSHA256}, nil
	}); err != nil || e.Desfecho != execucao.Aplicado {
		t.Fatalf("Backup PostgreSQL com %s não confirmado pelo journal: %v", cifra, err)
	}
	if recusarChaveErrada != nil {
		recusarChaveErrada(conjunto)
		baixado, err := transporte.Baixar(ctx, estagioPai, manifesto)
		if err != nil {
			t.Fatal(err)
		}
		p := filepath.Join(baixado, conjunto.Base, conjunto.Base+".dump.age")
		b, err := os.ReadFile(p)
		if err != nil || len(b) < 2 {
			t.Fatalf("Cifra age baixada indisponível: %v", err)
		}
		// Corrompe a autenticação no fim do payload, mantendo a chave correta.
		b[len(b)-1] ^= 1
		if err := os.WriteFile(p, b, 0600); err != nil {
			t.Fatal(err)
		}
		if err := recuperador.Restaurar(ctx, origem, destino, "public", baixado, conjunto, chave); err == nil || !strings.Contains(err.Error(), "autenticada e decifrada") {
			t.Fatalf("A decifra age não rejeitou o payload adulterado: %v", err)
		}
		if consulta(destino, "qa", "SELECT to_regclass('public.medidas') IS NULL") != "t" {
			t.Fatal("A rejeição do payload age modificou o banco de destino.")
		}
		t.Log("Identidade incorreta e payload adulterado recusados; tabela de destino ausente após cada tentativa.")
	}
	err = recuperador.Restaurar(ctx, origem, origem, "public", backup, conjunto, chave)
	if err == nil || consulta(origem, "qa", retrato) != antes {
		t.Fatal("Restauração não recusou a origem.")
	}
	if err := os.Remove(appEnv); err != nil {
		t.Fatal(err)
	}
	pedidoRetorno := execucao.Pedido{Acao: execucao.Restaurar, PlanoSHA256: hash([]byte(conjunto.ReciboSHA256 + ":" + destino.Cluster + ":qa:public"))}
	if e, err := coordenador.Executar(ctx, pedidoRetorno, func(ctx context.Context, _ execucao.Tentativa) error {
		// A cópia local não é fornecida ao restaurador nesta tentativa.
		baixado, err := transporte.Baixar(ctx, estagioPai, manifesto)
		if err != nil {
			return err
		}
		// Só o ensaio usa a ferramenta diretamente para comparar o ambiente sintético.
		ambiente := filepath.Join(baixado, conjunto.Base, conjunto.Base+"-ambiente.env."+cifra)
		var conferir *exec.Cmd
		if cifra == "age" {
			conferir = exec.CommandContext(ctx, "/usr/bin/age", "--decrypt", "--identity", recuperador.Age.Identidade, ambiente)
		} else {
			conferir = exec.CommandContext(ctx, "/usr/bin/gpg", "--no-options", "--batch", "--homedir", recuperador.ChaveiroGPG, "--decrypt", ambiente)
		}
		conferir.Env = []string{"PATH=/usr/bin:/bin", "LC_ALL=C", "HOME=/tmp"}
		if claro, err := conferir.Output(); err != nil || string(claro) != conteudoAmbiente {
			return errors.New("o ambiente cifrado baixado não corresponde à fixture")
		}
		return recuperador.Restaurar(ctx, origem, destino, "public", baixado, conjunto, chave)
	}, func(_ context.Context, tentativa execucao.Tentativa) (execucao.Evidencia, error) {
		if consulta(destino, "qa", retrato) != antes {
			return execucao.Evidencia{}, errors.New("retrato restaurado diverge da origem")
		}
		if depois := consulta(destino, "qa", estadoSchema); depois != schemaAntes {
			t.Errorf("Public pré-provisionado mudou (OID, dono, ACL, USAGE, CREATE): antes=%q depois=%q", schemaAntes, depois)
			return execucao.Evidencia{}, errors.New("schema receptor não foi preservado")
		}
		depois := consulta(destino, "qa", "BEGIN READ ONLY; SET ROLE qa_leitura; "+retrato+"; ROLLBACK;")
		if depois != antes {
			return execucao.Evidencia{}, errors.New("leitura independente diverge da origem")
		}
		return execucao.Evidencia{IntencaoSHA256: tentativa.IntencaoSHA256, Desfecho: execucao.Aplicado, ProvaSHA256: hash([]byte(depois))}, nil
	}); err != nil || e.Desfecho != execucao.Aplicado {
		t.Fatalf("Restauração PostgreSQL com %s não confirmada pelo journal: %v", cifra, err)
	}
	if depois := consulta(destino, "qa", retrato); depois != antes {
		t.Fatal("Destino não corresponde ao retrato sintético anterior.")
	}
	if err = recuperador.Restaurar(ctx, origem, destino, "public", backup, conjunto, chave); err == nil || !strings.Contains(err.Error(), "vazio") {
		t.Fatal("Restauração não recusou o destino já preenchido.")
	}
	if consulta(destino, "qa", retrato) != antes {
		t.Fatal("Repetição modificou o destino.")
	}
	registros, err := os.ReadDir(raizJournal)
	if err != nil || len(registros) != 2 {
		t.Fatal("O journal não reteve as duas operações.")
	}
	for _, r := range registros {
		if !r.IsDir() {
			t.Fatal("Entrada inesperada no journal.")
		}
		for _, arquivo := range []string{"intencao.json", "desfecho.json"} {
			if _, err := os.Stat(filepath.Join(raizJournal, r.Name(), arquivo)); err != nil {
				t.Fatalf("Registro ausente: %s", arquivo)
			}
		}
	}
	t.Logf("Backup %s, releitura do espelho local pelo rclone e restauração da cópia baixada em outro PostgreSQL 17; duas operações confirmadas sob a mesma trava física.", cifra)
}

func motoresAgeQA(t *testing.T, raiz, pgb string, rodar func(string, []byte, ...string) string) (Motor, Motor, string) {
	t.Helper()
	dir := filepath.Join(raiz, "age")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	const keygen = "/usr/bin/age-keygen"
	identidade, destinatarios := filepath.Join(dir, "identidade"), filepath.Join(dir, "destinatarios")
	rodar(keygen, nil, "-o", identidade)
	bytesPublicos := []byte(rodar(keygen, nil, "-y", identidade))
	if err := os.WriteFile(destinatarios, bytesPublicos, 0600); err != nil {
		t.Fatal(err)
	}
	config := ConfiguracaoAge{Binario: "/usr/bin/age", Destinatarios: destinatarios}
	gerador := Motor{DiretorioPostgres: pgb, Age: &config}
	private := config
	private.BinarioKeygen, private.Identidade = keygen, identidade
	return gerador, Motor{DiretorioPostgres: pgb, Age: &private}, hash(bytesPublicos)
}

func motoresGPGQA(t *testing.T, raiz, pgb string, rodar func(string, []byte, ...string) string) (Motor, Motor, string) {
	t.Helper()
	const gpg = "/usr/bin/gpg"
	chaveiro, publico := filepath.Join(raiz, "chaves"), filepath.Join(raiz, "publico")
	for _, d := range []string{chaveiro, publico} {
		if err := os.Mkdir(d, 0700); err != nil {
			t.Fatal(err)
		}
	}
	gpgQA := func(dir string, entrada []byte, args ...string) string {
		return rodar(gpg, entrada, append([]string{"--no-options", "--batch", "--no-tty", "--homedir", dir, "--pinentry-mode", "loopback", "--passphrase", "", "--disable-dirmngr"}, args...)...)
	}
	gpgQA(chaveiro, nil, "--quick-generate-key", "QA FrequenciApp <qa@example.invalid>", "rsa2048", "cert", "0")
	fingerprint := func(tipo string) string {
		s := gpgQA(chaveiro, nil, "--with-colons", "--list-keys")
		anterior := ""
		for _, linha := range strings.Split(s, "\n") {
			campos := strings.Split(linha, ":")
			if campos[0] == "fpr" && anterior == tipo && len(campos) > 9 {
				return campos[9]
			}
			anterior = campos[0]
		}
		t.Fatalf("Sem fingerprint de tipo %s", tipo)
		return ""
	}
	primaria := fingerprint("pub")
	gpgQA(chaveiro, nil, "--quick-add-key", primaria, "rsa2048", "encr", "0")
	chave := fingerprint("sub")
	gpgQA(publico, []byte(gpgQA(chaveiro, nil, "--armor", "--export", primaria)), "--import")
	return Motor{DiretorioPostgres: pgb, BinarioGPG: gpg, ChaveiroGPG: publico},
		Motor{DiretorioPostgres: pgb, BinarioGPG: gpg, ChaveiroGPG: chaveiro}, chave
}
