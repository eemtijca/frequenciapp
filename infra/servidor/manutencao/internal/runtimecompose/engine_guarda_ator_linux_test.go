// Confere a intenção e a trava no supervisor antes do pin e da partida descartável.
package runtimecompose

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"strings"
	"syscall"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/custodiadigital"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional/recuperacao"
)

var nomeOperacaoAtorQA = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)

// O provisionador fixa descritores e expectativas independentemente do ator.
// O broker não tenta reconstruir a cadeia do motor nem adquire outra trava.
type guardaPartidaAdocaoQA struct {
	journal     *os.Root
	trava       *os.File
	alvo, plano string
	consumo     execucao.ConsumoQualificacao
	backup      recuperacao.Vinculo
}

func (g guardaPartidaAdocaoQA) conferir(pid int32, digest, recibo string) error {
	_, err := g.operacao(pid, digest, recibo)
	return err
}

func (g guardaPartidaAdocaoQA) operacao(pid int32, digest, recibo string) (string, error) {
	if g.journal == nil || g.trava == nil || !hashValido.MatchString(g.alvo) || !hashValido.MatchString(g.plano) || !g.backup.Valido() ||
		!hashValido.MatchString(digest) || !hashValido.MatchString(recibo) ||
		g.backup.ReciboSHA256 != recibo || !flockAtorQA(g.trava, pid) {
		return "", errAtorPrimeiroPaiQA
	}
	atual, err := os.Lstat(g.trava.Name())
	antes, statErr := g.trava.Stat()
	if err != nil || statErr != nil || !os.SameFile(atual, antes) || !regularAtorComUIDQA(atual, uint32(uidAtorSocketQA)) {
		return "", errAtorPrimeiroPaiQA
	}
	jr, err := g.journal.Open(".")
	if err != nil {
		return "", errAtorPrimeiroPaiQA
	}
	defer jr.Close()
	jrInfo, statErr := jr.Stat()
	jrNome, err := os.Lstat(g.journal.Name())
	if err != nil || statErr != nil || !os.SameFile(jrNome, jrInfo) || jrNome.Mode() != os.ModeDir|0700 || jrNome.Sys().(*syscall.Stat_t).Uid != uidAtorSocketQA {
		return "", errAtorPrimeiroPaiQA
	}
	nomes, err := jr.Readdirnames(10002)
	if err != nil && !errors.Is(err, io.EOF) || len(nomes) > 10001 {
		return "", errAtorPrimeiroPaiQA
	}
	pendente := ""
	for _, nome := range nomes {
		if nome == "ancora-qualificacao" {
			continue
		}
		if !nomeOperacaoAtorQA.MatchString(nome) {
			return "", errAtorPrimeiroPaiQA
		}
		d, err := g.journal.Lstat(nome)
		if err != nil || d.Mode() != os.ModeDir|0700 || d.Sys().(*syscall.Stat_t).Uid != uidAtorSocketQA {
			return "", errAtorPrimeiroPaiQA
		}
		if _, err := g.journal.Lstat(nome + "/desfecho.json"); err == nil {
			continue
		} else if !errors.Is(err, os.ErrNotExist) {
			return "", errAtorPrimeiroPaiQA
		}
		if pendente != "" || !g.conferirIntencao(nome, digest) {
			return "", errAtorPrimeiroPaiQA
		}
		pendente = nome
	}
	if pendente == "" || !flockAtorQA(g.trava, pid) {
		return "", errAtorPrimeiroPaiQA
	}
	return pendente, nil
}

func regularAtorQA(i os.FileInfo) bool {
	return regularAtorComUIDQA(i, uint32(os.Geteuid()))
}

// O guardião pode rodar como root enquanto o ator roda com outro UID. Nesse
// caso, o chamador informa o UID do ator em vez do UID efetivo do guardião.
func regularAtorComUIDQA(i os.FileInfo, uid uint32) bool {
	st := i.Sys().(*syscall.Stat_t)
	return i.Mode() == 0600 && st.Uid == uid && st.Nlink == 1
}

func (g guardaPartidaAdocaoQA) conferirIntencao(nome, digest string) bool {
	f, err := g.journal.OpenFile(nome+"/intencao.json", os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return false
	}
	defer f.Close()
	i, err := f.Stat()
	if err != nil || !regularAtorComUIDQA(i, uint32(uidAtorSocketQA)) || i.Size() < 1 || i.Size() > limiteAtorPrimeiroPaiQA {
		return false
	}
	b, err := io.ReadAll(io.LimitReader(f, limiteAtorPrimeiroPaiQA+1))
	// O digest cobre todo o registro do escritor. O supervisor compara os
	// campos de autorização, sem substituir a validação da cadeia no motor.
	var t struct {
		Versao         int
		Operacao, Alvo string
		Pedido         execucao.Pedido
		Qualificacao   execucao.ConsumoQualificacao
		Backup         recuperacao.Vinculo
	}
	return err == nil && int64(len(b)) == i.Size() && shaQA(b) == digest && json.Unmarshal(b, &t) == nil &&
		t.Versao == 1 && t.Operacao == nome && t.Alvo == g.alvo && t.Pedido == (execucao.Pedido{Acao: execucao.AtualizarComMigracao, PlanoSHA256: g.plano}) &&
		g.consumo.Epoca > 0 && g.consumo.Sequencia > 0 && hashValido.MatchString(g.consumo.ManifestoSHA256) && hashValido.MatchString(g.consumo.AnteriorSHA256) &&
		t.Qualificacao == g.consumo && t.Backup == g.backup
}

func flockAtorQA(f *os.File, pid int32) bool {
	if pid <= 1 {
		return false
	}
	var st syscall.Stat_t
	if syscall.Fstat(int(f.Fd()), &st) != nil {
		return false
	}
	identidade := identidadeFlockAtorQA(&st)
	b, err := os.ReadFile("/proc/locks")
	if err != nil {
		return false
	}
	for linha := range strings.SplitSeq(string(b), "\n") {
		f := strings.Fields(linha)
		if len(f) == 8 && f[1] == "FLOCK" && f[2] == "ADVISORY" && f[3] == "WRITE" && f[4] == fmt.Sprint(pid) && f[5] == identidade && f[6] == "0" && f[7] == "EOF" {
			return true
		}
	}
	return false
}

func identidadeFlockAtorQA(st *syscall.Stat_t) string {
	dev := uint64(st.Dev)
	major := (dev>>8)&0xfff | (dev>>32)&0xfffff000
	minor := dev&0xff | (dev>>12)&0xffffff00
	return fmt.Sprintf("%02x:%02x:%d", major, minor, st.Ino)
}

// O Compose recebe exclusivamente a receita do plano fixado pelo supervisor,
// pelo executor do Engine descartável. A receita nunca vem do canal do ator.
func supervisorAdocaoPrimeiroPaiQA(e *ExecutorLinux, plano implantacao.Plano, g guardaPartidaAdocaoQA,
	v custodiadigital.Vinculo, efeito *partidaRetidaQA, registrar func(string, string), fixar func(context.Context, custodiadigital.Vinculo) error,
	conferirDDL func(context.Context, custodiadigital.Vinculo) error, observar ObservadorAditivo) supervisorPartidaPrimeiroPaiQA {
	if e == nil || e.socket.Caminho != adocaoQA+"/engine.sock" || v.Alvo != g.alvo || v.ReciboSHA256 != g.backup.ReciboSHA256 ||
		v.IntencaoSHA256 != "" || efeito == nil || efeito.trava != g.trava || registrar == nil || fixar == nil || conferirDDL == nil || observar == nil {
		return supervisorPartidaPrimeiroPaiQA{}
	}
	return supervisorPartidaPrimeiroPaiQA{engine: e.socket, modelo: plano.Dados().SHA256ModeloAlvo, conferirSocket: e.ConferirSocket, observar: observar,
		fixar: func(ctx context.Context, pid int32, intencao, recibo string) error {
			if err := g.conferir(pid, intencao, recibo); err != nil {
				return err
			}
			v := v
			v.IntencaoSHA256 = intencao
			return fixar(ctx, v)
		},
		conferirPartida: func(ctx context.Context, pid int32, intencao, recibo string) error {
			v := v
			v.IntencaoSHA256 = intencao
			// A leitura independente precisa confirmar DDL aplicado, marcador
			// revogado e a custódia ainda válida, antes da releitura do journal.
			if conferirDDL(ctx, v) != nil {
				return errAtorPrimeiroPaiQA
			}
			op, err := g.operacao(pid, intencao, recibo)
			if err != nil {
				return err
			}
			if err := efeito.fixar(pid); err != nil {
				return err
			}
			registrar(op, intencao)
			return nil
		},
		partir: efeito.executar(func(ctx context.Context) error {
			// Reutiliza a receita de materialização apenas no Engine de QA.
			c, err := plano.ComandoReferencia(ctx)
			if err != nil {
				return err
			}
			return e.executarPartida(ctx, e.socket, c)
		}),
	}
}
