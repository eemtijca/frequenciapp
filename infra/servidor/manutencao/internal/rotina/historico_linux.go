// Projeta o dia das tentativas do journal comum já conferido pelo motor.
package rotina

import (
	"context"
	"encoding/json"
	"io"
	"os"
	"syscall"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

var fortaleza, erroFuso = time.LoadLocation("America/Fortaleza")

func dia(t time.Time) string { return t.In(fortaleza).Format(time.DateOnly) }

// Chamado somente no preparo de ExecutarPreparado, sob o flock, depois que o
// leitor comum conferiu todas as intenções, seus desfechos e a ausência de
// pendência. Não há um contador paralelo. Uma tentativa de backup encerrada
// consome o dia, mesmo se manual ou encerrada sem efeito: o journal atualmente
// não distingue uma falha transitória de uma recusa definitiva.
func tentouHoje(ctx context.Context, caminho string, agora time.Time) (bool, error) {
	if erroFuso != nil {
		return false, execucao.ErrConfiguracao
	}
	r, err := os.OpenRoot(caminho)
	if err != nil {
		return false, execucao.ErrJournal
	}
	defer r.Close()
	dir, err := r.Open(".")
	if err != nil {
		return false, execucao.ErrJournal
	}
	defer dir.Close()
	const maxEntradas = 10001 // Limite do leitor do retrato comum, incluindo âncora.
	entradas, err := dir.ReadDir(maxEntradas + 1)
	if (err != nil && err != io.EOF) || len(entradas) > maxEntradas {
		return false, execucao.ErrJournal
	}
	hoje := dia(agora)
	tentou := false
	for _, entrada := range entradas {
		if err := ctx.Err(); err != nil {
			return false, err
		}
		if entrada.Name() == "ancora-qualificacao" {
			continue
		}
		if !entrada.IsDir() {
			return false, execucao.ErrJournal
		}
		t, err := projetarIntencao(r, entrada.Name())
		if err != nil || t.Em.IsZero() || t.Em.After(agora) {
			return false, execucao.ErrJournal
		}
		if t.Pedido.Acao == execucao.BackupBanco && dia(t.Em) == hoje {
			tentou = true
		}
	}
	return tentou, nil
}

type intencaoDoDia struct {
	Operacao string          `json:"operacao"`
	Pedido   execucao.Pedido `json:"pedido"`
	Em       time.Time       `json:"em"`
}

func projetarIntencao(r *os.Root, id string) (i intencaoDoDia, err error) {
	f, err := r.OpenFile(id+"/intencao.json", os.O_RDONLY|syscall.O_NONBLOCK|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return i, execucao.ErrJournal
	}
	defer f.Close()
	info, err := f.Stat()
	const maxRegistro = 4096
	if err != nil || info.Mode() != 0600 || info.Size() < 1 || info.Size() > maxRegistro {
		return i, execucao.ErrJournal
	}
	b, err := io.ReadAll(io.LimitReader(f, maxRegistro+1))
	if err != nil || int64(len(b)) != info.Size() || json.Unmarshal(b, &i) != nil || i.Operacao != id || i.Pedido.Acao == "" {
		return i, execucao.ErrJournal
	}
	return i, nil
}
