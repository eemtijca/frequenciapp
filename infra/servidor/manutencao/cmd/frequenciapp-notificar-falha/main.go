// Package main registra a falha de uma unidade e envia um webhook opcional, sem chamar o shell.
package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/httpcliente"
)

func sanitizar(valor string) string {
	var saida strings.Builder
	for i := 0; i < len(valor) && i < 200; i++ {
		b := valor[i]
		if b >= 'a' && b <= 'z' || b >= 'A' && b <= 'Z' || b >= '0' && b <= '9' || strings.ContainsRune("@._:/ -", rune(b)) {
			saida.WriteByte(b)
		} else {
			saida.WriteByte('_')
		}
	}
	return saida.String()
}

func argumento(args []string, indice int, padrao string) string {
	if indice < len(args) && args[indice] != "" {
		return sanitizar(args[indice])
	}
	return padrao
}

func lerURL(caminho string) string {
	arquivo, err := os.Open(caminho)
	if err != nil {
		return ""
	}
	defer arquivo.Close()
	leitor := bufio.NewScanner(arquivo)
	for leitor.Scan() {
		linha := strings.TrimLeft(leitor.Text(), " \t\v\f")
		valor, achou := strings.CutPrefix(linha, "NOTIFICAR_URL=")
		if achou {
			if len(valor) >= 2 && (valor[0] == '"' || valor[0] == '\'') && valor[0] == valor[len(valor)-1] {
				return valor[1 : len(valor)-1]
			}
			return valor
		}
	}
	return ""
}

type notificacao struct {
	Status   string `json:"status"`
	Unidade  string `json:"unidade"`
	Mensagem string `json:"mensagem"`
	Host     string `json:"host"`
}

func executar(args []string, ambiente func(string) string, hostname func() (string, error), journal io.Writer) {
	unidade := argumento(args, 0, "unidade-desconhecida")
	motivo := argumento(args, 1, "falha na execucao")
	fmt.Fprintf(journal, "<3>Falha em %s: %s.\n", unidade, motivo)

	endereco := ambiente("NOTIFICAR_URL")
	if endereco == "" {
		caminho := ambiente("OPS_ENV_FILE")
		if caminho == "" {
			caminho = "/etc/frequenciapp/ops.env"
		}
		endereco = lerURL(caminho)
	}
	if endereco == "" {
		return
	}
	alvo, err := url.Parse(endereco)
	if err != nil || (alvo.Scheme != "http" && alvo.Scheme != "https") || alvo.Hostname() == "" {
		fmt.Fprintln(journal, "<4>NOTIFICAR_URL invalida; notificacao HTTP nao enviada.")
		return
	}

	host, err := hostname()
	if err != nil {
		host = "desconhecido"
	}
	// Todos os campos são strings; a codificação deste valor não pode falhar.
	corpo, _ := json.Marshal(notificacao{"falha", unidade, motivo, sanitizar(host)})
	pedido, err := http.NewRequest(http.MethodPost, alvo.String(), bytes.NewReader(corpo))
	if err == nil {
		pedido.Header.Set("Content-Type", "application/json")
		transporte, err := httpcliente.Novo(false)
		if err != nil {
			fmt.Fprintln(journal, "<3>NODE_EXTRA_CA_CERTS invalida; notificacao HTTP nao enviada.")
			return
		}
		defer transporte.CloseIdleConnections()
		cliente := http.Client{
			Transport: transporte,
			Timeout:   10 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		}
		resposta, err := cliente.Do(pedido)
		if err == nil {
			resposta.Body.Close()
			if resposta.StatusCode >= 200 && resposta.StatusCode < 300 {
				fmt.Fprintf(journal, "<6>Notificacao HTTP enviada para a falha em %s.\n", unidade)
				return
			}
		}
	}
	// Erros de transporte e respostas podem incluir a URL ou outros segredos.
	fmt.Fprintf(journal, "<4>Nao foi possivel enviar a notificacao HTTP da falha em %s.\n", unidade)
}

func main() {
	executar(os.Args[1:], os.Getenv, os.Hostname, os.Stderr)
}
