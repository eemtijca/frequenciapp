// Expõe os diagnósticos de manutenção sem executar comandos externos.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
)

const invalido = 2
const divergente = 3

func executar(args []string, saida, erros io.Writer) int {
	if len(args) > 0 {
		fs := flag.NewFlagSet(args[0], flag.ContinueOnError)
		// O erro de parsing pode conter argumentos com valores privados.
		fs.SetOutput(io.Discard)
		var valor any
		var codigo int
		switch args[0] {
		case "estado":
			p := fs.String("prefixo", "/opt/frequenciapp-controlador", "prefixo administrativo do controlador Compose")
			a := fs.String("alvo", "", "identidade esperada do alvo adotado")
			if fs.Parse(args[1:]) == nil && fs.NArg() == 0 && *p != "" && hashValido(*a) {
				valor, codigo = estadoControlador(*p, *a)
			}
		case "status":
			d := fs.String("diretorio", "", "diretório de um retrato exportado")
			a := fs.String("alvo", "", "identidade esperada do alvo")
			if fs.Parse(args[1:]) == nil && fs.NArg() == 0 && *d != "" && hashValido(*a) {
				valor, codigo = status(*d, *a)
			}
		case "status-go":
			d := fs.String("diretorio", "", "raiz exportada do journal Go")
			a := fs.String("alvo", "", "identidade esperada do alvo")
			h := fs.String("ancora-sha256", "", "hash administrativo da âncora de qualificação")
			if fs.Parse(args[1:]) == nil && fs.NArg() == 0 && *d != "" && hashValido(*a) && (*h == "" || hashValido(*h)) {
				valor, codigo = statusGo(*d, *a, *h)
			}
		case "comparar-compose":
			b := fs.String("base", "", "modelo resolvido da base")
			a := fs.String("alvo", "", "modelo resolvido do alvo")
			if fs.Parse(args[1:]) == nil && fs.NArg() == 0 && *b != "" && *a != "" {
				valor, codigo = compararCompose(*b, *a)
			}
		case "planejar-atualizacao":
			b := fs.String("compose-base", "", "modelo resolvido da base")
			a := fs.String("compose-alvo", "", "modelo resolvido do alvo")
			i := fs.String("inventario", "", "retrato de inventários Git e histórico SQL")
			if fs.Parse(args[1:]) == nil && fs.NArg() == 0 && *b != "" && *a != "" && *i != "" {
				valor, codigo = planejarAtualizacao(*b, *a, *i)
			}
		case "verificar-backup":
			d := fs.String("diretorio", "", "diretório do conjunto")
			n := fs.String("recibo", "", "nome do recibo")
			h := fs.String("sha256", "", "hash do recibo obtido do catálogo confiável")
			a := fs.String("alvo", "", "identidade esperada do alvo")
			b := fs.String("banco", "", "banco esperado")
			s := fs.String("schema", "", "schema esperado")
			if fs.Parse(args[1:]) == nil && fs.NArg() == 0 && *d != "" && padraoRecibo.MatchString(*n) && hashValido(*h) && hashValido(*a) && *b != "" && *s != "" {
				valor, codigo = verificarBackup(*d, *n, *h, escopoBackup{alvo: *a, banco: *b, schema: *s})
			}
		}
		if valor != nil {
			if err := json.NewEncoder(saida).Encode(valor); err == nil {
				return codigo
			}
			fmt.Fprintln(erros, "Não foi possível entregar o diagnóstico.")
			return invalido
		}
	}
	fmt.Fprintln(erros, "Uso: frequenciapp-manutencao <estado|status|status-go|comparar-compose|planejar-atualizacao|verificar-backup> com os argumentos documentados.")
	return invalido
}

func main() { os.Exit(executar(os.Args[1:], os.Stdout, os.Stderr)) }
