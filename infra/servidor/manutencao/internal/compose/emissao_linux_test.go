// Exercita a emissão independente e a aceitação das duas assinaturas pelo Runtime.
package compose

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"maps"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retratoapp"
)

func chaveEmissao(nome string) ed25519.PrivateKey {
	h := sha256.Sum256([]byte(nome))
	return ed25519.NewKeyFromSeed(h[:])
}

func imagemEmissao(t *testing.T, nome string) ImagemSelada {
	t.Helper()
	config := jsonQA(t, map[string]any{"os": "linux", "architecture": "amd64", "config": map[string]any{"Env": []string{"PATH=/bin"}, "WorkingDir": "/app"},
		"rootfs": map[string]any{"type": "layers", "diff_ids": []string{"sha256:" + id("f")}}})
	manifesto := jsonQA(t, map[string]any{"schemaVersion": 2, "mediaType": tipoManifestoOCI,
		"config": map[string]any{"mediaType": tipoConfigOCI, "digest": digestQA(config), "size": len(config)},
		"layers": []map[string]any{{"mediaType": "application/vnd.oci.image.layer.v1.tar+gzip", "digest": "sha256:" + id("8"), "size": 512}}})
	return ImagemSelada{Identidade: autoridade.Imagem{Referencia: "registro.example/qa/" + nome + "@" + digestQA(manifesto), Manifesto: digestQA(manifesto), Config: digestQA(config), ID: digestQA(config)}, Manifesto: manifesto, Config: config}
}

func TestEmissaoIndependenteConsumoERecusas(t *testing.T) {
	for _, caso := range []string{"confirma", "artefato divergente", "imagem observada divergente", "resultado forjado", "falha da troca", "deriva efetiva no alvo", "daemon compartilhado"} {
		t.Run(caso, func(t *testing.T) {
			e := prepararEnsaio(t)
			base, alvo, db := imagemEmissao(t, "base"), imagemEmissao(t, "alvo"), imagemEmissao(t, "db")
			// As três imagens devem ter conteúdos distintos; mude um default OCI real.
			alvo = variarImagemEmissao(t, alvo, "/app-alvo")
			db = variarImagemEmissao(t, db, "/app-db")
			v := e.p.Plano.Dados()
			modelo := func(ref, rev string) string {
				return `{"name":"qa","services":{"app":{"image":"` + ref + `","command":["./docker/app/entrypoint.sh"],"environment":{"COMMIT_SHA":"` + rev + `","MIGRAR_NA_PARTIDA":"false","MIGRACAO_AUTOMATICA":"false"},"healthcheck":{"test":["CMD","sonda"]},"cap_drop":["ALL"],"security_opt":["no-new-privileges:true"],"networks":{"interna":null}},"db":{"image":"` + db.Identidade.Referencia + `","hostname":"db-qa"},"caddy":{}},"networks":{"interna":{"name":"qa_interna"}}}`
			}
			cfg := implantacao.Configuracao{Projeto: v.Projeto, Base: v.Base, Alvo: v.Alvo, BaseJSON: modelo(base.Identidade.Referencia, v.Base), AlvoJSON: modelo(alvo.Identidade.Referencia, v.Alvo)}
			var err error
			e.p.Plano, err = implantacao.Preparar(cfg)
			if err != nil {
				t.Fatal(err)
			}
			v = e.p.Plano.Dados()
			e.p.AppBase.ImagemID, e.p.AppBase.SHA256Modelo = base.Identidade.ID, v.SHA256ModeloBase
			e.prova.Base.Engine.ImagemAppID, e.prova.Base.Engine.ImagemCandidataID = base.Identidade.ID, alvo.Identidade.ID
			e.prova.Base.Engine.ReferenciaCandidata = v.Referencia
			e.prova.Base.Engine.Qualificacao.ImagemDB = db.Identidade.ID
			e.prova.Base.Banco.Cluster = "100"
			e.prova.Base.Banco.Socket = e.prova.Base.Engine.Socket // Sentinela que nunca será discada.
			ref := e.prova.Base
			ref.Engine.Raiz, ref.Engine.Daemon = "/somente-referencia", "engine-referencia"
			ref.Engine.VolumeBanco.Origem = "/somente-referencia/volumes/db/_data"
			ref.Engine.Servicos = maps.Clone(ref.Engine.Servicos)
			ref.Engine.Servicos["app"] = observador.ServicoEsperado{ID: id("a"), Inicio: inicio, Redes: []string{"qa_interna"}}
			ref.Engine.Servicos["db"] = observador.ServicoEsperado{ID: id("b"), Inicio: inicio, Redes: []string{"qa_interna"}}
			ref.Engine.Servicos["caddy"] = observador.ServicoEsperado{ID: id("c"), Inicio: inicio, Redes: []string{"qa_interna"}}
			ref.Engine.Redes = map[string]string{"qa_interna": id("d")}
			ref.Engine.Socket, _ = abrirSocketPrivado(t, filepath.Join(filepath.Dir(e.alias), "r.sock"))
			ref.Banco.Socket, _ = abrirSocketPrivado(t, filepath.Join(filepath.Dir(e.alias), ".s.PGSQL.5432"))
			ref.Banco.Cluster = "200"
			i := EntradaEmissao{Adocao: e.prova.Base, Referencia: ref, Modelos: cfg, Imagens: ImagensSeladas{base, alvo, db},
				PerfilSHA256: id("c"), Epoca: 1, Sequencia: 1, Validade: time.Minute}
			if caso == "artefato divergente" {
				i.Imagens.Alvo.Config = bytes.Clone(base.Config)
			}
			if caso == "daemon compartilhado" {
				i.Referencia.Engine.Socket = i.Adocao.Engine.Socket
			}
			trocou, partidas := false, 0
			historico := []lote.Registro{{Nome: migracaoSintetica, SHA256: shaQA([]byte(sqlSintetico)), Completa: true}}
			pinsBase := observador.PinsReferencia{ConfigApp: id("a"), HostConfigApp: id("b"), ConfigDB: id("c"), HostConfigDB: id("d")}
			pinsAlvo := pinsBase
			pinsAlvo.ConfigApp = id("f")
			medir := func(_ context.Context, esperado observador.Esperado, imgBase, imgDB, hostnameDB string) (observador.PinsReferencia, error) {
				if esperado.Socket != ref.Engine.Socket || (partidas == 0 && imgBase != base.Identidade.Referencia) || (partidas != 0 && imgBase != alvo.Identidade.Referencia) || imgDB != db.Identidade.Referencia || hostnameDB != "db-qa" {
					t.Fatal("observação não vinculada à receita de referência")
				}
				if trocou {
					return pinsAlvo, nil
				}
				return pinsBase, nil
			}
			observar := func(_ context.Context, esperado retratoapp.Esperado) (retratoapp.Retrato, error) {
				if esperado.Engine.Socket != ref.Engine.Socket || esperado.Banco.Socket != ref.Banco.Socket {
					t.Fatal("o emissor sondou a instalação a conferir")
				}
				appID, revisao, imagem := id("a"), v.Base, base.Identidade.ID
				if trocou {
					appID, revisao, imagem = id("e"), v.Alvo, alvo.Identidade.ID
					if caso == "imagem observada divergente" {
						imagem = base.Identidade.ID
					}
				}
				return retratoapp.Retrato{Fisico: observador.Retrato{App: observador.Instancia{ID: appID, Inicio: inicio}, RevisaoApp: revisao,
					ImagemAppID: imagem, ImagemCandidataID: alvo.Identidade.ID, Redes: ref.Engine.Redes,
					Preservados: map[string]observador.Instancia{"db": {ID: id("b"), Inicio: inicio}}}, RevisaoSaude: revisao, ImpressaoBanco: id("1"), Historico: historico}, nil
			}
			executar := func(_ context.Context, pin observador.SocketEsperado, p implantacao.Plano) error {
				if pin != ref.Engine.Socket || p.Dados() != v {
					t.Fatal("projeção ou socket incorreto na troca de referência")
				}
				partidas++
				if caso == "falha da troca" {
					return errors.New("falha sintética")
				}
				trocou = caso != "resultado forjado"
				return nil
			}
			agora := time.Now().Truncate(time.Second)
			prova, recibo, err := emitirReferencia(t.Context(), e.p, i, chaveEmissao("config"), chaveEmissao("recibo"), func() time.Time { return agora }, executar, medir, observar)
			switch caso {
			case "artefato divergente", "imagem observada divergente", "daemon compartilhado", "resultado forjado", "falha da troca":
				if err == nil || len(prova.Prova) != 0 || len(recibo.Pacote.Manifesto) != 0 {
					t.Fatal("emissão parcial ou indevida")
				}
				if (caso == "artefato divergente" || caso == "daemon compartilhado") && partidas != 0 {
					t.Fatal("insumo não comprovado permitiu a troca de referência")
				}
				return
			}
			if err != nil || partidas != 1 || bytes.Equal(prova.Chave, recibo.Politica.ChavePublica) || strings.Contains(string(prova.Prova), ref.Engine.Socket.Caminho) {
				t.Fatal("resultado da emissão divergente", err)
			}
			e.p.Qualificacao = recibo
			p, ok := autenticar(prova, e.p)
			if !ok || p.Base.Engine.Qualificacao.ConfigApp != id("a") || p.Alvo.Config != id("f") || !p.Base.Engine.Qualificacao.HostnameAppAutomatico {
				t.Fatal("o consumidor não autenticou os pins independentes")
			}
			conferirConsumoEmissao(t, e, prova, p, historico, caso == "deriva efetiva no alvo")
		})
	}
}

func variarImagemEmissao(t *testing.T, img ImagemSelada, diretorio string) ImagemSelada {
	t.Helper()
	cfg := bytes.ReplaceAll(img.Config, []byte(`"/app"`), []byte(`"`+diretorio+`"`))
	m := bytes.ReplaceAll(img.Manifesto, []byte(img.Identidade.Config), []byte(digestQA(cfg)))
	d := map[string]any{}
	if err := json.Unmarshal(m, &d); err != nil {
		t.Fatal(err)
	}
	d["config"].(map[string]any)["size"] = len(cfg)
	m = jsonQA(t, d)
	img.Identidade.Referencia = strings.ReplaceAll(img.Identidade.Referencia, img.Identidade.Manifesto, digestQA(m))
	img.Identidade.Manifesto, img.Identidade.Config, img.Identidade.ID = digestQA(m), digestQA(cfg), digestQA(cfg)
	img.Config, img.Manifesto = cfg, m
	return img
}

func conferirConsumoEmissao(t *testing.T, e *ensaio, c Configuracao, p ProvaConfiguracao, historico []lote.Registro, deriva bool) {
	t.Helper()
	c.Executor = &executorPrivado{pin: p.Base.Engine.Socket, apelido: e.alias, executar: func(_ context.Context, _ *exec.Cmd) error { e.partidas++; return nil }}
	r := implantar(t.Context(), e.p, c, e.motor, func(_ context.Context, esperado retratoapp.Esperado) (retratoapp.Retrato, error) {
		fis := esperado.Engine
		app := fis.Servicos["app"]
		pins := []string{id("a"), id("b")}
		if deriva {
			pins[1] = id("0")
		}
		if e.partidas != 0 {
			app.ID, app.Inicio = id("4"), inicio
			pins[0] = id("f")
		}
		if !reflect.DeepEqual(pins, []string{fis.Qualificacao.ConfigApp, fis.Qualificacao.HostConfigApp}) {
			return retratoapp.Retrato{}, errors.New("configuração efetiva diverge")
		}
		preservados := map[string]observador.Instancia{}
		for nome, s := range fis.Servicos {
			if nome != "app" {
				preservados[nome] = observador.Instancia{ID: s.ID, Inicio: s.Inicio}
			}
		}
		return retratoapp.Retrato{Fisico: observador.Retrato{Daemon: fis.Daemon, Projeto: fis.Projeto, App: observador.Instancia{ID: app.ID, Inicio: app.Inicio}, ImagemAppID: fis.ImagemAppID, ImagemCandidataID: fis.ImagemCandidataID, RevisaoApp: fis.RevisaoApp, Redes: fis.Redes, Preservados: preservados}, ImpressaoBanco: p.ImpressaoBanco, RevisaoSaude: fis.RevisaoApp, Historico: historico}, nil
	})
	if deriva {
		if r.Estado != implantacao.Deferido || r.Motivo != "base_divergente" || e.partidas != 0 {
			t.Fatal(r)
		}
		e.exigirJournal(t, 0, false)
	} else if r.Estado != implantacao.Confirmado || e.partidas != 1 {
		t.Fatal(r)
	} else {
		e.exigirJournal(t, 1, true)
	}
}
