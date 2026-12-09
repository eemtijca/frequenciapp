// Prova que o consumidor JS lê o conjunto real da CLI Go no layout por conjunto.
package manutencao

import (
	"context"
	"encoding/json"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
)

const chaveCompat = "0123456789ABCDEF0123456789ABCDEF01234567"

func prepararConjuntoGo(t *testing.T) (copia.Conjunto, string) {
	t.Helper()
	p := perfilTeste(t)
	raiz := filepath.Dir(CaminhoPerfil)
	bin := filepath.Join(raiz, "bin-compat")
	chaves := filepath.Join(raiz, "chaves-compat")
	conjuntos := filepath.Join(raiz, "conjuntos-compat")
	for _, d := range []string{bin, chaves, conjuntos} {
		if err := os.Mkdir(d, 0700); err != nil {
			t.Fatal(err)
		}
	}
	gravar := func(nome, texto string) string {
		t.Helper()
		caminho := filepath.Join(bin, nome)
		if err := os.WriteFile(caminho, []byte(texto), 0700); err != nil {
			t.Fatal(err)
		}
		return caminho
	}
	origemDir := filepath.Join(raiz, "origem-compat")
	if err := os.Mkdir(origemDir, 0700); err != nil {
		t.Fatal(err)
	}
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: filepath.Join(origemDir, ".s.PGSQL.5432"), Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = l.Close() })
	gravar("psql", `#!/bin/sh
[ "$PGDATABASE:$PGUSER:$PGPORT:$PGSERVICEFILE" = qa:qa:5432:/dev/null ] || exit 71
case "$PGHOST" in */origem-compat) ;; *) exit 70;; esac
printf '{"cluster":"101","banco":"qa","usuario":"qa","versao":170007,"inicio":"2026-11-29T02:00:00+00:00","socket":true,"primario":true,"schema":true,"vazio":true}\n'
`)
	gravar("pg_dump", `#!/bin/sh
[ "$*" = '--no-password --format=custom --no-publications --no-subscriptions --strict-names --lock-wait-timeout=30s --schema=public' ] || exit 71
printf 'PGDMP-DADOS-SINTETICOS'
`)
	gravar("pg_restore", `#!/bin/sh
[ "$*" = --list ] || exit 71
[ "$(/usr/bin/head -c 5)" = PGDMP ]
`)
	gpg := gravar("gpg", `#!/bin/sh
case "$*" in
*'--recipient `+chaveCompat+`! --encrypt') printf 'CIFRADO:'; /usr/bin/cat;;
*'--status-fd 2 --decrypt')
  /usr/bin/dd bs=1 skip=8 status=none
  printf '[GNUPG:] DECRYPTION_KEY %s %s -\n[GNUPG:] DECRYPTION_OKAY\n' '`+chaveCompat+`' '`+chaveCompat+`' >&2;;
*) exit 71;;
esac
`)
	motor := copia.Motor{DiretorioPostgres: bin, BinarioGPG: gpg, ChaveiroGPG: chaves}
	origem := copia.Banco{Socket: origemDir, Porta: 5432, Usuario: "qa", Nome: "qa", Cluster: "101"}
	c, err := motor.Gerar(context.Background(), origem, "public", conjuntos, chaveCompat)
	if err != nil {
		t.Fatal(err)
	}
	trava := filepath.Join(conjuntos, ".copia.lock")
	if err := os.WriteFile(trava, nil, 0600); err != nil {
		t.Fatal(err)
	}
	p.RaizCopia = conjuntos
	p.Trava = trava
	p.DiretorioPostgres = bin
	p.GPG.Binario = gpg
	p.GPG.Chaveiro = chaves
	p.GPG.Destinatario = chaveCompat
	p.Banco = bancoConfig{Socket: origemDir, Porta: 5432, Usuario: "qa", Nome: "qa", Cluster: "101"}
	gravarPerfilTeste(t, p)
	if err := gravarEstado(p, Estado{Tentativa: "77777777-7777-4777-8777-777777777777",
		Operacao: operacaoBackup, Conjunto: c.Base, ReciboSHA256: c.ReciboSHA256,
		Formato: "go", CapturaIniciadaEm: time.Now().UTC(), Local: estadoConfirmado, Remoto: estadoAusente}); err != nil {
		t.Fatal(err)
	}
	return c, conjuntos
}

func TestCLIHelperCompat(t *testing.T) {
	if os.Getenv("FA_CLI_HELPER") != "1" {
		return
	}
	sep := -1
	for i, a := range os.Args {
		if a == "--" {
			sep = i
			break
		}
	}
	if sep < 0 || sep+1 >= len(os.Args) {
		t.Fatal("helper sem perfil")
	}
	CaminhoPerfil = os.Args[sep+1]
	os.Exit(Executar(os.Args[sep+2:], os.Stdout, os.Stderr))
}

func TestProvaJSConsomeConjuntoRealDaCLIGo(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node ausente")
	}
	c, conjuntos := prepararConjuntoGo(t)
	raizRepo, err := filepath.Abs(filepath.Join("..", "..", "..", "..", ".."))
	if err != nil {
		t.Fatal(err)
	}
	estado := t.TempDir()
	if err := os.WriteFile(filepath.Join(estado, "formato-backup.json"),
		[]byte(`{"versao":1,"formato":"go","binario":"`+filepath.Join(estado, "cli")+`"}`+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	binario := filepath.Join(estado, "cli")
	cliScript := `#!/bin/sh
FA_CLI_HELPER=1 exec "` + os.Args[0] + `" -test.run=TestCLIHelperCompat -- "` + CaminhoPerfil + `" "$@"
`
	if err := os.WriteFile(binario, []byte(cliScript), 0700); err != nil {
		t.Fatal(err)
	}
	provaURL := "file://" + filepath.ToSlash(filepath.Join(raizRepo, "scripts", "servidor", "backup-compat.mjs"))
	script := `const { provar } = await import("` + provaURL + `");
const prova = provar({
  estadoDir: process.env.ESTADO_DIR,
  backupDir: process.env.BACKUP_BANCO_DIR,
  escopo: { alvo: "url-cluster-101", banco: "qa", schema: "public", remoto: "" },
  ambiente: process.env,
  permitirGo: true,
});
process.stdout.write(JSON.stringify(prova));
`
	comando := exec.Command(node, "--input-type=module", "-e", script)
	comando.Env = append(os.Environ(),
		"ESTADO_DIR="+estado,
		"BACKUP_BANCO_DIR="+conjuntos,
		"SERVIDOR_ALVO_CHAVE=url-cluster-101",
		"BACKUP_BANCO_VERIFICADO=qa",
		"DATABASE_SCHEMA=public",
		"BACKUP_REMOTO=",
		"BACKUP_MODO=compose",
	)
	saida, err := comando.Output()
	if err != nil {
		t.Fatalf("prova JS falhou: %v (%s)", err, saida)
	}
	var prova map[string]any
	if err := json.Unmarshal(saida, &prova); err != nil {
		t.Fatalf("prova JS inválida: %v (%s)", err, saida)
	}
	if prova["formato"] != "go" || prova["conjunto"] != c.Base || prova["pasta"] != c.Base ||
		prova["reciboSha256"] != c.ReciboSHA256 || !strings.HasPrefix(prova["arquivo"].(string), c.Base+".dump.") {
		t.Fatalf("prova JS não consumiu o conjunto real: %#v", prova)
	}
}
