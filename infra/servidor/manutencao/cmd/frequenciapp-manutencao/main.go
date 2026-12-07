// Package main expõe os diagnósticos de manutenção sem executar comandos externos.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/diagnostico"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/manutencao"
)

func executar(args []string, saida, erros io.Writer) int {
	if len(args) == 0 || manutencao.Comando(args[0]) {
		return manutencao.Executar(args, saida, erros)
	}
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
			if fs.Parse(args[1:]) == nil && fs.NArg() == 0 && *p != "" && diagnostico.HashValido(*a) {
				valor, codigo = diagnostico.EstadoControlador(*p, *a)
			}
		case "status":
			d := fs.String("diretorio", "", "diretório de um retrato exportado")
			a := fs.String("alvo", "", "identidade esperada do alvo")
			if fs.Parse(args[1:]) == nil && fs.NArg() == 0 && *d != "" && diagnostico.HashValido(*a) {
				valor, codigo = diagnostico.Status(*d, *a)
			}
		case "status-go":
			d := fs.String("diretorio", "", "raiz exportada do journal Go")
			a := fs.String("alvo", "", "identidade esperada do alvo")
			h := fs.String("ancora-sha256", "", "hash administrativo da âncora de qualificação")
			if fs.Parse(args[1:]) == nil && fs.NArg() == 0 && *d != "" && diagnostico.HashValido(*a) && (*h == "" || diagnostico.HashValido(*h)) {
				valor, codigo = diagnostico.StatusGo(*d, *a, *h)
			}
		case "comparar-compose":
			b := fs.String("base", "", "modelo resolvido da base")
			a := fs.String("alvo", "", "modelo resolvido do alvo")
			if fs.Parse(args[1:]) == nil && fs.NArg() == 0 && *b != "" && *a != "" {
				valor, codigo = diagnostico.CompararCompose(*b, *a)
			}
		case "planejar-atualizacao":
			b := fs.String("compose-base", "", "modelo resolvido da base")
			a := fs.String("compose-alvo", "", "modelo resolvido do alvo")
			i := fs.String("inventario", "", "retrato de inventários Git e histórico SQL")
			if fs.Parse(args[1:]) == nil && fs.NArg() == 0 && *b != "" && *a != "" && *i != "" {
				valor, codigo = diagnostico.PlanejarAtualizacao(*b, *a, *i)
			}
		case "verificar-backup":
			d := fs.String("diretorio", "", "diretório do conjunto")
			n := fs.String("recibo", "", "nome do recibo")
			h := fs.String("sha256", "", "hash do recibo obtido do catálogo confiável")
			a := fs.String("alvo", "", "identidade esperada do alvo")
			b := fs.String("banco", "", "banco esperado")
			s := fs.String("schema", "", "schema esperado")
			if fs.Parse(args[1:]) == nil && fs.NArg() == 0 && *d != "" && diagnostico.ReciboValido(*n) && diagnostico.HashValido(*h) && diagnostico.HashValido(*a) && *b != "" && *s != "" {
				valor, codigo = diagnostico.VerificarBackup(*d, *n, *h, diagnostico.EscopoBackup{Alvo: *a, Banco: *b, Schema: *s})
			}
		}
		if valor != nil {
			if err := json.NewEncoder(saida).Encode(valor); err == nil {
				return codigo
			}
			fmt.Fprintln(erros, "Não foi possível entregar o diagnóstico.")
			return diagnostico.CodigoInvalido
		}
	}
	fmt.Fprintln(erros, "Uso: frequenciapp-manutencao <estado|status|status-go|comparar-compose|planejar-atualizacao|verificar-backup> com os argumentos documentados.")
	return diagnostico.CodigoInvalido
}

func main() { os.Exit(executar(os.Args[1:], os.Stdout, os.Stderr)) }
