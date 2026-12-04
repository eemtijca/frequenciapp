// Package main executa as chamadas independentes da agenda periódica no Compose e no Helm.
package main

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/httpcliente"
)

const rotaIndicadores = "/api/indicadores/agenda"

var funcoes = [...]struct{ seletor, rota string }{
	{"AGENDA_NOTIFICACOES", "/api/notificacoes/agenda"},
	{"AGENDA_PLANILHAS", "/api/planilha/fila/agenda"},
	{"AGENDA_INDICADORES", rotaIndicadores},
}

func main() {
	os.Exit(executar(os.LookupEnv, time.Now, os.Stdout, os.Stderr))
}

func executar(ambiente func(string) (string, bool), agora func() time.Time, saida, erros io.Writer) int {
	ler := func(nome, padrao string) string {
		if valor, presente := ambiente(nome); presente {
			return valor
		}
		return padrao
	}
	falhar := func(mensagem string, argumentos ...any) int {
		fmt.Fprintf(erros, "[agenda] "+mensagem+"\n", argumentos...)
		return 1
	}

	var rotas []string
	for _, funcao := range funcoes {
		switch ler(funcao.seletor, "true") {
		case "false":
		case "true":
			rotas = append(rotas, funcao.rota)
		default:
			return falhar("%s deve ser true ou false.", funcao.seletor)
		}
	}
	if len(rotas) == 0 {
		return 0
	}
	segredo := ler("CRON_SECRET", "")
	if segredo == "" {
		return falhar("CRON_SECRET não configurado.")
	}
	bruto := ler("AGENDA_TIMEOUT", "300")
	segundos, err := strconv.Atoi(bruto)
	if err != nil || strings.Trim(bruto, "0123456789") != "" || segundos < 1 || segundos > 2147483 {
		return falhar("AGENDA_TIMEOUT deve ser um inteiro positivo de até 2147483 segundos.")
	}
	urlBase := strings.TrimSpace(ler("AGENDA_URL", "http://127.0.0.1:3000"))
	base, err := url.Parse(urlBase)
	if err != nil || (base.Scheme != "http" && base.Scheme != "https") || base.Hostname() == "" ||
		base.User != nil || strings.ContainsAny(urlBase, "?#") {
		return falhar("AGENDA_URL deve ser um endereço HTTP ou HTTPS válido.")
	}
	caminho := prefixoURL(base.EscapedPath())
	base.Path, base.RawPath = "", ""
	prefixo := base.String() + caminho
	janela := agora().UTC().Truncate(5 * time.Minute).Format("2006-01-02T15:04:05.000Z")

	transporte, err := httpcliente.Novo(true)
	if err != nil {
		return falhar("NODE_EXTRA_CA_CERTS inválida ou ilegível.")
	}
	// Não usar proxy implícito nem repetir um GET de agenda numa conexão reaproveitada.
	defer transporte.CloseIdleConnections()
	cliente := http.Client{
		Transport:     transporte,
		Timeout:       time.Duration(segundos) * time.Second,
		CheckRedirect: conferirRedirecionamento,
	}
	status := 0
	for _, rota := range rotas {
		destino := prefixo + rota
		if rota == rotaIndicadores {
			destino += "?janela=" + url.QueryEscape(janela)
		}
		codigo, err := chamar(&cliente, destino, segredo)
		switch {
		case err != nil:
			// Não imprimir erros do transporte, URL, cabeçalhos ou corpo.
			status = falhar("%s: falha de rede ou timeout", rota)
		case codigo < 200 || codigo >= 300:
			status = falhar("%s: HTTP %d", rota, codigo)
		default:
			fmt.Fprintf(saida, "[agenda] %s: ok\n", rota)
		}
	}
	return status
}

// Mantém a resolução de segmentos de ponto do new URL usado pela agenda anterior.
// Trabalha sobre o caminho escapado para preservar barras repetidas e %2F.
func prefixoURL(caminhoEscapado string) string {
	segmentos := strings.Split(strings.TrimPrefix(caminhoEscapado, "/"), "/")
	resolvidos := make([]string, 0, len(segmentos))
	for _, segmento := range segmentos {
		switch strings.ReplaceAll(strings.ToLower(segmento), "%2e", ".") {
		case ".":
		case "..":
			if n := len(resolvidos); n > 0 {
				resolvidos = resolvidos[:n-1]
			}
		default:
			resolvidos = append(resolvidos, segmento)
		}
	}
	return strings.TrimRight("/"+strings.Join(resolvidos, "/"), "/")
}

func chamar(cliente *http.Client, destino, segredo string) (int, error) {
	pedido, err := http.NewRequest(http.MethodGet, destino, nil)
	if err != nil {
		return 0, err
	}
	pedido.Header.Set("Authorization", "Bearer "+segredo)
	resposta, err := cliente.Do(pedido)
	if err != nil {
		return 0, err
	}
	defer resposta.Body.Close()
	return resposta.StatusCode, nil
}

func conferirRedirecionamento(pedido *http.Request, anteriores []*http.Request) error {
	if len(anteriores) > 20 || pedido.URL.User != nil {
		return errors.New("redirecionamento recusado")
	}
	anterior := anteriores[len(anteriores)-1]
	// Go copia Authorization por domínio; fetch usa a origem inteira e não
	// volta a anexar o segredo depois que ele tiver saído da cadeia.
	if !mesmaOrigem(pedido.URL, anterior.URL) || anterior.Header.Get("Authorization") == "" {
		pedido.Header.Del("Authorization")
	}
	return nil
}

func mesmaOrigem(a, b *url.URL) bool {
	porta := func(u *url.URL) string {
		if p := u.Port(); p != "" {
			return p
		}
		if u.Scheme == "https" {
			return "443"
		}
		return "80"
	}
	return a.Scheme == b.Scheme && strings.EqualFold(a.Hostname(), b.Hostname()) && porta(a) == porta(b)
}
