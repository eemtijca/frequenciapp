// Inspeciona o journal de um retrato exportado; nunca autoriza uma operação.
package diagnostico

import (
	"encoding/json"
	"errors"
	"io"
	"os"

	"regexp"
	"sort"
)

const maxOperacoes = 10000

var padraoOperacao = regexp.MustCompile(`^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$`)

// Pendencia descreve uma entrada que o recorte não conseguiu encerrar.
type Pendencia struct {
	Operacao string `json:"operacao,omitempty"`
	Motivo   string `json:"motivo"`
}

// Estado é o diagnóstico versionado de um retrato.
type Estado struct {
	Versao          int         `json:"versao"`
	Resultado       string      `json:"resultado"`
	AutorizaMutacao bool        `json:"autoriza_mutacao"`
	Encerradas      int         `json:"encerradas_no_recorte"`
	Pendencias      []Pendencia `json:"pendencias"`
}

// Status inspeciona o journal de um retrato exportado sem autorizar mutação.
func Status(diretorio, alvo string) (Estado, int) {
	r := Estado{Versao: 1, Resultado: "entrada_invalida", Pendencias: []Pendencia{}}
	fs, e := os.OpenRoot(diretorio)
	if e != nil {
		return r, CodigoInvalido
	}
	defer fs.Close()
	p, _, e := registro(fs, "perfil.json")
	if e != nil || p["alvo"] != alvo || (p["versao"] != json.Number("1") && p["versao"] != json.Number("2")) {
		return r, CodigoInvalido
	}
	for _, k := range []string{"estado-legado/atualizacao-em-andamento.json", "estado-legado/atualizacao-manual-pendente.json", "dados/estado/atualizacao-em-andamento.json", "dados/estado/atualizacao-manual-pendente.json"} {
		if existe(fs, k) {
			r.Pendencias = append(r.Pendencias, Pendencia{Motivo: "marcador_presente_ou_ilegivel"})
		}
	}
	inspecionarFalha(fs, "estado-legado/falha.json", &r)
	return inspecionarJournal(fs, alvo, r)
}

func inspecionarFalha(fs *os.Root, nome string, r *Estado) {
	if existe(fs, nome) {
		falha, _, erro := registro(fs, nome)
		ref, _ := falha["ref"].(string)
		commit, _ := falha["commit"].(string)
		if erro != nil || falha["migracoesPossivelmenteAplicadas"] != false || ref == "" || commit == "" {
			r.Pendencias = append(r.Pendencias, Pendencia{Motivo: "falha_legada_indeterminada"})
		}
	}
}

func inspecionarJournal(fs *os.Root, alvo string, r Estado) (Estado, int) {
	dados, e := abrirPasta(fs, "dados")
	if e != nil {
		return r, CodigoInvalido
	}
	defer dados.Close()
	journal, e := abrirPasta(dados, "journal")
	if e != nil {
		return r, CodigoInvalido
	}
	defer journal.Close()
	f, e := journal.Open(".")
	if e != nil {
		return r, CodigoInvalido
	}
	defer f.Close()
	entradas, e := f.ReadDir(maxOperacoes + 1)
	if (e != nil && !errors.Is(e, io.EOF)) || len(entradas) > maxOperacoes {
		return r, CodigoInvalido
	}
	sort.Slice(entradas, func(i, j int) bool { return entradas[i].Name() < entradas[j].Name() })
	for _, entrada := range entradas {
		n := entrada.Name()
		if !padraoOperacao.MatchString(n) || !entrada.IsDir() {
			r.Pendencias = append(r.Pendencias, Pendencia{Motivo: "entrada_desconhecida"})
			continue
		}
		if motivo := inspecionarOperacao(dados, journal, n, alvo); motivo != "" {
			r.Pendencias = append(r.Pendencias, Pendencia{Operacao: n, Motivo: motivo})
		} else {
			r.Encerradas++
		}
	}
	if len(r.Pendencias) > 0 {
		r.Resultado = "incerto"
		return r, CodigoDivergente
	}
	r.Resultado = "sem_pendencia_no_recorte"
	return r, 0
}

func registro(fs *os.Root, nome string) (map[string]any, []byte, error) {
	b, e := ler(fs.OpenFile, nome, limiteRegistro)
	if e != nil {
		return nil, nil, e
	}
	m, e := decodificar(b)
	return m, b, e
}
func existe(fs *os.Root, nome string) bool {
	_, err := fs.Lstat(nome)
	return !os.IsNotExist(err)
}

func abrirPasta(pai *os.Root, nome string) (*os.Root, error) {
	antes, err := pai.Lstat(nome)
	if err != nil || !antes.IsDir() {
		return nil, errEntrada
	}
	pasta, err := pai.OpenRoot(nome)
	if err != nil {
		return nil, err
	}
	depois, err := pasta.Stat(".")
	if err != nil || !os.SameFile(antes, depois) {
		pasta.Close()
		return nil, errEntrada
	}
	return pasta, nil
}

func inspecionarOperacao(dados, journal *os.Root, n, alvo string) string {
	pasta, e := abrirPasta(journal, n)
	if e != nil {
		return "intencao_invalida"
	}
	defer pasta.Close()
	i, b, e := registro(pasta, "intencao.json")
	if e != nil || i["versao"] != json.Number("1") || i["alvo"] != alvo || i["operacao"] != n {
		return "intencao_invalida"
	}
	if existe(pasta, "incerta.json") {
		return "incerteza_registrada"
	}
	if existe(pasta, "abortada.json") || existe(pasta, "recusa-migracoes-auto.json") {
		return "encerramento_especial_nao_verificado"
	}
	c, _, e := registro(pasta, "concluida.json")
	if os.IsNotExist(e) {
		return "conclusao_ausente"
	}
	if e != nil || c["versao"] != json.Number("1") || c["status"] != json.Number("0") || c["alvo"] != alvo || c["operacao"] != n || c["intencaoSha256"] != shaHex(b) {
		return "conclusao_divergente"
	}
	if _, temAprovacao := c["migracoesAutoSha256"]; temAprovacao || i["migracoesAuto"] == true || existe(pasta, "migracoes-auto.json") {
		return "aprovacao_de_migracao_nao_verificada"
	}
	switch i["acao"] {
	case "backup-banco", "registrar-atualizacao", "retencao", "restaurar", "agenda", "renovar-certificado", "backup-planilhas":
		if conferirPinSePresente(dados, n, alvo) != nil {
			return "pin_nao_verificado"
		}
		return ""
	case "atualizar":
		if conferirPin(dados, n, alvo) != nil {
			return "pin_nao_verificado"
		}
		return ""
	default:
		return "acao_nao_verificada"
	}
}
