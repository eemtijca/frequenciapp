// Reconfere o material recuperado e projeta o cofre gravável somente no custodiante.
package runtimecompose

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/custodiadigital"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional/recuperacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

type materialConferidoRodadaQA struct {
	vinculo   recuperacao.Vinculo
	manifesto espelho.Manifesto
}

func conferirMaterialRodadaQA(ctx context.Context, journal *os.Root, i EntradaRodadaPrimeiroPaiQA, cofre string, m MaterialCanalPrimeiroPaiQA) (materialConferidoRodadaQA, error) {
	var zero materialConferidoRodadaQA
	p := m.Plano
	v := recuperacao.Vinculo{Base: m.Base, ReciboSHA256: m.Recibo, DumpSHA256: p.Aprovacao.BackupSHA256, TestemunhoSHA256: p.TestemunhoSHA256}
	if !v.Valido() || !hashValido.MatchString(m.Catalogo) || !copiaFingerprintRodadaQA(m.Destinatario) || m.Destino != "ns:123/frequenciapp/banco" {
		return zero, errAtorPrimeiroPaiQA
	}
	// A ferramenta oficial relê recibo, checksum e cifra; o broker nunca assina
	// bytes que só foram relatados pelo ator.
	conjunto := copia.Conjunto{Base: v.Base, ReciboSHA256: v.ReciboSHA256}
	tipo := custodiaPedidoRodadaQA{Acao: "material", Origem: i.Origem, Alvo: i.Alvo, Conjunto: conjunto, Destinatario: m.Destinatario, Destino: m.Destino, Catalogo: m.Catalogo}
	var saida materialCifraRodadaQA
	err := executarCustodiaRodadaQA(ctx, filepath.Dir(journal.Name()), cofre, tipo, &saida)
	manifest, dump := saida.Manifesto, saida.Dump
	if err != nil || dump != v.DumpSHA256 {
		return zero, errAtorPrimeiroPaiQA
	}
	// Reproduz a identidade administrativa do testemunho usando o resultado do
	// leitor independente, antes de delegar os pins à referência.
	esperado := recuperacao.Testemunho{Versao: 1, AlvoOperacional: i.Alvo, RevisaoBase: i.Modelos.Base, Origem: p.Aprovacao.Identidade,
		Conjunto: recuperacao.Conjunto(conjunto), DumpSHA256: dump, ClusterRestaurado: i.Receptor.Cluster, RetratoOrigemSHA256: i.RetratoOrigem, RetratoRestauradoSHA256: i.RetratoOrigem}
	b, err := json.Marshal(esperado)
	var st syscall.Stat_t
	if err != nil || shaQA(b) != v.TestemunhoSHA256 || syscall.Lstat(cofre, &st) != nil || st.Uid != uidAtorSocketQA || st.Mode != syscall.S_IFDIR|0700 {
		return zero, errAtorPrimeiroPaiQA
	}
	b, err = json.Marshal(struct {
		Raiz      string
		Dev, Ino  uint64
		Manifesto espelho.Manifesto
	}{cofreAdocaoPrimeiroPaiQA, uint64(st.Dev), st.Ino, manifest})
	if err != nil || shaQA(b) != p.CustodiaSHA256 {
		return zero, errAtorPrimeiroPaiQA
	}
	rb, err := json.Marshal(struct{ Catalogo, Observacao string }{m.Catalogo, i.RetratoOrigem})
	if err != nil || m.Recuperacao.ProvaSHA256 != shaQA(rb) || m.Backup.ProvaSHA256 != m.Catalogo ||
		!desfechosRodadaQA(ctx, journal, m.Backup, m.Recuperacao) {
		return zero, errAtorPrimeiroPaiQA
	}
	return materialConferidoRodadaQA{v, manifest}, nil
}

func copiaFingerprintRodadaQA(s string) bool {
	return len(s) == 40 && strings.Trim(s, "0123456789ABCDEF") == ""
}

func lerRegistroRodadaQA(r *os.Root, nome string) ([]byte, error) {
	f, err := r.OpenFile(nome, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !regularAtorQA(st) || st.Size() < 1 || st.Size() > limiteAtorPrimeiroPaiQA {
		return nil, errAtorPrimeiroPaiQA
	}
	b, err := io.ReadAll(io.LimitReader(f, limiteAtorPrimeiroPaiQA+1))
	if err != nil || int64(len(b)) != st.Size() {
		return nil, errAtorPrimeiroPaiQA
	}
	return b, nil
}

func desfechosRodadaQA(ctx context.Context, r *os.Root, backup, rec execucao.Evidencia) bool {
	d, err := r.Open(".")
	if err != nil {
		return false
	}
	nomes, err := d.Readdirnames(4)
	d.Close()
	if err != nil && err != io.EOF || len(nomes) != 3 || backup.Desfecho != execucao.Aplicado || rec.Desfecho != execucao.Aplicado {
		return false
	}
	esperados := map[execucao.Acao]execucao.Evidencia{execucao.BackupBanco: backup, execucao.Restaurar: rec}
	horas := map[execucao.Acao]time.Time{}
	for _, nome := range nomes {
		if ctx.Err() != nil {
			return false
		}
		if nome == "ancora-qualificacao" {
			continue
		}
		if !nomeOperacaoAtorQA.MatchString(nome) {
			return false
		}
		info, err := r.Lstat(nome)
		if err != nil || info.Mode() != os.ModeDir|0700 || info.Sys().(*syscall.Stat_t).Uid != uidAtorSocketQA {
			return false
		}
		op, err := r.OpenRoot(nome)
		if err != nil {
			return false
		}
		ib, ei := lerRegistroRodadaQA(op, "intencao.json")
		db, ed := lerRegistroRodadaQA(op, "desfecho.json")
		op.Close()
		var i struct {
			Operacao string
			Pedido   execucao.Pedido
		}
		var d struct {
			Evidencia execucao.Evidencia
			Em        time.Time
		}
		if ei != nil || ed != nil || json.Unmarshal(ib, &i) != nil || json.Unmarshal(db, &d) != nil || i.Operacao != nome || d.Em.IsZero() ||
			d.Evidencia != esperados[i.Pedido.Acao] || d.Evidencia.IntencaoSHA256 != shaQA(ib) || !horas[i.Pedido.Acao].IsZero() {
			return false
		}
		horas[i.Pedido.Acao] = d.Em
	}
	b, c := horas[execucao.BackupBanco], horas[execucao.Restaurar]
	return !b.IsZero() && !c.IsZero() && b.Before(c) && ctx.Err() == nil
}

func semMarcadorRodadaQA(dir string, journal *os.Root, digest string) bool {
	d, err := os.OpenRoot(dir)
	if err != nil {
		return false
	}
	defer d.Close()
	f, err := d.Open(".")
	if err != nil {
		return false
	}
	nomes, err := f.Readdirnames(2)
	f.Close()
	if err != nil && err != io.EOF || len(nomes) != 1 || !nomeOperacaoAtorQA.MatchString(nomes[0]) {
		return false
	}
	nome := nomes[0]
	i, err := journal.OpenRoot(nome)
	if err != nil {
		return false
	}
	b, err := lerRegistroRodadaQA(i, "intencao.json")
	i.Close()
	if err != nil || shaQA(b) != digest {
		return false
	}
	op, err := d.OpenRoot(nome)
	if err != nil {
		return false
	}
	defer op.Close()
	_, err = op.Lstat("autorizar")
	return os.IsNotExist(err)
}

type custodiaPedidoRodadaQA struct {
	Acao                                  string
	Vinculo                               custodiadigital.Vinculo
	Origem                                copia.Banco
	Conjunto                              copia.Conjunto
	Alvo, Destinatario, Destino, Catalogo string
	Fonte                                 execucao.FonteTerminal
	Operacao, Plano, Intencao             string
}

type materialCifraRodadaQA struct {
	Manifesto espelho.Manifesto
	Dump      string
}

func custodiaRodadaQA(ctx context.Context, raiz, cofre string, p custodiaPedidoRodadaQA) error {
	return executarCustodiaRodadaQA(ctx, raiz, cofre, p, nil)
}

func executarCustodiaRodadaQA(ctx context.Context, raiz, cofre string, p custodiaPedidoRodadaQA, saida any, fds ...*os.File) error {
	if raiz != adocaoQA+"/rodada" || cofre != adocaoQA+"/custodia" || ctx.Err() != nil {
		return errAtorPrimeiroPaiQA
	}
	if p.Acao == "terminal" && (len(fds) != 1 || fds[0] == nil) || p.Acao != "terminal" && len(fds) != 0 {
		return errAtorPrimeiroPaiQA
	}
	b, err := json.Marshal(p)
	if err != nil || len(b) > limiteAtorPrimeiroPaiQA {
		return errAtorPrimeiroPaiQA
	}
	modoCofre := "--bind"
	if p.Acao == "material" {
		modoCofre = "--ro-bind"
	}
	args := []string{"--unshare-net", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--clearenv", "--die-with-parent", "--new-session",
		"--cap-drop", "ALL", "--cap-add", "CAP_SETUID", "--cap-add", "CAP_SETGID", "--cap-add", "CAP_SETPCAP", "--proc", "/proc", "--dev", "/dev",
		"--perms", "0755", "--dir", "/lib", "--ro-bind", "/usr/lib/x86_64-linux-gnu", "/lib/x86_64-linux-gnu", "--ro-bind", "/usr/lib64", "/lib64", "--ro-bind", "/usr/bin/setpriv", "/setpriv",
		"--ro-bind", ferramentasQA + "/ensaio", "/ator", modoCofre, cofre, "/cofre",
	}
	if p.Acao == "terminal" {
		args = append(args, "--ro-bind", raiz+"/journal", "/journal", "--ro-bind", raiz+"/trava", "/trava")
	} else {
		args = append(args, "--ro-bind", raiz+"/copias", "/origem")
	}
	args = append(args,
		"--setenv", "FA_QA_CUSTODIA_PRIMEIRO_PAI", "1", "--chdir", "/", "--remount-ro", "/")
	args = append(args, argsUIDSocketQA()...)
	c := exec.CommandContext(ctx, "/usr/bin/bwrap", append(args, "/ator", "-test.run=^TestCustodianteRodadaPrimeiroPai$", "-test.timeout=15s")...)
	c.Env = []string{}
	c.ExtraFiles = fds
	c.Stdin = bytes.NewReader(b)
	c.WaitDelay = time.Second
	var out bytes.Buffer
	c.Stdout = limiteComMaxQA{&out, limiteAtorPrimeiroPaiQA}
	if err := c.Run(); err != nil {
		return err
	}
	if saida == nil {
		return nil
	}
	b, ok := bytes.CutSuffix(out.Bytes(), []byte("\nPASS\n"))
	if !ok || json.Unmarshal(b, saida) != nil {
		return errAtorPrimeiroPaiQA
	}
	return nil
}

func TestCustodianteRodadaPrimeiroPai(t *testing.T) {
	if os.Getenv("FA_QA_CUSTODIA_PRIMEIRO_PAI") != "1" {
		t.Skip("auxiliar do cofre da rodada hospedada")
	}
	if os.Geteuid() != uidAtorSocketQA || !semMarcadorPrimeiroPaiQA("/run") || !semMarcadorPrimeiroPaiQA("/mnt") {
		t.Fatal(errAtorPrimeiroPaiQA)
	}
	p, err := lerQuadroPrimeiroPaiQA[custodiaPedidoRodadaQA](os.Stdin, limiteAtorPrimeiroPaiQA)
	exigirEtapaPrimeiroPaiQA(t, "pedido do custodiante", err)
	if p.Acao == "material" {
		if !somenteLeituraAtorQA("/origem") || !somenteLeituraAtorQA("/cofre") {
			t.Fatal(errAtorPrimeiroPaiQA)
		}
		ma, d, err := (copia.Motor{}).ConferirManifestoComDigestDoDump(p.Origem, schemaPrimeiroPaiQA, "/origem", p.Conjunto, p.Destinatario, p.Destino)
		exigirEtapaPrimeiroPaiQA(t, "material cifrado relido", err)
		catalogo := rotina.CatalogoDropbox{Conjunto: p.Conjunto, Manifesto: ma}
		autoridade := rotina.Adocao{Alvo: p.Alvo, Banco: p.Origem, Schema: schemaPrimeiroPaiQA, DestinatarioGPG: p.Destinatario,
			Dropbox: espelho.AdocaoDropbox{Conta: "dbid:conta_sintetica", Aplicativo: "app-sintetico", PastaID: "id:pasta_sintetica"}}
		if catalogo.SHA256(autoridade) != p.Catalogo {
			t.Fatal(errAtorPrimeiroPaiQA)
		}
		if json.NewEncoder(os.Stdout).Encode(materialCifraRodadaQA{ma, d}) != nil {
			t.Fatal(errAtorPrimeiroPaiQA)
		}
		return
	}
	c, err := custodiadigital.Abrir("/cofre")
	exigirEtapaPrimeiroPaiQA(t, "cofre gravável exclusivo", err)
	defer c.Close()
	switch p.Acao {
	case "fixar":
		exigirEtapaPrimeiroPaiQA(t, "fixação da cópia", c.Fixar("/origem", p.Vinculo))
	case "terminal":
		p.Fonte.RaizJournal, p.Fonte.RaizTrava = "/journal", "/trava"
		if p.Fonte.Alvo != p.Vinculo.Alvo || p.Vinculo.IntencaoSHA256 != "" || confirmarTerminalRetidoQA == nil {
			t.Fatal(errAtorPrimeiroPaiQA)
		}
		l, err := execucao.AbrirLeitorTerminal(p.Fonte)
		exigirEtapaPrimeiroPaiQA(t, "fonte pinada do terminal", err)
		trava := os.NewFile(3, "descrição autenticada da trava")
		defer trava.Close()
		p.Vinculo.IntencaoSHA256 = p.Intencao
		r, err := confirmarTerminalRetidoQA(c, t.Context(), l, p.Vinculo, p.Operacao, p.Plano, trava)
		switch {
		case errors.Is(err, execucao.ErrTrava):
			t.Fatal("descritor operacional recusado")
		case errors.Is(err, execucao.ErrJournal):
			t.Fatal("journal do terminal recusado")
		}
		exigirEtapaPrimeiroPaiQA(t, "terminal durável", err)
		exigirEtapaPrimeiroPaiQA(t, "recibo do terminal", json.NewEncoder(os.Stdout).Encode(r))
	case "conferir":
		e, err := c.Consultar(p.Vinculo)
		if err != nil || e.Desfecho != nil {
			t.Fatal(errAtorPrimeiroPaiQA)
		}
	default:
		t.Fatal(errAtorPrimeiroPaiQA)
	}
}

// Só a compilação da projeção fornece o leitor de descrição compartilhada.
var confirmarTerminalRetidoQA func(*custodiadigital.Custodia, context.Context, *execucao.LeitorTerminal,
	custodiadigital.Vinculo, string, string, *os.File) (custodiadigital.ReciboTerminal, error)
