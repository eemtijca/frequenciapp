// Aplica um lote restrito e aprovado e confere o histórico Prisma na mesma sessão.
package migrador

import (
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observacao"
)

// Destino seleciona um cliente confiável e o socket privado do PostgreSQL.
// Os caminhos e seus ancestrais ficam sob controle do executor confiável.
type Destino struct {
	PSQL, Socket, Banco, Usuario string
	Porta                        int
	// A transição composta exige o pin vindo da prova administrativa. Sem
	// essa prova, o executor local fixa o socket privado do próprio ensaio.
	SocketEsperado observacao.SocketEsperado
}

// Identidade é a pinagem obtida fora do pedido candidato.
type Identidade struct {
	Cluster, Banco, BancoOID, Schema, SchemaOID, Usuario string
}

type Migracao struct{ Nome, SHA256 string }
type Arquivo struct{ Nome, SQL string }

// Aprovacao deve vir de autoridade independente dos arquivos candidatos.
type Aprovacao struct {
	Base, Alvo                   string
	Identidade                   Identidade
	ImpressaoBase, ImpressaoAlvo string
	Anteriores, Novas            []Migracao
	// BackupSHA256 vincula o pin do backup já conferido pelo supervisor à
	// transição exata. O migrador não valida o artefato nem a recuperação.
	BackupSHA256 string `json:",omitempty"`
}

// Marcador vincula a autorização efêmera à aprovação inteira. Não concede autorização.
func (a Aprovacao) Marcador() string {
	b, _ := json.Marshal(a)
	return "migrador-go-v1:" + base64.RawURLEncoding.EncodeToString(b)
}

// Pedido reúne as revisões observadas, a aprovação independente e o inventário
// fechado dos SQLs da imagem. Autorizacao é a raiz protegida do marcador efêmero.
type Pedido struct {
	Base, Alvo  string
	Aprovacao   Aprovacao
	Arquivos    []Arquivo
	Autorizacao *os.Root
	// Quando fornecido, vincula o marcador ao registro durável desta tentativa.
	IntencaoSHA256 string
}

func (p Pedido) Marcador() string {
	if p.IntencaoSHA256 == "" {
		return p.Aprovacao.Marcador()
	}
	return "intencao:" + p.IntencaoSHA256 + ":" + p.Aprovacao.Marcador()
}

type Estado string

const (
	SemCommit  Estado = "sem_commit"
	JaAplicado Estado = "ja_aplicado"
	Aplicado   Estado = "aplicado"
	Incerto    Estado = "incerto"
)

type Resultado struct {
	Estado    Estado
	Aplicadas int
}

var (
	ErrLote         = errors.New("Lote de migrações não corresponde à aprovação ou à política Go.")
	ErrDestino      = errors.New("Identidade protegida do PostgreSQL 17 não comprovada.")
	ErrHistorico    = errors.New("Histórico Prisma incompatível ou divergente do lote aprovado.")
	ErrImpressao    = errors.New("Impressão das tabelas divergente do lote aprovado.")
	ErrAutorizacao  = errors.New("Autorização de escrita ausente ou divergente.")
	ErrSessao       = errors.New("Sessão PostgreSQL indisponível ou interrompida.")
	ErrConcorrencia = errors.New("Escrita concorrente não concluída antes da conferência.")
)

// Executar aplica o lote em uma transação e não repete uma confirmação incerta.
func Executar(ctx context.Context, destino Destino, pedido Pedido) (Resultado, error) {
	if pedido.IntencaoSHA256 != "" {
		return Resultado{Estado: SemCommit}, ErrAutorizacao
	}
	return executar(ctx, destino, pedido, nil, false)
}

// ExecutarVinculado exige a guarda síncrona da intenção, depois do último
// exame do SQL e antes de enviar COMMIT na mesma sessão.
func ExecutarVinculado(ctx context.Context, destino Destino, pedido Pedido, conferir func(context.Context) error) (Resultado, error) {
	if pedido.IntencaoSHA256 == "" || conferir == nil {
		return Resultado{Estado: SemCommit}, ErrAutorizacao
	}
	return executar(ctx, destino, pedido, conferir, false)
}

// ExecutarAditivaVinculada executa a via aditiva somente com pin do backup,
// socket pinado, intenção, marcador efêmero e guarda síncrona. O supervisor
// comprova esses insumos fora do candidato, inclusive no ensaio de referência.
func ExecutarAditivaVinculada(ctx context.Context, destino Destino, pedido Pedido, conferir func(context.Context) error) (Resultado, error) {
	if !hashRE.MatchString(pedido.IntencaoSHA256) || conferir == nil {
		return Resultado{Estado: SemCommit}, ErrAutorizacao
	}
	if ctx == nil || ctx.Err() != nil {
		return Resultado{Estado: SemCommit}, ErrSessao
	}
	return executar(ctx, destino, pedido, conferir, true)
}

func copiarPedido(p Pedido) Pedido {
	// Fixar as strings validadas para não reabrir arquivos ou consultar os
	// slices do chamador depois de começar a operação.
	p.Arquivos = slices.Clone(p.Arquivos)
	p.Aprovacao.Anteriores = slices.Clone(p.Aprovacao.Anteriores)
	p.Aprovacao.Novas = slices.Clone(p.Aprovacao.Novas)
	return p
}

func executar(ctx context.Context, destino Destino, pedido Pedido, conferir func(context.Context) error, aditiva bool) (Resultado, error) {
	semCommit := Resultado{Estado: SemCommit}
	pedido = copiarPedido(pedido)
	a := pedido.Aprovacao
	var tabelas []string
	var e error
	if aditiva {
		tabelas, e = prepararAditiva(pedido)
	} else {
		tabelas, e = preparar(pedido)
	}
	if e != nil {
		return semCommit, e
	}
	if aditiva {
		if e := destinoAditivo(destino, a.Identidade); e != nil {
			return semCommit, e
		}
		if e := conferirMarcador(pedido); e != nil {
			return semCommit, e
		}
	}
	if destino.Banco != a.Identidade.Banco || destino.Usuario != a.Identidade.Usuario {
		return semCommit, ErrDestino
	}
	ctx, cancelar := context.WithTimeout(ctx, 2*time.Minute)
	defer cancelar()
	s, e := conectar(ctx, destino, a.Identidade)
	if e != nil {
		return semCommit, e
	}
	defer s.fechar()
	if e = s.confirmar(iniciar); e != nil {
		return semCommit, e
	}
	schema := a.Identidade.Schema
	qualificar := func(nome string) string { return id(schema) + "." + id(nome) }
	historico := qualificar("_prisma_migrations")
	if s.confirmar("LOCK TABLE ONLY "+historico+" IN SHARE ROW EXCLUSIVE MODE;") != nil {
		return semCommit, ErrHistorico
	}
	travarTabelas := func(nomes []string) error {
		qualificadas := make([]string, len(nomes))
		for i, nome := range nomes {
			qualificadas[i] = "ONLY " + qualificar(nome)
		}
		return s.confirmar("LOCK TABLE " + strings.Join(qualificadas, ", ") + " IN ACCESS EXCLUSIVE MODE;")
	}
	if travarTabelas(tabelas) != nil {
		return semCommit, ErrImpressao
	}
	transicao := !aditiva && a.pedeTransicao()
	if transicao && s.confirmar(`LOCK TABLE pg_catalog.pg_class, pg_catalog.pg_type IN SHARE MODE;`) != nil {
		return semCommit, ErrImpressao
	}
	if e = esperarEscritasAnteriores(ctx, s); e != nil {
		return semCommit, e
	}
	if !s.socketAtual(destino) {
		return semCommit, ErrDestino
	}
	if e = conferirIdentidade(s, a.Identidade); e != nil {
		return semCommit, e
	}
	completas := slices.Concat(a.Anteriores, a.Novas)
	registros, e := lerHistorico(s, historico, len(completas)+1)
	if e != nil {
		return semCommit, e
	}
	concluido := confereHistorico(registros, completas)
	if !concluido && !confereHistorico(registros, a.Anteriores) {
		return semCommit, ErrHistorico
	}
	esperada := a.ImpressaoBase
	if concluido {
		esperada = a.ImpressaoAlvo
		if transicao && travarTabelas([]string{"trabalho_eventos", "trabalhos"}) != nil {
			return semCommit, ErrImpressao
		}
	}
	imprimir := func(concluida bool) (string, error) {
		return imprimirLote(s, schema, tabelas, transicao, concluida)
	}
	impressao, e := imprimir(concluido)
	if e != nil || impressao != esperada {
		return semCommit, ErrImpressao
	}
	if concluido {
		if e = s.confirmar("ROLLBACK;"); e != nil {
			return semCommit, e
		}
		return Resultado{Estado: JaAplicado}, nil
	}
	if e = s.selecionarSchema(schema, tabelas); e != nil {
		return semCommit, e
	}
	if aditiva {
		if e = conferir(ctx); e != nil {
			return semCommit, e
		}
		if !s.socketAtual(destino) {
			return semCommit, ErrDestino
		}
		if e = ctx.Err(); e != nil {
			return semCommit, e
		}
	}
	if e = conferirMarcador(pedido); e != nil {
		return semCommit, e
	}
	for i, m := range a.Novas {
		// O cliente só interpreta SQL de controle fixo e hex. A execução dos
		// bytes classificados ocorre no servidor, sem metacomandos psql.
		sql := pedido.Arquivos[len(a.Anteriores)+i].SQL
		enviar := `DO $migrador$ BEGIN EXECUTE pg_catalog.convert_from(pg_catalog.decode('` + hex.EncodeToString([]byte(sql)) + `','hex'),'UTF8'); END $migrador$;`
		if e = s.confirmar(enviar + "\n" + inserirHistorico(historico, m)); e != nil {
			return semCommit, e
		}
	}
	if e = s.confirmar("SET LOCAL search_path = pg_catalog;"); e != nil {
		return semCommit, e
	}
	impressao, e = imprimir(true)
	if e != nil || impressao != a.ImpressaoAlvo {
		return semCommit, ErrImpressao
	}
	registros, e = lerHistorico(s, historico, len(completas)+1)
	if e != nil || !confereHistorico(registros, completas) {
		return semCommit, ErrHistorico
	}
	if e = ultimaGuarda(ctx, s, destino, pedido, conferir); e != nil {
		return semCommit, e
	}
	// A partir do envio de COMMIT, perder a resposta não prova ausência de escrita.
	if e = s.confirmar("COMMIT;"); e != nil {
		return Resultado{Estado: Incerto}, e
	}
	return Resultado{Estado: Aplicado, Aplicadas: len(a.Novas)}, nil
}

// transacao é a superfície mínima da sessão usada pela guarda final.
type transacao interface {
	socketAtual(Destino) bool
	confirmar(string) error
}

// ultimaGuarda executa o callback final, reconfere o socket, o marcador e o
// contexto e só devolve nil quando a transação pode ser confirmada. Qualquer
// recusa envia ROLLBACK na mesma sessão. O callback já pode conter a última
// leitura da autoridade, como na migração isolada.
func ultimaGuarda(ctx context.Context, s transacao, destino Destino, pedido Pedido, conferir func(context.Context) error) error {
	if conferir == nil {
		return nil
	}
	err := conferir(ctx)
	if err == nil && !s.socketAtual(destino) {
		err = ErrDestino
	}
	if err == nil {
		err = conferirMarcador(pedido)
	}
	if err == nil {
		err = ctx.Err()
	}
	if err != nil {
		return errors.Join(err, s.confirmar("ROLLBACK;"))
	}
	return nil
}
