// Acopla o expurgo local opcional ao backup já concluído pela rotina.
package rotina

import (
	"context"
	"errors"
	"os"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retencao"
)

// ErrRetencaoLocal não invalida o backup já confirmado no resultado.
var ErrRetencaoLocal = errors.New("retenção local não confirmada após o backup")

type BackupConfirmado struct {
	Conjunto  copia.Conjunto
	Evidencia execucao.Evidencia
}

type EstadoRetencaoLocal struct {
	Armazenamento *os.Root
	Politica      retencao.Politica
	Catalogo      retencao.Catalogo
	Pins          retencao.Pins
}

// ConsultarRetencaoLocal lê a autoridade protegida após os gates do journal,
// sob a trava comum. Deve vincular a adoção vigente ao descritor da cópia, à
// política, aos recibos confirmados (inclusive o backup informado) e a todos
// os pins e ponteiros. Não deriva catálogo ou pins do armazenamento local.
// O descritor e o estado retornados devem permanecer estáveis e válidos
// até o retorno da rotina. ConferirAdocao deve revalidar a mesma autoridade.
type ConsultarRetencaoLocal func(context.Context, Adocao, BackupConfirmado) (EstadoRetencaoLocal, error)

// ExecutarComRetencaoLocal habilita a retenção apenas com uma fonte explícita
// de autoridade. Dropbox não nulo exige concluir o espelho antes da retenção.
// Não aceita uma chamada só de expurgo nem repete a operação após incerteza.
func ExecutarComRetencaoLocal(ctx context.Context, modo Modo, a Adocao, conferir ConferirAdocao, d *espelho.Dropbox,
	consultar ConsultarRetencaoLocal) (Resultado, error) {
	if consultar == nil {
		return Resultado{}, ErrAutoridade
	}
	return executar(ctx, modo, a, conferir, d, consultar, nil, nil)
}

func reterAposBackup(ctx context.Context, motor *execucao.Motor, a Adocao, validar func(context.Context) error,
	consultar ConsultarRetencaoLocal, backup BackupConfirmado) (execucao.Evidencia, error) {
	// Reentra pelo mesmo motor após o desfecho durável. Ele readquire o mesmo
	// inode e confere o journal atual antes da consulta; não há flock aninhado.
	return retencao.ExecutarLocal(ctx, motor, a.Alvo, func(ctx context.Context) (retencao.EstadoLocal, error) {
		if a.Pausada {
			return retencao.EstadoLocal{}, ErrAutoridade
		}
		e, err := consultar(ctx, a, backup)
		// O destino remoto não faz parte do recibo v1 local, mesmo com espelho.
		escopo := retencao.Escopo{Alvo: "url-cluster-" + a.Banco.Cluster, Banco: a.Banco.Nome, Schema: a.Schema}
		if err != nil || e.Armazenamento == nil || e.Armazenamento.Name() != a.DiretorioCopia || e.Politica.Escopo != escopo {
			return retencao.EstadoLocal{}, ErrAutoridade
		}
		return retencao.EstadoLocal{
			AlvoOperacional: a.Alvo, Armazenamento: e.Armazenamento, Politica: e.Politica, Catalogo: e.Catalogo, Pins: e.Pins,
			Preservar:        retencao.ReferenciaLocal{Base: backup.Conjunto.Base, ReciboSHA256: backup.Conjunto.ReciboSHA256},
			ConferirVigencia: validar,
		}, nil
	})
}
