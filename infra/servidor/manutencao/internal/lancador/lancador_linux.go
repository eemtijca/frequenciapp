// Despacha a rotina one-shot sem delegar ao operador a autoridade de adoção.
package lancador

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"regexp"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/agenda"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

const raizAdministrativa = "/etc/frequenciapp/manutencao-go"

type resposta struct {
	Versao        int             `json:"versao"`
	Resultado     string          `json:"resultado"`
	Journal       *retrato        `json:"journal,omitempty"`
	Conjunto      *copia.Conjunto `json:"conjunto,omitempty"`
	RetencaoLocal string          `json:"retencaoLocal,omitempty"`
}

type retrato struct {
	Encerradas int  `json:"encerradas"`
	Pendente   bool `json:"pendente"`
}

// Executar é a entrada estável. Nenhum argumento ou valor do ambiente escolhe
// outra raiz, troca a identidade administrativa ou habilita um verificador.
func Executar(ctx context.Context, args []string, saida io.Writer) int {
	// Não há emissor/verificador de revogação conectado para a instalação real.
	return executar(ctx, args, saida, fonte{raizAdministrativa, 0}, nil)
}

// O verificador independente, somente leitura, deve vincular a revisão à
// instalação efetiva, à continuidade do journal e à revogação persistente
// dos escritores legados, incluindo filhos ativos e marcadores pendentes.
// As capacidades adicionais também exigem fontes independentes. Nenhum
// argumento, variável, recibo ou perfil é um verificador.
type autoridade struct {
	conferir    rotina.ConferirAdocao
	restauracao origemRestauracao
	retencao    consultarRetencao
}

func executar(ctx context.Context, args []string, saida io.Writer, f fonte, prova *autoridade) int {
	r, codigo := decidir(ctx, args, f, prova)
	r.Versao = 1
	if json.NewEncoder(saida).Encode(r) != nil {
		return 3
	}
	return codigo
}

var nomeConjunto = regexp.MustCompile(`^frequenciapp-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}$`)

func decidir(ctx context.Context, args []string, f fonte, prova *autoridade) (resposta, int) {
	status := len(args) == 1 && args[0] == "status"
	var modo rotina.Modo
	var pedido pedidoRestauracao
	if len(args) == 2 && args[0] == "backup" {
		modo = rotina.Modo(args[1])
	}
	if len(args) == 4 && args[0] == "restaurar" && (args[1] == "local" || args[1] == "legado") && nomeConjunto.MatchString(args[2]) && hexSHA256.MatchString(args[3]) {
		pedido = pedidoRestauracao{args[1], copia.Conjunto{Base: args[2], ReciboSHA256: args[3]}}
	}
	if !status && pedido.formato == "" && modo != rotina.Manual && modo != rotina.Agendado {
		return resposta{Resultado: "comando_invalido"}, 2
	}
	if ctx.Err() != nil {
		return resposta{Resultado: "cancelado"}, 3
	}
	if os.Getuid() != int(f.uid) || os.Geteuid() != int(f.uid) {
		return resposta{Resultado: "identidade_administrativa_recusada"}, 3
	}
	c, err := f.carregar()
	if err != nil {
		return resposta{Resultado: "configuracao_recusada"}, 3
	}
	a := c.adocao()
	if status {
		// Um retrato válido não prova continuidade, quiescência nem ausência
		// de uma escrita concorrente. A leitura não toma a trava operacional.
		if !c.confereRecurso("journal", f.uid) {
			return resposta{Resultado: "journal_nao_verificado"}, 3
		}
		j, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, a.AncoraQualificacaoSHA256)
		if err != nil || !c.confereRecurso("journal", f.uid) {
			return resposta{Resultado: "journal_nao_verificado"}, 3
		}
		r := resposta{Resultado: "retrato_sem_autoridade", Journal: &retrato{j.Encerradas, j.Pendente != ""}}
		if j.Pendente != "" {
			r.Resultado = "pendencia_sem_autoridade"
			return r, 3
		}
		return r, 0
	}
	if prova == nil || prova.conferir == nil || os.Getenv("ZONEINFO") != "" {
		// A base IANA é carregada antes de main. Uma seleção de dados do
		// chamador nunca pode definir a janela de escrita.
		return resposta{Resultado: "autoridade_nao_comprovada"}, 3
	}
	conferir := func(ctx context.Context, observada rotina.Adocao) error {
		if observada != a || ctx.Err() != nil || !f.revalidar(c, pedido.formato != "") {
			return rotina.ErrAutoridade
		}
		if err := prova.conferir(ctx, a); err != nil || !f.revalidar(c, pedido.formato != "") {
			return rotina.ErrAutoridade
		}
		return ctx.Err()
	}
	if pedido.formato != "" {
		if err := restaurar(ctx, pedido, a, conferir, prova.restauracao); err != nil {
			return respostaDaFalha(err), 3
		}
		return resposta{Resultado: "restauracao_confirmada"}, 0
	}
	r, err := executarBackup(ctx, modo, a, conferir, c.pinos.Recursos["copia"], prova.retencao)
	if errors.Is(err, rotina.ErrRetencaoLocal) {
		return resposta{Resultado: "backup_confirmado_retencao_nao_confirmada", Conjunto: &r.Conjunto, RetencaoLocal: respostaDaFalha(err).Resultado}, 3
	}
	if err != nil {
		return respostaDaFalha(err), 3
	}
	if r.Conjunto.Base != "" {
		s := resposta{Resultado: "backup_confirmado", Conjunto: &r.Conjunto}
		if r.RetencaoLocal != nil {
			s.RetencaoLocal = "confirmada"
		} else if prova.retencao != nil {
			s.RetencaoLocal = "sem_candidato"
		}
		return s, 0
	}
	if r.Decisao == agenda.ForaDaJanela || r.Decisao == agenda.Encerrada || r.Decisao == agenda.Aguardar {
		return resposta{Resultado: string(r.Decisao)}, 0
	}
	return resposta{Resultado: "operacao_recusada"}, 3
}

func respostaDaFalha(err error) resposta {
	switch {
	case errors.Is(err, execucao.ErrIncerta):
		return resposta{Resultado: "operacao_incerta"}
	case errors.Is(err, execucao.ErrOcupado):
		return resposta{Resultado: "trava_ocupada"}
	case errors.Is(err, execucao.ErrLegado) || errors.Is(err, rotina.ErrAutoridade):
		return resposta{Resultado: "autoridade_nao_comprovada"}
	default:
		return resposta{Resultado: "operacao_recusada"}
	}
}
