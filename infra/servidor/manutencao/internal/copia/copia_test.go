// Exercita o contrato de cópia e recuperação com executáveis sintéticos, sem servidor.
package copia

import (
	"context"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/limites"
)

const chaveTeste = "0123456789ABCDEF0123456789ABCDEF01234567"

type leitorZero struct{}

func (leitorZero) Read(p []byte) (int, error) {
	for i := range p {
		p[i] = 0
	}
	return len(p), nil
}

func TestLimiteDumpAcimaDoContratoRecusado(t *testing.T) {
	m, _, _, _, _ := preparar(t)
	m.LimiteDump = limites.Dump + 1
	if err := m.validar("public", chaveTeste); err == nil {
		t.Fatal("limite acima do contrato de custódia foi aceito")
	}
	m.LimiteDump = -1
	if err := m.validar("public", chaveTeste); err == nil {
		t.Fatal("limite negativo foi aceito")
	}
}

func TestConferirManifestoRecusaLimiteAcimaDoContrato(t *testing.T) {
	m, origem, _, dir, _ := preparar(t)
	c, err := m.Gerar(context.Background(), origem, "public", dir, chaveTeste)
	if err != nil {
		t.Fatal(err)
	}
	m.LimiteDump = limites.Dump + 1
	if _, _, err := m.ConferirManifestoComDigestDoDump(origem, "public", dir, c, chaveTeste, ""); err == nil {
		t.Fatal("conferência aceitou limite acima do contrato")
	}
}

func TestLimiteDumpConfiguravelAceitaMaisDe64MiB(t *testing.T) {
	motor := Motor{}
	if motor.limiteDump() != limites.Dump || motor.limiteCifra() != limites.Cifra {
		t.Fatal("limite padrão divergente")
	}
	motor.LimiteDump = 65 << 20
	if motor.limiteDump() != 65<<20 || motor.limiteCifra() != 65<<20+limites.CifraMargem {
		t.Fatal("limite configurado não foi aplicado")
	}
	limite := int64(64<<20 + 1)
	saida := &escritaLimitada{w: io.Discard, restante: motor.limiteDump()}
	if _, err := io.CopyN(saida, io.LimitReader(leitorZero{}, limite), limite); err != nil {
		t.Fatalf("dump acima de 64 MiB recusado: %v", err)
	}
}

func TestEscritaLimitadaAceitaCifraERecusaCifraMaisUm(t *testing.T) {
	if testing.Short() {
		t.Skip("fronteira de 4 GiB do writer sintético")
	}
	saida := &escritaLimitada{w: io.Discard, restante: limites.Cifra}
	n, err := io.CopyN(saida, leitorZero{}, limites.Cifra)
	if err != nil || n != limites.Cifra {
		t.Fatalf("writer não aceitou exatamente Cifra: n=%d, err=%v", n, err)
	}
	if _, err := saida.Write([]byte{0}); err == nil {
		t.Fatal("writer aceitou Cifra + 1")
	}
}

func preparar(t *testing.T) (Motor, Banco, Banco, string, string) {
	t.Helper()
	raiz, err := os.MkdirTemp("", "fa-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(raiz) })
	dir := func(nome string) string {
		p := filepath.Join(raiz, nome)
		if err := os.Mkdir(p, 0700); err != nil {
			t.Fatal(err)
		}
		return p
	}
	gravar := func(p, s string) {
		if err := os.WriteFile(p, []byte(s), 0700); err != nil {
			t.Fatal(err)
		}
	}
	banco := func(nome, cluster string) Banco {
		d := dir(nome)
		l, err := net.ListenUnix("unix", &net.UnixAddr{Name: filepath.Join(d, ".s.PGSQL.5432"), Net: "unix"})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = l.Close() })
		return Banco{Socket: d, Porta: 5432, Usuario: "qa", Nome: "qa", Cluster: cluster}
	}
	origem, destino := banco("origem", "101"), banco("destino", "202")
	bin, chaves, conjuntos := dir("bin"), dir("chaves"), dir("conjuntos")
	marca := filepath.Join(raiz, "escrita")
	gravar(filepath.Join(bin, "psql"), `#!/bin/sh
case "$PGHOST" in
*/origem) cluster=101;;
*/destino) cluster=202;;
*) exit 70;;
esac
[ "$PGDATABASE:$PGUSER:$PGPORT:$PGSERVICEFILE:${PGOPTIONS-}" = qa:qa:5432:/dev/null: ] || exit 71
vazio=true
[ ! -e "`+filepath.Join(raiz, "destino-ocupado")+`" ] || vazio=false
printf '{"cluster":"%s","banco":"qa","usuario":"qa","versao":170007,"inicio":"2026-11-29T02:00:00+00:00","socket":true,"primario":true,"schema":true,"vazio":%s}\n' "$cluster" "$vazio"
`)
	gravar(filepath.Join(bin, "pg_dump"), `#!/bin/sh
[ "$*" = '--no-password --format=custom --no-publications --no-subscriptions --strict-names --lock-wait-timeout=30s --schema=public' ] || exit 71
printf 'PGDMP-DADOS-SINTETICOS'
if [ -e "`+filepath.Join(raiz, "dump-grande")+`" ]; then
    /usr/bin/dd if=/dev/zero bs=65536 count=4 status=none || exit 74
fi
[ ! -e "`+filepath.Join(raiz, "falha-dump")+`" ]
`)
	gravar(filepath.Join(bin, "pg_restore"), `#!/bin/sh
if [ "$*" = --list ]; then
    [ "$(/usr/bin/head -c 5)" = PGDMP ]; exit
fi
[ "$*" = '--no-password --dbname=qa --clean --if-exists --single-transaction --exit-on-error --no-owner --no-acl' ] || exit 71
case "$PGHOST" in */destino) ;; *) exit 72;; esac
[ "$(/usr/bin/cat)" = PGDMP-DADOS-SINTETICOS ] || exit 73
printf 'restaurado' >"`+marca+`"
`)
	gpg := filepath.Join(bin, "gpg")
	gravar(gpg, `#!/bin/sh
case "$*" in
*'--recipient `+chaveTeste+`! --encrypt') printf 'CIFRADO:'; /usr/bin/cat;;
*'--status-fd 2 --decrypt')
  /usr/bin/dd bs=1 skip=8 status=none
  printf '[GNUPG:] DECRYPTION_KEY %s %s -\n[GNUPG:] DECRYPTION_OKAY\n' '`+chaveTeste+`' '`+chaveTeste+`' >&2
  [ ! -e "`+filepath.Join(raiz, "falha-gpg")+`" ];;
*) exit 71;;
esac
`)
	return Motor{DiretorioPostgres: bin, BinarioGPG: gpg, ChaveiroGPG: chaves}, origem, destino, conjuntos, marca
}

func TestGeraConjuntoCompletoERestauraCopiaVerificada(t *testing.T) {
	m, origem, destino, dir, marca := preparar(t)
	t.Setenv("PGOPTIONS", "heranca proibida")
	c, err := m.Gerar(context.Background(), origem, "public", dir, chaveTeste)
	if err != nil {
		t.Fatal(err)
	}
	if err := m.Conferir(origem, "public", dir, c, chaveTeste); err != nil {
		t.Fatalf("cópia publicada não pode ser confirmada: %v", err)
	}
	if adulterado := c; adulterado.ReciboSHA256 != "" {
		adulterado.ReciboSHA256 = strings.Repeat("0", 64)
		if err := m.Conferir(origem, "public", dir, adulterado, chaveTeste); err == nil {
			t.Fatal("cópia sem vínculo ao catálogo foi aceita")
		}
	}
	p := filepath.Join(dir, c.Base)
	arquivos, err := os.ReadDir(p)
	if err != nil || len(arquivos) != 3 {
		t.Fatalf("conjunto: %v, %v", arquivos, err)
	}
	for _, a := range arquivos {
		f, err := a.Info()
		if err != nil || f.Mode().Perm() != 0600 {
			t.Fatalf("modo do artefato %s: %v", a.Name(), err)
		}
	}
	cifrado, err := os.ReadFile(filepath.Join(p, c.Base+".dump.gpg"))
	if err != nil || !strings.HasPrefix(string(cifrado), "CIFRADO:") {
		t.Fatalf("a cifra sintética não recebeu o dump: %v", err)
	}
	b, err := os.ReadFile(filepath.Join(p, c.Base+".confirmado.json"))
	if err != nil || !strings.Contains(string(b), `"alvo":"url-cluster-101"`) || !strings.Contains(string(b), `"recuperacaoExercitada":false`) {
		t.Fatalf("recibo fora do contrato: %s %v", b, err)
	}
	if err := m.Restaurar(context.Background(), origem, destino, "public", dir, c, chaveTeste); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(marca); err != nil || string(b) != "restaurado" {
		t.Fatalf("restauração não observada: %v", err)
	}
}

func TestSessaoDerivadaPerdeValidadeComDono(t *testing.T) {
	m, origem, _, dir, _ := preparar(t)
	if err := os.WriteFile(filepath.Join(dir, ".copia.lock"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	s, err := AbrirSessao(dir, filepath.Join(dir, ".copia.lock"))
	if err != nil {
		t.Fatal(err)
	}
	stageDir := t.TempDir()
	stage, err := os.OpenRoot(stageDir)
	if err != nil {
		t.Fatal(err)
	}
	defer stage.Close()
	derivada, err := s.Derivar(stage)
	if err != nil {
		t.Fatal(err)
	}
	if !derivada.Valida() {
		t.Fatal("sessão derivada nasceu inválida")
	}
	if err := s.Fechar(); err != nil {
		t.Fatal(err)
	}
	if derivada.Valida() {
		t.Fatal("sessão derivada continuou válida após fechar a dona")
	}
	if _, err := m.GerarSessao(context.Background(), origem, "public", stageDir, chaveTeste, derivada); err == nil || !strings.Contains(err.Error(), "Sessão de cópia inválida") {
		t.Fatalf("motor não recusou a sessão derivada sem a dona: %v", err)
	}
}

func TestSessaoEmUsoNaoFechaNaGeracao(t *testing.T) {
	m, origem, _, dir, _ := preparar(t)
	if err := os.WriteFile(filepath.Join(dir, ".copia.lock"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	s, err := AbrirSessao(dir, filepath.Join(dir, ".copia.lock"))
	if err != nil {
		t.Fatal(err)
	}
	entrou, liberar := make(chan struct{}), make(chan struct{})
	pronto := make(chan error, 1)
	go func() {
		_, err := m.GerarSessaoComVinculo(context.Background(), origem, "public", dir, chaveTeste, s, func(Conjunto) error {
			close(entrou)
			<-liberar
			return nil
		})
		pronto <- err
	}()
	<-entrou
	if err := s.Fechar(); err == nil {
		t.Fatal("sessão foi fechada durante a geração")
	}
	close(liberar)
	if err := <-pronto; err != nil {
		t.Fatal(err)
	}
	if err := s.Fechar(); err != nil {
		t.Fatal(err)
	}
}

func TestSessaoEmUsoNaoFechaNaRestauracao(t *testing.T) {
	m, origem, destino, dir, _ := preparar(t)
	c, err := m.Gerar(context.Background(), origem, "public", dir, chaveTeste)
	if err != nil {
		t.Fatal(err)
	}
	s, err := AbrirSessao(dir, filepath.Join(dir, ".copia.lock"))
	if err != nil {
		t.Fatal(err)
	}
	entrou, liberar := make(chan struct{}), make(chan struct{})
	pronto := make(chan error, 1)
	go func() {
		pronto <- m.RestaurarAutorizadoSessao(context.Background(), origem, destino, "public", dir, c, chaveTeste,
			func(context.Context) error {
				close(entrou)
				<-liberar
				return nil
			}, s)
	}()
	<-entrou
	if err := s.Fechar(); err == nil {
		t.Fatal("sessão foi fechada durante a restauração")
	}
	close(liberar)
	if err := <-pronto; err != nil {
		t.Fatal(err)
	}
	if err := s.Fechar(); err != nil {
		t.Fatal(err)
	}
}

func TestCancelamentoDuranteVinculoNaoPublica(t *testing.T) {
	m, origem, _, dir, _ := preparar(t)
	ctx, cancelar := context.WithCancel(context.Background())
	base := ""
	_, err := m.GerarComVinculo(ctx, origem, "public", dir, chaveTeste, func(c Conjunto) error {
		base = c.Base
		cancelar()
		return nil
	})
	if err == nil {
		t.Fatal("geração publicou após cancelamento no vínculo")
	}
	if _, err := os.Stat(filepath.Join(dir, base)); !os.IsNotExist(err) {
		t.Fatalf("conjunto foi publicado após cancelamento: %v", err)
	}
}

func TestVinculoAntesDaPublicacao(t *testing.T) {
	m, origem, _, dir, _ := preparar(t)
	visto := false
	c, err := m.GerarComVinculo(context.Background(), origem, "public", dir, chaveTeste, func(c Conjunto) error {
		if _, err := os.Stat(filepath.Join(dir, c.Base)); !os.IsNotExist(err) {
			return errors.New("conjunto visível antes do vínculo")
		}
		visto = true
		return nil
	})
	if err != nil || !visto {
		t.Fatalf("vínculo antes da publicação: %v, visto=%v", err, visto)
	}
	if _, err := os.Stat(filepath.Join(dir, c.Base)); err != nil {
		t.Fatalf("conjunto não publicado: %v", err)
	}
}

func TestFalhaDoDumpNaoPublicaConjunto(t *testing.T) {
	m, origem, _, dir, marca := preparar(t)
	if err := os.WriteFile(filepath.Join(filepath.Dir(marca), "falha-dump"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Gerar(context.Background(), origem, "public", dir, chaveTeste); err == nil {
		t.Fatal("dump incompleto aceito")
	}
	if a, err := os.ReadDir(dir); err != nil || len(a) != 1 || a[0].Name() != ".copia.lock" {
		t.Fatalf("resíduo de publicação: %v %v", a, err)
	}
}

func TestGeracaoRecusaListagemAcimaDoOrcamento(t *testing.T) {
	m, origem, _, dir, _ := preparar(t)
	script := `#!/bin/sh
if [ "$*" = --list ]; then
    /usr/bin/head -c 67108865 /dev/zero
    exit 0
fi
exit 71
`
	if err := os.WriteFile(filepath.Join(m.DiretorioPostgres, "pg_restore"), []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Gerar(context.Background(), origem, "public", dir, chaveTeste); !errors.Is(err, errListagem) {
		t.Fatalf("geração não recusou na listagem: %v", err)
	}
	if a, err := os.ReadDir(dir); err != nil || len(a) != 1 || a[0].Name() != ".copia.lock" {
		t.Fatalf("resíduo de publicação: %v %v", a, err)
	}
}

func TestListagemCurtaNaoTruncaDump(t *testing.T) {
	m, origem, _, dir, marca := preparar(t)
	if err := os.WriteFile(filepath.Join(filepath.Dir(marca), "dump-grande"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	c, err := m.Gerar(context.Background(), origem, "public", dir, chaveTeste)
	if err != nil {
		t.Fatal(err)
	}
	i, err := os.Stat(filepath.Join(dir, c.Base, c.Base+".dump.gpg"))
	esperado := int64(len("CIFRADO:PGDMP-DADOS-SINTETICOS") + 4*65536)
	if err != nil || i.Size() != esperado {
		t.Fatalf("O fluxo cifrado não recebeu os bytes depois do catálogo: %v %v", i, err)
	}
}

func TestRestauracaoDecifraParaArquivoTemporarioPrivado(t *testing.T) {
	m, origem, destino, dir, marca := preparar(t)
	c, err := m.Gerar(context.Background(), origem, "public", dir, chaveTeste)
	if err != nil {
		t.Fatal(err)
	}
	registro := filepath.Join(filepath.Dir(marca), "temporario")
	script := `#!/bin/sh
if [ "$*" = --list ]; then
    [ -f /proc/self/fd/0 ] || exit 80
    [ "$(/usr/bin/stat -Lc %a /proc/self/fd/0)" = 600 ] || exit 81
    /usr/bin/readlink /proc/self/fd/0 > '` + registro + `'
    [ "$(/usr/bin/head -c 5)" = PGDMP ]; exit
fi
[ "$*" = '--no-password --dbname=qa --clean --if-exists --single-transaction --exit-on-error --no-owner --no-acl' ] || exit 71
[ -f /proc/self/fd/0 ] || exit 82
[ "$(/usr/bin/cat)" = PGDMP-DADOS-SINTETICOS ] || exit 73
printf 'restaurado' > '` + marca + `'
`
	if err := os.WriteFile(filepath.Join(m.DiretorioPostgres, "pg_restore"), []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	if err := m.Restaurar(context.Background(), origem, destino, "public", dir, c, chaveTeste); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(registro)
	if err != nil {
		t.Fatal(err)
	}
	caminho := strings.TrimSpace(string(b))
	semNome := strings.TrimSuffix(caminho, " (deleted)")
	if !strings.HasPrefix(semNome, filepath.Join(os.TempDir(), "fa-restauracao-")) || filepath.Base(semNome) != "dump" {
		t.Fatalf("texto claro não foi lido de um temporário privado: %q", caminho)
	}
	if _, err := os.Stat(semNome); !os.IsNotExist(err) {
		t.Fatalf("nome do texto claro permaneceu durante a restauração: %v", err)
	}
	if caminho != semNome && caminho != semNome+" (deleted)" {
		t.Fatalf("caminho temporário inesperado: %q", caminho)
	}
}

func TestCopiaRecusaTravaEmUso(t *testing.T) {
	m, origem, destino, dir, _ := preparar(t)
	c, err := m.Gerar(context.Background(), origem, "public", dir, chaveTeste)
	if err != nil {
		t.Fatal(err)
	}
	f, err := os.Open(filepath.Join(dir, ".copia.lock"))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Gerar(context.Background(), origem, "public", dir, chaveTeste); err == nil {
		t.Fatal("Geração prosseguiu com a trava em uso.")
	}
	if err := m.Restaurar(context.Background(), origem, destino, "public", dir, c, chaveTeste); err == nil {
		t.Fatal("Restauração prosseguiu com a trava em uso.")
	}
}

func TestRestauraRecusaSemEscrever(t *testing.T) {
	for _, motivo := range []string{"mesmo cluster", "cluster inesperado", "destino ocupado", "cifra adulterada", "falha tardia da decifra", "ausência do checksum", "recibo sem pin"} {
		t.Run(motivo, func(t *testing.T) {
			m, origem, destino, dir, marca := preparar(t)
			c, err := m.Gerar(context.Background(), origem, "public", dir, chaveTeste)
			if err != nil {
				t.Fatal(err)
			}
			caminho := filepath.Join(dir, c.Base, c.Base+".dump.gpg")
			switch motivo {
			case "mesmo cluster":
				destino = origem
			case "cluster inesperado":
				destino.Cluster = "303"
			case "destino ocupado":
				err = os.WriteFile(filepath.Join(filepath.Dir(marca), "destino-ocupado"), nil, 0600)
			case "cifra adulterada":
				err = os.WriteFile(caminho, []byte("CIFRADO:PGDMP-OUTROS-DADOS"), 0600)
			case "falha tardia da decifra":
				err = os.WriteFile(filepath.Join(filepath.Dir(marca), "falha-gpg"), nil, 0600)
			case "ausência do checksum":
				err = os.Remove(caminho + ".sha256")
			case "recibo sem pin":
				c.ReciboSHA256 = strings.Repeat("0", 64)
			}
			if err != nil {
				t.Fatal(err)
			}
			err = m.Restaurar(context.Background(), origem, destino, "public", dir, c, chaveTeste)
			if err == nil {
				t.Fatal("restauração indevida aceita")
			}
			if !errors.Is(err, ErrAntesDoEfeito) {
				t.Fatalf("recusa não foi classificada antes do efeito: %v", err)
			}
			if _, err := os.Stat(marca); !os.IsNotExist(err) {
				t.Fatalf("a recusa chegou à escrita: %v", err)
			}
		})
	}
}

func TestRestauracaoFalhaDepoisDeIniciar(t *testing.T) {
	m, origem, destino, dir, marca := preparar(t)
	c, err := m.Gerar(context.Background(), origem, "public", dir, chaveTeste)
	if err != nil {
		t.Fatal(err)
	}
	pgRestore := filepath.Join(m.DiretorioPostgres, "pg_restore")
	original := pgRestore + ".ok"
	if err := os.Rename(pgRestore, original); err != nil {
		t.Fatal(err)
	}
	script := `#!/bin/sh
if [ "$*" = --list ]; then exec ` + original + ` --list; fi
exit 71
`
	if err := os.WriteFile(pgRestore, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	err = m.Restaurar(context.Background(), origem, destino, "public", dir, c, chaveTeste)
	if !errors.Is(err, ErrRestauracaoIncerta) {
		t.Fatalf("falha após o início não foi incerta: %v", err)
	}
	if _, err := os.Stat(marca); !os.IsNotExist(err) {
		t.Fatalf("falha de inicialização escreveu no destino: %v", err)
	}
}

func TestRestauracaoRecusaListagemAcimaDoOrcamento(t *testing.T) {
	m, origem, destino, dir, marca := preparar(t)
	c, err := m.Gerar(context.Background(), origem, "public", dir, chaveTeste)
	if err != nil {
		t.Fatal(err)
	}
	script := `#!/bin/sh
if [ "$*" = --list ]; then
    /usr/bin/head -c 67108865 /dev/zero
    exit 0
fi
exit 71
`
	if err := os.WriteFile(filepath.Join(m.DiretorioPostgres, "pg_restore"), []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	err = m.Restaurar(context.Background(), origem, destino, "public", dir, c, chaveTeste)
	if !errors.Is(err, errListagem) {
		t.Fatalf("restauração não recusou na listagem: %v", err)
	}
	if _, err := os.Stat(marca); !os.IsNotExist(err) {
		t.Fatalf("a recusa da listagem chegou à escrita: %v", err)
	}
}
