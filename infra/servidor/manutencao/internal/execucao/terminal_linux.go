// Autentica a leitura do desfecho composto na projeção protegida do journal.
package execucao

import (
	"context"
	"os"
	"syscall"
)

// IdentidadeArquivo é o par físico cadastrado pelo supervisor, fora do pedido.
type IdentidadeArquivo struct{ Dev, Ino uint64 }

// FonteTerminal descreve a projeção viva de leitura, não uma exportação. O
// supervisor protege a configuração, os escritores e a continuidade do journal.
type FonteTerminal struct {
	Alvo, RaizTrava, RaizJournal, AncoraSHA256 string
	Journal, Trava                             IdentidadeArquivo
}

type LeitorTerminal struct {
	fonte FonteTerminal
	trava trava
}

// Terminal é a observação dos registros de uma atualização composta aplicada.
// A leitura, e não a posse de uma cópia desta estrutura, autentica os dados.
type Terminal struct {
	Tentativa      Tentativa
	Evidencia      Evidencia
	RegistroSHA256 string
}

func identidade(i os.FileInfo) IdentidadeArquivo {
	s := dono(i)
	return IdentidadeArquivo{uint64(s.Dev), s.Ino}
}

func somenteLeitura(f *os.File) bool {
	var fs syscall.Statfs_t
	return syscall.Fstatfs(int(f.Fd()), &fs) == nil && fs.Flags&1 != 0 // ST_RDONLY
}

func (l *LeitorTerminal) abrirJournal() (*os.Root, error) {
	r, i, err := abrirRaizPrivada(l.fonte.RaizJournal)
	if err != nil {
		return nil, ErrJournal
	}
	f, err := r.Open(".")
	if err != nil {
		r.Close()
		return nil, ErrJournal
	}
	defer f.Close()
	if identidade(i) != l.fonte.Journal || !somenteLeitura(f) {
		r.Close()
		return nil, ErrJournal
	}
	return r, nil
}

// AbrirLeitorTerminal não instala pins. A trava configurada deve ser o mesmo
// inode usado pelo escritor e pelo legado, mesmo quando montado para leitura.
func AbrirLeitorTerminal(f FonteTerminal) (*LeitorTerminal, error) {
	if !hashValido(f.Alvo) || !hashValido(f.AncoraSHA256) || !caminhoCanonico(f.RaizTrava) ||
		!caminhoCanonico(f.RaizJournal) || f.Journal.Ino == 0 || f.Trava.Ino == 0 {
		return nil, ErrConfiguracao
	}
	t, err := conhecerTrava(f.RaizTrava, f.Alvo)
	if err != nil || identidade(t.arquivo) != f.Trava {
		return nil, ErrTrava
	}
	l := &LeitorTerminal{fonte: f, trava: t}
	r, err := l.abrirJournal()
	if err != nil {
		return nil, err
	}
	r.Close()
	return l, nil
}

// ComTerminal mantém a trava operacional durante a observação e o registro
// síncrono no cofre. A ordem é journal antes de cofre. Esta entrada não observa
// novamente o alvo nem executa ou reconcilia operações.
func (l *LeitorTerminal) ComTerminal(ctx context.Context, operacao, plano, intencaoSHA256 string, receber func(Terminal) error) error {
	if l == nil || l.trava.caminho == "" || ctx == nil || receber == nil ||
		!operacaoValida.MatchString(operacao) || !hashValido(plano) || !hashValido(intencaoSHA256) {
		return ErrConfiguracao
	}
	f, err := l.trava.adquirir(ctx)
	if err != nil {
		return err
	}
	defer f.Close()
	return l.comTerminalTravado(ctx, operacao, plano, intencaoSHA256, f, l.trava.conferir, receber)
}

func (l *LeitorTerminal) comTerminalTravado(ctx context.Context, operacao, plano, intencaoSHA256 string, f *os.File,
	conferir func() error, receber func(Terminal) error) error {
	if !somenteLeitura(f) {
		return ErrTrava
	}
	r, err := l.abrirJournal()
	if err != nil {
		return err
	}
	defer r.Close()
	j := journal{raiz: r, alvo: l.fonte.Alvo, ancora: l.fonte.AncoraSHA256, retrato: true}
	if _, err := j.lerEstado(nil); err != nil {
		return err
	}
	pasta, err := j.abrirTentativa(operacao)
	if err != nil {
		return err
	}
	defer pasta.Close()
	t, desfecho, err := j.lerTentativa(pasta, operacao)
	if err != nil || desfecho == (Evidencia{}) || t.IntencaoSHA256 != intencaoSHA256 || t.Pedido != (Pedido{Acao: AtualizarComMigracao, PlanoSHA256: plano}) {
		return ErrJournal
	}
	// Um desfecho completo pode estar visível antes do fsync do escritor. Use
	// os mesmos descritores da leitura para confirmar a durabilidade dos bytes.
	if _, b, err := lerRegistro[intencao](pasta, nomeIntencao, false, false); err != nil || digest(b) != t.IntencaoSHA256 {
		return ErrJournal
	}
	d, b, err := lerRegistro[conclusao](pasta, nomeDesfecho, false, false)
	if err != nil || d.Versao != versaoJournal || d.Em.IsZero() || !d.Evidencia.confirma(t) || d.Evidencia.Desfecho != Aplicado ||
		sincronizar(pasta) != nil || sincronizar(r) != nil {
		return ErrJournal
	}
	if err := conferir(); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return receber(Terminal{t, d.Evidencia, digest(b)})
}
