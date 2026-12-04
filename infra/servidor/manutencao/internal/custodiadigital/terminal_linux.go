// Confirma no cofre o desfecho exato lido do journal, sem liberar o backup.
package custodiadigital

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"syscall"
	"unsafe"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/custodiapin"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

// ConfirmarTerminal não recebe um veredito do executor. O custodiante usa o
// leitor configurado independentemente e relê a cópia a cada confirmação.
// A ordem é trava operacional, raiz do cofre e slot exclusivo. A mesma
// confirmação retorna o mesmo recibo, sem substituir arquivo ou liberar pin.
func (c *Custodia) ConfirmarTerminal(ctx context.Context, leitor *execucao.LeitorTerminal, v Vinculo, operacao, planoSHA256 string) (ReciboTerminal, error) {
	return c.confirmarTerminal(ctx, v, operacao, planoSHA256, leitor.ComTerminal)
}

func (c *Custodia) confirmarTerminal(ctx context.Context, v Vinculo, operacao, planoSHA256 string,
	ler func(context.Context, string, string, string, func(execucao.Terminal) error) error) (ReciboTerminal, error) {
	if c == nil || c.raiz == nil || !v.Valido() {
		return ReciboTerminal{}, custodiapin.ErrVinculo
	}
	var recibo ReciboTerminal
	err := ler(ctx, operacao, planoSHA256, v.IntencaoSHA256, func(fim execucao.Terminal) error {
		t := fim.Tentativa
		if t.Alvo != v.Alvo || t.Backup.Base != v.Manifesto.Base || t.Backup.ReciboSHA256 != v.ReciboSHA256 ||
			t.Backup.DumpSHA256 != v.Manifesto.Membros[0].SHA256 {
			return custodiapin.ErrVinculo
		}
		d := Desfecho{IntencaoSHA256: t.IntencaoSHA256, Situacao: string(fim.Evidencia.Desfecho), ProvaSHA256: fim.Evidencia.ProvaSHA256}
		return custodiapin.ComPasta(c.raiz, v, syscall.LOCK_EX, func(pasta *os.Root, ficha *os.File) error {
			if _, err := pasta.Lstat("." + custodiapin.NomeConclusao); !errors.Is(err, os.ErrNotExist) {
				return custodiapin.ErrCustodia // Um resíduo do formato anterior exige conciliação externa.
			}
			e, err := custodiapin.Consultar(pasta, ficha, v, false)
			if err != nil {
				return err
			}
			if err := ctx.Err(); err != nil {
				return err
			}
			r := ReciboTerminal{Operacao: t.Operacao, PlanoSHA256: t.Pedido.PlanoSHA256, RegistroSHA256: fim.RegistroSHA256, Desfecho: d}
			if e.Desfecho != nil {
				if e.Terminal == nil || *e.Terminal != r {
					return custodiapin.ErrCustodia
				}
			} else if err := publicarTerminal(pasta, ficha, custodiapin.Registro{Versao: 2, Vinculo: v, Terminal: &r}); err != nil {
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
func publicarTerminal(pasta *os.Root, ficha *os.File, r custodiapin.Registro) error {
	b, err := json.Marshal(r)
	if err != nil || int64(len(b)) > custodiapin.LimiteRegistro {
		return custodiapin.ErrCustodia
	}
	const oTmpfile = 0x400000 | syscall.O_DIRECTORY
	f, err := pasta.OpenFile(".", os.O_WRONLY|oTmpfile, 0600)
	if err != nil {
		return custodiapin.ErrCustodia
	}
	defer f.Close()
	if _, err := f.Write(b); err != nil || f.Chmod(0600) != nil || f.Sync() != nil ||
		ligarTerminal(f, ficha) != nil || ficha.Sync() != nil {
		return custodiapin.ErrCustodia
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
	destino, err := syscall.BytePtrFromString(custodiapin.NomeConclusao)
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
