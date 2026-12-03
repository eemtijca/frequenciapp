// Exercita a admissão do primeiro lote aditivo versionado sem conceder escrita.

//go:build ddl_primeiro_pai_qa

package atualizacao

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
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

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retratoapp"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/runtimecompose"
)

const (
	raizSQLQA       = "prisma/migrations"
	novaDDLQA       = "20261102000000_nova"
	sqlDDLQA        = "ALTER TABLE \"ensaio\" ADD COLUMN \"nota\" INTEGER;\n"
	sqlNaoAditivoQA = "ALTER TABLE \"ensaio\" DROP COLUMN \"nota\";\n"
)

func TestPrimeiroPaiDDLQA(t *testing.T) {
	exigirSandboxDDLQA(t)
	git := criarGenealogiaDDLQA(t)
	p, c := prepararAdmissaoDDLQA(t, git.base, git.alvo)
	j, _ := prepararPilha(t)
	a := agendaAberta()
	a.Motor = j.cfg
	antes := j.registrosDoJournal()
	// Nem a autoridade administrativa nem o transporte devem ser chamados.
	a.Motor.ConferirLegado = func(context.Context) (string, error) {
		t.Fatal("admissão consultou a autoridade de escrita")
		return "", nil
	}
	c.Executor = semTransporteDDLQA{t}
	d := lote.Classificar(git.base, git.alvo, p.HistoricoBanco)
	if d.Classe != lote.RequerEnsaio || d.Motivo != "" || len(d.Anteriores) != 1 || len(d.Novas) != 1 ||
		d.Novas[0].Nome != novaDDLQA || d.Novas[0].SHA256 != soma(sqlDDLQA) {
		t.Fatalf("lote Git não exigiu ensaio: %+v", d)
	}
	t.Logf("base=%s alvo=%s primeiro_pai=%s ddl_sha256=%s classe=%s", git.base.Revisao, git.alvo.Revisao, git.alvo.PrimeiroPai, d.Novas[0].SHA256, d.Classe)

	t.Run("filho direto gera somente a expectativa aditiva", func(t *testing.T) {
		e, err := implantacao.CalcularExpectativaAditiva(p.Troca, p.HistoricoBanco, p.Transicao.Plano, soma(string(c.Prova)))
		if err != nil {
			t.Fatalf("expectativa do primeiro DDL aditivo recusada: %v", err)
		}
		if e.Vinculo.Base != git.base.Revisao || e.Vinculo.Alvo != git.alvo.Revisao ||
			e.Vinculo.BackupSHA256 != soma("cifra sintética anterior") || len(e.Vinculo.PlanoSHA256) != 64 ||
			!slices.Equal(e.Lote.Anteriores, []autoridade.Migracao{{Nome: mig, SHA256: soma(sql)}}) ||
			!slices.Equal(e.Lote.Novas, []autoridade.Migracao{{Nome: novaDDLQA, SHA256: soma(sqlDDLQA)}}) {
			t.Fatalf("expectativa não corresponde à transição dos objetos Git: %+v", e)
		}
	})

	t.Run("evidência da troca deve coincidir com o plano selado", func(t *testing.T) {
		for _, caso := range []struct {
			nome    string
			alterar func(*implantacao.Vinculo)
		}{
			{"projeto", func(v *implantacao.Vinculo) { v.Projeto = "outro" }},
			{"base", func(v *implantacao.Vinculo) { v.Base = git.salto.Revisao }},
			{"alvo", func(v *implantacao.Vinculo) { v.Alvo = git.salto.Revisao }},
			{"referência", func(v *implantacao.Vinculo) { v.Referencia = imagemRef("c") }},
			{"modelo base", func(v *implantacao.Vinculo) { v.SHA256ModeloBase = soma("outro modelo base") }},
			{"modelo alvo", func(v *implantacao.Vinculo) { v.SHA256ModeloAlvo = soma("outro modelo alvo") }},
		} {
			t.Run(caso.nome, func(t *testing.T) {
				outro := p
				caso.alterar(&outro.Troca.Evidencia.Vinculo)
				exigirRecusaAditivaQA(t, outro, c, "evidencia_divergente")
			})
		}
	})

	t.Run("aditivo e exceção histórica são classes distintas", func(t *testing.T) {
		aprovacao := p.Transicao.Plano.Aprovacao
		arqs := []migrador.Arquivo{{Nome: mig, SQL: sql}, {Nome: novaDDLQA, SQL: sqlDDLQA}}
		pedido := migrador.Pedido{Base: git.base.Revisao, Alvo: git.alvo.Revisao, Aprovacao: aprovacao, Arquivos: arqs}
		// O léxico genérico aceita o lote sem pin, mas o destino vazio para antes de conectar.
		semPin := pedido
		semPin.Aprovacao.BackupSHA256 = ""
		if r, err := migrador.Executar(t.Context(), migrador.Destino{}, semPin); r.Estado != migrador.SemCommit || !errors.Is(err, migrador.ErrDestino) {
			t.Fatalf("não chegou à guarda de destino sem I/O: %+v, %v", r, err)
		}
		// Com o mesmo pin, o caminho composto ainda restringe o pedido ao par histórico.
		if err := migrador.ValidarTransicao(pedido); !errors.Is(err, migrador.ErrLote) {
			t.Fatalf("par aditivo não foi recusado pela política histórica: %v", err)
		}
		if v, err := implantacao.VinculoTransicao(p.Troca, p.Transicao.Plano, soma(string(c.Prova))); v != (autoridade.Vinculo{}) ||
			err == nil || err.Error() != "lote_fora_da_transicao_qualificada" {
			t.Fatalf("esperava recusa da montagem do vínculo antes de assinar: %v", err)
		}
		// Prova administrativa válida não suprime a falta do recibo composto.
		invalida := c
		invalida.Assinatura = nil
		exigir(t, Executar(t.Context(), p, a, invalida), implantacao.Deferido, "prova_da_transicao_nao_confirmada")
		exigir(t, Executar(t.Context(), p, a, c), implantacao.Deferido, "qualificacao_nao_confirmada")
		t.Log("prova administrativa admitida; lote não admitido na montagem do recibo composto")
	})

	t.Run("DDL não cai na troca exclusiva", func(t *testing.T) {
		sem := p
		sem.Transicao = nil
		exigir(t, Executar(t.Context(), sem, a, c), implantacao.Deferido, "migracao_sem_troca_integrada")
	})

	t.Run("mesma árvore com primeiro pai diferente", func(t *testing.T) {
		outro, cfg := prepararAdmissaoDDLQA(t, git.base, git.salto)
		d := lote.Classificar(git.base, git.salto, outro.HistoricoBanco)
		if d.Classe != lote.ForaDaPolitica || d.Motivo != "primeiro_pai_divergente" || git.salto.PrimeiroPai != git.alvo.Revisao ||
			!slices.Equal(git.alvo.Entradas, git.salto.Entradas) {
			t.Fatalf("não isolou a diferença de primeiro pai: %+v", d)
		}
		exigirRecusaAditivaQA(t, outro, cfg, "primeiro_pai_divergente")
		cfg.Executor = c.Executor
		exigir(t, Executar(t.Context(), outro, a, cfg), implantacao.Deferido, d.Motivo)
	})

	t.Run("outro blob aditivo no filho direto", func(t *testing.T) {
		outro, cfg := prepararAdmissaoDDLQA(t, git.base, git.outroLote)
		d := lote.Classificar(git.base, git.outroLote, outro.HistoricoBanco)
		if d.Classe != lote.RequerEnsaio || len(d.Novas) != 1 || d.Novas[0].SHA256 == p.Transicao.Plano.Aprovacao.Novas[0].SHA256 {
			t.Fatalf("não isolou o novo blob: %+v", d)
		}
		// Os outros pins continuam próprios desse filho. Só o lote esperado
		// vem do aprovado para o irmão, para testar a diferença dos bytes.
		outro.Transicao.Plano.Aprovacao.Novas = p.Transicao.Plano.Aprovacao.Novas
		exigirRecusaAditivaQA(t, outro, cfg, "historico_ou_migracoes_divergentes")
		if _, err := implantacao.VinculoTransicao(outro.Troca, outro.Transicao.Plano, soma(string(cfg.Prova))); err == nil ||
			err.Error() != "historico_ou_migracoes_divergentes" {
			t.Fatalf("lote divergente não foi recusado antes da política histórica: %v", err)
		}
		cfg.Executor = c.Executor
		exigir(t, Executar(t.Context(), outro, a, cfg), implantacao.Deferido, "qualificacao_nao_confirmada")
	})

	t.Run("filho direto com SQL não aditivo e pin coerente", func(t *testing.T) {
		outro, cfg := prepararAdmissaoDDLQA(t, git.base, git.naoAditivo)
		d := lote.Classificar(git.base, git.naoAditivo, outro.HistoricoBanco)
		if d.Classe != lote.RequerEnsaio || git.naoAditivo.PrimeiroPai != git.base.Revisao ||
			len(d.Novas) != 1 || outro.Transicao.Plano.Aprovacao.Novas[0].SHA256 != soma(sqlNaoAditivoQA) {
			t.Fatalf("não isolou a política léxica: %+v", d)
		}
		exigirRecusaAditivaQA(t, outro, cfg, "lote_fora_da_politica_aditiva")
	})

	t.Run("pin do backup é obrigatório e canônico", func(t *testing.T) {
		for _, pin := range []string{"", strings.ToUpper(p.Transicao.Plano.Aprovacao.BackupSHA256)} {
			outro := p
			tr := *p.Transicao
			outro.Transicao = &tr
			tr.Plano.Aprovacao.BackupSHA256 = pin
			exigirRecusaAditivaQA(t, outro, c, "lote_fora_da_politica_aditiva")
		}
	})

	t.Run("histórico não deriva da aprovação", func(t *testing.T) {
		outro := p
		outro.HistoricoBanco = nil
		exigirRecusaAditivaQA(t, outro, c, "historico_desconhecido")
		outro.HistoricoBanco = slices.Clone(p.HistoricoBanco)
		outro.HistoricoBanco[0].Completa = false
		exigirRecusaAditivaQA(t, outro, c, "historico_divergente")
	})

	t.Run("backup novo muda o vínculo dos bytes assinados", func(t *testing.T) {
		conferirMudancaDeBackupDDLQA(t, p, soma(string(c.Prova)))
	})

	j.journal(0, false)
	if !maps.Equal(antes, j.registrosDoJournal()) {
		t.Fatal("admissão alterou os bytes do journal")
	}
}

func exigirRecusaAditivaQA(t *testing.T, p Pedido, c runtimecompose.Configuracao, motivo string) {
	t.Helper()
	e, err := implantacao.CalcularExpectativaAditiva(p.Troca, p.HistoricoBanco, p.Transicao.Plano, soma(string(c.Prova)))
	if err == nil || err.Error() != motivo || e.Vinculo != (autoridade.Vinculo{}) || e.Lote.Anteriores != nil || e.Lote.Novas != nil {
		t.Fatalf("esperava recusa %q sem expectativa: %+v, %v", motivo, e, err)
	}
}

// Nem a simples conferência do socket de um Engine é permitida neste ensaio.
type semTransporteDDLQA struct{ t *testing.T }

func (s semTransporteDDLQA) ConferirSocket(context.Context, observador.SocketEsperado) error {
	s.t.Fatal("admissão chamou o transporte Compose")
	return execucao.ErrIncerta
}

func (s semTransporteDDLQA) ExecutarCompose(context.Context, observador.SocketEsperado, implantacao.Partida) error {
	s.t.Fatal("admissão tentou iniciar o app")
	return execucao.ErrIncerta
}

func exigirSandboxDDLQA(t *testing.T) {
	t.Helper()
	rede, err := os.Readlink("/proc/self/ns/net")
	interfaces, errInterfaces := net.Interfaces()
	rotas, errRotas := os.ReadFile("/proc/net/route")
	status, errStatus := os.ReadFile("/proc/self/status")
	host := os.Getenv("FA_DDL_QA_REDE_HOST")
	var fs syscall.Statfs_t
	if err != nil || host == "" || host == rede || errInterfaces != nil || len(interfaces) != 1 || interfaces[0].Flags&net.FlagLoopback == 0 ||
		errRotas != nil || strings.Count(string(rotas), "\n") != 1 || errStatus != nil || os.Getuid() != os.Geteuid() || os.Geteuid() == 0 ||
		!strings.Contains(string(status), "\nCapEff:\t0000000000000000\n") || !strings.Contains(string(status), "\nNoNewPrivs:\t1\n") ||
		os.TempDir() != "/tmp" || syscall.Statfs("/tmp", &fs) != nil || fs.Type != 0x01021994 {
		t.Fatal("namespace privado sem privilégios e tmpfs não comprovados")
	}
	for _, nome := range []string{"/run/docker.sock", "/var/run/docker.sock", "/opt/frequenciapp", "/home/ubuntu"} {
		if _, err := os.Lstat(nome); !os.IsNotExist(err) {
			t.Fatal("recurso externo visível no ensaio")
		}
	}
}

type genealogiaDDLQA struct{ base, alvo, salto, outroLote, naoAditivo lote.Inventario }

func criarGenealogiaDDLQA(t *testing.T) genealogiaDDLQA {
	t.Helper()
	dir := t.TempDir()
	git := func(args ...string) string {
		t.Helper()
		ctx, cancelar := context.WithTimeout(t.Context(), 5*time.Second)
		defer cancelar()
		cmd := exec.CommandContext(ctx, "/usr/bin/git", append([]string{"-C", dir}, args...)...)
		cmd.Env = []string{"PATH=/usr/bin:/bin", "HOME=/nonexistent", "GIT_CONFIG_NOSYSTEM=1", "GIT_NO_REPLACE_OBJECTS=1", "LC_ALL=C",
			"GIT_AUTHOR_NAME=QA", "GIT_AUTHOR_EMAIL=qa@example.invalid", "GIT_AUTHOR_DATE=2026-11-28T12:00:00Z",
			"GIT_COMMITTER_NAME=QA", "GIT_COMMITTER_EMAIL=qa@example.invalid", "GIT_COMMITTER_DATE=2026-11-28T12:00:00Z"}
		b, err := cmd.Output()
		if err != nil {
			t.Fatalf("Git local (%s): %v", args[0], err)
		}
		return string(b)
	}
	git("init", "-q", "--template=", "--object-format=sha1", "--initial-branch=teste")
	tree := func(nome, sql string) string {
		t.Helper()
		pasta := filepath.Join(dir, raizSQLQA, nome)
		if err := os.MkdirAll(pasta, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(pasta, "migration.sql"), []byte(sql), 0600); err != nil {
			t.Fatal(err)
		}
		git("add", "--", raizSQLQA)
		return strings.TrimSpace(git("write-tree"))
	}
	base := strings.TrimSpace(git("commit-tree", tree(mig, sql), "-m", "base sintética"))
	alvoTree := tree(novaDDLQA, sqlDDLQA)
	alvo := strings.TrimSpace(git("commit-tree", alvoTree, "-p", base, "-m", "adiciona coluna anulável"))
	salto := strings.TrimSpace(git("commit-tree", alvoTree, "-p", alvo, "-m", "não é filho da base"))
	outro := strings.TrimSpace(git("commit-tree", tree(novaDDLQA, strings.Replace(sqlDDLQA, "INTEGER", "TEXT", 1)), "-p", base, "-m", "adiciona coluna de outro tipo"))
	naoAditivo := strings.TrimSpace(git("commit-tree", tree(novaDDLQA, sqlNaoAditivoQA), "-p", base, "-m", "remove coluna"))
	inventario := func(rev string) lote.Inventario {
		t.Helper()
		i := lote.Inventario{Revisao: rev}
		header, _, _ := strings.Cut(git("cat-file", "commit", rev), "\n\n")
		for linha := range strings.SplitSeq(header, "\n") {
			if pai, encontrou := strings.CutPrefix(linha, "parent "); encontrou {
				i.PrimeiroPai = pai
				break
			}
		}
		for linha := range strings.SplitSeq(git("ls-tree", "-rzt", rev, "--", raizSQLQA), "\x00") {
			if linha == "" {
				continue
			}
			meta, path, ok := strings.Cut(linha, "\t")
			campos := strings.Fields(meta)
			if !ok || len(campos) != 3 {
				t.Fatal("entrada Git não reconhecida")
			}
			if path == "prisma" && campos[0] == "040000" && campos[1] == "tree" {
				continue
			}
			e := lote.Entrada{Caminho: path, Modo: campos[0]}
			if campos[1] == "blob" {
				e.Conteudo = git("cat-file", "blob", campos[2])
			}
			i.Entradas = append(i.Entradas, e)
		}
		return i
	}
	return genealogiaDDLQA{inventario(base), inventario(alvo), inventario(salto), inventario(outro), inventario(naoAditivo)}
}

func prepararAdmissaoDDLQA(t *testing.T, base, alvo lote.Inventario) (Pedido, runtimecompose.Configuracao) {
	t.Helper()
	p := pedidoSintetico("a", "b")
	p.Modelos.Base, p.Modelos.Alvo = base.Revisao, alvo.Revisao
	p.Modelos.BaseJSON, p.Modelos.AlvoJSON = fmt.Sprintf(modelo, imagemRef("a"), base.Revisao), fmt.Sprintf(modelo, imagemRef("b"), alvo.Revisao)
	plano, err := implantacao.Preparar(p.Modelos)
	if err != nil {
		t.Fatal(err)
	}
	v := plano.Dados()
	e := &p.Troca
	e.Plano, e.MigracoesBase, e.MigracoesAlvo = plano, base, alvo
	e.Identidade = implantacao.Identidade{Daemon: "engine-qa", Projeto: "qa", Banco: hex64("7"), Redes: map[string]string{"qa_interna": hex64("6")},
		Preservados: map[string]implantacao.Instancia{"db": {ID: hex64("8"), Inicio: "2026-11-29T07:00:00Z"}}}
	e.AppBase = implantacao.App{Instancia: implantacao.Instancia{ID: hex64("a"), Inicio: "2026-11-29T07:00:00Z"},
		ImagemID: digest("a"), Revisao: v.Base, RevisaoSaude: v.Base, SHA256Modelo: v.SHA256ModeloBase, Saudavel: true}
	e.Evidencia = implantacao.EvidenciaAtestada{Vinculo: v, ImagemBaseID: digest("a"), ImagemAlvoID: digest("b")}
	imagem := autoridade.Imagem{Referencia: v.Referencia, Manifesto: digest("b"), Config: digest("b"), ID: digest("b")}
	e.Qualificacao = implantacao.Qualificacao{Politica: autoridade.Politica{ChavePublica: novaChaveDDLQA(t).Public().(ed25519.PublicKey), Epoca: 1, ValidadeMaxima: time.Minute}, ImagemAlvo: imagem, PerfilSHA256: hex64("5")}
	p.Transicao = &implantacao.Transicao{}
	m := &p.Transicao.Plano
	m.Vinculo = autoridade.Vinculo{AlvoOperacional: e.AlvoOperacional, Base: v.Base, Alvo: v.Alvo, ImagemBaseID: e.AppBase.ImagemID,
		ImagemAlvo: imagem, ModeloBaseSHA256: v.SHA256ModeloBase, ModeloAlvoSHA256: v.SHA256ModeloAlvo, PerfilSHA256: e.Qualificacao.PerfilSHA256}
	d := lote.Classificar(base, alvo, p.HistoricoBanco)
	if len(d.Anteriores) != 1 || len(d.Novas) != 1 {
		t.Fatal("inventário inesperado para o plano de teste")
	}
	m.Aprovacao = migrador.Aprovacao{Base: v.Base, Alvo: v.Alvo,
		Identidade:    migrador.Identidade{Cluster: "101", Banco: "qa", BancoOID: "201", Schema: "public", SchemaOID: "301", Usuario: "ensaio"},
		ImpressaoBase: hex64("1"), ImpressaoAlvo: hex64("2"), BackupSHA256: soma("cifra sintética anterior"),
		Anteriores: []migrador.Migracao{{Nome: d.Anteriores[0].Nome, SHA256: d.Anteriores[0].SHA256}},
		Novas:      []migrador.Migracao{{Nome: d.Novas[0].Nome, SHA256: d.Novas[0].SHA256}}}
	m.TestemunhoSHA256, m.AmbienteSHA256, m.CustodiaSHA256 = hex64("3"), hex64("4"), hex64("5")
	prova := runtimecompose.ProvaConfiguracao{Formato: runtimecompose.FormatoProva, Papel: runtimecompose.PapelProvaTransicao,
		AlvoOperacional: e.AlvoOperacional, ImpressaoBanco: e.Identidade.Banco, Evidencia: e.Evidencia,
		Base: retratoapp.Esperado{Engine: observador.Esperado{Daemon: e.Identidade.Daemon, Projeto: v.Projeto,
			RevisaoApp: v.Base, ImagemAppID: e.AppBase.ImagemID, ReferenciaCandidata: v.Referencia, ImagemCandidataID: imagem.ID,
			Redes: e.Identidade.Redes, Servicos: map[string]observador.ServicoEsperado{
				"app": {ID: e.AppBase.ID, Inicio: e.AppBase.Inicio}, "db": {ID: e.Identidade.Preservados["db"].ID, Inicio: e.Identidade.Preservados["db"].Inicio},
			}, Qualificacao: &observador.ContratoQualificacao{ConfigApp: hex64("a"), HostConfigApp: hex64("b"), ConfigDB: hex64("c"), HostConfigDB: hex64("d")}}},
		Alvo: runtimecompose.PinsApp{Config: hex64("e"), HostConfig: hex64("f")}}
	chave := novaChaveDDLQA(t)
	b, sig := assinarDDLQA(t, chave, prova, runtimecompose.ContextoAssinaturaTransicao)
	return p, runtimecompose.Configuracao{Chave: chave.Public().(ed25519.PublicKey), Prova: b, Assinatura: sig}
}

func novaChaveDDLQA(t *testing.T) ed25519.PrivateKey {
	t.Helper()
	_, chave, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return chave
}

func assinarDDLQA(t *testing.T, chave ed25519.PrivateKey, objeto any, contexto string) ([]byte, []byte) {
	t.Helper()
	b, err := json.Marshal(objeto)
	if err != nil {
		t.Fatal(err)
	}
	sig, err := chave.Sign(nil, b, &ed25519.Options{Context: contexto})
	if err != nil {
		t.Fatal(err)
	}
	return b, sig
}

func conferirMudancaDeBackupDDLQA(t *testing.T, p Pedido, prova string) {
	t.Helper()
	// Este é apenas o teste criptográfico do vínculo. Não há declaração de
	// ensaio bem-sucedido nem pacote aproveitável na entrada de atualização.
	plano := p.Transicao.Plano
	antes, err := implantacao.CalcularExpectativaAditiva(p.Troca, p.HistoricoBanco, plano, prova)
	if err != nil {
		t.Fatal(err)
	}
	// Mudar o corte administrativo não muda o pin do backup.
	corte, err := implantacao.CalcularExpectativaAditiva(p.Troca, p.HistoricoBanco, plano, soma("outra prova de configuração"))
	if err != nil || corte.Vinculo.PlanoSHA256 == antes.Vinculo.PlanoSHA256 || corte.Vinculo.BackupSHA256 != antes.Vinculo.BackupSHA256 {
		t.Fatalf("corte administrativo não vinculado ao plano: %v", err)
	}
	t.Run("testemunho muda somente o vínculo do plano", func(t *testing.T) {
		outro := plano
		outro.TestemunhoSHA256 = soma("outra recuperação sintética")
		testemunho, err := implantacao.CalcularExpectativaAditiva(p.Troca, p.HistoricoBanco, outro, prova)
		if err != nil || testemunho.Vinculo.PlanoSHA256 == antes.Vinculo.PlanoSHA256 {
			t.Fatalf("testemunho não vinculado ao plano: %v", err)
		}
		testemunho.Vinculo.PlanoSHA256 = antes.Vinculo.PlanoSHA256
		if testemunho.Vinculo != antes.Vinculo || !slices.Equal(testemunho.Lote.Anteriores, antes.Lote.Anteriores) ||
			!slices.Equal(testemunho.Lote.Novas, antes.Lote.Novas) {
			t.Fatal("a troca do testemunho alterou outros pins ou o lote")
		}
	})
	plano.Aprovacao.BackupSHA256 = soma("cifra sintética nova")
	depois, err := implantacao.CalcularExpectativaAditiva(p.Troca, p.HistoricoBanco, plano, prova)
	if err != nil {
		t.Fatal(err)
	}
	antigo, novo := antes.Vinculo, depois.Vinculo
	if novo.BackupSHA256 != plano.Aprovacao.BackupSHA256 || antigo.BackupSHA256 == novo.BackupSHA256 || antigo.PlanoSHA256 == novo.PlanoSHA256 ||
		!slices.Equal(antes.Lote.Anteriores, depois.Lote.Anteriores) || !slices.Equal(antes.Lote.Novas, depois.Lote.Novas) {
		t.Fatal("troca do backup não alterou ambos os vínculos")
	}
	l := antes.Lote
	chave := novaChaveDDLQA(t)
	politica := autoridade.Politica{ChavePublica: chave.Public().(ed25519.PublicKey), Epoca: 1, ValidadeMaxima: time.Minute}
	agora := time.Now()
	m := autoridade.Manifesto{Formato: autoridade.Formato, Papel: autoridade.Papel, Aplicativo: autoridade.Aplicativo, Epoca: 1, Sequencia: 1,
		EmitidaEm: agora.Unix(), ExpiraEm: agora.Add(30 * time.Second).Unix(), Vinculo: antigo, Lote: l}
	b, sig := assinarDDLQA(t, chave, m, autoridade.ContextoAssinatura)
	pacote := autoridade.Pacote{Manifesto: b, Assinatura: sig}
	for _, caso := range []struct {
		v   autoridade.Vinculo
		err error
	}{{antigo, autoridade.ErrEnsaio}, {novo, autoridade.ErrVinculo}} {
		verificador, err := autoridade.Preparar(politica, autoridade.Esperado{Vinculo: caso.v, Lote: l})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := verificador.Verificar(pacote, agora); !errors.Is(err, caso.err) {
			t.Fatalf("verificação do documento de teste: obtido %v, esperado %v", err, caso.err)
		}
	}
	t.Log("mudança somente da cifra alterou os dois vínculos; mesma assinatura foi recusada pelo novo plano")
}
