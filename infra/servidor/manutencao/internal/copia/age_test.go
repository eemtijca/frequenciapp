// Exercita a publicação e a recuperação age no contrato da cópia local.
package copia

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func prepararAge(t *testing.T) (Motor, Banco, Banco, string, string, string, string) {
	t.Helper()
	m, origem, destino, dir, marca := preparar(t)
	m.BinarioGPG, m.ChaveiroGPG = "", ""
	base := filepath.Dir(marca)
	publico := "age1" + strings.Repeat("q", 58)
	privado := "AGE-SECRET-KEY-1" + strings.Repeat("Q", 58)
	receptores := "# Arquivo público sintético\n\n" + publico + "\n"
	escrever := func(nome, texto string, modo os.FileMode) string {
		t.Helper()
		p := filepath.Join(base, nome)
		if err := os.WriteFile(p, []byte(texto), modo); err != nil {
			t.Fatal(err)
		}
		return p
	}
	m.Age = &ConfiguracaoAge{
		Destinatarios: escrever("destinatarios", receptores, 0644),
		Binario: escrever("age", `#!/bin/sh
case "$*" in
'--encrypt --recipient `+publico+`')
  printf 'CIFRA-AGE:'; /usr/bin/cat;;
'--decrypt --identity /proc/self/fd/3')
  [ "$(/usr/bin/cat /proc/self/fd/3)" = '`+privado+`' ] || exit 70
  /usr/bin/dd bs=1 skip=10 status=none
  [ ! -e '`+filepath.Join(base, "falha-age")+`' ];;
*) exit 71;;
esac
`, 0700),
		BinarioKeygen: escrever("age-keygen", `#!/bin/sh
[ "$*" = '-y' ] || exit 72
if [ "$(/usr/bin/cat)" = '`+privado+`' ]; then
  printf '%s\n' '`+publico+`'
else
  printf '%s\n' '`+"age1"+strings.Repeat("p", 58)+`'
fi
`, 0700),
	}
	identidade := escrever("identidade", "# Identidade sintética\n"+privado+"\n", 0600)
	return m, origem, destino, dir, marca, fmt.Sprintf("%x", sha256.Sum256([]byte(receptores))), identidade
}

func TestAgePublicaERestauraSemChavePrivadaNaGeracao(t *testing.T) {
	m, origem, destino, dir, marca, pin, identidade := prepararAge(t)
	keygen := m.Age.BinarioKeygen
	m.Age.BinarioKeygen = ""
	c, err := m.Gerar(t.Context(), origem, "public", dir, pin)
	if err != nil {
		t.Fatalf("backup age somente com destinatário público: %v", err)
	}
	verificador := Motor{Age: &ConfiguracaoAge{}}
	if err := verificador.Conferir(origem, "public", dir, c, pin); err != nil {
		t.Fatalf("conferência age sem identidade ou binário: %v", err)
	}
	pasta := filepath.Join(dir, c.Base)
	nome := c.Base + ".dump.age"
	dump, err := os.ReadFile(filepath.Join(pasta, nome))
	if err != nil || string(dump) != "CIFRA-AGE:PGDMP-DADOS-SINTETICOS" {
		t.Fatalf("dump age não publicado: %v", err)
	}
	sha := fmt.Sprintf("%x", sha256.Sum256(dump))
	sidecar, err := os.ReadFile(filepath.Join(pasta, nome+".sha256"))
	if err != nil || string(sidecar) != sha+"  "+nome+"\n" {
		t.Fatalf("sidecar incompatível com o dump age: %v", err)
	}
	b, err := os.ReadFile(filepath.Join(pasta, c.Base+".confirmado.json"))
	var recibo struct {
		Versao       int    `json:"versao"`
		Criptografia string `json:"criptografia"`
		Destinatario string `json:"destinatario"`
	}
	if err != nil || json.Unmarshal(b, &recibo) != nil || recibo.Versao != 1 || recibo.Criptografia != "age" || recibo.Destinatario != pin {
		t.Fatal("recibo v1 não registra age e o SHA-256 independente")
	}
	m.Age.BinarioKeygen, m.Age.Identidade = keygen, identidade
	if err := m.Restaurar(t.Context(), origem, destino, "public", dir, c, pin); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(marca); err != nil || string(b) != "restaurado" {
		t.Fatalf("restauração age não observada: %v", err)
	}
}

func TestAgeRecusaDestinatarioSemPublicar(t *testing.T) {
	for _, caso := range []string{"pin ausente", "arquivo alterado", "múltiplos destinatários", "mistura de cifras"} {
		t.Run(caso, func(t *testing.T) {
			m, origem, _, dir, marca, pin, _ := prepararAge(t)
			sonda := "#!/bin/sh\nprintf 'iniciado' > '" + marca + "'\nexit 1\n"
			if err := os.WriteFile(filepath.Join(m.DiretorioPostgres, "psql"), []byte(sonda), 0700); err != nil {
				t.Fatal(err)
			}
			switch caso {
			case "pin ausente":
				pin = ""
			case "arquivo alterado", "múltiplos destinatários":
				b, err := os.ReadFile(m.Age.Destinatarios)
				if err != nil {
					t.Fatal(err)
				}
				b = append(b, "# comentário alterado\n"...)
				if caso == "múltiplos destinatários" {
					b = append(b, "age1"+strings.Repeat("p", 58)+"\n"...)
					pin = fmt.Sprintf("%x", sha256.Sum256(b))
				}
				if err := os.WriteFile(m.Age.Destinatarios, b, 0644); err != nil {
					t.Fatal(err)
				}
			case "mistura de cifras":
				m.BinarioGPG = filepath.Join(m.DiretorioPostgres, "gpg")
			}
			if _, err := m.Gerar(t.Context(), origem, "public", dir, pin); err == nil {
				t.Fatal("configuração age inválida publicou backup")
			}
			if _, err := os.Stat(marca); !os.IsNotExist(err) {
				t.Fatalf("a recusa já havia alcançado o PostgreSQL: %v", err)
			}
			itens, err := os.ReadDir(dir)
			if err != nil {
				t.Fatal(err)
			}
			for _, item := range itens {
				if item.Name() != ".copia.lock" {
					t.Fatalf("resíduo de publicação: %s", item.Name())
				}
			}
		})
	}
}

func TestAgeRecusaRestauracaoSemEscrever(t *testing.T) {
	for _, caso := range []string{"identidade incorreta", "identidade exposta", "identidade por symlink", "cifra adulterada", "falha tardia", "recibo de outra cifra"} {
		t.Run(caso, func(t *testing.T) {
			m, origem, destino, dir, marca, pin, identidade := prepararAge(t)
			c, err := m.Gerar(t.Context(), origem, "public", dir, pin)
			if err != nil {
				t.Fatal(err)
			}
			m.Age.Identidade = identidade
			switch caso {
			case "identidade incorreta":
				err = os.WriteFile(identidade, []byte("AGE-SECRET-KEY-1"+strings.Repeat("P", 58)+"\n"), 0600)
			case "identidade exposta":
				err = os.Chmod(identidade, 0644)
			case "identidade por symlink":
				m.Age.Identidade += "-link"
				err = os.Symlink(identidade, m.Age.Identidade)
			case "cifra adulterada":
				// O dublê ainda entrega exatamente o mesmo claro após o prefixo.
				p := filepath.Join(dir, c.Base, c.Base+".dump.age")
				err = os.WriteFile(p, []byte("XIFRA-AGE:PGDMP-DADOS-SINTETICOS"), 0600)
			case "falha tardia":
				err = os.WriteFile(filepath.Join(filepath.Dir(marca), "falha-age"), nil, 0600)
			case "recibo de outra cifra":
				p := filepath.Join(dir, c.Base, c.Base+".confirmado.json")
				b, err := os.ReadFile(p)
				if err != nil {
					t.Fatal(err)
				}
				alterado := strings.Replace(string(b), `"criptografia":"age"`, `"criptografia":"gpg"`, 1)
				c.ReciboSHA256 = fmt.Sprintf("%x", sha256.Sum256([]byte(alterado)))
				if err := os.WriteFile(p, []byte(alterado), 0600); err != nil {
					t.Fatal(err)
				}
			}
			if err != nil {
				t.Fatal(err)
			}
			if err := m.Restaurar(t.Context(), origem, destino, "public", dir, c, pin); err == nil {
				t.Fatal("restauração age indevida aceita")
			}
			if _, err := os.Stat(marca); !os.IsNotExist(err) {
				t.Fatalf("a recusa chegou à escrita: %v", err)
			}
		})
	}
}
