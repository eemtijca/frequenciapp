//go:build integration

// Exercita o vínculo entre quadro, marcador e migrador sem cliente ou servidor SQL.
package compose

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/troca"
)

func aprovacaoIntencaoSinteticaQA() migrador.Aprovacao {
	return migrador.Aprovacao{
		Base: strings.Repeat("a", 40), Alvo: strings.Repeat("b", 40),
		Identidade:    migrador.Identidade{Cluster: "1234", Banco: nomeBancoPrimeiroPaiQA, BancoOID: "10", Schema: schemaPrimeiroPaiQA, SchemaOID: "20", Usuario: aplicadorPrimeiroPaiQA},
		ImpressaoBase: id("c"), ImpressaoAlvo: id("d"), BackupSHA256: id("e"),
		Anteriores: []migrador.Migracao{{Nome: historicaPrimeiroPaiQA, SHA256: shaQA([]byte(sqlBasePrimeiroPaiQA))}},
		Novas:      []migrador.Migracao{{Nome: aditivaPrimeiroPaiQA, SHA256: shaQA([]byte(sqlNovoPrimeiroPaiQA))}},
	}
}

func socketIntencaoSinteticoQA(t *testing.T) (string, observacao.SocketEsperado) {
	t.Helper()
	dir, err := os.MkdirTemp("", "pin-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	nome := filepath.Join(dir, filepath.Base(socketAdocaoPrimeiroPaiQA))
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: nome, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	var st syscall.Stat_t
	if err := syscall.Lstat(nome, &st); err != nil {
		t.Fatal(err)
	}
	return dir, observacao.SocketEsperado{Caminho: nome, UID: st.Uid, Dispositivo: uint64(st.Dev), Inode: st.Ino}
}

func TestDDLPrimeiroPaiRegistroIntencao(t *testing.T) {
	if os.Geteuid() != uidAtorSocketQA || os.Getegid() != uidAtorSocketQA {
		t.Skip("registro offline com identidade equivalente à do ator")
	}
	_, pin := socketIntencaoSinteticoQA(t)
	a := aprovacaoIntencaoSinteticaQA()
	p := migrador.Pedido{Base: a.Base, Alvo: a.Alvo, Aprovacao: a, Arquivos: []migrador.Arquivo{{Nome: historicaPrimeiroPaiQA, SQL: sqlBasePrimeiroPaiQA}, {Nome: aditivaPrimeiroPaiQA, SQL: sqlNovoPrimeiroPaiQA}}}
	plano := troca.Vinculo{Base: a.Base, Alvo: a.Alvo, Projeto: projetoQA,
		Referencia: "imagem@sha256:" + id("a"), SHA256ModeloBase: id("b"), SHA256ModeloAlvo: id("c")}
	marcador := pastaMarcadorReferenciaQA(t, t.TempDir())
	registro := filepath.Join(filepath.Dir(marcador), nomeIntencaoDDLReferenciaQA)
	recibo := reciboCifraReferenciaQA{SHA256: a.BackupSHA256, Bytes: 23}
	outroRecibo := recibo
	outroRecibo.SHA256 = id("a")
	if r, err := registrarIntencaoDDLReferenciaQA(marcador, plano, p, pin, id("d"), outroRecibo); err == nil || r != nil {
		t.Fatal("recibo divergente aceito")
	}
	if _, err := os.Lstat(registro); !os.IsNotExist(err) {
		t.Fatal("recusa criou um registro")
	}
	r, err := registrarIntencaoDDLReferenciaQA(marcador, plano, p, pin, id("d"), recibo)
	if err != nil {
		t.Fatal(err)
	}
	defer r.raiz.Close()
	corpo, err := os.ReadFile(registro)
	var i intencaoDDLReferenciaQA
	if err != nil || json.Unmarshal(corpo, &i) != nil || i.Plano != plano || i.Aprovacao.Identidade != a.Identidade ||
		i.Socket != pin || i.ReciboCifra != recibo || i.DadosSHA256 != id("d") || !semMarcadorPrimeiroPaiQA(marcador) {
		t.Fatal("vínculos da intenção gravada não conferem")
	}
	proposto := entradaSQLPrimeiroPaiQA{Aprovacao: a, Pin: pin}
	proposto.Pin.Caminho = socketAdocaoPrimeiroPaiQA
	divergente := proposto
	divergente.Aprovacao.Identidade.Cluster = "5678"
	if proj, err := r.projetar(&divergente); err == nil || proj != nil || !semMarcadorPrimeiroPaiQA(marcador) {
		t.Fatal("projeção de outra aprovação não foi recusada antes do marcador")
	}
	proj, err := r.projetar(&proposto)
	if err != nil {
		t.Fatal(err)
	}
	defer proj.fechar()
	b, err := os.ReadFile(marcador)
	digest := shaQA(corpo)
	esperado := (migrador.Pedido{IntencaoSHA256: digest, Aprovacao: a}).Marcador()
	if err != nil || string(b) != esperado || proposto.IntencaoSHA256 != digest || proposto.Marcador != proj.pin {
		t.Fatal("quadro e marcador não carregaram o digest do registro confirmado")
	}
	if proj.revogar() != nil || !r.conferir() || !semMarcadorPrimeiroPaiQA(marcador) {
		t.Fatal("revogação perdeu o registro")
	}
	if repetida, err := registrarIntencaoDDLReferenciaQA(marcador, plano, p, pin, id("d"), recibo); err == nil || repetida != nil {
		t.Fatal("revogação liberou uma segunda intenção na mesma raiz")
	}
	proposto.IntencaoSHA256, proposto.Marcador = "", pinoAtorPrimeiroPaiQA{}
	if outra, err := r.projetar(&proposto); err == nil || outra != nil || !semMarcadorPrimeiroPaiQA(marcador) {
		t.Fatal("revogação liberou outro marcador para a mesma intenção")
	}
	// O mesmo conteúdo em outro inode não confirma a intenção já registrada.
	substituto := filepath.Join(filepath.Dir(registro), "substituto")
	if os.WriteFile(substituto, corpo, 0400) != nil || os.Rename(substituto, registro) != nil {
		t.Fatal("controle indisponível")
	}
	if r.conferir() {
		t.Fatal("intenção substituída ainda confere")
	}
	if proj, err := r.projetar(&proposto); err == nil || proj != nil || !semMarcadorPrimeiroPaiQA(marcador) {
		t.Fatal("intenção substituída voltou a conceder autorização")
	}
}

func TestDDLPrimeiroPaiVinculoMarcador(t *testing.T) {
	if os.Getenv("FA_QA_INTENCAO_REFERENCIA") != "1" {
		t.Skip("vínculo offline executado pelo lançador externo")
	}
	if os.Geteuid() != uidAtorSocketQA || os.Getegid() != uidAtorSocketQA {
		t.Fatal("identidade da sonda divergente")
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	rede, err := os.Readlink("/proc/self/ns/net")
	if err != nil {
		t.Fatal(err)
	}
	dir, pin := socketIntencaoSinteticoQA(t)
	pin.Caminho = socketAdocaoPrimeiroPaiQA
	i := entradaSQLPrimeiroPaiQA{Pin: pin, Aprovacao: aprovacaoIntencaoSinteticaQA(), Rede: rede}
	marcador := pastaMarcadorReferenciaQA(t, t.TempDir())
	conteudo := (migrador.Pedido{Aprovacao: i.Aprovacao, IntencaoSHA256: id("1")}).Marcador()
	proj, err := projetarMarcadorReferenciaQA(marcador, conteudo)
	if err != nil {
		t.Fatal(err)
	}
	defer proj.fechar()
	defer func() {
		if err := proj.revogar(); err != nil {
			t.Error(err)
		}
	}()
	for _, caso := range []struct {
		nome, modo, digest string
		montar             bool
	}{
		{"exata", "aplicar", id("1"), true},
		{"ausente", "aplicar", "", true},
		{"malformada", "aplicar", "digest", true},
		{"divergente", "aplicar", id("2"), true},
		{"sem-marcador", "aplicar", id("1"), false},
		{"observacao-limpa", "observar", "", false},
		{"observacao-com-digest", "observar", id("1"), false},
		{"observacao-com-marcador", "observar", "", true},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			q := i
			q.IntencaoSHA256 = caso.digest
			args := []string{"--unshare-all", "--die-with-parent", "--cap-drop", "ALL", "--clearenv", "--proc", "/proc", "--dev", "/dev",
				"--perms", "0700", "--tmpfs", "/tmp", "--ro-bind", dir, dirAtorSocketQA, "--ro-bind", exe, "/ator"}
			var fds []*os.File
			if caso.montar {
				q.Marcador = proj.pin
				args, fds = proj.anexar(args)
			}
			args = append(args, "--remount-ro", "/", "--setenv", "FA_QA_FILHO_INTENCAO", caso.modo, "/ator", "-test.run=^TestProcessoIntencaoDDLReferencia$")
			b, err := json.Marshal(q)
			if err != nil {
				t.Fatal(err)
			}
			ctx, cancelar := context.WithTimeout(t.Context(), 10*time.Second)
			defer cancelar()
			cmd := exec.CommandContext(ctx, "/usr/bin/bwrap", args...)
			cmd.Env, cmd.ExtraFiles, cmd.Stdin = []string{}, fds, bytes.NewReader(b)
			saida, err := cmd.CombinedOutput()
			esperado := "RECUSADO\nPASS\n"
			if caso.nome == "exata" || caso.nome == "observacao-limpa" {
				esperado = "LIMITE DA SESSAO\nPASS\n"
			}
			if err != nil || string(saida) != esperado {
				t.Fatalf("got %q (%v), quer %q", saida, err, esperado)
			}
		})
	}
}

func TestProcessoIntencaoDDLReferencia(t *testing.T) {
	modo := os.Getenv("FA_QA_FILHO_INTENCAO")
	if modo == "" {
		t.Skip("filho sintético da prova de vínculo")
	}
	i, err := lerQuadroPrimeiroPaiQA[entradaSQLPrimeiroPaiQA](os.Stdin, limiteAtorPrimeiroPaiQA)
	rede, e := os.Readlink("/proc/self/ns/net")
	var fs syscall.Statfs_t
	if e != nil || err != nil || rede == i.Rede || os.Geteuid() != uidAtorSocketQA || os.Getegid() != uidAtorSocketQA ||
		syscall.Statfs(dirAtorSocketQA, &fs) != nil || fs.Flags&1 == 0 || i.Pin.Conferir() != nil || i.identidadeInvalida() {
		t.Fatal("perímetro offline não confirmado")
	}
	const cliente = "/cliente-ausente"
	if _, err := os.Lstat(cliente); !os.IsNotExist(err) {
		t.Fatal("cliente não deve existir")
	}
	estado, err := executarSQLPrimeiroPaiQA(t.Context(), modo, i, cliente)
	switch {
	case errors.Is(err, migrador.ErrSessao) && estado != migrador.Aplicado:
		_, _ = os.Stdout.WriteString("LIMITE DA SESSAO\n")
	case errors.Is(err, migrador.ErrAutorizacao), errors.Is(err, errReferenciaPrimeiroPaiQA):
		_, _ = os.Stdout.WriteString("RECUSADO\n")
	default:
		t.Fatalf("estado=%s, diagnóstico=%v", estado, err)
	}
}
