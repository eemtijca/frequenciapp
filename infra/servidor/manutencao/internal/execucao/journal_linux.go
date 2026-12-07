// Mantém intenções e desfechos exclusivos na raiz privada do motor Linux.
package execucao

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"regexp"
	"syscall"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracao/recuperacao"
)

const (
	versaoJournal           = 1
	nomeIntencao            = "intencao.json"
	nomeDesfecho            = "desfecho.json"
	limiteRegistro          = 4096
	limiteTentativasJournal = 10000
)

var operacaoValida = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)

type intencao struct {
	Versao       int                  `json:"versao"`
	Operacao     string               `json:"operacao"`
	Alvo         string               `json:"alvo"`
	Pedido       Pedido               `json:"pedido"`
	Em           time.Time            `json:"em"`
	Qualificacao *ConsumoQualificacao `json:"qualificacao,omitempty"`
	Backup       *recuperacao.Vinculo `json:"backup,omitempty"`
}

type conclusao struct {
	Versao    int       `json:"versao"`
	Evidencia Evidencia `json:"evidencia"`
	Em        time.Time `json:"em"`
}

type journal struct {
	raiz            *os.Root
	alvo            string
	ancora          string
	retrato         bool
	compartilhado   bool
	escritor        EscritorJournal
	contextoRetrato context.Context
}

func novaOperacao() string {
	var b [16]byte
	rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	s := hex.EncodeToString(b[:])
	return s[:8] + "-" + s[8:12] + "-" + s[12:16] + "-" + s[16:20] + "-" + s[20:]
}

func digest(b []byte) string {
	sha := sha256.Sum256(b)
	return hex.EncodeToString(sha[:])
}

func tentativa(i intencao, b []byte) Tentativa {
	t := Tentativa{Operacao: i.Operacao, Alvo: i.Alvo, Pedido: i.Pedido, IntencaoSHA256: digest(b)}
	if i.Qualificacao != nil {
		t.Qualificacao = *i.Qualificacao
	}
	if i.Backup != nil {
		t.Backup = *i.Backup
	}
	return t
}

func (e Evidencia) confirma(t Tentativa) bool {
	return e.IntencaoSHA256 == t.IntencaoSHA256 && hashValido(e.ProvaSHA256) && (e.Desfecho == Aplicado || e.Desfecho == SemEfeito)
}

func codificar(v any) ([]byte, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	return append(b, '\n'), nil
}

func gravarExclusivo(r *os.Root, nome string, b []byte, modo os.FileMode) error {
	f, err := r.OpenFile(nome, os.O_WRONLY|os.O_CREATE|os.O_EXCL, modo)
	if err != nil {
		return err
	}
	_, err = f.Write(b)
	if err == nil {
		err = f.Chmod(modo)
	}
	if err == nil {
		err = f.Sync()
	}
	return errors.Join(err, f.Close())
}

func (j journal) modoArquivo() os.FileMode {
	if j.compartilhado {
		return 0640
	}
	return 0600
}

func abrirArquivoJournal(r *os.Root, nome string, compartilhado bool) (*os.File, os.FileInfo, error) {
	f, err := r.OpenFile(nome, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, nil, err
	}
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() < 0 || info.Size() > limiteRegistro || info.Size() == 0 ||
		info.Mode().Perm()&^os.FileMode(0640) != 0 || (info.Mode().Perm() != 0600 && !(compartilhado && info.Mode().Perm() == 0640)) ||
		dono(info).Nlink != 1 || (dono(info).Uid != uint32(os.Geteuid()) && !(compartilhado && dono(info).Uid == 0)) {
		_ = f.Close()
		return nil, nil, ErrJournal
	}
	return f, info, nil
}

func lerRegistro[T any](r *os.Root, nome string, retrato, compartilhado bool) (T, []byte, error) {
	var v T
	f, info, err := abrirArquivoJournal(r, nome, compartilhado)
	if err != nil {
		return v, nil, err
	}
	defer f.Close()
	if info.Size() == 0 || info.Size() > limiteRegistro {
		return v, nil, ErrJournal
	}
	b, err := io.ReadAll(io.LimitReader(f, limiteRegistro+1))
	if err != nil || int64(len(b)) != info.Size() || json.Unmarshal(b, &v) != nil {
		return v, nil, ErrJournal
	}
	// Só o formato canônico do próprio motor é aceito: nenhum campo extra,
	// duplicado, ausente ou byte após um registro válido.
	canonico, err := codificar(v)
	if err != nil || !bytes.Equal(b, canonico) {
		return v, nil, ErrJournal
	}
	if !retrato {
		if err := f.Sync(); err != nil {
			return v, nil, err
		}
	}
	return v, b, nil
}

func sincronizar(r *os.Root) error {
	dir, err := r.Open(".")
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}

func (j journal) abrirTentativa(id string) (*os.Root, error) {
	if !operacaoValida.MatchString(id) {
		return nil, ErrJournal
	}
	dir, info, err := abrirDiretorio(j.raiz, id)
	if err != nil {
		return nil, ErrJournal
	}
	if !diretorioPrivado(info) && !(j.compartilhado && diretorioCompartilhadoCom(info, uint32(os.Geteuid()))) {
		dir.Close()
		return nil, ErrJournal
	}
	return dir, nil
}

func (j journal) prepararIntencao(p Pedido, q *ConsumoQualificacao, bkp *recuperacao.Vinculo) (Tentativa, []byte, error) {
	i := intencao{Versao: versaoJournal, Operacao: novaOperacao(), Alvo: j.alvo, Pedido: p, Em: time.Now().UTC(), Qualificacao: q, Backup: bkp}
	b, err := codificar(i)
	if err != nil {
		return Tentativa{}, nil, ErrJournal
	}
	return tentativa(i, b), b, nil
}

func (j journal) publicarIntencao(t Tentativa, b []byte) error {
	if j.escritor != nil {
		return j.escritor.PublicarIntencao(context.Background(), t.Operacao, b)
	}
	modoDir := os.FileMode(0700)
	if j.compartilhado {
		modoDir = 0750
	}
	if err := j.raiz.Mkdir(t.Operacao, modoDir); err != nil {
		return ErrJournal
	}
	dir, err := j.abrirTentativa(t.Operacao)
	if err != nil {
		return err
	}
	defer dir.Close()
	if gravarExclusivo(dir, nomeIntencao, b, j.modoArquivo()) != nil || sincronizar(dir) != nil || sincronizar(j.raiz) != nil {
		return ErrJournal
	}
	return nil
}

// ValidarEntradasTentativa confere os nomes permitidos e indica se há desfecho.
// O leitor ainda deve validar o tipo e os bytes de cada registro.
func ValidarEntradasTentativa(entradas []os.DirEntry) (bool, error) {
	if len(entradas) > 2 {
		return false, ErrJournal
	}
	intencao, final := false, false
	for _, entrada := range entradas {
		switch entrada.Name() {
		case nomeIntencao:
			intencao = true
		case nomeDesfecho:
			final = true
		default:
			return false, ErrJournal
		}
	}
	if !intencao {
		return false, ErrJournal
	}
	return final, nil
}

func (j journal) lerTentativa(dir *os.Root, id string) (Tentativa, Evidencia, error) {
	entradas, err := j.listar(dir, 2)
	if err != nil {
		return Tentativa{}, Evidencia{}, errors.Join(ErrJournal, err)
	}
	final, err := ValidarEntradasTentativa(entradas)
	if err != nil {
		return Tentativa{}, Evidencia{}, err
	}
	i, b, err := lerRegistro[intencao](dir, nomeIntencao, j.retrato, j.compartilhado)
	if err != nil || i.Versao != versaoJournal || i.Operacao != id || i.Alvo != j.alvo || !i.Pedido.valido() || i.Em.IsZero() {
		return Tentativa{}, Evidencia{}, ErrJournal
	}
	migracao := i.Pedido.Acao.requerBackup()
	if (i.Backup != nil) != migracao || (migracao && (!i.Backup.Valido() || i.Qualificacao == nil)) ||
		(i.Qualificacao != nil && (j.ancora == "" || (i.Pedido.Acao != Atualizar && !migracao) || !i.Qualificacao.valido())) {
		return Tentativa{}, Evidencia{}, ErrJournal
	}
	t := tentativa(i, b)
	var e Evidencia
	if final {
		fim, _, err := lerRegistro[conclusao](dir, nomeDesfecho, j.retrato, j.compartilhado)
		if err != nil || fim.Versao != versaoJournal || !fim.Evidencia.confirma(t) || fim.Em.IsZero() {
			return Tentativa{}, Evidencia{}, ErrJournal
		}
		e = fim.Evidencia
	}
	if !j.retrato && sincronizar(dir) != nil {
		return Tentativa{}, Evidencia{}, ErrJournal
	}
	return t, e, nil
}

func (j journal) listar(r *os.Root, limite int) ([]os.DirEntry, error) {
	if err := j.erroContextoRetrato(); err != nil {
		return nil, err
	}
	f, err := r.Open(".")
	if err != nil {
		return nil, err
	}
	defer f.Close()
	entradas, err := f.ReadDir(limite + 1)
	if cancelado := j.erroContextoRetrato(); cancelado != nil {
		return nil, cancelado
	}
	if (err != nil && !errors.Is(err, io.EOF)) || len(entradas) > limite {
		return nil, ErrJournal
	}
	return entradas, nil
}

type estadoJournal struct {
	pendente, ultimo Tentativa
	encerradas       int
}

// Chamado antes de preparar uma nova tentativa, com a trava mantida até o
// desfecho. Intenção e desfecho ocupam o mesmo diretório; retomar não usa vaga.
func (e estadoJournal) exigirVaga() error {
	if e.pendente.Operacao != "" {
		return errors.Join(ErrIncerta, ErrPendente)
	}
	if e.encerradas >= limiteTentativasJournal {
		return ErrJournal
	}
	return nil
}

// Uma única tentativa pode estar pendente. Consumos de tentativas pendentes ou
// concluídas, inclusive sem efeito, participam do piso da mesma maneira.
func (j journal) lerEstado(observarDesfecho func(Tentativa, Evidencia)) (estadoJournal, error) {
	if err := j.erroContextoRetrato(); err != nil {
		return estadoJournal{}, err
	}
	limite := limiteTentativasJournal
	if j.ancora != "" {
		limite++ // A âncora autenticada não ocupa uma vaga.
	}
	entradas, err := j.listar(j.raiz, limite)
	if err != nil {
		return estadoJournal{}, errors.Join(ErrJournal, err)
	}
	if j.conferirAncora() != nil {
		return estadoJournal{}, ErrJournal
	}
	var estado estadoJournal
	elos := make(map[string]Tentativa)
	for _, entrada := range entradas {
		if err := j.erroContextoRetrato(); err != nil {
			return estadoJournal{}, err
		}
		if entrada.Name() == nomeAncoraQualificacao {
			continue
		}
		dir, err := j.abrirTentativa(entrada.Name())
		if err != nil {
			return estadoJournal{}, err
		}
		t, e, err := j.lerTentativa(dir, entrada.Name())
		dir.Close()
		if err != nil {
			return estadoJournal{}, err
		}
		if q := t.Qualificacao; q != (ConsumoQualificacao{}) {
			if _, duplicado := elos[q.AnteriorSHA256]; duplicado {
				return estadoJournal{}, ErrJournal
			}
			elos[q.AnteriorSHA256] = t
		}
		if e == (Evidencia{}) {
			if estado.pendente.Operacao != "" {
				return estadoJournal{}, ErrJournal
			}
			estado.pendente = t
		} else {
			estado.encerradas++
			if observarDesfecho != nil {
				observarDesfecho(t, e)
			}
		}
	}
	estado.ultimo, err = j.ultimoConsumo(elos)
	if err != nil {
		return estadoJournal{}, errors.Join(ErrJournal, err)
	}
	if err := j.erroContextoRetrato(); err != nil {
		return estadoJournal{}, err
	}
	if !j.retrato && sincronizar(j.raiz) != nil {
		return estadoJournal{}, ErrJournal
	}
	return estado, j.erroContextoRetrato()
}

func (j journal) erroContextoRetrato() error {
	if j.contextoRetrato == nil {
		return nil
	}
	return j.contextoRetrato.Err()
}

func (j journal) concluir(t Tentativa, e Evidencia, conferir func() error) error {
	dir, err := j.abrirTentativa(t.Operacao)
	if err != nil {
		return err
	}
	defer dir.Close()
	atual, desfecho, err := j.lerTentativa(dir, t.Operacao)
	if err != nil || desfecho != (Evidencia{}) || atual != t {
		return ErrJournal
	}
	b, err := codificar(conclusao{Versao: versaoJournal, Evidencia: e, Em: time.Now().UTC()})
	if err != nil {
		return ErrJournal
	}
	if conferir != nil {
		if err := conferir(); err != nil {
			return err
		}
	}
	if j.escritor != nil {
		return j.escritor.PublicarDesfecho(context.Background(), t, b)
	}
	if gravarExclusivo(dir, nomeDesfecho, b, j.modoArquivo()) != nil || sincronizar(dir) != nil {
		return ErrJournal
	}
	return nil
}
