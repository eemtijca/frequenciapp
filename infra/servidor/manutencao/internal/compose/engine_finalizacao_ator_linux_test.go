//go:build integration

// Separa a drenagem da instância, o terminal durável e a limpeza da adoção DDL.
package compose

import (
	"context"
	"sync"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/custodia"
)

// O inventário inteiro vem do supervisor, sem filtros por nome ou rótulo
// que ocultem órfãos. O volume local não tem ID próprio na API do Engine:
// o inventário fixa o nome e o inode do ponto de montagem na instância.
type inventarioPartidaPrimeiroPaiQA struct {
	Engine, App, Banco, Rede, Volume string
	PinoVolume                       pinoAtorPrimeiroPaiQA
}

func (i inventarioPartidaPrimeiroPaiQA) valido() bool {
	return i.Engine != "" && hashValido.MatchString(i.App) && hashValido.MatchString(i.Banco) &&
		i.App != i.Banco && hashValido.MatchString(i.Rede) && i.Volume == volumeQA && i.PinoVolume.Ino != 0
}

type vinculoFinalizacaoPrimeiroPaiQA struct {
	Operacao, IntencaoSHA256 string
	Inventario               inventarioPartidaPrimeiroPaiQA
}

// As três inspeções pertencem ao provisionador, não ao ator. Terminal deve
// chamar Custodia.ConfirmarTerminal com o leitor canônico e o digest recebido
// da partida. Descartar só retira o armazenamento isolado esperado; não envia
// comandos ao Engine nem remove journal, trava ou cofre. Resíduos relê todas
// as projeções do perímetro pelo proprietário, não pelo daemon já encerrado.
type finalizacaoPartidaPrimeiroPaiQA struct {
	partida   *partidaRetidaQA
	perimetro *perimetroPartidaPrimeiroPaiQA
	plano     string
	marcar    func(string)
	// Admite a leitura terminal sem devolver a descrição externa.
	admitirTerminal func(context.Context) error
	// Vinculo devolve a operação identificada na admissão e o inventário
	// fixado pela observação independente do alvo, antes da releitura final.
	vinculo    func(context.Context) (vinculoFinalizacaoPrimeiroPaiQA, error)
	inventario func(context.Context) (inventarioPartidaPrimeiroPaiQA, error)
	terminal   func(context.Context, string, string) (custodia.ReciboTerminal, error)
	descartar  func(context.Context, inventarioPartidaPrimeiroPaiQA) error
	residuos   func(context.Context) ([]string, error)
}

func (f finalizacaoPartidaPrimeiroPaiQA) marco(m string) {
	if f.marcar != nil {
		f.marcar(m)
	}
}

// Adaptador do provisionador para executarAtorAdocaoQA. O mesmo objeto de
// retenção é usado por conferirPartida, partir e este finalizador. Todos os
// produtores locais (inclusive o broker) já foram recolhidos pelo chamador.
func (f finalizacaoPartidaPrimeiroPaiQA) finalizador() finalizarAdocaoPrimeiroPaiQA {
	if f.partida == nil || f.perimetro == nil || !hashValido.MatchString(f.plano) ||
		f.admitirTerminal == nil || f.vinculo == nil || f.inventario == nil || f.terminal == nil || f.descartar == nil || f.residuos == nil {
		return finalizarAdocaoPrimeiroPaiQA{}
	}
	var mu sync.Mutex
	var iniciou bool
	var autorizada inventarioPartidaPrimeiroPaiQA
	return finalizarAdocaoPrimeiroPaiQA{
		conferir: func(ctx context.Context, intencao string) error {
			mu.Lock()
			defer mu.Unlock()
			if iniciou {
				return errAtorPrimeiroPaiQA
			}
			iniciou = true
			var err error
			autorizada, err = f.confirmar(ctx, intencao)
			return err
		},
		limpar: func(ctx context.Context) error {
			mu.Lock()
			defer mu.Unlock()
			if !autorizada.valido() {
				return errAtorPrimeiroPaiQA
			}
			ids := autorizada
			autorizada = inventarioPartidaPrimeiroPaiQA{}
			if ctx.Err() != nil || !f.partida.travada() || f.descartar(ctx, ids) != nil || ctx.Err() != nil {
				f.marco("descarte-do-armazenamento-nao-confirmado")
				return errAtorPrimeiroPaiQA
			}
			restaram, err := f.residuos(ctx)
			if err != nil || len(restaram) != 0 || ctx.Err() != nil {
				f.marco("ausencia-de-residuos-nao-confirmada")
				return errAtorPrimeiroPaiQA
			}
			f.marco("descarte-sem-residuos-confirmado")
			return nil
		},
	}
}

func (f finalizacaoPartidaPrimeiroPaiQA) confirmar(ctx context.Context, intencao string) (inventarioPartidaPrimeiroPaiQA, error) {
	var zero inventarioPartidaPrimeiroPaiQA
	if ctx == nil || !hashValido.MatchString(intencao) || !f.partida.travada() || !f.partida.clienteConcluiu || f.perimetro.conferir(ctx) != nil {
		f.marco("precondicoes-da-finalizacao-nao-confirmadas")
		return zero, errAtorPrimeiroPaiQA
	}
	v, err := f.vinculo(ctx)
	if err != nil || !nomeOperacaoAtorQA.MatchString(v.Operacao) || v.IntencaoSHA256 != intencao || !v.Inventario.valido() || ctx.Err() != nil {
		f.marco("vinculo-terminal-nao-confirmado")
		return zero, errAtorPrimeiroPaiQA
	}
	atual, err := f.inventario(ctx)
	if err != nil || atual != v.Inventario {
		f.marco("inventario-final-nao-confirmado")
		return zero, errAtorPrimeiroPaiQA
	}
	if f.perimetro.conferir(ctx) != nil || f.perimetro.comprovarParada(ctx) != nil {
		f.marco("parada-do-engine-nao-confirmada")
		return zero, errAtorPrimeiroPaiQA
	}
	f.marco("parada-do-engine-confirmada")
	// O custodiante usa a própria descrição retida. O ACK não libera a trava.
	if ctx.Err() != nil || !f.partida.travada() || f.admitirTerminal(ctx) != nil || ctx.Err() != nil || !f.partida.travada() {
		f.marco("custodia-terminal-nao-admitida")
		return zero, errTerminalPrimeiroPaiQA
	}
	r, err := f.terminal(ctx, v.Operacao, intencao)
	if err != nil || ctx.Err() != nil || !f.partida.travada() || r.Operacao != v.Operacao || r.PlanoSHA256 != f.plano || !hashValido.MatchString(r.RegistroSHA256) ||
		r.Desfecho.IntencaoSHA256 != intencao || r.Desfecho.Situacao != "aplicado" || !hashValido.MatchString(r.Desfecho.ProvaSHA256) {
		f.marco("recibo-terminal-nao-confirmado")
		return zero, errTerminalPrimeiroPaiQA
	}
	f.marco("recibo-terminal-confirmado")
	return atual, nil
}
