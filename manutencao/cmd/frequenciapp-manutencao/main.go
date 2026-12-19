// CLI de manutenção: dispatch, flags, ajuda e envelope de saída.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/signal"
	"runtime"
	"strings"
	"syscall"
	"unsafe"
)

var (
	versaoBinario = "0.2.0-dev"
	revisao       = "desconhecida"
)

type opcoes struct {
	comando           string
	subcomando        string
	config            string
	json              bool
	ajuda             bool
	simular           bool
	confirmar         bool
	remoto            bool
	conjunto          string
	origem            string
	identidade        string
	recuperar         bool
	transacao         string
	planoHash         string
	permitirMigracoes bool
}

func main() {
	os.Exit(executar(os.Args[1:], os.Stdout, os.Stderr, os.Stdin))
}

func executar(argumentos []string, saida, erros io.Writer, entrada io.Reader) (codigo int) {
	defer func() {
		if recuperado := recover(); recuperado != nil {
			fmt.Fprintln(erros, "Erro: falha interna inesperada.")
			codigo = codigoOperacional
		}
	}()
	jsonPedido := false
	for _, argumento := range argumentos {
		if argumento == "--json" {
			jsonPedido = true
		}
	}
	op, err := analisarArgumentos(argumentos)
	if err != nil {
		f := comoFalha(err)
		if jsonPedido {
			imprimirJSON(saida, respostaFalha("frequenciapp-manutencao", f))
		} else {
			imprimirFalhaHumana(erros, op, f)
		}
		return f.codigo
	}
	if op.ajuda {
		texto := ajudaComando(op.comando)
		if op.json {
			imprimirJSON(saida, respostaOk("ajuda", "Ajuda disponível.", map[string]any{"texto": texto}))
		} else {
			fmt.Fprint(saida, texto)
		}
		return 0
	}
	if op.comando == "" {
		f := falhaComDica(codigoUso, "uso_invalido", "Informe um comando.", "Use --ajuda para ver os comandos disponíveis.")
		return finalizarErro(op, f, saida, erros)
	}
	ctx, parar := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer parar()
	ex := executorReal{}
	switch op.comando {
	case "versao":
		return finalizarOk(op, comandoVersao(), saida)
	case "validar-config":
		resp, err := comandoValidarConfig(ctx, ex, op)
		return finalizar(op, resp, err, saida, erros)
	case "situacao":
		resp, err := comandoSituacao(op)
		return finalizar(op, resp, err, saida, erros)
	case "backup":
		resp, err := comandoBackup(ctx, ex, op, entrada, erros)
		return finalizar(op, resp, err, saida, erros)
	case "verificar":
		resp, err := comandoVerificar(ctx, ex, op, erros)
		return finalizar(op, resp, err, saida, erros)
	case "confirmar-remoto":
		resp, err := comandoConfirmarRemoto(ctx, ex, op, entrada, erros)
		return finalizar(op, resp, err, saida, erros)
	case "restaurar":
		resp, err := comandoRestaurar(ctx, ex, op, entrada, erros)
		return finalizar(op, resp, err, saida, erros)
	case "atualizar":
		switch op.subcomando {
		case "", "plano":
			resp, err := comandoAtualizarPlano(ctx, ex, op)
			return finalizar(op, resp, err, saida, erros)
		case "preparar":
			resp, err := comandoAtualizarPreparar(ctx, ex, op)
			return finalizar(op, resp, err, saida, erros)
		case "qualificar":
			resp, err := comandoAtualizarQualificar(ctx, ex, op)
			return finalizar(op, resp, err, saida, erros)
		case "aplicar":
			resp, err := comandoAtualizarAplicar(ctx, ex, op, entrada, erros)
			return finalizar(op, resp, err, saida, erros)
		case "automatico":
			resp, err := comandoAtualizarAutomatico(ctx, ex, op, erros)
			return finalizar(op, resp, err, saida, erros)
		case "conciliar":
			resp, err := comandoAtualizarConciliar(ctx, ex, op, entrada, erros)
			return finalizar(op, resp, err, saida, erros)
		default:
			return finalizarErro(op, falhaComDica(
				codigoUso,
				"uso_invalido",
				fmt.Sprintf("Subcomando de atualização desconhecido: %s.", op.subcomando),
				"Use atualizar plano, atualizar preparar, atualizar qualificar, atualizar aplicar, atualizar automatico ou atualizar conciliar.",
			), saida, erros)
		}
	default:
		return finalizarErro(op, falhaComDica(
			codigoUso,
			"uso_invalido",
			fmt.Sprintf("Comando desconhecido: %s.", op.comando),
			"Use --ajuda para ver os comandos disponíveis.",
		), saida, erros)
	}
}

func finalizar(op *opcoes, resp resposta, err error, saida, erros io.Writer) int {
	if err != nil {
		return finalizarErro(op, comoFalha(err), saida, erros)
	}
	return finalizarOk(op, resp, saida)
}

func finalizarOk(op *opcoes, resp resposta, saida io.Writer) int {
	if op.json {
		imprimirJSON(saida, resp)
	} else {
		fmt.Fprintln(saida, resp.Mensagem)
	}
	return resp.Codigo
}

func (o *opcoes) nomeComando() string {
	if o == nil || o.comando == "" {
		return "frequenciapp-manutencao"
	}
	if o.comando == "atualizar" {
		if o.subcomando == "" {
			return "atualizar plano"
		}
		return "atualizar " + o.subcomando
	}
	return o.comando
}

func finalizarErro(op *opcoes, f *falha, saida, erros io.Writer) int {
	comando := op.nomeComando()
	if op != nil && op.json {
		imprimirJSON(saida, respostaFalha(comando, f))
	} else {
		imprimirFalhaHumana(erros, op, f)
	}
	return f.codigo
}

func imprimirFalhaHumana(erros io.Writer, op *opcoes, f *falha) {
	if erros == nil {
		return
	}
	fmt.Fprintf(erros, "Erro: %s\n", f.mensagem)
	if f.motivo == "estado_incerto" {
		for _, campo := range []struct{ chave, rotulo string }{
			{"pendencia", "Pendência"}, {"tentativa", "Tentativa"}, {"conteiner", "Contêiner"},
			{"scratch", "Scratch"}, {"scratchDescarte", "Nome reservado para descarte"},
		} {
			if valor, ok := f.dados[campo.chave].(string); ok && valor != "" {
				fmt.Fprintf(erros, "%s: %s\n", campo.rotulo, valor)
			}
		}
	}
	if f.dica != "" {
		fmt.Fprintf(erros, "Dica: %s\n", f.dica)
	}
	if op != nil && op.comando != "" {
		fmt.Fprintf(erros, "Comando: %s\n", op.nomeComando())
	}
}

func imprimirJSON(saida io.Writer, resp resposta) {
	_ = json.NewEncoder(saida).Encode(resp)
}

func comandoVersao() resposta {
	mensagem := fmt.Sprintf("frequenciapp-manutencao %s, revisão %s, esquema 1.", versaoBinario, revisao)
	return respostaOk("versao", mensagem, map[string]any{
		"versao":      versaoBinario,
		"revisao":     revisao,
		"esquema":     1,
		"go":          runtime.Version(),
		"comandos":    comandosDisponiveis(),
		"subcomandos": subcomandosDisponiveis(),
	})
}

func comandoValidarConfig(ctx context.Context, ex Executor, op *opcoes) (resposta, error) {
	caminho, err := op.caminhoConfig()
	if err != nil {
		return resposta{}, err
	}
	cfg, err := carregarConfig(caminho)
	if err != nil {
		return resposta{}, err
	}
	if err := cfg.validarCompose(ctx, ex); err != nil {
		return resposta{}, err
	}
	return respostaOk("validar-config", "Configuração e Compose válidos.", map[string]any{
		"config":          caminho,
		"esquema":         cfg.Esquema,
		"projeto":         cfg.Projeto,
		"servico":         cfg.ServicoBanco,
		"arquivosCompose": cfg.arquivosComposeAbsolutos(),
	}), nil
}

func (o *opcoes) caminhoConfig() (string, error) {
	if o.config != "" {
		return o.config, nil
	}
	return caminhoConfigPadrao()
}

func analisarArgumentos(argumentos []string) (*opcoes, error) {
	op := &opcoes{}
	posicionais := 0
	for i := 0; i < len(argumentos); i++ {
		arg := argumentos[i]
		switch {
		case arg == "--":
			return nil, novaFalha(codigoUso, "uso_invalido", "Argumentos posicionais não são aceitos.")
		case arg == "--json":
			op.json = true
		case arg == "--ajuda" || arg == "-h":
			op.ajuda = true
		case arg == "--simular":
			op.simular = true
		case arg == "--confirmar":
			op.confirmar = true
		case arg == "--remoto":
			op.remoto = true
		case arg == "--recuperacao":
			op.recuperar = true
		case arg == "--permitir-migracoes":
			op.permitirMigracoes = true
		case arg == "--plano-hash":
			if i+1 >= len(argumentos) || strings.HasPrefix(argumentos[i+1], "-") {
				return nil, novaFalha(codigoUso, "uso_invalido", "A opção --plano-hash exige um valor.")
			}
			i++
			if err := atribuirOpcao(op, "--plano-hash", argumentos[i]); err != nil {
				return nil, err
			}
		case strings.HasPrefix(arg, "--plano-hash="):
			if err := atribuirOpcao(op, "--plano-hash", strings.TrimPrefix(arg, "--plano-hash=")); err != nil {
				return nil, err
			}
		case arg == "--config" || arg == "--conjunto" || arg == "--origem" || arg == "--identidade" || arg == "--transacao":
			if i+1 >= len(argumentos) || strings.HasPrefix(argumentos[i+1], "-") {
				return nil, novaFalha(codigoUso, "uso_invalido", fmt.Sprintf("A opção %s exige um valor.", arg))
			}
			i++
			if err := atribuirOpcao(op, arg, argumentos[i]); err != nil {
				return nil, err
			}
		case strings.HasPrefix(arg, "--config="):
			if err := atribuirOpcao(op, "--config", strings.TrimPrefix(arg, "--config=")); err != nil {
				return nil, err
			}
		case strings.HasPrefix(arg, "--conjunto="):
			if err := atribuirOpcao(op, "--conjunto", strings.TrimPrefix(arg, "--conjunto=")); err != nil {
				return nil, err
			}
		case strings.HasPrefix(arg, "--origem="):
			if err := atribuirOpcao(op, "--origem", strings.TrimPrefix(arg, "--origem=")); err != nil {
				return nil, err
			}
		case strings.HasPrefix(arg, "--identidade="):
			if err := atribuirOpcao(op, "--identidade", strings.TrimPrefix(arg, "--identidade=")); err != nil {
				return nil, err
			}
		case strings.HasPrefix(arg, "--transacao="):
			if err := atribuirOpcao(op, "--transacao", strings.TrimPrefix(arg, "--transacao=")); err != nil {
				return nil, err
			}
		case strings.HasPrefix(arg, "-"):
			return nil, novaFalha(codigoUso, "uso_invalido", fmt.Sprintf("Opção desconhecida: %s.", arg))
		default:
			posicionais++
			if op.comando == "" {
				op.comando = arg
				continue
			}
			if op.comando == "atualizar" && op.subcomando == "" {
				op.subcomando = arg
				continue
			}
			return nil, novaFalha(codigoUso, "uso_invalido", fmt.Sprintf("Argumento inesperado: %s.", arg))
		}
	}
	if op.comando == "" && posicionais > 0 {
		return nil, novaFalha(codigoUso, "uso_invalido", "Comando inválido.")
	}
	if op.ajuda {
		return op, nil
	}
	if op.comando == "" {
		return op, nil
	}
	if err := validarFlagsDoComando(op); err != nil {
		return nil, err
	}
	return op, nil
}

func atribuirOpcao(op *opcoes, nome, valor string) error {
	if valor == "" {
		return novaFalha(codigoUso, "uso_invalido", fmt.Sprintf("A opção %s exige um valor não vazio.", nome))
	}
	switch nome {
	case "--config":
		op.config = valor
	case "--conjunto":
		op.conjunto = valor
	case "--origem":
		op.origem = valor
	case "--identidade":
		op.identidade = valor
	case "--transacao":
		op.transacao = valor
	case "--plano-hash":
		if !regexSha256.MatchString(valor) {
			return novaFalha(codigoUso, "uso_invalido", "O plano hash precisa ter 64 caracteres hexadecimais minúsculos.")
		}
		op.planoHash = valor
	}
	return nil
}

func validarFlagsDoComando(op *opcoes) error {
	switch op.comando {
	case "versao", "situacao", "validar-config":
		if op.simular || op.confirmar || op.remoto || op.conjunto != "" || op.origem != "" || op.identidade != "" || op.recuperar || op.transacao != "" ||
			op.planoHash != "" || op.permitirMigracoes {
			return novaFalha(codigoUso, "uso_invalido", fmt.Sprintf("O comando %s não aceita essas opções.", op.comando))
		}
	case "backup":
		if op.remoto || op.conjunto != "" || op.origem != "" || op.identidade != "" || op.planoHash != "" || op.permitirMigracoes {
			return novaFalha(codigoUso, "uso_invalido", "O backup não aceita essas opções.")
		}
		if op.recuperar || op.transacao != "" || op.confirmar {
			if !op.recuperar || op.transacao == "" || !op.confirmar || op.simular {
				return novaFalha(codigoUso, "uso_invalido", "A recuperação sob bloqueio exige --recuperacao --transacao ID --confirmar, sem --simular.")
			}
		}
	case "verificar":
		if op.simular || op.confirmar || op.origem != "" || op.identidade != "" || op.recuperar || op.transacao != "" ||
			op.planoHash != "" || op.permitirMigracoes || op.conjunto == "" {
			return novaFalha(codigoUso, "uso_invalido", "verificar exige --conjunto e não aceita essas opções.")
		}
	case "confirmar-remoto":
		if op.simular || op.remoto || op.origem != "" || op.identidade != "" || op.recuperar || op.transacao != "" ||
			op.planoHash != "" || op.permitirMigracoes || op.conjunto == "" {
			return novaFalha(codigoUso, "uso_invalido", "confirmar-remoto exige --conjunto e não aceita essas opções.")
		}
	case "restaurar":
		if op.simular || op.remoto || op.planoHash != "" || op.permitirMigracoes {
			return novaFalha(codigoUso, "uso_invalido", "restaurar não aceita essas opções.")
		}
		if (op.recuperar || op.transacao != "") && (!op.recuperar || op.transacao == "") {
			return novaFalha(codigoUso, "uso_invalido", "A recuperação sob bloqueio exige --recuperacao e --transacao juntos.")
		}
		if op.origem != "" && op.origem != "local" && op.origem != "remoto" {
			return novaFalha(codigoUso, "uso_invalido", "A origem precisa ser local ou remoto.")
		}
	case "atualizar":
		if op.remoto || op.conjunto != "" || op.origem != "" || op.identidade != "" || op.recuperar || op.transacao != "" {
			return novaFalha(codigoUso, "uso_invalido", "O comando atualizar não aceita essas opções.")
		}
		switch op.subcomando {
		case "aplicar":
			if op.simular {
				return novaFalha(codigoUso, "uso_invalido", "atualizar aplicar não aceita --simular.")
			}
		case "automatico":
			if op.simular || op.confirmar || op.planoHash != "" || op.permitirMigracoes {
				return novaFalha(codigoUso, "uso_invalido", "atualizar automatico não aceita essas opções.")
			}
		case "conciliar":
			if op.simular || op.planoHash != "" || op.permitirMigracoes {
				return novaFalha(codigoUso, "uso_invalido", "atualizar conciliar não aceita essas opções.")
			}
		default:
			if op.simular || op.confirmar || op.planoHash != "" || op.permitirMigracoes {
				return novaFalha(codigoUso, "uso_invalido", "O comando atualizar não aceita essas opções.")
			}
		}
	default:
		return novaFalha(codigoUso, "uso_invalido", fmt.Sprintf("Comando desconhecido: %s.", op.comando))
	}
	return nil
}
func pedirConfirmacao(leitor *bufio.Reader, saida io.Writer, pergunta string) (bool, error) {
	if saida != nil {
		fmt.Fprint(saida, pergunta)
	}
	texto, err := pedirLinha(leitor)
	if err != nil {
		return false, novaFalha(codigoUso, "confirmacao_ausente", "A confirmação não foi lida.")
	}
	return texto == "SIM", nil
}

func pedirLinha(leitor *bufio.Reader) (string, error) {
	texto, err := leitor.ReadString('\n')
	if err != nil && len(texto) == 0 {
		return "", err
	}
	return strings.TrimSpace(texto), nil
}

func ehTerminal(entrada io.Reader) bool {
	arquivo, ok := entrada.(*os.File)
	if !ok {
		return false
	}
	var termios syscall.Termios
	_, _, errno := syscall.Syscall6(syscall.SYS_IOCTL, arquivo.Fd(), syscall.TCGETS, uintptr(unsafe.Pointer(&termios)), 0, 0, 0)
	return errno == 0
}
