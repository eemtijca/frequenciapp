// Especifica a troca da imagem e a preservação da intenção após resultado incerto.
package implantacao_test

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
)

func TestImplantaSomenteImagemAtestadaEConfirmaSobATrava(t *testing.T) {
	p, d := pedido(t)
	a := prepararMotor(t)
	original, err := os.Stat(a.lock)
	if err != nil {
		t.Fatal(err)
	}
	var intencao string
	sondarTrava := func(ctx context.Context) error {
		return exec.CommandContext(ctx, "/usr/bin/flock", "-n", "-E", "78", a.lock, "/bin/true").Run()
	}
	exigirTrava := func(ctx context.Context) {
		t.Helper()
		var ocupado *exec.ExitError
		if err := sondarTrava(ctx); !errors.As(err, &ocupado) || ocupado.ExitCode() != 78 {
			t.Fatalf("trava não mantida durante o fluxo: %v", err)
		}
	}
	d.observando = func(ctx context.Context) {
		exigirTrava(ctx)
		if !d.fezPartida {
			a.exigirTentativas(t, 0)
		} else if _, err := os.Lstat(filepath.Join(intencao, "desfecho.json")); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("desfecho publicado antes da observação final: %v", err)
		}
	}
	var dados []byte
	d.partida = func(ctx context.Context, _ implantacao.Partida) error {
		exigirTrava(ctx)
		intencao = filepath.Join(a.RaizJournal, a.exigirTentativas(t, 1)[0].Name())
		dados = lerIntencaoAtualizacao(t, intencao, a.Alvo)
		return nil
	}
	r := implantacao.Implantar(t.Context(), p, d, a.abrir(t))
	if r.Estado != implantacao.Confirmado || r.Motivo != "app_atualizado" || d.eventos != "observar,subir,observar," {
		t.Fatalf("troca não confirmada: %+v %s", r, d.eventos)
	}
	a.exigirTentativas(t, 1)
	conferirDesfechoAtualizacao(t, intencao, dados)
	if atual, err := os.Stat(a.lock); err != nil || !os.SameFile(original, atual) || sondarTrava(t.Context()) != nil {
		t.Fatalf("inode não preservado e liberado: %v", err)
	}
}

func id(c string) string { return strings.Repeat(c, 64) }

func pedido(t *testing.T) (implantacao.Pedido, *duble) {
	t.Helper()
	p, e := implantacao.Preparar(configuracao())
	if e != nil {
		t.Fatal(e)
	}
	v := p.Dados()
	instancia := func(c string) implantacao.Instancia {
		return implantacao.Instancia{ID: id(c), Inicio: "2026-05-20T16:00:00Z"}
	}
	const nome = "20260212000000_inicial"
	const sql = "-- conteúdo sintético da migração já aplicada\n"
	migracoes := []lote.Entrada{{Caminho: "prisma/migrations", Modo: "040000"}, {Caminho: "prisma/migrations/" + nome, Modo: "040000"}, {Caminho: "prisma/migrations/" + nome + "/migration.sql", Modo: "100644", Conteudo: sql}}
	anterior := implantacao.Observacao{
		Identidade:        implantacao.Identidade{Projeto: v.Projeto, Daemon: "daemon-da-prova", Banco: id("9"), Redes: map[string]string{"prova-fa_interna": id("8")}, Preservados: map[string]implantacao.Instancia{"db": instancia("d"), "caddy": instancia("e")}},
		App:               implantacao.App{Instancia: instancia("1"), ImagemID: "sha256:" + id("2"), Revisao: base, RevisaoSaude: base, Saudavel: true, SHA256Modelo: v.SHA256ModeloBase},
		ImagemCandidataID: "sha256:" + id("3"), Historico: []lote.Registro{{Nome: nome, SHA256: fmt.Sprintf("%x", sha256.Sum256([]byte(sql))), Completa: true}},
	}
	posterior := anterior
	posterior.App = implantacao.App{Instancia: instancia("4"), ImagemID: anterior.ImagemCandidataID, Revisao: alvo, RevisaoSaude: alvo, Saudavel: true, SHA256Modelo: v.SHA256ModeloAlvo}
	pedido := implantacao.Pedido{AlvoOperacional: id("6"), Plano: p, Identidade: anterior.Identidade, AppBase: anterior.App,
		MigracoesBase: lote.Inventario{Revisao: base, Entradas: migracoes}, MigracoesAlvo: lote.Inventario{Revisao: alvo, Entradas: migracoes},
		Evidencia: implantacao.EvidenciaAtestada{Vinculo: v, ImagemBaseID: anterior.App.ImagemID, ImagemAlvoID: anterior.ImagemCandidataID},
	}
	qualificarPedido(t, &pedido, anterior.Historico)
	return pedido, &duble{anterior: anterior, posterior: posterior}
}

type duble struct {
	anterior, posterior implantacao.Observacao
	eventos             string
	fezPartida          bool
	partida             func(context.Context, implantacao.Partida) error
	observando          func(context.Context)
}

func (d *duble) Observar(ctx context.Context, _ implantacao.Plano) (implantacao.Observacao, error) {
	d.eventos += "observar,"
	if d.observando != nil {
		d.observando(ctx)
	}
	if d.fezPartida {
		return d.posterior, nil
	}
	return d.anterior, nil
}

func (d *duble) AplicarApp(ctx context.Context, p implantacao.Partida) error {
	d.eventos += "subir,"
	if _, e := p.ComandoCompose(ctx); e != nil {
		return e
	}
	d.fezPartida = true
	if d.partida != nil {
		return d.partida(ctx, p)
	}
	return nil
}
