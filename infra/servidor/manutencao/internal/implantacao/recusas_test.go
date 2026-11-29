// Verifica recusas sem partida e tratamento conservador de efeitos incertos.
package implantacao_test

import (
	"context"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
)

func TestRecusaModeloForaDaTrocaExclusiva(t *testing.T) {
	for _, caso := range []struct{ nome, de, para string }{
		{"projeto", `"name":"prova-fa"`, `"name":"outro"`},
		{"banco", `"postgres:17"`, `"postgres:18"`},
		{"proxy", `"caddy:2"`, `"caddy:3"`},
		{"rede", `"internal":true`, `"internal":false`},
		{"volume", `"prova-fa_pgdata"`, `"outro_pgdata"`},
		{"portas", `"command":`, `"ports":["8080:3000"],"command":`},
		{"hostname explícito", `"command":`, `"hostname":"app-interno","command":`},
		{"montagem", `"command":`, `"volumes":["dados:/dados"],"command":`},
		{"privilegios", `"command":`, `"privileged":true,"command":`},
		{"entrypoint", `"command":`, `"entrypoint":["/bin/true"],"command":`},
		{"migrador", `"MIGRAR_NA_PARTIDA":"false",`, ``},
		{"automatico", `"MIGRACAO_AUTOMATICA":"false"`, `"MIGRACAO_AUTOMATICA":"true"`},
		{"manual", `"DATABASE_URL":`, `"MIGRACAO_MANUAL_PROTEGIDA":"true","DATABASE_URL":`},
		{"lote", `"DATABASE_URL":`, `"MIGRACAO_LOTE_APROVADO":"lote-sintetico","DATABASE_URL":`},
		{"bootstrap", `"DATABASE_URL":`, `"ADMIN_EMAIL":"qa@invalid","DATABASE_URL":`},
		{"destino", `"sintetica$VAR"`, `"outro-destino"`},
		{"integracao", `"DATABASE_URL":`, `"NOMINATIM_URL":"http://sintetico.invalid","DATABASE_URL":`},
		{"saude", `"test":["CMD",`, `"disable":true,"test":["CMD",`},
		{"tag", ref, "qa.invalid/frequenciapp:mutable"},
		{"chave_duplicada", `"command":`, `"command":["substituicao"],"command":`},
		{"documento_adicional", `}}}`, `}}} {}`},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			c := configuracao()
			c.AlvoJSON = strings.Replace(c.AlvoJSON, caso.de, caso.para, 1)
			if c.AlvoJSON == configuracao().AlvoJSON {
				t.Fatal("controle não aplicado")
			}
			if _, err := implantacao.Preparar(c); err == nil {
				t.Fatal("modelo divergente aceito")
			}
		})
	}
}

func TestEntrypointNuloDoComposePreservaPlano(t *testing.T) {
	const comNulo = `"entrypoint":null,"command":`
	semNulo, err := implantacao.Preparar(configuracao())
	if err != nil {
		t.Fatal(err)
	}
	baseEsperada, alvoEsperado := semNulo.Modelos()
	for _, caso := range []struct {
		nome       string
		base, alvo bool
	}{{"nos dois modelos", true, true}, {"só na base", true, false}, {"só no alvo", false, true}} {
		t.Run(caso.nome, func(t *testing.T) {
			c := configuracao()
			if caso.base {
				c.BaseJSON = strings.Replace(c.BaseJSON, `"command":`, comNulo, 1)
			}
			if caso.alvo {
				c.AlvoJSON = strings.Replace(c.AlvoJSON, `"command":`, comNulo, 1)
			}
			p, err := implantacao.Preparar(c)
			if err != nil {
				t.Fatalf("modelo com entrypoint nulo recusado: %v", err)
			}
			base, alvo := p.Modelos()
			if p.Dados() != semNulo.Dados() || base != baseEsperada || alvo != alvoEsperado {
				t.Fatal("o entrypoint nulo mudou o vínculo ou a projeção da troca")
			}
		})
	}
}

func TestRecusaEntrypointExplicitoMesmoSemDeriva(t *testing.T) {
	for _, valor := range []string{`[]`, `["/bin/true"]`, `""`, `"/bin/true"`, `false`} {
		t.Run(valor, func(t *testing.T) {
			c := configuracao()
			override := `"entrypoint":` + valor + `,"command":`
			c.BaseJSON = strings.Replace(c.BaseJSON, `"command":`, override, 1)
			c.AlvoJSON = strings.Replace(c.AlvoJSON, `"command":`, override, 1)
			if p, err := implantacao.Preparar(c); err == nil || p.Dados() != (implantacao.Vinculo{}) {
				t.Fatal("modelo com entrypoint explícito aceito")
			}
		})
	}
}

func TestOpcionaisVaziosNaoHerdamDefaultsDaImagem(t *testing.T) {
	c := configuracao()
	c.BaseJSON = strings.Replace(c.BaseJSON, `"DATABASE_URL":`, `"FILA_TIPOS_HABILITADOS":"","NOMINATIM_URL":"","OSRM_URL":"","DATABASE_URL":`, 1)
	p, e := implantacao.Preparar(c)
	if e != nil {
		t.Fatal(e)
	}
	_, modelo := p.Modelos()
	for _, explicito := range []string{`"FILA_TIPOS_HABILITADOS":""`, `"NOMINATIM_URL":""`, `"OSRM_URL":""`} {
		if !strings.Contains(modelo, explicito) {
			t.Fatalf("opcional não neutralizado: %s", explicito)
		}
	}
}

func TestRecusaAntesDaPartida(t *testing.T) {
	for _, caso := range []struct {
		nome, eventos string
		mudar         func(*implantacao.Pedido, *duble)
	}{
		{"prova_de_outro_modelo", "", func(p *implantacao.Pedido, d *duble) { p.Evidencia.SHA256ModeloAlvo = id("5") }},
		{"imagem_local_divergente", "observar,", func(p *implantacao.Pedido, d *duble) { d.anterior.ImagemCandidataID = "sha256:" + id("5") }},
		{"daemon_divergente", "observar,", func(p *implantacao.Pedido, d *duble) { d.anterior.Daemon = "outro-daemon" }},
		{"banco_divergente", "observar,", func(p *implantacao.Pedido, d *duble) { d.anterior.Banco = id("7") }},
		{"app_base_divergente", "observar,", func(p *implantacao.Pedido, d *duble) { d.anterior.App.ID = id("7") }},
		{"rede_adotada_nao_pode_mudar_durante_observacao", "observar,", func(_ *implantacao.Pedido, d *duble) {
			d.observando = func(context.Context) { d.anterior.Redes["prova-fa_interna"] = id("7") }
		}},
		{"historico_indisponivel", "observar,", func(p *implantacao.Pedido, d *duble) { d.anterior.Historico = nil }},
		{"migracao_nova", "observar,", func(p *implantacao.Pedido, d *duble) {
			const nova = "prisma/migrations/20260301000000_nova"
			p.MigracoesAlvo.Entradas = append(p.MigracoesAlvo.Entradas, lote.Entrada{Caminho: nova, Modo: "040000"}, lote.Entrada{Caminho: nova + "/migration.sql", Modo: "100644", Conteudo: "-- sintético\n"})
		}},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			p, d := pedido(t)
			caso.mudar(&p, d)
			a := prepararMotor(t)
			r := implantacao.Implantar(t.Context(), p, d, a.abrir(t))
			a.exigirTentativas(t, 0)
			if r.Estado != implantacao.Deferido || d.eventos != caso.eventos || d.fezPartida {
				t.Fatalf("esperava recusa sem partida: %+v %s", r, d.eventos)
			}
		})
	}
}

func TestResultadoIncertoPreservaIntencao(t *testing.T) {
	for _, caso := range []struct {
		nome, eventos string
		mudar         func(*duble)
	}{
		{"prazo_da_partida", "observar,subir,", func(d *duble) {
			d.partida = func(context.Context, implantacao.Partida) error { return context.DeadlineExceeded }
		}},
		{"saude_da_revisao_anterior", "observar,subir,observar,", func(d *duble) { d.posterior.App.RevisaoSaude = base }},
		{"imagem_final_divergente", "observar,subir,observar,", func(d *duble) { d.posterior.App.ImagemID = "sha256:" + id("7") }},
		{"db_reiniciado", "observar,subir,observar,", func(d *duble) {
			d.posterior.Preservados = maps.Clone(d.anterior.Preservados)
			db := d.posterior.Preservados["db"]
			db.Inicio = "2026-05-20T18:00:00Z"
			d.posterior.Preservados["db"] = db
		}},
		{"rede_substituida", "observar,subir,observar,", func(d *duble) {
			d.posterior.Redes = map[string]string{"prova-fa_interna": id("7")}
		}},
		{"historico_reusado_pelo_observador", "observar,subir,observar,", func(d *duble) {
			d.partida = func(context.Context, implantacao.Partida) error {
				d.posterior.Historico[0].SHA256 = id("7")
				return nil
			}
		}},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			p, d := pedido(t)
			caso.mudar(d)
			a := prepararMotor(t)
			r := implantacao.Implantar(t.Context(), p, d, a.abrir(t))
			dir := filepath.Join(a.RaizJournal, a.exigirTentativas(t, 1)[0].Name())
			lerIntencaoAtualizacao(t, dir, a.Alvo)
			if _, err := os.Lstat(filepath.Join(dir, "desfecho.json")); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("resultado incerto gravou desfecho: %v", err)
			}
			if r.Estado != implantacao.Inconclusivo || d.eventos != caso.eventos || strings.Contains(r.Motivo, "privado") {
				t.Fatalf("esperava intenção preservada: %+v %s", r, d.eventos)
			}
		})
	}
}
