// Confirma no cofre o desfecho exato lido do journal, sem liberar o backup.
package custodiadigital

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"syscall"
	"unsafe"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/limites"
)

// ReciboTerminal vincula o desfecho aplicado aos bytes exatos do journal. Não
// é uma autorização, nem substitui a leitura protegida numa nova confirmação.
type ReciboTerminal struct {
	Operacao, PlanoSHA256, RegistroSHA256 string
	Desfecho                              Desfecho
}

func (r ReciboTerminal) valido(v Vinculo) bool {
	return operacaoTerminal.MatchString(r.Operacao) && padraoHash.MatchString(r.PlanoSHA256) && padraoHash.MatchString(r.RegistroSHA256) &&
		r.Desfecho.valido(v) && r.Desfecho.Situacao == "aplicado"
}

// ConfirmarTerminal não recebe um veredito do executor. O custodiante usa o
// leitor configurado independentemente e relê a cópia a cada confirmação.
// A ordem é trava operacional, raiz do cofre e slot exclusivo. A mesma
// confirmação retorna o mesmo recibo, sem substituir arquivo ou liberar pin.
func (c *Custodia) ConfirmarTerminal(ctx context.Context, leitor *execucao.LeitorTerminal, v Vinculo, operacao, planoSHA256 string) (ReciboTerminal, error) {
	if c == nil || c.raiz == nil || !v.valido() {
		return ReciboTerminal{}, erroVinculo
	}
	var recibo ReciboTerminal
	err := leitor.ComTerminal(ctx, operacao, planoSHA256, v.IntencaoSHA256, func(fim execucao.Terminal) error {
		t := fim.Tentativa
		if t.Alvo != v.Alvo || t.Backup.Base != v.Manifesto.Base || t.Backup.ReciboSHA256 != v.ReciboSHA256 ||
			t.Backup.DumpSHA256 != v.Manifesto.Membros[0].SHA256 {
			return erroVinculo
		}
		d := Desfecho{t.IntencaoSHA256, string(fim.Evidencia.Desfecho), fim.Evidencia.ProvaSHA256}
		return c.comPasta(v, syscall.LOCK_EX, func(pasta *os.Root, ficha *os.File) error {
			if _, err := pasta.Lstat("." + nomeConclusao); !errors.Is(err, os.ErrNotExist) {
				return erroCustodia // Um resíduo do formato anterior exige conciliação externa.
			}
			e, err := consultar(pasta, ficha, v, false)
			if err != nil {
				return err
			}
			if err := ctx.Err(); err != nil {
				return err
			}
			r := ReciboTerminal{t.Operacao, t.Pedido.PlanoSHA256, fim.RegistroSHA256, d}
			if e.Desfecho != nil {
				if e.Terminal == nil || *e.Terminal != r {
					return erroCustodia
				}
			} else if err := publicarTerminal(pasta, ficha, registro{Versao: 2, Vinculo: v, Terminal: &r}); err != nil {
				return err
			}
			recibo = r
			return nil
		})
	})
	return recibo, err
}

// Linux publica um inode anônimo já sincronizado em um único link exclusivo.
// Sem nome temporário, SIGKILL antes do link não deixa resíduo. Depois dele,
// consultar relê o registro e sincroniza o diretório antes de confirmar.
func publicarTerminal(pasta *os.Root, ficha *os.File, r registro) error {
	b, err := json.Marshal(r)
	if err != nil || int64(len(b)) > limites.Recibo {
		return erroCustodia
	}
	const oTmpfile = 0x400000 | syscall.O_DIRECTORY
	f, err := pasta.OpenFile(".", os.O_WRONLY|oTmpfile, 0600)
	if err != nil {
		return erroCustodia
	}
	defer f.Close()
	if _, err := f.Write(b); err != nil || f.Chmod(0600) != nil || f.Sync() != nil ||
		ligarTerminal(f, ficha) != nil || ficha.Sync() != nil {
		return erroCustodia
	}
	return nil
}

func ligarTerminal(f, ficha *os.File) error {
	// AT_SYMLINK_FOLLOW em /proc/self/fd não exige CAP_DAC_READ_SEARCH.
	// A origem é absoluta; o descritor de destino fixa o slot sob flock.
	const atSymlinkFollow = 0x400
	origem, err := syscall.BytePtrFromString(fmt.Sprintf("/proc/self/fd/%d", f.Fd()))
	if err != nil {
		return err
	}
	destino, err := syscall.BytePtrFromString(nomeConclusao)
	if err != nil {
		return err
	}
	_, _, errno := syscall.Syscall6(syscall.SYS_LINKAT, ficha.Fd(), uintptr(unsafe.Pointer(origem)),
		ficha.Fd(), uintptr(unsafe.Pointer(destino)), atSymlinkFollow, 0)
	if errno != 0 {
		return errno
	}
	return nil
}

func decodificarConclusao(b []byte, v Vinculo) (Estado, error) {
	var r registro
	if json.Unmarshal(b, &r) != nil {
		return Estado{}, erroCustodia
	}
	var e Estado
	esperado := registro{Versao: r.Versao, Vinculo: v}
	switch r.Versao {
	case 1: // Compatibilidade de leitura; não qualifica como recibo terminal.
		if r.Desfecho == nil || !r.Desfecho.valido(v) {
			return e, erroCustodia
		}
		esperado.Desfecho, e.Desfecho = r.Desfecho, r.Desfecho
	case 2:
		if r.Terminal == nil || !r.Terminal.valido(v) {
			return e, erroCustodia
		}
		esperado.Terminal, e.Terminal, e.Desfecho = r.Terminal, r.Terminal, &r.Terminal.Desfecho
	default:
		return e, erroCustodia
	}
	if canonico, err := json.Marshal(esperado); err != nil || !bytes.Equal(b, canonico) {
		return Estado{}, erroCustodia
	}
	return e, nil
}
