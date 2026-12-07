// Despacha a rotina one-shot sem delegar ao operador a autoridade de adoção.
package lancador

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"regexp"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/adocao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/agenda"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/catalogo"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

const raizAdministrativa = "/etc/frequenciapp/manutencao-go"

type resposta struct {
	Versao        int             `json:"versao"`
	Resultado     string          `json:"resultado"`
	Journal       *retratoJournal `json:"journal,omitempty"`
	Conjunto      *copia.Conjunto `json:"conjunto,omitempty"`
	RetencaoLocal string          `json:"retencaoLocal,omitempty"`
	Atualizacao   *retratoCiclo   `json:"atualizacao,omitempty"`
}

type retratoJournal struct {
	Encerradas int  `json:"encerradas"`
	Pendente   bool `json:"pendente"`
}

// Executar é a entrada estável. Nenhum argumento ou valor do ambiente escolhe
// outra raiz, troca a identidade administrativa ou habilita um verificador.
func Executar(ctx context.Context, args []string, saida io.Writer) int {
	// Não há emissor/verificador de revogação conectado para a instalação real.
	return executar(ctx, args, saida, fonte{raizAdministrativa, 0}, nil)
}

type operacao struct {
	modo        rotina.Modo
	atualizar   bool
	restauracao pedidoRestauracao
	reterLegado bool
}

// A seleção é provisionada pelo supervisor confiável, fora da release e da
// configuração do operador. Sob as duas travas, conferir deve vincular o
// manifesto exato, a operação e a adoção efetiva, incluindo continuidade do
// journal e revogação persistente dos escritores legados e seus processos.
// Diagnóstico da geração e provedores de restauração e retenção não substituem
// essa prova independente, somente leitura.
type autoridade struct {
	selecao        *geracoes.Supervisor
	conferir       func(context.Context, geracoes.Manifesto, operacao, rotina.Adocao) error
	backupAgendado *adocao.VerificadorBackup
	dropbox        *espelho.Dropbox
	custodiante    rotina.CustodianteCatalogo
	restauracao    origemRestauracao
	retencao       consultarRetencao
	ciclo          *cicloProtegido
	expurgoLegado  *retencaoLegadaProtegida
}

func executar(ctx context.Context, args []string, saida io.Writer, f fonte, prova *autoridade) int {
	return executarConfig(ctx, args, saida, f, prova, nil)
}

func executarConfig(ctx context.Context, args []string, saida io.Writer, f fonte, prova *autoridade, c *configuracao) int {
	r, codigo := decidir(ctx, args, f, prova, c)
	return responder(saida, r, codigo)
}

func responder(saida io.Writer, r resposta, codigo int) int {
	r.Versao = 1
	if json.NewEncoder(saida).Encode(r) != nil {
		return 3
	}
	return codigo
}

var nomeConjunto = regexp.MustCompile(`^frequenciapp-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}$`)

func decidir(ctx context.Context, args []string, f fonte, prova *autoridade, c *configuracao) (resposta, int) {
	status := len(args) == 1 && args[0] == "status"
	var op operacao
	if len(args) == 2 && (args[0] == "backup" || args[0] == "atualizar") {
		op.modo = rotina.Modo(args[1])
		op.atualizar = args[0] == "atualizar"
	}
	if len(args) == 4 && args[0] == "restaurar" && (args[1] == "local" || args[1] == "legado") && nomeConjunto.MatchString(args[2]) && hexSHA256.MatchString(args[3]) {
		op.restauracao = pedidoRestauracao{args[1], copia.Conjunto{Base: args[2], ReciboSHA256: args[3]}}
	}
	if !status && op.restauracao.formato == "" && op.modo != rotina.Manual && op.modo != rotina.Agendado {
		return resposta{Resultado: "comando_invalido"}, 2
	}
	return decidirOperacao(ctx, f, prova, status, op, c)
}

// Entrada tipada do supervisor. A CLI não constrói o pedido de expurgo plano.
func decidirOperacao(ctx context.Context, f fonte, prova *autoridade, status bool, op operacao, configuracaoCarregada *configuracao) (resposta, int) {
	if ctx.Err() != nil {
		return resposta{Resultado: "cancelado"}, 3
	}
	if os.Getuid() != int(f.uid) || os.Geteuid() != int(f.uid) {
		return resposta{Resultado: "identidade_administrativa_recusada"}, 3
	}
	var c configuracao
	if configuracaoCarregada != nil {
		c = *configuracaoCarregada
	} else {
		var err error
		c, err = f.carregar()
		if err != nil {
			return resposta{Resultado: "configuracao_recusada"}, 3
		}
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
		r := resposta{Resultado: "retrato_sem_autoridade", Journal: &retratoJournal{j.Encerradas, j.Pendente != ""}}
		if j.Pendente != "" {
			r.Resultado = "pendencia_sem_autoridade"
			return r, 3
		}
		return r, 0
	}
	if !prova.admite(op) || os.Getenv("ZONEINFO") != "" {
		// A base IANA é carregada antes de main. Uma seleção de dados do
		// chamador nunca pode definir a janela de escrita.
		return resposta{Resultado: "autoridade_nao_comprovada"}, 3
	}
	if op.reterLegado && (a.Pausada || prova.expurgoLegado == nil) {
		return resposta{Resultado: "autoridade_nao_comprovada"}, 3
	}
	if op.atualizar {
		// O coordenador já mantém a seleção trancada durante todo o ciclo.
		return despacharCiclo(ctx, f, c, prova, op)
	}
	var r resposta
	var codigo int
	// A trava de seleção envolve todo o despacho, inclusive a retenção após
	// readquirir a trava operacional. A release nunca recebe a operação.
	err := prova.selecao.SobAtivaDiagnosticada(ctx, func(ctx context.Context, m geracoes.Manifesto) error {
		r, codigo = despachar(ctx, f, c, prova, m, op)
		return nil
	})
	if err == nil {
		return r, codigo
	}
	return falhaSelecao(ctx, err)
}

func falhaSelecao(ctx context.Context, err error) (resposta, int) {
	switch {
	case ctx.Err() != nil:
		return resposta{Resultado: "cancelado"}, 3
	case errors.Is(err, geracoes.ErrProva):
		// A sonda pode citar ErrOcupado sem que o flock da seleção esteja ocupado.
		return resposta{Resultado: "geracao_nao_verificada"}, 3
	case errors.Is(err, geracoes.ErrOcupado):
		return resposta{Resultado: "selecao_ocupada"}, 3
	default:
		return resposta{Resultado: "geracao_nao_verificada"}, 3
	}
}

func despachar(ctx context.Context, f fonte, c configuracao, prova *autoridade, m geracoes.Manifesto, op operacao) (resposta, int) {
	a, pedido := c.adocao(), op.restauracao
	if prova.backupAgendado != nil {
		a.InsumosSHA256 = insumosBackupAgendado(m, c, a)
	}
	if cliente, ok := prova.custodiante.(*catalogo.Cliente); ok {
		cliente.DefinirPlano(rotina.DigestPlanoBackup(a, op.modo))
	}
	if op.reterLegado {
		return despacharRetencaoLegada(ctx, f, c, prova, m, op)
	}
	conferir := func(ctx context.Context, observada rotina.Adocao) error {
		if observada != a || ctx.Err() != nil || !f.revalidar(c, pedido.formato != "") {
			return rotina.ErrAutoridade
		}
		if prova.dropbox != nil && !prova.dropbox.ConfereAdocao(a.Dropbox) {
			return rotina.ErrAutoridade
		}
		if err := prova.conferirDespacho(ctx, m, op, c, a); err != nil || !f.revalidar(c, pedido.formato != "") {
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
	retencao := prova.retencao
	if prova.backupAgendado != nil {
		retencao = nil // A decisão de corte só cobre o backup agendado, nunca o expurgo.
	}
	var r rotina.Resultado
	var err error
	if prova.dropbox != nil {
		r, err = rotina.ExecutarComDropboxCustodiado(ctx, op.modo, a, conferir, prova.dropbox, prova.custodiante)
	} else {
		r, err = executarBackup(ctx, op.modo, a, conferir, c.pinos.Recursos["copia"], retencao)
	}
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
		} else if retencao != nil {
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
