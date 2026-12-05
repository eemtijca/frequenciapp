// Encaminha apenas a retenção local adotada, depois de um backup confirmado.
package lancador

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"syscall"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retencao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

type estadoRetencao struct {
	Politica retencao.Politica
	Catalogo retencao.Catalogo
	Pins     retencao.Pins
}

// A consulta usa somente fonte independente, sob a trava comum. Deve retornar
// a mesma política, catálogo e inventário completo de pins enquanto vigentes.
// O backup informado é evidência recém-confirmada, não uma listagem do disco.
type consultarRetencao func(context.Context, rotina.Adocao, rotina.BackupConfirmado) (estadoRetencao, error)

func executarBackup(ctx context.Context, modo rotina.Modo, a rotina.Adocao, conferir rotina.ConferirAdocao, pin pino, consultar consultarRetencao) (rotina.Resultado, error) {
	if consultar == nil {
		return rotina.Executar(ctx, modo, a, conferir)
	}
	var raiz *os.Root
	defer func() {
		if raiz != nil {
			_ = raiz.Close()
		}
	}()
	var backup rotina.BackupConfirmado
	var selado []byte
	ler := func(ctx context.Context, a rotina.Adocao) ([]byte, error) {
		e, err := consultar(ctx, a, backup)
		if err != nil {
			return nil, rotina.ErrAutoridade
		}
		// O motor usa o relógio local na observação, não um instante da prova.
		e.Politica.Agora = time.Time{}
		return json.Marshal(e)
	}
	return rotina.ExecutarComRetencaoLocal(ctx, modo, a, func(ctx context.Context, a rotina.Adocao) error {
		if selado != nil {
			atual, err := ler(ctx, a)
			if err != nil || !bytes.Equal(atual, selado) {
				return rotina.ErrAutoridade
			}
		}
		return conferir(ctx, a)
	}, nil, func(ctx context.Context, a rotina.Adocao, confirmado rotina.BackupConfirmado) (rotina.EstadoRetencaoLocal, error) {
		var estado estadoRetencao
		backup = confirmado
		dados, err := ler(ctx, a)
		if err != nil || json.Unmarshal(dados, &estado) != nil {
			return rotina.EstadoRetencaoLocal{}, rotina.ErrAutoridade
		}
		raiz, err = os.OpenRoot(a.DiretorioCopia)
		if err != nil {
			return rotina.EstadoRetencaoLocal{}, rotina.ErrAutoridade
		}
		info, err := raiz.Stat(".")
		if err != nil {
			return rotina.EstadoRetencaoLocal{}, rotina.ErrAutoridade
		}
		st, ok := info.Sys().(*syscall.Stat_t)
		if !ok || identidade(*st) != pin || conferir(ctx, a) != nil {
			return rotina.EstadoRetencaoLocal{}, rotina.ErrAutoridade
		}
		// A cópia desacopla o plano de ponteiros e slices da fonte consultada.
		selado = dados
		return rotina.EstadoRetencaoLocal{Armazenamento: raiz, Politica: estado.Politica, Catalogo: estado.Catalogo, Pins: estado.Pins}, nil
	})
}
