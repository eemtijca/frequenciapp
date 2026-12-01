// Testa a emissão composta com dublês de SQL, Engine e saúde, sem serviços reais.
package runtimecompose

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/custodiadigital"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retratoapp"
)

func TestEmissaoIndependenteDaTransicao(t *testing.T) { ensaiarEmissaoComposta(t, false) }

func TestEmissaoIndependenteAditiva(t *testing.T) { ensaiarEmissaoComposta(t, true) }

func ensaiarEmissaoComposta(t *testing.T, aditiva bool) {
	t.Helper()
	for _, c := range []struct {
		nome    string
		efeitos string
	}{
		{"par consumível", "ddl troca"}, {"chaves iguais", ""}, {"backup da referência", ""}, {"testemunho ausente", ""},
		{"socket da adoção", ""}, {"cluster da adoção", ""}, {"blob SQL alterado", ""}, {"catálogo incompatível", ""},
		{"histórico da base divergente", ""}, {"catálogo da base divergente", ""}, {"marcador inicial", ""}, {"leitor ausente", ""},
		{"DDL falhou", "ddl"}, {"sucesso sem commit", "ddl"}, {"autorização residual", "ddl"}, {"testemunha substituída", "ddl"},
		{"app base trocado cedo", "ddl"}, {"leitor interrompido após DDL", "ddl"}, {"falha na partida", "ddl troca"}, {"saúde final divergente", "ddl troca"},
		{"pins do banco divergentes", "ddl troca"}, {"histórico final incompleto", "ddl troca"}, {"catálogo final divergente", "ddl troca"},
		{"leitor interrompido no alvo", "ddl troca"},
	} {
		t.Run(c.nome, func(t *testing.T) {
			inventarios := inventariosTransicaoQA
			if aditiva {
				inventarios = inventariosAditivosTeste
			}
			e, i := prepararEmissaoComInventariosQA(t, inventarios)
			var pp *primeiroPaiReferencia
			if aditiva {
				pp = &primeiroPaiReferencia{}
				for _, m := range i.PlanoAdotado.Aprovacao.Anteriores {
					pp.historico = append(pp.historico, lote.Registro{Nome: m.Nome, SHA256: m.SHA256, Completa: true})
				}
			}
			a := i.PlanoAdotado.Aprovacao
			cfg, recibo := chaveEmissao("configuração composta QA"), chaveEmissao("qualificação composta QA")
			switch c.nome {
			case "chaves iguais":
				recibo = cfg
			case "backup da referência":
				i.PlanoAdotado.Aprovacao.BackupSHA256 = i.PedidoDDL.Aprovacao.BackupSHA256
			case "testemunho ausente":
				i.PlanoAdotado.TestemunhoSHA256 = ""
			case "socket da adoção":
				i.DestinoDDL.SocketEsperado = i.Adocao.Banco.Socket
			case "cluster da adoção":
				i.PedidoDDL.Aprovacao.Identidade.Cluster = i.Adocao.Banco.Cluster
			case "blob SQL alterado":
				i.PedidoDDL.Arquivos[len(i.PedidoDDL.Arquivos)-1].SQL += "\n-- bytes divergentes"
			case "catálogo incompatível":
				i.PedidoDDL.Aprovacao.ImpressaoAlvo = id("0")
			case "marcador inicial":
				gravarMarcadorQA(t, i.Marcador)
			}
			var efeitos []string
			var catalogos []migrador.Estado
			ddl, trocou := false, false
			conferirMigrador := func(d migrador.Destino, p migrador.Pedido) {
				t.Helper()
				if d.SocketEsperado != i.Referencia.Banco.Socket || p.Aprovacao.Identidade.Cluster != i.Referencia.Banco.Cluster ||
					p.Aprovacao.BackupSHA256 != i.PedidoDDL.Aprovacao.BackupSHA256 || !slices.Equal(p.Arquivos, i.PedidoDDL.Arquivos) {
					t.Fatal("o migrador não recebeu exclusivamente o pedido da referência")
				}
			}
			ator := AtorDDLReferencia{
				Aplicar: func(_ context.Context, d migrador.Destino, p migrador.Pedido, marcador string) error {
					conferirMigrador(d, p)
					if marcador != i.Marcador {
						t.Fatal("autorização SQL não vinculada ao marcador conferido")
					}
					efeitos = append(efeitos, "ddl")
					if c.nome == "DDL falhou" {
						return errors.New("falha sintética no DDL")
					}
					ddl = c.nome != "sucesso sem commit"
					if c.nome == "autorização residual" {
						gravarMarcadorQA(t, i.Marcador)
					}
					return nil
				},
				MedirDados: func(_ context.Context, b retratoapp.BancoEsperado) (string, error) {
					if b != i.Referencia.Banco {
						t.Fatal("leitura da massa fora da referência")
					}
					if ddl && c.nome == "testemunha substituída" {
						return id("0"), nil
					}
					return i.DadosSHA256, nil
				},
			}
			var observarDDL LeitorCatalogoReferencia = func(_ context.Context, d migrador.Destino, p migrador.Pedido) (migrador.Estado, error) {
				conferirMigrador(d, p)
				if _, err := os.Lstat(i.Marcador); !errors.Is(err, os.ErrNotExist) {
					t.Fatal("observação com autorização SQL presente")
				}
				estado := migrador.SemCommit
				if ddl {
					estado = migrador.JaAplicado
				}
				catalogos = append(catalogos, estado)
				if !ddl && c.nome == "catálogo da base divergente" || trocou && c.nome == "catálogo final divergente" {
					return migrador.Incerto, migrador.ErrImpressao
				}
				if ddl && c.nome == "leitor interrompido após DDL" || trocou && c.nome == "leitor interrompido no alvo" {
					return estado, migrador.ErrSessao
				}
				return estado, nil
			}
			if c.nome == "leitor ausente" {
				observarDDL = nil
			}
			medir := func(_ context.Context, f observador.Esperado, refApp, refDB, hostname string) (observador.PinsReferencia, error) {
				if c.nome == "leitor ausente" {
					t.Fatal("emissor sem leitor tentou sondar a referência")
				}
				img := i.Imagens.Base.Identidade.Referencia
				if trocou {
					img = i.Imagens.Alvo.Identidade.Referencia
				}
				if f.Socket != i.Referencia.Engine.Socket || img != refApp || refDB != i.Imagens.Banco.Identidade.Referencia || hostname != "db-qa" {
					t.Fatal("medição desviada do modelo de referência")
				}
				pins := observador.PinsReferencia{ConfigApp: id("a"), HostConfigApp: id("b"), ConfigDB: id("c"), HostConfigDB: id("d")}
				if trocou {
					pins.ConfigApp = id("f")
					if c.nome == "pins do banco divergentes" {
						pins.ConfigDB = id("0")
					}
				}
				return pins, nil
			}
			observar := func(_ context.Context, b retratoapp.Esperado) (retratoapp.Retrato, error) {
				f := b.Engine
				if b.Banco != i.Referencia.Banco || f.Socket != i.Referencia.Engine.Socket {
					t.Fatal("retrato fora da referência")
				}
				app := id("a")
				if trocou || ddl && c.nome == "app base trocado cedo" {
					app = id("e")
				}
				ms := a.Anteriores
				// O sucesso reportado pelo app pode coexistir com outro catálogo.
				if len(efeitos) > 0 {
					ms = slices.Concat(ms, a.Novas)
				}
				h := make([]lote.Registro, len(ms))
				for n, m := range ms {
					h[n] = lote.Registro{Nome: m.Nome, SHA256: m.SHA256, Completa: true}
				}
				if !ddl && c.nome == "histórico da base divergente" || trocou && c.nome == "histórico final incompleto" {
					h[len(h)-1].Completa = false
				}
				saude := f.RevisaoApp
				if trocou && c.nome == "saúde final divergente" {
					saude = a.Base
				}
				return retratoapp.Retrato{Fisico: observador.Retrato{Daemon: f.Daemon, Projeto: f.Projeto, App: observador.Instancia{ID: app, Inicio: inicio},
					RevisaoApp: f.RevisaoApp, ImagemAppID: f.ImagemAppID, ImagemCandidataID: f.ImagemCandidataID, Redes: f.Redes,
					Preservados: map[string]observador.Instancia{"db": {ID: id("b"), Inicio: inicio}}}, RevisaoSaude: saude, ImpressaoBanco: id("1"), Historico: h}, nil
			}
			trocar := func(_ context.Context, pin observador.SocketEsperado, p implantacao.Plano) error {
				if pin != i.Referencia.Engine.Socket || p.Dados() != e.p.Plano.Dados() || !slices.Equal(catalogos, []migrador.Estado{migrador.SemCommit, migrador.JaAplicado}) {
					t.Fatal("partida sem a confirmação independente do commit na referência")
				}
				efeitos = append(efeitos, "troca")
				trocou = true
				if c.nome == "falha na partida" {
					return errors.New("falha sintética na partida")
				}
				return nil
			}
			got, err := emitirTransicao(t.Context(), e.p, i, cfg, recibo, ator, trocar, medir, observar, observarDDL, pp)
			if strings.Join(efeitos, " ") != c.efeitos {
				t.Fatalf("efeitos: %v, esperado %q; emissão: %v", efeitos, c.efeitos, err)
			}
			if c.nome != "par consumível" {
				if err == nil || !reflect.DeepEqual(got, Emissao{}) {
					t.Fatal("recusa publicou prova ou recibo")
				}
				return
			}
			if err != nil || !slices.Equal(catalogos, []migrador.Estado{migrador.SemCommit, migrador.JaAplicado, migrador.JaAplicado}) {
				t.Fatalf("emissão: %v, catálogos: %v", err, catalogos)
			}
			if pp == nil {
				conferirEmissaoTransicaoQA(t, e, i, got, cfg.Public().(ed25519.PublicKey), recibo.Public().(ed25519.PublicKey))
			} else {
				conferirEmissaoAditivaTeste(t, e, i, pp.historico, got, cfg.Public().(ed25519.PublicKey), recibo.Public().(ed25519.PublicKey))
			}
		})
	}
}

func gravarMarcadorQA(t *testing.T, caminho string) {
	t.Helper()
	if err := os.WriteFile(caminho, nil, 0600); err != nil {
		t.Fatal(err)
	}
}

func prepararEmissaoTransicaoQA(t *testing.T) (*ensaio, EntradaEmissaoTransicao) {
	t.Helper()
	return prepararEmissaoComInventariosQA(t, inventariosTransicaoQA)
}

func prepararEmissaoComInventariosQA(t *testing.T, inventarios func(*testing.T) (lote.Inventario, lote.Inventario, []migrador.Migracao, []migrador.Migracao)) (*ensaio, EntradaEmissaoTransicao) {
	t.Helper()
	e := prepararEnsaio(t)
	baseGit, alvoGit, antigas, novas := inventarios(t)
	imgs := ImagensSeladas{imagemEmissao(t, "base"), variarImagemEmissao(t, imagemEmissao(t, "alvo"), "/app-alvo"), variarImagemEmissao(t, imagemEmissao(t, "db"), "/app-db")}
	base, alvo := baseGit.Revisao, alvoGit.Revisao
	modelo := func(imagem, revisao string) string {
		return fmt.Sprintf(`{"name":"qa","services":{"app":{"image":%q,"command":["./docker/app/entrypoint.sh"],"environment":{"COMMIT_SHA":%q,"MIGRAR_NA_PARTIDA":"false","MIGRACAO_AUTOMATICA":"false"},"healthcheck":{"test":["CMD","sonda"]},"cap_drop":["ALL"],"security_opt":["no-new-privileges:true"],"networks":{"interna":null}},"db":{"image":%q,"hostname":"db-qa"},"caddy":{}},"networks":{"interna":{"name":"qa_interna"}}}`, imagem, revisao, imgs.Banco.Identidade.Referencia)
	}
	modelos := implantacao.Configuracao{Projeto: "qa", Base: base, Alvo: alvo, BaseJSON: modelo(imgs.Base.Identidade.Referencia, base), AlvoJSON: modelo(imgs.Alvo.Identidade.Referencia, alvo)}
	p, err := implantacao.Preparar(modelos)
	if err != nil {
		t.Fatal(err)
	}
	v := p.Dados()
	e.p.Plano, e.p.MigracoesBase, e.p.MigracoesAlvo = p, baseGit, alvoGit
	e.p.AppBase.Revisao, e.p.AppBase.RevisaoSaude, e.p.AppBase.SHA256Modelo, e.p.AppBase.ImagemID = base, base, v.SHA256ModeloBase, imgs.Base.Identidade.ID
	adocao := e.prova.Base
	adocao.Engine.RevisaoApp, adocao.Engine.ImagemAppID = base, imgs.Base.Identidade.ID
	adocao.Engine.ReferenciaCandidata, adocao.Engine.ImagemCandidataID = v.Referencia, imgs.Alvo.Identidade.ID
	adocao.Engine.Qualificacao.ImagemDB, adocao.Engine.Qualificacao.Banco = imgs.Banco.Identidade.ID, "qa_ddl"
	adocao.Banco.Nome, adocao.Banco.Cluster, adocao.Banco.BancoOID, adocao.Banco.SchemaOID = "qa_ddl", "100", "200", "300"
	dir := filepath.Dir(e.alias)
	adocao.Banco.Socket = observador.SocketEsperado{Caminho: filepath.Join(dir, "não-projetado", ".s.PGSQL.5432"), Inode: 1}
	ref := adocao
	ref.Engine.Raiz, ref.Engine.Daemon, ref.Engine.VolumeBanco.Origem = "/só-referência", "engine-referência", "/só-referência/db"
	ref.Engine.Servicos = maps.Clone(adocao.Engine.Servicos)
	for nome, idRef := range map[string]string{"app": id("a"), "db": id("b"), "caddy": id("c")} {
		s := ref.Engine.Servicos[nome]
		s.ID = idRef
		ref.Engine.Servicos[nome] = s
	}
	ref.Engine.Socket, _ = abrirSocketPrivado(t, filepath.Join(dir, "ref.sock"))
	ref.Engine.Redes = map[string]string{"qa_interna": id("d")}
	ref.Banco.Socket, _ = abrirSocketPrivado(t, filepath.Join(dir, ".s.PGSQL.5432"))
	ref.Banco.Cluster = "101"
	a := migrador.Aprovacao{Base: base, Alvo: alvo, Identidade: migrador.Identidade{Cluster: "100", Banco: "qa_ddl", BancoOID: "200", Schema: "public", SchemaOID: "300", Usuario: "ensaio"},
		ImpressaoBase: id("2"), ImpressaoAlvo: id("3"), BackupSHA256: id("4"), Anteriores: antigas, Novas: novas}
	ddl := migrador.Pedido{Base: base, Alvo: alvo, Aprovacao: a}
	ddl.Aprovacao.Identidade.Cluster, ddl.Aprovacao.BackupSHA256 = "101", id("5")
	for _, g := range alvoGit.Entradas {
		if g.Modo == "100644" {
			ddl.Arquivos = append(ddl.Arquivos, migrador.Arquivo{Nome: filepath.Base(filepath.Dir(g.Caminho)), SQL: g.Conteudo})
		}
	}
	vinculo := autoridade.Vinculo{AlvoOperacional: e.p.AlvoOperacional, Base: base, Alvo: alvo, ImagemBaseID: imgs.Base.Identidade.ID, ImagemAlvo: imgs.Alvo.Identidade,
		ModeloBaseSHA256: v.SHA256ModeloBase, ModeloAlvoSHA256: v.SHA256ModeloAlvo, PerfilSHA256: id("6")}
	i := EntradaEmissaoTransicao{EntradaEmissao: EntradaEmissao{Adocao: adocao, Referencia: ref, Modelos: modelos, Imagens: imgs, PerfilSHA256: id("6"), Epoca: 1, Sequencia: 9, Validade: time.Minute},
		PedidoDDL: ddl, DestinoDDL: migrador.Destino{PSQL: "/usr/lib/postgresql/17/bin/psql", Socket: dir, Porta: 5432, Banco: "qa_ddl", Usuario: "ensaio", SocketEsperado: ref.Banco.Socket},
		Marcador: filepath.Join(dir, "autorizar-ddl"), DadosSHA256: id("8")}
	i.PlanoAdotado.Vinculo, i.PlanoAdotado.Aprovacao = vinculo, a
	i.PlanoAdotado.TestemunhoSHA256, i.PlanoAdotado.AmbienteSHA256, i.PlanoAdotado.CustodiaSHA256 = id("9"), id("a"), id("b")
	return e, i
}

func conferirEmissaoTransicaoQA(t *testing.T, e *ensaio, i EntradaEmissaoTransicao, got Emissao, cfg, recibo ed25519.PublicKey) {
	t.Helper()
	var m autoridade.Manifesto
	if json.Unmarshal(got.Recibo.Manifesto, &m) != nil || m.Vinculo.BackupSHA256 != id("4") || m.Sequencia != 9 || len(m.Lote.Anteriores) != 53 || len(m.Lote.Novas) != 4 ||
		m.Lote.Novas[0].Nome != "20261128140000_fila_trabalhos" || !m.Ensaios.App || !m.Ensaios.Migracoes {
		t.Fatal("recibo não fixou o backup adotado e os dois ensaios")
	}
	for _, caminho := range []string{i.Referencia.Engine.Socket.Caminho, i.Referencia.Banco.Socket.Caminho, i.Marcador} {
		if bytes.Contains(got.Prova, []byte(caminho)) || bytes.Contains(got.Recibo.Manifesto, []byte(caminho)) {
			t.Fatal("envelope publicou o caminho da referência")
		}
	}
	c := Configuracao{Chave: cfg, Prova: got.Prova, Assinatura: got.Assinatura, Executor: e.c.Executor}
	if _, ok := autenticar(c, e.p); ok {
		t.Fatal("o papel de troca exclusiva aceitou a prova composta")
	}
	e.p.Qualificacao = implantacao.Qualificacao{Politica: autoridade.Politica{ChavePublica: recibo, Epoca: 1, ValidadeMaxima: time.Minute},
		Pacote: got.Recibo, ImagemAlvo: i.Imagens.Alvo.Identidade, PerfilSHA256: id("6")}
	tr := implantacao.Transicao{Plano: i.PlanoAdotado}
	tr.Ensaio.Custodia.Solicitar = func(context.Context, custodiadigital.Vinculo) error { t.Fatal("custódia antes do motor"); return nil }
	motor := motorSentinelaTransicao(t, e, true)
	exigirResultadoQA(t, ImplantarComMigracao(t.Context(), e.p, c, motor, tr), implantacao.Deferido, "legado_nao_confirmado")
	tr.Plano.TestemunhoSHA256 = id("0")
	motor = motorSentinelaTransicao(t, e, false)
	exigirResultadoQA(t, ImplantarComMigracao(t.Context(), e.p, c, motor, tr), implantacao.Deferido, "qualificacao_nao_confirmada")
	e.exigirJournal(t, 0, false)
}
