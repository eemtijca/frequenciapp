// Exercita as contraprovas sem Docker, rede ou PostgreSQL.
package runtimecompose

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"maps"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retratoapp"
)

func TestDDLPrimeiroPaiRecusaPerimetro(t *testing.T) {
	ctx, cancelar := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancelar()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal("binário do teste ausente")
	}
	c := exec.CommandContext(ctx, exe, "-test.run=^"+testeReferenciaPrimeiroPaiQA+"$")
	c.Env = []string{"FA_QA_ENGINE=1"}
	b, err := c.CombinedOutput()
	var saida *exec.ExitError
	if !errors.As(err, &saida) || saida.ExitCode() != 1 || !bytes.Contains(b, []byte("perímetro descartável não comprovado")) {
		t.Fatal("a variável de ambiente isolada não deve admitir a referência")
	}
}

func TestDDLPrimeiroPaiCanalPrivado(t *testing.T) {
	// O plano inclui hashes do backup, mas não seu conteúdo nem suas credenciais.
	var p pedidoReferenciaPrimeiroPaiQA
	a, v := &p.Adocao, &p.Plano.Vinculo
	a.Engine.Raiz, a.Engine.Socket = adocaoQA+"/dados", observador.SocketEsperado{Caminho: adocaoQA + "/engine.sock", Inode: 8}
	a.Engine.VolumeBanco.Origem = a.Engine.Raiz + "/volumes/" + volumeQA + "/_data"
	a.Banco = retratoapp.BancoEsperado{Socket: observador.SocketEsperado{Caminho: socketAdocaoPrimeiroPaiQA, UID: uidAtorSocketQA, Inode: 9}, Porta: 5432,
		Cluster: "100", Nome: "qa", Schema: "public", BancoOID: "1", SchemaOID: "2"}
	v.Base, v.Alvo = strings.Repeat("1", 40), strings.Repeat("2", 40)
	a.Engine.RevisaoApp = v.Base
	p.Plano.Aprovacao = migrador.Aprovacao{Base: v.Base, Alvo: v.Alvo, BackupSHA256: strings.Repeat("3", 64),
		Identidade: migrador.Identidade{Cluster: a.Banco.Cluster, Banco: a.Banco.Nome, Schema: a.Banco.Schema, BancoOID: a.Banco.BancoOID, SchemaOID: a.Banco.SchemaOID}}
	p.Plano.TestemunhoSHA256 = strings.Repeat("4", 64)
	p.Plano.AmbienteSHA256, p.Plano.CustodiaSHA256 = strings.Repeat("5", 64), strings.Repeat("6", 64)
	p.Epoca, p.Sequencia = 1, 1
	p.Config = ed25519.NewKeyFromSeed(bytes.Repeat([]byte{1}, ed25519.SeedSize))
	p.Qualificar = ed25519.NewKeyFromSeed(bytes.Repeat([]byte{2}, ed25519.SeedSize))
	b, err := json.Marshal(p)
	if err != nil {
		t.Fatal(err)
	}
	quadro, err := lerQuadroPrimeiroPaiQA[pedidoReferenciaPrimeiroPaiQA](bytes.NewReader(b), limitePedidoPrimeiroPaiQA)
	if err != nil || !quadro.confere() {
		t.Fatal("pins sintéticos não atravessaram o quadro")
	}
	for _, caso := range []struct{ nome, quadro string }{
		{"credencial não pertence ao contrato", `{"Senha":"marcador-inofensivo",` + string(b[1:])},
		{"chave repetida", `{"Sequencia":1,` + string(b[1:])},
		{"segundo quadro", string(b) + `{}`},
		{"truncado", string(b[:len(b)-1])},
		{"excesso", string(b) + strings.Repeat(" ", limitePedidoPrimeiroPaiQA)},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			if _, err := lerQuadroPrimeiroPaiQA[pedidoReferenciaPrimeiroPaiQA](strings.NewReader(caso.quadro), limitePedidoPrimeiroPaiQA); err == nil {
				t.Fatal("aceitou um quadro inválido")
			}
		})
	}
	for _, caso := range []struct {
		nome  string
		mudar func(*pedidoReferenciaPrimeiroPaiQA)
	}{
		{"socket do host", func(p *pedidoReferenciaPrimeiroPaiQA) { p.Adocao.Engine.Socket.Caminho = "/var/run/docker.sock" }},
		{"nome do volume em vez do alias autenticado", func(p *pedidoReferenciaPrimeiroPaiQA) {
			p.Adocao.Banco.Socket.Caminho = p.Adocao.Engine.VolumeBanco.Origem + "/socket/" + nomeSocketQA
		}},
		{"identidade SQL de outro cluster", func(p *pedidoReferenciaPrimeiroPaiQA) { p.Plano.Aprovacao.Identidade.Cluster = "999" }},
		{"sem pin do backup", func(p *pedidoReferenciaPrimeiroPaiQA) { p.Plano.Aprovacao.BackupSHA256 = "" }},
		{"assinantes iguais", func(p *pedidoReferenciaPrimeiroPaiQA) { p.Config = p.Qualificar }},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			outro := quadro
			caso.mudar(&outro)
			if outro.confere() {
				t.Fatal("aceitou insumo divergente")
			}
		})
	}
	if e, digest, err := emitirEmReferenciaPrimeiroPaiQA(t, t.Context(), quadro, observador.SocketEsperado{}, 0); err == nil || digest != "" || len(e.Prova) != 0 || len(e.Recibo.Manifesto) != 0 {
		t.Fatal("canal saiu da adoção sem perímetro comprovado")
	}
}

func TestDDLPrimeiroPaiObservacoes(t *testing.T) {
	base, alvo := strings.Repeat("a", 40), strings.Repeat("b", 40)
	h := []lote.Registro{{Nome: historicaPrimeiroPaiQA, SHA256: strings.Repeat("c", 64), Completa: true}}
	g := genealogiaPrimeiroPaiQA{base: lote.Inventario{Revisao: base}, alvo: lote.Inventario{Revisao: alvo}, historico: h,
		arquivos: []migrador.Arquivo{{Nome: historicaPrimeiroPaiQA}, {Nome: aditivaPrimeiroPaiQA, SQL: sqlNovoPrimeiroPaiQA}}}
	testemunha := strings.Repeat("d", 64)
	a := fasePrimeiroPaiQA{Banco: retratoapp.BancoEsperado{Cluster: "100", Socket: observador.SocketEsperado{Inode: 7}},
		Volume: observador.VolumeBanco{Origem: "/volume-fixture"}, TestemunhaHash: testemunha,
		Retrato: retratoapp.Retrato{ImpressaoBanco: "impressao", RevisaoSaude: base, Historico: h,
			Fisico: observador.Retrato{RevisaoApp: base, Daemon: "daemon", Projeto: "projeto", ImagemAppID: "sha256:" + strings.Repeat("e", 64), ImagemCandidataID: "sha256:" + strings.Repeat("f", 64),
				App: observador.Instancia{ID: "app-base", Inicio: "inicio"}, Preservados: map[string]observador.Instancia{"db": {ID: "db-base", Inicio: "inicio-db"}}, Redes: map[string]string{"interna": "rede-base"}}}}
	b := a
	b.Retrato.Historico = []lote.Registro{h[0], {Nome: aditivaPrimeiroPaiQA, SHA256: shaQA([]byte(sqlNovoPrimeiroPaiQA)), Completa: true}}
	c := b
	c.Retrato.RevisaoSaude, c.Retrato.Fisico.RevisaoApp = alvo, alvo
	c.Retrato.Fisico.ImagemAppID = a.Retrato.Fisico.ImagemCandidataID
	c.Retrato.Fisico.App = observador.Instancia{ID: "app-alvo", Inicio: "inicio-alvo"}
	if !g.confereFases(a, b, c, testemunha) {
		t.Fatal("ordem base, DDL, troca deveria ser aceita")
	}
	if g.confereFases(a, c, b, testemunha) {
		t.Fatal("aceitou troca antes do DDL observado no app base")
	}
	for _, caso := range []struct {
		nome  string
		mudar func(*fasePrimeiroPaiQA)
	}{
		{"testemunha divergente", func(f *fasePrimeiroPaiQA) { f.TestemunhaHash = strings.Repeat("9", 64) }},
		{"socket diferente", func(f *fasePrimeiroPaiQA) { f.Banco.Socket.Inode++ }},
		{"db reiniciado", func(f *fasePrimeiroPaiQA) {
			f.Retrato.Fisico.Preservados = maps.Clone(f.Retrato.Fisico.Preservados)
			f.Retrato.Fisico.Preservados["db"] = observador.Instancia{ID: "db-base", Inicio: "outro"}
		}},
		{"migração não registrada", func(f *fasePrimeiroPaiQA) { f.Retrato.Historico = h }},
		{"volume diferente", func(f *fasePrimeiroPaiQA) { f.Volume.Origem += "-outro" }},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			outro := c
			caso.mudar(&outro)
			if g.confereFases(a, b, outro, testemunha) {
				t.Fatal("aceitou fase divergente")
			}
		})
	}
}

func TestDDLPrimeiroPaiIsolamentoDaRecuperacao(t *testing.T) {
	ref := depositoPrimeiroPaiQA{"100", referenciaQA + "/volume", observador.SocketEsperado{Caminho: referenciaQA + "/pg/.s.PGSQL.5432", Inode: 7, Dispositivo: 1}}
	origem := depositoPrimeiroPaiQA{"200", adocaoQA + "/volume", observador.SocketEsperado{Caminho: adocaoQA + "/pg/.s.PGSQL.5432", Inode: 7, Dispositivo: 2}}
	receptor := depositoPrimeiroPaiQA{"300", adocaoQA + "/volume-receptor", observador.SocketEsperado{Caminho: adocaoQA + "/receptor/.s.PGSQL.5432", Inode: 8, Dispositivo: 2}}
	if !bancosSeparadosPrimeiroPaiQA(ref, origem, receptor) {
		t.Fatal("três bancos descartáveis independentes deveriam ser admitidos")
	}
	for _, caso := range []struct {
		nome  string
		mudar func(*depositoPrimeiroPaiQA)
	}{
		{"cluster da origem", func(d *depositoPrimeiroPaiQA) { d.Cluster = origem.Cluster }},
		{"inode da origem com outro nome", func(d *depositoPrimeiroPaiQA) { d.Socket.Inode = origem.Socket.Inode }},
		{"volume dentro da origem", func(d *depositoPrimeiroPaiQA) { d.Volume = origem.Volume + "/receptor" }},
		{"volume da referência", func(d *depositoPrimeiroPaiQA) { d.Volume = ref.Volume }},
		{"caminho externo", func(d *depositoPrimeiroPaiQA) { d.Socket.Caminho = "/run/postgresql/.s.PGSQL.5432" }},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			outro := receptor
			caso.mudar(&outro)
			if bancosSeparadosPrimeiroPaiQA(ref, origem, outro) {
				t.Fatal("aceitou recuperação fora do isolamento")
			}
		})
	}
}

// Isola o gate do consumidor: o mesmo processo que teria de passar pela
// exigência de UID 0 do lançador não pode executar a operação composta.
// O socket é só um inode local. Não se abre cliente ou autenticação.
func TestDDLPrimeiroPaiPapeis(t *testing.T) {
	redePai := os.Getenv("FA_DDL_QA_REDE_HOST")
	if redePai == "" {
		t.Skip("exige referência externa do namespace offline")
	}
	rede, err := os.Readlink("/proc/self/ns/net")
	if err != nil || rede == redePai {
		t.Fatal("namespace offline não demonstrado")
	}
	uid := os.Geteuid()
	if uid != 0 && uid != 1000 {
		t.Fatal("UID da sonda fora dos dois papéis")
	}
	pasta := t.TempDir()
	autorizar, banco := filepath.Join(pasta, "aut"), filepath.Join(pasta, "db")
	for _, d := range []string{autorizar, banco} {
		if os.Mkdir(d, 0700) != nil {
			t.Fatal("diretório privativo ausente")
		}
	}
	socket := filepath.Join(banco, ".s.PGSQL.5432")
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: socket, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	var st syscall.Stat_t
	if syscall.Lstat(socket, &st) != nil || int(st.Uid) != uid {
		t.Fatal("identidade física da sonda não confirmada")
	}
	d := migrador.Destino{PSQL: clientePGQA, Banco: "qa_primeiro_pai", Usuario: "ensaio", Socket: banco, Porta: 5432, SocketEsperado: observador.SocketEsperado{Caminho: socket, UID: st.Uid, Dispositivo: uint64(st.Dev), Inode: st.Ino}}
	e := migracaooperacional.Ensaio{Destino: d, RedeDoHost: redePai, RaizAutorizacao: autorizar}
	e.Backup.Diretorio = filepath.Join(pasta, "copia")
	if err := migrador.ConferirDestinoAditivo(d, migrador.Identidade{Banco: d.Banco, Usuario: d.Usuario}); err != nil {
		t.Fatal("o socket sintético não passou pelo pin físico")
	}
	pin := e.AmbienteCompostoSHA256()
	if (uid == 1000) != hashValido.MatchString(pin) {
		t.Fatal("a guarda ambiental não separou os dois papéis")
	}
	if uid == 0 {
		t.Log("UID administrador recusado pelo consumidor mesmo com pin físico válido")
	} else {
		t.Log("UID do ator passou pela guarda ambiental; nenhum cliente executado")
	}
}

// Consome os mesmos objetos usados pela fixture hospedada, sem provisionar.
func TestDDLPrimeiroPaiMontarEmissao(t *testing.T) {
	pasta := os.Getenv("FA_QA_PRIMEIRO_PAI")
	if pasta == "" {
		t.Skip("exige a genealogia preparada, sem Engine")
	}
	g := lerGenealogiaPrimeiroPaiQA(t, t.Context(), filepath.Join(pasta, "primeiro-pai.git"))
	e, i := prepararEmissaoComInventariosQA(t, func(*testing.T) (lote.Inventario, lote.Inventario, []migrador.Migracao, []migrador.Migracao) {
		return g.base, g.alvo, []migrador.Migracao{{Nome: g.arquivos[0].Nome, SHA256: somaProva([]byte(g.arquivos[0].SQL))}}, []migrador.Migracao{{Nome: g.arquivos[1].Nome, SHA256: somaProva([]byte(g.arquivos[1].SQL))}}
	})
	frame := pedidoReferenciaPrimeiroPaiQA{Adocao: i.Adocao, Plano: i.PlanoAdotado, Epoca: 2, Sequencia: 3, Config: chaveEmissao("config QA"), Qualificar: chaveEmissao("qualificar QA")}
	a := &frame.Adocao
	a.Engine.Raiz, a.Engine.Socket = adocaoQA+"/dados", observador.SocketEsperado{Caminho: adocaoQA + "/engine.sock", Inode: 1}
	a.Engine.VolumeBanco.Origem = a.Engine.Raiz + "/volumes/" + volumeQA + "/_data"
	a.Banco.Socket = observador.SocketEsperado{Caminho: socketAdocaoPrimeiroPaiQA, Inode: 2, UID: 1000}
	i.PlanoAdotado = migracaooperacional.Plano{}
	i.PedidoDDL.Arquivos = nil
	troca, entrada, err := prepararEmissaoPrimeiroPaiQA(frame, g, e.p, i)
	if err != nil || troca.MigracoesAlvo.PrimeiroPai != g.base.Revisao || !slices.Equal(entrada.PedidoDDL.Arquivos, g.arquivos) || entrada.Epoca != frame.Epoca || entrada.Sequencia != frame.Sequencia || entrada.PlanoAdotado.Aprovacao.BackupSHA256 != frame.Plano.Aprovacao.BackupSHA256 {
		t.Fatal("fiação do pedido aditivo divergiu dos objetos e dos pins")
	}
	outro := g
	outro.alvo.PrimeiroPai = outro.alvo.Revisao
	if _, _, err := prepararEmissaoPrimeiroPaiQA(frame, outro, e.p, i); err == nil {
		t.Fatal("uma genealogia divergente alcançou o aplicador")
	}
	i.PedidoDDL.Aprovacao.BackupSHA256 = frame.Plano.Aprovacao.BackupSHA256
	if _, _, err := prepararEmissaoPrimeiroPaiQA(frame, g, e.p, i); err == nil {
		t.Fatal("a cifra da adoção foi reutilizada na referência")
	}
}
