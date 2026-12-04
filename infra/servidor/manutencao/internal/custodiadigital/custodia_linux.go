// Mantém cópias privadas e registros sem substituição em um armazenamento do custodiante.
package custodiadigital

import (
	"encoding/json"
	"errors"
	"os"
	"syscall"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/custodiapin"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
)

// Custodia ancora operações em uma raiz provisionada e exclusiva. O lançador
// mantém essa raiz e seus ancestrais fora da autoridade de escrita do executor.
// Um bind somente leitura exige ausência de mounts filhos graváveis, outros
// acessos de escrita ao armazenamento, descritores graváveis e poder de remontagem.
type Custodia struct{ raiz *os.Root }

// Abrir não cria a raiz nem concede autoridade. Os métodos mutantes devem ser
// chamados apenas no processo custodiante, com a raiz montada para escrita.
func Abrir(diretorio string) (*Custodia, error) {
	raiz, err := custodiapin.AbrirRaiz(diretorio)
	if err != nil {
		return nil, err
	}
	return &Custodia{raiz}, nil
}

func (c *Custodia) Close() error { return c.raiz.Close() }

func criarMembro(origem, pasta *os.Root, m espelho.Membro) error {
	f, err := pasta.OpenFile(m.Nome, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return custodiapin.ErrCustodia
	}
	if err := errors.Join(custodiapin.Transferir(origem, m, f, false), f.Sync(), f.Close()); err != nil {
		return custodiapin.ErrCustodia
	}
	return nil
}

func gravarRegistro(pasta *os.Root, ficha *os.File, nome string, r custodiapin.Registro) error {
	b, err := json.Marshal(r)
	if err != nil || int64(len(b)) > custodiapin.LimiteRegistro {
		return custodiapin.ErrCustodia
	}
	tmp := "." + nome
	f, err := pasta.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return custodiapin.ErrCustodia
	}
	_, err = f.Write(b)
	if errors.Join(err, f.Sync(), f.Close()) != nil || pasta.Link(tmp, nome) != nil ||
		pasta.Remove(tmp) != nil || ficha.Sync() != nil {
		return custodiapin.ErrCustodia
	}
	return nil
}

// Fixar copia os membros para novos inodes e só publica o pin após conferir e
// sincronizar arquivos e diretórios. Uma colisão ou falha não autoriza repetir,
// reparar ou remover a tentativa; o resíduo fica para conciliação externa.
func (c *Custodia) Fixar(diretorioOrigem string, v Vinculo) error {
	if !v.Valido() {
		return custodiapin.ErrVinculo
	}
	origem, err := Abrir(diretorioOrigem)
	if err != nil {
		return err
	}
	defer origem.Close()
	fonte, err := origem.raiz.Stat(".")
	if err != nil {
		return custodiapin.ErrCustodia
	}
	pai, err := custodiapin.Trancar(c.raiz, syscall.LOCK_EX)
	if err != nil {
		return err
	}
	defer pai.Close()
	id, err := pai.Stat()
	if err != nil || os.SameFile(fonte, id) || c.raiz.Mkdir(v.IntencaoSHA256, 0700) != nil || pai.Sync() != nil {
		return custodiapin.ErrCustodia
	}
	pasta, err := custodiapin.AbrirDiretorio(c.raiz, v.IntencaoSHA256)
	if err != nil {
		return err
	}
	defer pasta.Close()
	ficha, err := custodiapin.Trancar(pasta, syscall.LOCK_EX)
	if err != nil {
		return err
	}
	defer ficha.Close()
	for _, m := range v.Manifesto.Membros {
		if err := criarMembro(origem.raiz, pasta, m); err != nil {
			return err
		}
	}
	if custodiapin.ConferirMembros(pasta, v, false) != nil || ficha.Sync() != nil || pai.Sync() != nil {
		return custodiapin.ErrCustodia
	}
	return gravarRegistro(pasta, ficha, custodiapin.NomeFixacao, custodiapin.Registro{Versao: 1, Vinculo: v})
}

// Consultar relê o conjunto inteiro a partir do vínculo independente. Um pin
// ausente, parcial ou íntegro para outra intenção nunca serve de substituto.
func (c *Custodia) Consultar(v Vinculo) (e Estado, err error) {
	err = custodiapin.ComPasta(c.raiz, v, syscall.LOCK_SH, func(pasta *os.Root, ficha *os.File) error {
		e, err = custodiapin.Consultar(pasta, ficha, v, false)
		return err
	})
	return e, err
}

// Concluir acrescenta um único desfecho da intenção, sem retirar o backup ou
// liberar retenção. A autenticação da evidência é responsabilidade do chamador.
func (c *Custodia) Concluir(v Vinculo, d Desfecho) error {
	if !d.Valido(v) {
		return custodiapin.ErrVinculo
	}
	return custodiapin.ComPasta(c.raiz, v, syscall.LOCK_EX, func(pasta *os.Root, ficha *os.File) error {
		e, err := custodiapin.Consultar(pasta, ficha, v, false)
		if err != nil || e.Desfecho != nil {
			return custodiapin.ErrCustodia
		}
		return gravarRegistro(pasta, ficha, custodiapin.NomeConclusao, custodiapin.Registro{Versao: 1, Vinculo: v, Desfecho: &d})
	})
}
