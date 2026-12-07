// Despacha a CLI operacional nova e mantém o envelope JSON versionado.
package manutencao

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"runtime/debug"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const versaoEsquema = 1

// Versão e revisão podem ser fixadas no build por ldflags. O valor padrão é
// honestamente de desenvolvimento e nunca usa a versão do app por conveniência.
var (
	VersaoMotor = "0.1.0-dev"
	Revisao     = "desconhecida"
)

type envelope struct {
	VersaoEsquema int    `json:"versao_esquema"`
	Comando       string `json:"comando"`
	Codigo        int    `json:"codigo"`
	Motivo        string `json:"motivo"`
	Mensagem      string `json:"mensagem"`
	Dados         any    `json:"dados"`
}

type resultado struct {
	Codigo   int
	Motivo   string
	Mensagem string
	Dados    any
}

// Comando informa se o primeiro argumento pertence à CLI operacional nova.
func Comando(nome string) bool {
	switch nome {
	case "situacao", "backup", "restaurar", "versao", "ajuda", "--ajuda", "-h":
		return true
	default:
		return false
	}
}

// Executar processa somente os comandos operacionais novos. Os comandos legados
// continuam no despachante de diagnóstico do cmd.
func Executar(args []string, saida, erros io.Writer) int {
	if len(args) == 0 || args[0] == "ajuda" || args[0] == "--ajuda" || args[0] == "-h" {
		ajuda(saida)
		return 0
	}
	if args[0] == "versao" {
		return executarVersao(args[1:], saida, erros)
	}
	switch args[0] {
	case "situacao":
		return executarSituacao(args[1:], saida, erros)
	case "backup":
		return executarBackup(args[1:], saida, erros)
	case "restaurar":
		return executarRestaurar(args[1:], saida, erros)
	default:
		fmt.Fprintln(erros, "Comando operacional desconhecido.")
		ajuda(erros)
		return 2
	}
}

func ajuda(w io.Writer) {
	fmt.Fprint(w, `Uso: frequenciapp-manutencao-lab <comando> [opções]

Comandos operacionais:
  situacao [--json]                         mostra o estado conhecido da instalação
  backup criar [--motivo manual] [--simular] [--json]
  backup listar [--json]
  backup verificar --conjunto ID [--remoto] [--json]
  backup conciliar --tentativa ID --decisao recusar [--json]
  restaurar --conjunto ID --origem local|remoto --destino PERFIL --confirmar [--json]
  versao [--json]                           versão do motor, revisão e build
  --ajuda                                   esta ajuda

Diagnósticos legados continuam disponíveis:
  estado, status, status-go, comparar-compose, planejar-atualizacao, verificar-backup

Sem subcomando, mostra esta ajuda e não escreve. Comandos mutantes exigem
perfil protegido; restaurar só é admitido em perfil de laboratório.
`)
}

func emitir(comando string, r resultado, jsonSaida bool, saida, erros io.Writer) int {
	if jsonSaida {
		e := envelope{VersaoEsquema: versaoEsquema, Comando: comando, Codigo: r.Codigo,
			Motivo: r.Motivo, Mensagem: r.Mensagem, Dados: r.Dados}
		if err := json.NewEncoder(saida).Encode(e); err != nil {
			fmt.Fprintln(erros, "Não foi possível entregar a saída JSON.")
			return 3
		}
	} else if r.Mensagem != "" {
		fmt.Fprintln(saida, r.Mensagem)
	}
	return r.Codigo
}

func falha(codigo int, motivo, mensagem string) resultado {
	return resultado{Codigo: codigo, Motivo: motivo, Mensagem: mensagem}
}

func novoFlagSet(nome string) *flag.FlagSet {
	fs := flag.NewFlagSet(nome, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	return fs
}

// contemJSON reconhece o pedido mesmo quando uma opção inválida interrompe o
// parser antes de a flag ser lida.
func contemJSON(args []string) bool {
	for _, arg := range args {
		if arg == "--json" || arg == "-json" {
			return true
		}
		if strings.HasPrefix(arg, "--json=") || strings.HasPrefix(arg, "-json=") {
			if valor, err := strconv.ParseBool(arg[strings.IndexByte(arg, '=')+1:]); err == nil && valor {
				return true
			}
		}
	}
	return false
}

func contextoOperacao() (context.Context, context.CancelFunc) {
	ctx, parar := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	ctx, cancelar := context.WithTimeout(ctx, 10*time.Minute)
	return ctx, func() { cancelar(); parar() }
}

func estadoBuild() string {
	if bi, ok := debug.ReadBuildInfo(); ok {
		for _, s := range bi.Settings {
			if s.Key == "vcs.modified" {
				if s.Value == "true" {
					return "modificado"
				}
				if s.Value == "false" {
					return "limpo"
				}
			}
		}
	}
	return "desconhecido"
}

func executarVersao(args []string, saida, erros io.Writer) int {
	fs := novoFlagSet("versao")
	fs.Bool("json", false, "saída JSON")
	jsonSaida := contemJSON(args)
	if fs.Parse(args) != nil || fs.NArg() != 0 {
		return emitir("versao", falha(2, "uso_invalido", "Uso: frequenciapp-manutencao-lab versao [--json]"), jsonSaida, saida, erros)
	}
	build := estadoBuild()
	dados := map[string]any{"versao_motor": VersaoMotor, "revisao": Revisao, "estado_build": build}
	r := resultado{Codigo: 0, Motivo: "versao",
		Mensagem: fmt.Sprintf("Versão do motor: %s; revisão: %s; build: %s.", VersaoMotor, Revisao, build), Dados: dados}
	return emitir("versao", r, jsonSaida, saida, erros)
}

func perfilEhLaboratorio(p Perfil) bool { return p.Modo == "laboratorio" }
