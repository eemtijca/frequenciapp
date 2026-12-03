//go:build integration

// Prepara o PostgreSQL do Compose e comprova seu socket no runner hospedado.
package compose

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

const pgSocketContainerQA = pgDadosQA + "/socket"
const sqlAdminSocketQA = `export PGPASSWORD="$POSTGRES_PASSWORD"; exec psql -XwqAt -h "$PGHOST" -p 5432 -U postgres -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 "$@"`
const rotuloSocketQA = "socket-ddl"

type modoSocketQA uint8

const (
	preparoSocketQA modoSocketQA = iota
	loteSocketQA
	trocaSocketQA
)

func TestPostgresDoComposeParaAtorDDL(t *testing.T) {
	testarPostgresDoComposeQA(t, preparoSocketQA)
}

func TestTransicaoDDLDoCompose(t *testing.T) {
	testarPostgresDoComposeQA(t, loteSocketQA)
}

func testarPostgresDoComposeQA(t *testing.T, modo modoSocketQA) {
	t.Helper()
	exigirPerimetroQA(t, false)
	limite := 4 * time.Minute
	if modo == trocaSocketQA {
		limite = 7 * time.Minute
	}
	ctx, cancelar := context.WithTimeout(t.Context(), limite)
	defer cancelar()
	vigiarSocketPadraoQA(t)
	e := iniciarEngineQA(t, ctx, adocaoQA)
	registro := registroQA{}
	banco := registro.carregarPostgres(t, ferramentasQA+"/postgres")
	e.importarQA(t, ctx, registro, banco)
	img := banco.Identidade
	e.exigirVazio(t, ctx)
	origem := e.dados + "/volumes/" + volumeQA + "/_data"
	const volumeMetadata = `{{.Name}} {{.Mountpoint}} {{index .Labels "org.frequenciapp.qa"}}`
	volumeEsperado := volumeQA + " " + origem + " " + rotuloSocketQA
	if e.txt(t, ctx, "volume", "create", "--label", "org.frequenciapp.qa="+rotuloSocketQA, volumeQA) != volumeQA ||
		e.txt(t, ctx, "volume", "inspect", "--format", volumeMetadata, volumeQA) != volumeEsperado {
		t.Fatal("volume privativo não confirmado")
	}
	if real, err := filepath.EvalSymlinks(origem); err != nil || real != origem {
		t.Fatal("caminho do volume diverge do diretório privado previsto")
	}
	// A raiz do volume é controlada pelo supervisor. O ator não a recebe;
	// recebe só o subdiretório de sockets, depois da validação do peer.
	var st syscall.Stat_t
	if syscall.Lstat(origem, &st) != nil || st.Uid != 0 || st.Mode&syscall.S_IFMT != syscall.S_IFDIR || st.Mode&0022 != 0 {
		t.Fatal("raiz do volume não pertence ao supervisor")
	}
	if err := os.Chmod(origem, 0755); err != nil {
		t.Fatal("raiz do volume inacessível ao postmaster")
	}
	for _, nome := range []string{"pgdata", "socket"} {
		p := filepath.Join(origem, nome)
		if os.Mkdir(p, 0700) != nil || os.Chown(p, uidAtorSocketQA, uidAtorSocketQA) != nil {
			t.Fatal("diretório privativo do postmaster indisponível")
		}
	}
	socket := origem + "/socket"
	dadosSocketQA(t, socket)
	config := e.raiz + "/pg-config"
	if os.Mkdir(config, 0700) != nil || os.Chmod(config, 0755) != nil {
		t.Fatal("configuração privada do PostgreSQL indisponível")
	}
	hba, escuta := hbaSocketQA, ""
	if modo == trocaSocketQA {
		hba = strings.Replace(hba, "host all all all reject", "host qa_socket qa_app "+subredeTrocaQA+" scram-sha-256\nhost all all all reject", 1)
		escuta = ipBancoTrocaQA
	}
	for nome, conteudo := range map[string]string{
		"passwd":      "root:x:0:0:root:/root:/bin/sh\nator:x:1000:1000:Ator:/tmp:/bin/sh\n",
		"pg_hba.conf": hba, "pg_ident.conf": "ator ator ensaio\n",
	} {
		p := filepath.Join(config, nome)
		if os.WriteFile(p, []byte(conteudo), 0400) != nil || os.Chmod(p, 0444) != nil {
			t.Fatal("configuração privada do postmaster não gravada")
		}
	}
	var senha [24]byte
	if _, err := rand.Read(senha[:]); err != nil {
		t.Fatal("credencial efêmera da inicialização indisponível")
	}
	servicoDB := map[string]any{
		"image": img.Referencia, "user": "1000:1000", "network_mode": "none",
		"security_opt": []string{"no-new-privileges:true"}, "cap_drop": []string{"ALL"},
		// O entrypoint usa PGHOST vazio no bootstrap. O socket padrão
		// fica no tmpfs interno do db e nunca é projetado no ator.
		"tmpfs": []string{"/var/run/postgresql:rw,nosuid,nodev,noexec,uid=1000,gid=1000,mode=0700"},
		"command": []string{"postgres", "-c", "listen_addresses=" + escuta, "-c", "port=5432", "-c", "unix_socket_directories=/var/run/postgresql," + pgSocketContainerQA,
			"-c", "unix_socket_permissions=0700", "-c", "hba_file=/qa-pg/pg_hba.conf", "-c", "ident_file=/qa-pg/pg_ident.conf"},
		"environment": map[string]string{"PGDATA": pgDadosQA + "/pgdata", "PGHOST": pgSocketContainerQA,
			"POSTGRES_USER": "postgres", "POSTGRES_DB": bancoSocketQA, "POSTGRES_PASSWORD": hex.EncodeToString(senha[:]),
			"POSTGRES_INITDB_ARGS": "--locale=C --encoding=UTF8 --auth=scram-sha-256"},
		"volumes": []string{"dados:" + pgDadosQA, config + ":/qa-pg:ro", config + "/passwd:/etc/passwd:ro"},
	}
	modelo := map[string]any{"name": projetoQA, "services": map[string]any{"db": servicoDB},
		"volumes": map[string]any{"dados": map[string]any{"name": volumeQA, "external": true}}}
	var rede string
	modoRede := "none"
	if modo == trocaSocketQA {
		modoRede = redeQA
		rede = prepararRedeTrocaDDLQA(t, ctx, e, modelo, servicoDB)
	}
	e.compose(t, ctx, jsonQA(t, modelo), "up", "-d", "--no-build", "--pull", "never", "db")
	id := e.idServico(t, ctx, "db")
	const formatoDB = `{{.Id}} {{.Image}} {{.HostConfig.NetworkMode}} {{.Config.User}} {{len .HostConfig.PortBindings}} {{range .Mounts}}{{if eq .Destination "` + pgDadosQA + `"}}{{.Type}} {{.Name}} {{.Source}}{{end}}{{end}}`
	estadoDB := id + " " + img.ID + " " + modoRede + " 1000:1000 0 volume " + volumeQA + " " + origem
	inicioDB := e.txt(t, ctx, "inspect", "--format", "{{.State.StartedAt}}", id)
	if inicio, err := time.Parse(time.RFC3339Nano, inicioDB); err != nil || inicio.IsZero() || e.txt(t, ctx, "inspect", "--format", formatoDB, id) != estadoDB {
		t.Fatal("instância, imagem, usuário, rede ou montagem do PostgreSQL divergente")
	}
	pid, err := strconv.ParseInt(e.txt(t, ctx, "inspect", "--format", "{{.State.Pid}}", id), 10, 32)
	if err != nil || pid <= 1 {
		t.Fatal("PID da instância do PostgreSQL indisponível")
	}
	// Durante initdb há um postmaster temporário com outro PID. Aquele socket
	// nunca entra no ator, mesmo que o servidor responda a uma sonda SQL.
	caminho := socket + "/" + nomeSocketQA
	i := entradaAtorSocketQA{}
	pronto, pararSonda := context.WithTimeout(ctx, 60*time.Second)
	defer pararSonda()
	for {
		if pin, err := pinSocketPGQA(caminho); err == nil && conferirPeerPGQA(pronto, pin, int32(pid)) == nil {
			b, err := e.docker(pronto, nil, "exec", id, "sh", "-ec", sqlAdminSocketQA, "sh", "-c", sqlIdentidadeSocketQA)
			if err == nil {
				if json.Unmarshal(b, &i.Identidade) != nil || !i.Identidade.valida("postgres", escuta) || i.Identidade.Dados != pgDadosQA+"/pgdata" {
					t.Fatal("retrato independente do postmaster divergente")
				}
				i.Pin = pin
				break
			}
		}
		select {
		case <-pronto.Done():
			t.Fatal("socket ou sessão do postmaster final não confirmado")
		case <-time.After(200 * time.Millisecond):
		}
	}
	exigirControlesPeerQA(t, ctx, i.Pin, int32(pid))
	if _, err := e.docker(ctx, nil, "exec", id, "sh", "-ec", sqlAdminSocketQA, "sh", "-c", sqlPapelSocketQA); err != nil {
		t.Fatal("papel sem superusuário da fixture indisponível")
	}
	sql := func(banco, texto string) string {
		t.Helper()
		b, err := e.docker(ctx, strings.NewReader(texto), "exec", "-i", id, "sh", "-ec", sqlAdminSocketQA, "sh", "-d", banco, "-f", "-")
		if err != nil {
			t.Fatal("cliente administrativo da instância fixada recusou a fase SQL do ensaio")
		}
		return strings.TrimSpace(string(b))
	}
	conferirBanco := func() {
		t.Helper()
		if e.idServico(t, ctx, "db") != id || e.txt(t, ctx, "inspect", "--format", formatoDB, id) != estadoDB ||
			e.txt(t, ctx, "inspect", "--format", "{{.State.StartedAt}}", id) != inicioDB ||
			e.txt(t, ctx, "inspect", "--format", "{{.State.Pid}}", id) != strconv.FormatInt(pid, 10) || conferirPeerPGQA(ctx, i.Pin, int32(pid)) != nil ||
			e.txt(t, ctx, "volume", "inspect", "--format", volumeMetadata, volumeQA) != volumeEsperado {
			t.Fatal("o PostgreSQL da rodada mudou de instância, socket ou montagem")
		}
		var atual identidadeSocketQA
		if json.Unmarshal([]byte(sql(bancoSocketQA, sqlIdentidadeSocketQA)), &atual) != nil || atual != i.Identidade {
			t.Fatal("identidade SQL do PostgreSQL diverge")
		}
	}
	if modo != preparoSocketQA {
		p := prepararDDLQA(t, ferramentasQA+"/sql", i.Identidade, escuta, sql, func() []byte {
			const cmd = `export PGPASSWORD="$POSTGRES_PASSWORD"; exec pg_dump -w --format=custom -h "$PGHOST" -p 5432 -U postgres -d "$POSTGRES_DB"`
			b, err := e.docker(ctx, nil, "exec", id, "sh", "-ec", cmd)
			if err != nil {
				t.Fatal("dump em memória da base descartável indisponível")
			}
			return b
		})
		i.DDL = &p
	}
	const consultarTestemunha = "SELECT id FROM public.series WHERE nome='QA testemunha Go' AND ordem=1;"
	var appBase, testemunha string
	var imagens ImagensSeladas
	var troca trocaDDLQA
	if modo == trocaSocketQA {
		conferirBanco()
		testemunha = sql(bancoSocketQA, consultarTestemunha)
		if testemunha == "" {
			t.Fatal("identificador da linha testemunha indisponível")
		}
		troca = trocaDDLQA{engine: e, rede: rede, identidade: i.Identidade, testemunha: testemunha}
		imagens = troca.prepararApps(t, ctx, registro, modelo, id, sql)
		appBase = troca.iniciarBase(t, ctx, id, imagens.Base, sql)
		medirDDLQA(t, sql, baseMedidaDDLQA, inventarioBaseDDLQA)
	}
	conferirBanco()
	var lerCatalogo LeitorCatalogoReferencia
	if i.DDL != nil {
		lerCatalogo = leitorCatalogoQA(i, true)
		// O mesmo destino físico é recusado no UID do supervisor; a leitura
		// precisa ocorrer no processo separado, antes de montar a autorização.
		d := i.destinoDDL()
		if uint32(os.Geteuid()) == d.SocketEsperado.UID {
			t.Fatal("supervisor não tem UID distinto do leitor")
		}
		if estado, err := migrador.ObservarTransicao(ctx, d, *i.DDL); estado != migrador.Incerto || err != migrador.ErrDestino {
			t.Fatalf("controle de UID do supervisor: %v, %v", estado, err)
		}
		conferirCatalogoQA(t, ctx, lerCatalogo, i, *i.DDL, migrador.SemCommit)
	}
	inicioDDL := time.Now()
	executarAtorSocketQA(t, ctx, socket, i)
	duracaoDDL := time.Since(inicioDDL)
	conferirBanco()
	if modo != preparoSocketQA {
		if _, err := os.Lstat(marcadorSupervisorDDLQA); !os.IsNotExist(err) {
			t.Fatal("autorização temporária ainda presente após o ator")
		}
		conferirCatalogoQA(t, ctx, lerCatalogo, i, *i.DDL, migrador.JaAplicado)
		medirDDLQA(t, sql, alvoMedidoDDLQA, inventarioDDLQA)
	}
	if modo == trocaSocketQA {
		conferirTestemunha := func() {
			t.Helper()
			if sql(bancoSocketQA, consultarTestemunha) != testemunha {
				t.Fatal("a linha testemunha foi substituída")
			}
		}
		conferirTestemunha()
		troca.conferirApp(t, ctx, appBase, id, imagens.Base, revisaoBaseQA, anterioresDDLQA+4)
		inicioTroca := time.Now()
		appAlvo := troca.aplicar(t, ctx, appBase, id, imagens.Alvo)
		duracaoTroca := time.Since(inicioTroca)
		conferirBanco()
		conferirCatalogoQA(t, ctx, lerCatalogo, i, *i.DDL, migrador.JaAplicado)
		medirDDLQA(t, sql, alvoMedidoDDLQA, inventarioDDLQA)
		conferirTestemunha()
		e.remover(t, ctx, appAlvo, id, troca.rede, rotuloSocketQA)
		t.Logf("duração do ator SQL com controles: %s; partida selada e verificação do app: %s", duracaoDDL, duracaoTroca)
		return
	}
	e.txt(t, ctx, "stop", id)
	e.txt(t, ctx, "rm", id)
	e.txt(t, ctx, "volume", "rm", volumeQA)
	e.exigirVazio(t, ctx)
}
