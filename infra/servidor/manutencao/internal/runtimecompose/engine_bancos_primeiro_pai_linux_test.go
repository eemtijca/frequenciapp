// Materializa a origem, a referência e o receptor da rodada de primeiro pai.
package runtimecompose

import (
	"archive/tar"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retratoapp"
)

const (
	volumeReceptorPrimeiroPaiQA = "fa-qa-receptor"
	nomeReceptorPrimeiroPaiQA   = "fa-qa-receptor-primeiro-pai"
	// Valores públicos da fixture, nunca reutilizados fora das redes descartáveis.
	senhaBootstrapPrimeiroPaiQA = "somente-bootstrap-qa"
	senhaAppPrimeiroPaiQA       = "0123456789abcdef0123456789abcdef0123456789abcdef"
)

type instanciaPrimeiroPaiQA struct {
	bancoPrimeiroPaiQA
	id, inicio string
	pid        int32
}

func (b instanciaPrimeiroPaiQA) conferir(ctx context.Context) error {
	return conferirPeerPGQA(ctx, b.Banco.Socket, b.pid)
}

func montarModeloPGPrimeiroPaiQA(img, volume string, r receitaBancoPrimeiroPaiQA, app bool) (map[string]any, error) {
	escuta := ""
	if app {
		escuta = ipBancoTrocaQA
	}
	db, err := r.servicoDB(map[string]any{
		"image": img, "hostname": hostnameDBQA, "user": "1000:1000", "network_mode": "none",
		"security_opt": []string{"no-new-privileges:true"}, "cap_drop": []string{"ALL"},
		"command": []string{"postgres", "-c", "listen_addresses=" + escuta, "-c", "port=5432", "-c", "unix_socket_directories=/var/run/postgresql," + pgSocketContainerQA,
			"-c", "unix_socket_permissions=0700", "-c", "hba_file=" + pgDadosQA + "/pg_hba.conf", "-c", "ident_file=" + pgDadosQA + "/pg_ident.conf"},
		"environment": map[string]string{"PGDATA": pgDadosQA + "/pgdata", "PGHOST": pgSocketContainerQA, "POSTGRES_USER": adminPrimeiroPaiQA,
			"POSTGRES_DB": bancoSocketQA, "POSTGRES_PASSWORD": senhaBootstrapPrimeiroPaiQA, "POSTGRES_INITDB_ARGS": "--locale=C --encoding=UTF8 --auth=scram-sha-256"},
		"volumes": []string{"dados:" + pgDadosQA},
	})
	if err != nil {
		return nil, err
	}
	return map[string]any{"name": projetoQA, "services": map[string]any{"db": db}, "volumes": map[string]any{"dados": map[string]any{"name": volume, "external": true}}}, nil
}

func (e *engineQA) subirBancoPrimeiroPai(t *testing.T, ctx context.Context, g genealogiaPrimeiroPaiQA, img ImagemSelada, receptor bool) (instanciaPrimeiroPaiQA, map[string]any, string) {
	t.Helper()
	receita, err := g.receitaBanco(receptor, !receptor)
	exigirEtapaPrimeiroPaiQA(t, "receita do banco", err)
	volume, projeto := volumeQA, projetoQA
	if receptor {
		volume, projeto = volumeReceptorPrimeiroPaiQA, nomeReceptorPrimeiroPaiQA
	}
	if receptor && e.raiz != adocaoQA {
		t.Fatal("receptor fora da adoção descartável")
	}
	modelo, err := montarModeloPGPrimeiroPaiQA(img.Identidade.Referencia, volume, receita, !receptor)
	exigirEtapaPrimeiroPaiQA(t, "modelo do PostgreSQL", err)
	modelo["name"] = projeto
	db := modelo["services"].(map[string]any)["db"].(map[string]any)
	var rede string
	if !receptor {
		rede = prepararRedeTrocaDDLQA(t, ctx, e, modelo, db)
	}
	origem := filepath.Join(e.dados, "volumes", volume, "_data")
	formato := `{{.Name}} {{.Mountpoint}} {{index .Labels "org.frequenciapp.qa"}}`
	if e.txt(t, ctx, "volume", "create", "--label", "org.frequenciapp.qa="+rotuloSocketQA, volume) != volume ||
		e.txt(t, ctx, "volume", "inspect", "--format", formato, volume) != volume+" "+origem+" "+rotuloSocketQA {
		t.Fatal("volume da fixture divergente")
	}
	var st syscall.Stat_t
	if p, err := filepath.EvalSymlinks(origem); err != nil || p != origem || syscall.Lstat(origem, &st) != nil ||
		st.Uid != 0 || st.Mode&syscall.S_IFMT != syscall.S_IFDIR || st.Mode&0022 != 0 {
		t.Fatal("volume privado não confirmado")
	}
	exigirEtapaPrimeiroPaiQA(t, "raiz do volume", os.Chmod(origem, 0755))
	for _, dir := range []string{"pgdata", "socket"} {
		criarDirPrimeiroPaiQA(t, filepath.Join(origem, dir), uidAtorSocketQA, 0700)
	}
	dadosSocketQA(t, origem+"/socket")
	for nome, dados := range map[string]string{"pg_hba.conf": receita.HBA, "pg_ident.conf": receita.Ident} {
		p := filepath.Join(origem, nome)
		exigirEtapaPrimeiroPaiQA(t, "configuração privada", os.WriteFile(p, []byte(dados), 0444))
		exigirEtapaPrimeiroPaiQA(t, "modo da configuração", os.Chmod(p, 0444))
	}
	// O contrato do observador admite somente um volume, sem binds ou tmpfs.
	// Prepara o passwd e o socket de bootstrap na camada gravável do contêiner
	// parado, sem mudar os bytes da imagem nem o modelo a ser comparado.
	modeloJSON := jsonQA(t, modelo)
	_, err = e.docker(ctx, bytes.NewReader(modeloJSON), "compose", "--project-name", projeto, "--project-directory", "/", "--env-file", "/dev/null", "--file", "-", "create", "--no-build", "--pull", "never", "db")
	exigirEtapaPrimeiroPaiQA(t, "criação do PostgreSQL", err)
	id := e.txt(t, ctx, "ps", "-aq", "--no-trunc", "--filter", "label=com.docker.compose.project="+projeto, "--filter", "label=com.docker.compose.service=db")
	if !hashValido.MatchString(id) || e.txt(t, ctx, "inspect", "--format", "{{.State.Status}} {{.Image}}", id) != "created "+img.Identidade.ID {
		t.Fatal("instância nova do PostgreSQL não confirmada")
	}
	var camada bytes.Buffer
	tarw := tar.NewWriter(&camada)
	const passwd = "root:x:0:0:root:/root:/bin/sh\nator:x:1000:1000:Ator:/tmp:/bin/sh\n"
	exigirEtapaPrimeiroPaiQA(t, "receita de identidade", tarw.WriteHeader(&tar.Header{Name: "etc/passwd", Mode: 0644, Size: int64(len(passwd))}))
	_, err = tarw.Write([]byte(passwd))
	exigirEtapaPrimeiroPaiQA(t, "identidade do postmaster", err)
	exigirEtapaPrimeiroPaiQA(t, "diretório do socket interno", tarw.WriteHeader(&tar.Header{Name: "run/postgresql", Typeflag: tar.TypeDir, Mode: 0700, Uid: 1000, Gid: 1000}))
	exigirEtapaPrimeiroPaiQA(t, "camada privada da instância", tarw.Close())
	_, err = e.docker(ctx, &camada, "cp", "-a", "-", id+":/")
	exigirEtapaPrimeiroPaiQA(t, "materialização da identidade", err)
	e.txt(t, ctx, "start", id)
	modoRede := redeQA
	if receptor {
		modoRede = "none"
	}
	formato = `{{.Image}} {{.Config.User}} {{.HostConfig.NetworkMode}} {{len .HostConfig.PortBindings}} {{range .Mounts}}{{if eq .Destination "` + pgDadosQA + `"}}{{.Type}} {{.Name}} {{.Source}}{{end}}{{end}}`
	if e.txt(t, ctx, "inspect", "--format", formato, id) != img.Identidade.ID+" 1000:1000 "+modoRede+" 0 volume "+volume+" "+origem {
		t.Fatal("montagem, imagem ou rede do PostgreSQL divergente")
	}
	pid, err := strconv.ParseInt(e.txt(t, ctx, "inspect", "--format", "{{.State.Pid}}", id), 10, 32)
	inicio := e.txt(t, ctx, "inspect", "--format", "{{.State.StartedAt}}", id)
	if _, stErr := time.Parse(time.RFC3339Nano, inicio); err != nil || stErr != nil || pid <= 1 {
		t.Fatal("postmaster não identificado")
	}
	exigirEtapaPrimeiroPaiQA(t, "filiação do postmaster", e.conferirContainerCgroupQA(ctx, id, int32(pid), inicio))
	cliente, err := os.ReadFile(clientePGQA)
	exigirEtapaPrimeiroPaiQA(t, "cliente pinado", err)
	pronto, cancelar := context.WithTimeout(ctx, 60*time.Second)
	defer cancelar()
	for {
		pin, err := pinSocketPGQA(origem + "/socket/" + nomeSocketQA)
		if err == nil && conferirPeerPGQA(pronto, pin, int32(pid)) == nil {
			var i identidadeSocketQA
			raw, err := e.docker(pronto, nil, "exec", id, "sh", "-ec", sqlAdminSocketQA, "sh", "-c", sqlIdentidadeSocketQA)
			if err == nil {
				if json.Unmarshal(raw, &i) != nil || i.Dados != pgDadosQA+"/pgdata" {
					t.Fatal("identidade SQL divergente")
				}
				banco, err := identidadeBancoPrimeiroPaiQA(i, pin, shaQA(cliente), !receptor)
				exigirEtapaPrimeiroPaiQA(t, "identidade do banco", err)
				sql := receita.SQL
				if !receptor {
					sql += "\n" + permissoesDDLQA + "\n\\set senha_app '" + senhaAppPrimeiroPaiQA + "'\n" + receita.SQLSenhaApp
				}
				_, err = e.docker(ctx, strings.NewReader(sql), "exec", "-i", id, "sh", "-ec", sqlAdminSocketQA, "sh", "-f", "-")
				exigirEtapaPrimeiroPaiQA(t, "bootstrap sintético pinado", err)
				b := instanciaPrimeiroPaiQA{bancoPrimeiroPaiQA{banco, origem}, id, inicio, int32(pid)}
				exigirEtapaPrimeiroPaiQA(t, "mesmo postmaster após bootstrap", b.conferir(ctx))
				return b, modelo, rede
			}
		}
		select {
		case <-pronto.Done():
			t.Fatal("sessão do postmaster final não confirmada")
		case <-time.After(200 * time.Millisecond):
		}
	}
}

type pilhaPrimeiroPaiQA struct {
	banco    instanciaPrimeiroPaiQA
	imagens  ImagensSeladas
	cfg      implantacao.Configuracao
	esperado retratoapp.Esperado
	retrato  retratoapp.Retrato
}

func (e *engineQA) subirPrimeiroPai(t *testing.T, ctx context.Context, g genealogiaPrimeiroPaiQA) pilhaPrimeiroPaiQA {
	t.Helper()
	r := registroQA{}
	img := r.carregarPostgres(t, ferramentasQA+"/postgres")
	e.importarQA(t, ctx, r, img)
	db, modelo, rede := e.subirBancoPrimeiroPai(t, ctx, g, img, false)
	q := trocaDDLQA{engine: e, rede: rede}
	q.conferirRede(t, ctx, db.id, "")
	camada := e.camadaClientePG(t, ctx, r, db.id)
	imgs := ImagensSeladas{Base: r.empacotarAppQA(t, g.base.Revisao, camada), Alvo: r.empacotarAppQA(t, g.alvo.Revisao, camada), Banco: img}
	e.importarQA(t, ctx, r, imgs.Base, imgs.Alvo)
	renderizar := func(img ImagemSelada, rev string) string {
		servicos := maps.Clone(modelo["services"].(map[string]any))
		app := modeloAppPrimeiroPaiQA(img.Identidade.Referencia, rev, senhaAppPrimeiroPaiQA)
		servicos["app"] = app
		copiaModelo := maps.Clone(modelo)
		copiaModelo["services"] = servicos
		return e.renderizar(t, ctx, jsonQA(t, copiaModelo))
	}
	cfg := implantacao.Configuracao{Projeto: projetoQA, Base: g.base.Revisao, Alvo: g.alvo.Revisao, BaseJSON: renderizar(imgs.Base, g.base.Revisao), AlvoJSON: renderizar(imgs.Alvo, g.alvo.Revisao)}
	if _, err := implantacao.Preparar(cfg); err != nil {
		t.Fatal("modelos da rodada recusados")
	}
	e.compose(t, ctx, []byte(cfg.BaseJSON), "up", "-d", "--no-deps", "--no-build", "--pull", "never", "--wait", "--wait-timeout", "90", "app")
	app := e.idServico(t, ctx, "app")
	q.conferirRede(t, ctx, db.id, app)
	exigirEtapaPrimeiroPaiQA(t, "filiação do app base", e.conferirContainerCgroupQA(ctx, app, 0, ""))
	esperado := retratoapp.Esperado{Engine: observador.Esperado{Socket: e.pin, Daemon: e.id, Raiz: e.dados, Projeto: projetoQA,
		RevisaoApp: g.base.Revisao, ImagemAppID: imgs.Base.Identidade.ID, ReferenciaCandidata: imgs.Alvo.Identidade.Referencia, ImagemCandidataID: imgs.Alvo.Identidade.ID,
		Servicos: map[string]observador.ServicoEsperado{"app": {ID: app, Inicio: e.txt(t, ctx, "inspect", "--format", "{{.State.StartedAt}}", app), Redes: []string{redeQA}}, "db": {ID: db.id, Inicio: db.inicio, Redes: []string{redeQA}}},
		Redes:    map[string]string{redeQA: rede}, RedeBanco: redeQA, VolumeBanco: observador.VolumeBanco{Nome: volumeQA, Origem: db.Volume, Destino: pgDadosQA},
		Qualificacao: qualificacaoAppPrimeiroPaiQA(img.Identidade.ID)}, Banco: db.Banco}
	_, retrato, err := observarReferencia(ctx, esperado, imgs.Base.Identidade.Referencia, img.Identidade.Referencia, hostnameDBQA, observador.MedirPinsReferencia, retratoapp.Observar)
	if err != nil || !slices.Equal(retrato.Historico, g.historico) {
		t.Fatal("a base da rodada não foi observada")
	}
	return pilhaPrimeiroPaiQA{db, imgs, cfg, esperado, retrato}
}

func criarDirPrimeiroPaiQA(t *testing.T, p string, uid int, modo os.FileMode) {
	t.Helper()
	exigirEtapaPrimeiroPaiQA(t, "criação de projeção privada", os.Mkdir(p, modo))
	exigirEtapaPrimeiroPaiQA(t, "proprietário da projeção", os.Chown(p, uid, uid))
	exigirEtapaPrimeiroPaiQA(t, "modo da projeção", os.Chmod(p, modo))
}

func exigirEtapaPrimeiroPaiQA(t *testing.T, etapa string, err error) {
	t.Helper()
	if err != nil {
		t.Fatal("etapa recusada: " + etapa)
	}
}

func (g genealogiaPrimeiroPaiQA) aprovacaoPrimeiroPai(b retratoapp.BancoEsperado) migrador.Aprovacao {
	// Pins esperados da receita, não derivados do resultado da execução.
	const colunas = `["id", "text", true, "", "", null], ["nome", "text", true, "", "", null], ["ordem", "integer", true, "", "", null]`
	return migrador.Aprovacao{Base: g.base.Revisao, Alvo: g.alvo.Revisao,
		Identidade:    migrador.Identidade{Cluster: b.Cluster, Banco: b.Nome, BancoOID: b.BancoOID, Schema: b.Schema, SchemaOID: b.SchemaOID, Usuario: aplicadorPrimeiroPaiQA},
		ImpressaoBase: shaQA([]byte(`[["series", [` + colunas + `]]]`)),
		ImpressaoAlvo: shaQA([]byte(`[["series", [` + colunas + `, ["nota_qa", "integer", false, "", "", null]]]]`)),
		Anteriores:    []migrador.Migracao{{Nome: g.historico[0].Nome, SHA256: g.historico[0].SHA256}},
		Novas:         []migrador.Migracao{{Nome: g.arquivos[1].Nome, SHA256: shaQA([]byte(g.arquivos[1].SQL))}}}
}

func pinoReceptorPrimeiroPaiQA(b instanciaPrimeiroPaiQA) observador.SocketEsperado {
	p := b.Banco.Socket
	p.Caminho = "/tmp/pg-receptor/" + nomeSocketQA
	return p
}

func receptorCopiaPrimeiroPaiQA(b instanciaPrimeiroPaiQA, pin observador.SocketEsperado) copia.Banco {
	return copia.Banco{Socket: filepath.Dir(pin.Caminho), Porta: 5432, Nome: b.Banco.Nome, Usuario: adminPrimeiroPaiQA, Senha: senhaBootstrapPrimeiroPaiQA, Cluster: b.Banco.Cluster}
}

// Compara a linha inteira na referência antes, entre e depois dos efeitos.
func (e *engineQA) medirLinhaPrimeiroPai(ctx context.Context, b instanciaPrimeiroPaiQA) (string, error) {
	if b.conferir(ctx) != nil {
		return "", errObservacaoPrimeiroPaiQA
	}
	const consulta = `SELECT coalesce(json_agg(json_build_array(id,nome,ordem) ORDER BY id),'[]') FROM public.series;`
	raw, err := e.docker(ctx, nil, "exec", b.id, "sh", "-ec", sqlAdminSocketQA, "sh", "-c", "BEGIN READ ONLY; "+consulta+" ROLLBACK;")
	esperado := `[["serie-qa", "` + nomeTestemunhaPrimeiroPaiQA + `", 1]]`
	if err != nil || strings.TrimSpace(string(raw)) != esperado || b.conferir(ctx) != nil {
		return "", errObservacaoPrimeiroPaiQA
	}
	return shaQA([]byte(esperado)), nil
}

func semMarcadorPrimeiroPaiQA(p string) bool {
	_, err := os.Lstat(p)
	return errors.Is(err, os.ErrNotExist)
}
