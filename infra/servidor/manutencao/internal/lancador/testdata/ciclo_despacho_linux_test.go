// Exercita a atualização one-shot com PostgreSQL 17, GPG e Dropbox TLS sintético.
package lancador

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/agenda"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/atualizacao"
	qualificacao "github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/ciclomanutencao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retratoapp"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/runtimecompose"
)

func TestDespachoCicloQA(t *testing.T) {
	if os.Getenv("FREQUENCIAPP_SUPERVISOR_QA") != "1" {
		t.Skip("Ensaio opt-in em namespace descartável.")
	}
	precisa(t, sandboxQA(false))
	ancora := bytes.Repeat([]byte{17}, 32)
	perfil := novoPerfil()
	perfil.AncoraQualificacaoSHA256 = hashBytes(ancora)
	q := prepararInstalacaoQA(t, perfil, false)
	gravar(t, filepath.Join(q.p.RaizJournal, "ancora-qualificacao"), ancora)
	f := fonte{filepath.Join(q.raiz, "admin"), uint32(os.Geteuid())}
	c, err := f.carregar()
	precisa(t, err)
	a := c.adocao()
	receptor := destinoDespacho(t, q, a.Banco)
	const consulta = `BEGIN READ ONLY; SELECT id, valor FROM public.medidas ORDER BY id; SELECT migration_name, checksum FROM public._prisma_migrations ORDER BY migration_name; COMMIT;`
	q.consultarDespacho(a.Banco, a.Banco.Nome, fmt.Sprintf(`CREATE TABLE public._prisma_migrations (migration_name text PRIMARY KEY, checksum text NOT NULL); INSERT INTO public._prisma_migrations VALUES ('%s','%s');`, migracaoDespacho, hashBytes([]byte(sqlDespacho))))
	antes := q.consultarDespacho(a.Banco, a.Banco.Nome, consulta)
	if antes != "17|testemunha-supervisor-qa\n"+migracaoDespacho+"|"+hashBytes([]byte(sqlDespacho)) {
		t.Fatal("Referência da origem incompleta.")
	}

	raizSelecao := filepath.Join(q.raiz, "geracoes")
	_, primeira := selecaoQA(t, raizSelecao)
	s := abrirSelecaoQA(t, raizSelecao)
	defer s.Fechar()
	travaSelecao := filepath.Join(raizSelecao, "trava")
	d, adotada, _, _, chamadas := espelho.CenarioTLS(t)
	origem := a
	origem.Dropbox = adotada
	p, transporte := pedidoCicloQA(t, q, origem, receptor, d)
	lerJournal := func() execucao.Retrato {
		j, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, a.AncoraQualificacaoSHA256)
		precisa(t, err)
		return j
	}
	conferirTravas := func() {
		t.Helper()
		if !travaOcupadaQA(travaSelecao) || !travaOcupadaQA(q.trava.Name()) {
			t.Fatal("Conferência executada sem as duas travas.")
		}
	}
	var etapas []ciclomanutencao.Etapa
	var conjunto copia.Conjunto
	modo := rotina.Agendado
	observacoes := 0
	var aoConferirInstalacao, aoConferirEtapa func()
	consultasEtapa := 0
	var revogar bool
	prova := &autoridade{selecao: s, conferir: func(_ context.Context, m geracoes.Manifesto, op operacao, efetiva rotina.Adocao) error {
		conferirTravas()
		if !bytes.Equal(serializar(t, m), primeira.Manifesto) || efetiva != a || op != (operacao{modo: modo, atualizar: true}) {
			return rotina.ErrAutoridade
		}
		if aoConferirInstalacao != nil {
			aoConferirInstalacao()
		}
		return nil
	}, ciclo: &cicloProtegido{pedido: p, autoridade: ciclomanutencao.AutoridadeElegivel{
		Conferir: func(_ context.Context, v ciclomanutencao.VinculoElegivel) error {
			conferirTravas()
			plano, err := implantacao.Preparar(p.Atualizacao.Modelos)
			precisa(t, err)
			if !bytes.Equal(serializar(t, v.Geracao), primeira.Manifesto) || v.Modo != modo || v.Recuperacao != p.Recuperacao ||
				v.Troca != plano.Dados() || v.BancoSHA256 != hashBytes([]byte(a.Banco.Cluster)) {
				t.Fatal("Vínculo do ciclo divergente.")
			}
			consultasEtapa++
			if aoConferirEtapa != nil {
				aoConferirEtapa()
				return nil
			}
			if len(etapas) == 0 || etapas[len(etapas)-1] != v.Etapa {
				etapas = append(etapas, v.Etapa)
			}
			if revogar && lerJournal().Pendente != "" {
				return rotina.ErrAutoridade
			}
			if v.Etapa == ciclomanutencao.VerificarBackup {
				if v.BaseCopia != "" || v.ReciboSHA256 != "" || v.CatalogoSHA256 != "" || v.Recuperada != (execucao.Evidencia{}) {
					t.Fatal("A primeira etapa recebeu evidência de outro ciclo.")
				}
				return nil
			}
			conjunto = copia.Conjunto{Base: v.BaseCopia, ReciboSHA256: v.ReciboSHA256}
			m := copia.Motor{BinarioGPG: a.BinarioGPG, ChaveiroGPG: a.ChaveiroGPG, DiretorioPostgres: a.DiretorioPostgres}
			manifesto, err := m.ConferirManifesto(a.Banco, a.Schema, a.DiretorioCopia, conjunto, a.DestinatarioGPG, adotada.Destino())
			precisa(t, err)
			if (rotina.CatalogoDropbox{Conjunto: conjunto, Manifesto: manifesto}).SHA256(origem) != v.CatalogoSHA256 || lerJournal().Encerradas < 1 {
				t.Fatal("Não recebeu o catálogo do backup confirmado.")
			}
			if v.Etapa == ciclomanutencao.VerificarAtualizacao && (v.Recuperada.Desfecho != execucao.Aplicado || lerJournal().Encerradas != 2) {
				t.Fatal("A troca foi admitida antes da recuperação durável.")
			}
			return nil
		}, ObservarRecuperacao: func(_ context.Context, b copia.Banco, schema string) (string, error) {
			conferirTravas()
			observacoes++
			if b != receptor || schema != a.Schema || q.consultarDespacho(b, b.Nome, consulta) != antes {
				return "", rotina.ErrAutoridade
			}
			return hashBytes([]byte(antes)), nil
		},
	}}}
	chamar := func(codigo int, resultado string, args ...string) resposta {
		t.Helper()
		var out bytes.Buffer
		rc := executar(q.ctx, args, &out, f, prova)
		r := formatoJSON(t, out.Bytes())
		if rc != codigo || r.Resultado != resultado || strings.Contains(out.String(), q.raiz) || strings.Contains(out.String(), "segredo-sintetico") {
			t.Fatalf("Esperava %d/%s: %d/%s", codigo, resultado, rc, &out)
		}
		return r
	}
	agenda := []string{"atualizar", "agendado"}
	bloquear := func(caminho, resultado string) {
		t.Helper()
		fd, err := os.Open(caminho)
		precisa(t, err)
		defer fd.Close()
		precisa(t, syscall.Flock(int(fd.Fd()), syscall.LOCK_EX|syscall.LOCK_NB))
		chamar(3, resultado, agenda...)
	}
	bloquear(travaSelecao, "selecao_ocupada")
	bloquear(q.trava.Name(), "trava_ocupada")
	prova.ciclo.pedido.Recuperacao.Origem.Banco.Porta++
	chamar(3, "autoridade_nao_comprovada", agenda...)
	prova.ciclo.pedido = p
	chamar(3, "autoridade_nao_comprovada", "atualizar", "manual")
	prova.ciclo.pedido.Atualizacao.Transicao = &implantacao.Transicao{}
	r := chamar(3, "atualizacao_deferida", agenda...)
	if r.Atualizacao == nil || r.Atualizacao.Motivo != "ddl_fora_do_ciclo" {
		t.Fatal("O pedido com DDL não foi barrado pelo ciclo.")
	}
	prova.ciclo.pedido = p
	if pedidos, _ := chamadas(); pedidos != 0 || len(etapas) != 0 || lerJournal().Encerradas != 0 || lerJournal().Pendente != "" {
		t.Fatal("Uma recusa prévia chegou à operação.")
	}

	for _, caso := range []struct {
		arquivo  string
		consulta *func()
		etapas   int
	}{
		{"perfil.json", &aoConferirInstalacao, 0},
		{"pinos.json", &aoConferirEtapa, 1},
	} {
		if !t.Run("releitura_"+caso.arquivo, func(t *testing.T) {
			caminho := filepath.Join(f.raiz, caso.arquivo)
			original, err := os.ReadFile(caminho)
			precisa(t, err)
			gravar(t, caminho+".novo", original)
			trocou := false
			defer func() {
				*caso.consulta = nil
				if trocou {
					precisa(t, os.Rename(caminho+".original", caminho))
				}
			}()
			*caso.consulta = func() {
				if trocou {
					return
				}
				precisa(t, os.Rename(caminho, caminho+".original"))
				trocou = true
				precisa(t, os.Rename(caminho+".novo", caminho))
				atual, err := f.carregar()
				precisa(t, err)
				if atual.identidades == c.identidades || atual.adocao() != a {
					t.Fatal("A substituição precisa preservar o perfil e revogar o inode adotado.")
				}
			}
			consultasAntes := consultasEtapa
			var out bytes.Buffer
			rc := executar(q.ctx, agenda, &out, f, prova)
			r := formatoJSON(t, out.Bytes())
			if !trocou || consultasEtapa-consultasAntes != caso.etapas {
				t.Errorf("O despacho atravessou a próxima consulta após revogação de %s: consultas de etapa %d, esperava %d.", caso.arquivo, consultasEtapa-consultasAntes, caso.etapas)
			}
			if rc != 3 || r.Resultado != "autoridade_nao_comprovada" || r.Conjunto != nil || r.Atualizacao == nil || r.Atualizacao.RecuperacaoConfirmada || strings.Contains(out.String(), q.raiz) {
				t.Errorf("O despacho não recusou a adoção revogada antes da intenção: código %d, resultado %s.", rc, r.Resultado)
			}
			journal, err := os.ReadDir(a.RaizJournal)
			precisa(t, err)
			copias, err := os.ReadDir(a.DiretorioCopia)
			precisa(t, err)
			if pedidos, envios := chamadas(); len(journal) != 1 || journal[0].Name() != "ancora-qualificacao" ||
				len(copias) != 0 || pedidos != 0 || envios != 0 || observacoes != 0 || transporte.conferencias != 0 ||
				q.consultarDespacho(a.Banco, a.Banco.Nome, consulta) != antes ||
				q.consultarDespacho(receptor, receptor.Nome, "SELECT to_regclass('public.medidas') IS NULL") != "t" {
				t.Fatal("A consulta revogada deixou intenção ou efeito de manutenção.")
			}
		}) {
			return
		}
	}

	r = chamar(3, "atualizacao_deferida", agenda...)
	if r.Conjunto == nil || *r.Conjunto != conjunto || r.Atualizacao == nil || !r.Atualizacao.RecuperacaoConfirmada ||
		r.Atualizacao.Motivo != "base_divergente" || observacoes != 1 || transporte.conferencias != 1 ||
		fmt.Sprint(etapas) != "[backup recuperacao atualizacao]" {
		t.Fatalf("Backup ou recuperação não chegaram à fronteira Compose: %+v; etapas: %v", r.Atualizacao, etapas)
	}
	if j := chamar(0, "retrato_sem_autoridade", "status").Journal; j == nil || j.Pendente || j.Encerradas != 2 {
		t.Fatal("Os desfechos não foram publicados no journal comum.")
	}
	pedidosAntes, enviosAntes := chamadas()
	chamar(0, "encerrada_no_dia", agenda...)
	modo, revogar = rotina.Manual, true
	chamar(3, "operacao_incerta", "atualizar", "manual")
	pendente := lerJournal().Pendente
	revogar = false
	chamar(3, "operacao_incerta", "atualizar", "manual")
	if j := chamar(3, "pendencia_sem_autoridade", "status").Journal; j == nil || !j.Pendente || j.Encerradas != 2 || pendente == "" || lerJournal().Pendente != pendente {
		t.Fatal("A perda de autoridade após a intenção não preservou a pendência.")
	}
	if pedidos, envios := chamadas(); pedidos != pedidosAntes || envios != enviosAntes ||
		q.consultarDespacho(a.Banco, a.Banco.Nome, consulta) != antes || observacoes != 1 || transporte.conferencias != 1 {
		t.Fatal("Um novo disparo repetiu efeito ou alterou a origem.")
	}
	t.Log("O despacho confirmou backup e recuperação e parou antes do Compose. Sem DDL na origem e sem repetição após revogação.")
}

const (
	migracaoDespacho = "20261129000000_medidas"
	sqlDespacho      = "CREATE TABLE public.medidas (id int PRIMARY KEY, valor text NOT NULL);"
)

type transporteCicloQA struct{ conferencias int }

func (e *transporteCicloQA) ConferirSocket(context.Context, observador.SocketEsperado) error {
	e.conferencias++
	return rotina.ErrAutoridade
}

func (*transporteCicloQA) ExecutarCompose(context.Context, observador.SocketEsperado, implantacao.Partida) error {
	panic("o ensaio não pode iniciar um app")
}

func pedidoCicloQA(t *testing.T, q *fixtureQA, a rotina.Adocao, receptor copia.Banco, d *espelho.Dropbox) (ciclomanutencao.PedidoElegivel, *transporteCicloQA) {
	t.Helper()
	estagio := filepath.Join(q.raiz, "estagio")
	precisa(t, os.Mkdir(estagio, 0700))
	base, alvo := strings.Repeat("a", 40), strings.Repeat("b", 40)
	ref := "registry.example.invalid/qa/app@sha256:" + strings.Repeat("f", 64)
	modelo := `{"name":"qa","services":{"app":{"image":"%s","command":["./docker/app/entrypoint.sh"],"environment":{"MIGRAR_NA_PARTIDA":"false","MIGRACAO_AUTOMATICA":"false","COMMIT_SHA":"%s","AUTH_SECRET":"segredo-sintetico"},"healthcheck":{"test":["CMD","sonda"]},"cap_drop":["ALL"],"security_opt":["no-new-privileges:true"],"networks":{"interna":null}},"db":{}},"networks":{"interna":{"name":"qa_interna"}}}`
	c := implantacao.Configuracao{Projeto: "qa", Base: base, Alvo: alvo, BaseJSON: fmt.Sprintf(modelo, "qa/app:base", base), AlvoJSON: fmt.Sprintf(modelo, ref, alvo)}
	plano, err := implantacao.Preparar(c)
	precisa(t, err)
	caminho := filepath.Join(q.raiz, "engine.sock")
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: caminho, Net: "unix"})
	precisa(t, err)
	t.Cleanup(func() { precisa(t, listener.Close()) })
	var st syscall.Stat_t
	precisa(t, syscall.Lstat(caminho, &st))
	pin := observador.SocketEsperado{Caminho: caminho, UID: st.Uid, Dispositivo: uint64(st.Dev), Inode: st.Ino}
	evid := implantacao.EvidenciaAtestada{Vinculo: plano.Dados(), ImagemBaseID: "sha256:" + hashBytes([]byte("base")), ImagemAlvoID: "sha256:" + hashBytes([]byte("alvo"))}
	const inicio = "2026-11-29T07:00:00Z"
	appID, dbID := hashBytes([]byte("app")), hashBytes([]byte("db"))
	banco := hashBytes([]byte(a.Banco.Cluster))
	redes := map[string]string{"qa_interna": hashBytes([]byte("rede"))}
	inventario := []lote.Entrada{{Caminho: "prisma/migrations", Modo: "040000"}, {Caminho: "prisma/migrations/" + migracaoDespacho, Modo: "040000"},
		{Caminho: "prisma/migrations/" + migracaoDespacho + "/migration.sql", Modo: "100644", Conteudo: sqlDespacho}}
	historico := []lote.Registro{{Nome: migracaoDespacho, SHA256: hashBytes([]byte(sqlDespacho)), Completa: true}}
	p := implantacao.Pedido{AlvoOperacional: a.Alvo, Plano: plano,
		Identidade:    implantacao.Identidade{Daemon: "engine-qa", Projeto: "qa", Banco: banco, Redes: redes, Preservados: map[string]implantacao.Instancia{"db": {ID: dbID, Inicio: inicio}}},
		AppBase:       implantacao.App{Instancia: implantacao.Instancia{ID: appID, Inicio: inicio}, ImagemID: evid.ImagemBaseID, Revisao: base, RevisaoSaude: base, SHA256Modelo: plano.Dados().SHA256ModeloBase, Saudavel: true},
		MigracoesBase: lote.Inventario{Revisao: base, Entradas: inventario}, MigracoesAlvo: lote.Inventario{Revisao: alvo, PrimeiroPai: base, Entradas: inventario}}
	pub, chave, err := ed25519.GenerateKey(nil)
	precisa(t, err)
	agora := time.Now().Unix()
	imagem := qualificacao.Imagem{Referencia: ref, Manifesto: "sha256:" + strings.Repeat("f", 64), Config: evid.ImagemAlvoID, ID: evid.ImagemAlvoID}
	qApp := qualificacao.Manifesto{Formato: qualificacao.Formato, Papel: qualificacao.Papel, Aplicativo: qualificacao.Aplicativo,
		Epoca: 1, Sequencia: 1, EmitidaEm: agora - 1, ExpiraEm: agora + 120,
		Vinculo: qualificacao.Vinculo{AlvoOperacional: a.Alvo, Base: base, Alvo: alvo, ImagemBaseID: evid.ImagemBaseID, ImagemAlvo: imagem,
			ModeloBaseSHA256: evid.SHA256ModeloBase, ModeloAlvoSHA256: evid.SHA256ModeloAlvo},
		Lote:    qualificacao.Lote{Anteriores: []qualificacao.Migracao{{Nome: migracaoDespacho, SHA256: historico[0].SHA256}}, Novas: []qualificacao.Migracao{}},
		Ensaios: qualificacao.Ensaios{App: true}}
	dadosApp := serializar(t, qApp)
	assinaturaApp, err := chave.Sign(nil, dadosApp, &ed25519.Options{Context: qualificacao.ContextoAssinatura})
	precisa(t, err)
	p.Qualificacao = implantacao.Qualificacao{Politica: qualificacao.Politica{ChavePublica: pub, Epoca: 1, ValidadeMaxima: 3 * time.Minute},
		Pacote: qualificacao.Pacote{Manifesto: dadosApp, Assinatura: assinaturaApp}, ImagemAlvo: imagem}
	pub, chave, err = ed25519.GenerateKey(nil)
	precisa(t, err)
	prova := runtimecompose.ProvaConfiguracao{Formato: runtimecompose.FormatoProva, Papel: runtimecompose.PapelProva, AlvoOperacional: a.Alvo, Evidencia: evid, ImpressaoBanco: banco,
		Base: retratoapp.Esperado{Engine: observador.Esperado{Socket: pin, Daemon: "engine-qa", Projeto: "qa", RevisaoApp: base, ImagemAppID: evid.ImagemBaseID, ReferenciaCandidata: ref, ImagemCandidataID: evid.ImagemAlvoID,
			Servicos: map[string]observador.ServicoEsperado{"app": {ID: appID, Inicio: inicio}, "db": {ID: dbID, Inicio: inicio}}, Redes: redes,
			Qualificacao: &observador.ContratoQualificacao{ConfigApp: banco, HostConfigApp: banco, ConfigDB: banco, HostConfigDB: banco}}}, Alvo: runtimecompose.PinsApp{Config: banco, HostConfig: banco}}
	dados := serializar(t, prova)
	sig, err := chave.Sign(nil, dados, &ed25519.Options{Context: runtimecompose.ContextoAssinatura})
	precisa(t, err)
	transporte := &transporteCicloQA{}
	return ciclomanutencao.PedidoElegivel{Modo: rotina.Manual, HistoricoAgenda: agenda.Historico{Completo: true},
		Recuperacao: rotina.AdocaoRecuperacao{Origem: a, Banco: receptor, DiretorioEstagio: estagio, ChaveiroRecuperacao: q.privado}, Dropbox: d,
		Atualizacao: atualizacao.Pedido{Modelos: c, Troca: p, HistoricoBanco: historico},
		Compose:     runtimecompose.Configuracao{Chave: pub, Prova: dados, Assinatura: sig, Executor: transporte}}, transporte
}
