//go:build integration

// Publica apenas marcos fixos do preparo e filtra o stderr dos filhos privados.
package compose

import (
	"io"
	"os"
	"testing"
)

const prefixoTrilhaCadeiaQA = "qa_cadeia_primeiro_pai "

func linhaTrilhaCadeiaQA(etapa string, ok bool) string {
	estado := "recusa="
	if ok {
		estado = "marco="
	}
	return prefixoTrilhaCadeiaQA + estado + etapa + "\n"
}

// A etapa é uma constante do ensaio, nunca um erro, valor ou saída de comando.
func registrarCadeiaQA(etapa string, ok bool) {
	_, _ = os.Stderr.WriteString(linhaTrilhaCadeiaQA(etapa, ok))
}

// Exige a etapa no filho sem publicar o erro que pode carregar dados do perímetro.
func exigirCadeiaQA(t *testing.T, etapa string, err error) {
	t.Helper()
	registrarCadeiaQA(etapa, err == nil)
	exigirEtapaPrimeiroPaiQA(t, etapa, err)
}

// Listas distintas: o custodiante não pode anunciar progresso da referência e
// vice-versa. Os logs não participam da admissão nem do protocolo de prova.
var etapasCustodianteCadeiaQA = []string{
	"custodiante_material.perimetro", "custodiante_material.quadro", "custodiante_material.montagens_leitura",
	"custodiante_material.cifra", "custodiante_material.catalogo", "custodiante_material.resposta",
}

func etapasCustodiaRodadaQA(acao string) []string {
	comuns := []string{"custodiante.perimetro", "custodiante.quadro", "custodiante.cofre"}
	switch acao {
	case "material":
		return append(comuns, etapasCustodianteCadeiaQA...)
	case "fixar":
		return append(comuns, "custodiante_fixacao.vinculo", "custodiante_fixacao.origem", "custodiante_fixacao.copia")
	case "terminal":
		return append(comuns, "custodiante_terminal.pedido", "custodiante_terminal.fonte", "custodiante_terminal.trava",
			"custodiante_terminal.journal", "custodiante_terminal.confirmacao", "custodiante_terminal.recibo")
	case "conferir":
		return append(comuns, "custodiante_consulta.pin")
	}
	return comuns
}

var etapasReferenciaCadeiaQA = []string{
	"referencia.perimetro", "referencia.emissor", "referencia.descritor", "referencia.quadro", "referencia.pedido",
	"referencia.adocao_oculta", "referencia.ler_genealogia", "referencia.genealogia", "referencia.engine", "referencia.pilha",
	"referencia.separacao", "referencia.plano", "referencia.marcador", "referencia.backup_chave",
	"referencia.backup_chaveiro", "referencia.backup_pin", "referencia.backup_dump", "referencia.backup_canal_chave",
	"referencia.backup_escrever_chave", "referencia.backup_cifra", "referencia.backup_saida", "referencia.backup_pin_final", "referencia.backup_agente",
	"referencia.testemunha", "referencia.vinculo_entrada", "referencia.lote_aditivo", "referencia.ddl_backup_independente",
	"referencia.ddl_pedido", "referencia.ddl_precondicoes", "referencia.ddl_intencao", "referencia.ddl_aplicacao",
	"referencia.catalogo_guarda", "referencia.catalogo_leitura", "referencia.emissao", "referencia.pos_ddl_intencao",
	"referencia.pos_ddl_marcador", "referencia.pos_troca_app", "referencia.pos_troca_cgroup_app",
	"referencia.pos_troca_cgroup_banco", "referencia.envelopes", "referencia.contexto_emissao",
	"referencia.adocao_oculta_final", "referencia.serializacao", "referencia.limpeza", "referencia.publicacao",
}

type filtroTrilhaCadeiaQA struct {
	saida     io.Writer
	pendentes map[string]bool
	linha     []byte
	limite    int
	descartar bool
}

func novaTrilhaFilhoCadeiaQA(saida io.Writer, etapas []string) *filtroTrilhaCadeiaQA {
	f := &filtroTrilhaCadeiaQA{saida: saida, pendentes: make(map[string]bool, 2*len(etapas))}
	for _, etapa := range etapas {
		for _, ok := range []bool{true, false} {
			linha := linhaTrilhaCadeiaQA(etapa, ok)
			f.pendentes[linha] = true
			f.limite = max(f.limite, len(linha))
		}
	}
	f.linha = make([]byte, 0, f.limite)
	return f
}

func (f *filtroTrilhaCadeiaQA) Write(p []byte) (int, error) {
	for _, b := range p {
		if !f.descartar {
			if len(f.linha) == f.limite {
				f.descartar = true
			} else {
				f.linha = append(f.linha, b)
			}
		}
		if b != '\n' {
			continue
		}
		if !f.descartar {
			if linha := string(f.linha); f.pendentes[linha] {
				delete(f.pendentes, linha)
				_, _ = io.WriteString(f.saida, linha)
			}
		}
		f.linha = f.linha[:0]
		f.descartar = false
	}
	return len(p), nil
}
