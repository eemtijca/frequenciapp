//go:build integration

// Provisiona sockets de cópia e receptores exclusivos no Engine descartável.
package compose

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"

	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observacao"
)

func criarDiretorioSocketQA(t *testing.T, dir string) {
	t.Helper()
	if os.Mkdir(dir, 0700) != nil || os.Chmod(dir, os.ModeSticky|0777) != nil {
		t.Fatal("não foi possível provisionar o diretório descartável do socket")
	}
}

func prepararSocketCopiaQA(t *testing.T, ctx context.Context, e *engineQA, id, dir, cluster string) (copia.Banco, observacao.SocketEsperado) {
	t.Helper()
	// A conexão em disco deve pertencer ao postmaster final, não ao initdb.
	caminho := dir + "/.s.PGSQL.5432"
	pid, err := strconv.ParseInt(e.txt(t, ctx, "inspect", "--format", "{{.State.Pid}}", id), 10, 32)
	var st syscall.Stat_t
	if err != nil || pid <= 0 || syscall.Lstat(caminho, &st) != nil || st.Mode&syscall.S_IFMT != syscall.S_IFSOCK || st.Uid == 0 {
		t.Fatal("socket do postmaster descartável indisponível")
	}
	pin := observacao.SocketEsperado{Caminho: caminho, UID: st.Uid, Dispositivo: uint64(st.Dev), Inode: st.Ino}
	fd, err := pin.Fixar(ctx, int32(pid))
	if err != nil {
		t.Fatal("socket não pertence ao postmaster do contêiner")
	}
	defer fd.Close()
	// Apenas o segundo socket da fixture muda de dono. O socket observado
	// pelo runtime continua intacto; o processo PostgreSQL nunca roda como root.
	const atEmptyPath = 0x1000
	if os.Chmod(dir, 0700) != nil || syscall.Fchownat(int(fd.Fd()), "", 0, 0, atEmptyPath) != nil {
		t.Fatal("não foi possível reservar o socket de cópia")
	}
	pin.UID = 0
	if pin.Conferir() != nil {
		t.Fatal("pin do socket de cópia mudou")
	}
	b := copia.Banco{Socket: dir, Porta: 5432, Usuario: "postgres", Nome: "qa"}
	// Na origem, o cluster já foi observado pelo socket principal do Compose.
	if cluster == "" {
		cluster = e.txt(t, ctx, "exec", id, "psql", "-XwqAt", "-U", "postgres", "-d", "qa", "-c", "SELECT system_identifier::text FROM pg_control_system()")
	}
	b.Cluster = cluster
	if s, err := consultarCopiaQA(ctx, b, "SELECT system_identifier::text FROM pg_control_system() WHERE current_setting('server_version_num')::int / 10000 = 17 AND inet_server_addr() IS NULL"); err != nil || s == "" || s != b.Cluster {
		t.Fatal("cliente de cópia não observou o PostgreSQL 17 esperado")
	}
	return b, pin
}

// Expõe o mesmo socket por ancestrais administrativos. O volume do Engine
// continua pertencendo ao PostgreSQL; a montagem não muda seu dono ou modo.
func projetarSocketCopiaQA(t *testing.T, b copia.Banco, pin observacao.SocketEsperado) (copia.Banco, observacao.SocketEsperado, func()) {
	t.Helper()
	alias := adocaoQA + "/socket-copia"
	if pin.Conferir() != nil || os.Mkdir(alias, 0700) != nil || syscall.Mount(b.Socket, alias, "", syscall.MS_BIND, "") != nil {
		t.Fatal("não foi possível projetar o socket de cópia na raiz administrativa")
	}
	montado := true
	desmontar := func() {
		if montado {
			if syscall.Unmount(alias, 0) != nil {
				t.Fatal("a projeção do socket de cópia não foi desmontada")
			}
			montado = false
		}
	}
	t.Cleanup(desmontar)
	if syscall.Mount("", alias, "", syscall.MS_BIND|syscall.MS_REMOUNT|syscall.MS_RDONLY, "") != nil {
		t.Fatal("a projeção do socket de cópia não ficou somente leitura")
	}
	b.Socket, pin.Caminho = alias, alias+"/.s.PGSQL.5432"
	if pin.Conferir() != nil {
		t.Fatal("a projeção não expõe o inode já conferido do socket de cópia")
	}
	return b, pin, desmontar
}

func prepararReceptorQA(t *testing.T, ctx context.Context, e *engineQA, img ImagemSelada, n int) (copia.Banco, observacao.SocketEsperado, func()) {
	t.Helper()
	dir := e.raiz + "/receptor-" + strconv.Itoa(n+1)
	criarDiretorioSocketQA(t, dir)
	id := e.txt(t, ctx, "run", "-d", "--pull=never", "--network=none", "--label", "org.frequenciapp.qa=receptor",
		"--tmpfs", pgDadosQA+":rw,nosuid,nodev", "--mount", "type=bind,src="+dir+",dst=/copia",
		"-e", "PGDATA="+pgDadosQA+"/pgdata", "-e", "POSTGRES_DB=qa", "-e", "POSTGRES_PASSWORD=senha-receptor-descartavel",
		"-e", "POSTGRES_INITDB_ARGS=--encoding=UTF8 --auth-local=trust --auth-host=reject",
		img.Identidade.Referencia, "postgres", "-c", "unix_socket_directories=/var/run/postgresql,/copia", "-c", "listen_addresses=127.0.0.1")
	if !hashValido.MatchString(id) {
		t.Fatal("receptor dedicado não criado")
	}
	pronto, cancelar := context.WithTimeout(ctx, 45*time.Second)
	defer cancelar()
	for {
		// O postmaster temporário do entrypoint não atende em TCP.
		if _, err := e.docker(pronto, nil, "exec", id, "pg_isready", "-h", "127.0.0.1", "-U", "postgres", "-d", "qa"); err == nil {
			break
		}
		select {
		case <-pronto.Done():
			t.Fatal("PostgreSQL receptor não ficou pronto")
		case <-time.After(200 * time.Millisecond):
		}
	}
	b, pin := prepararSocketCopiaQA(t, ctx, e, id, dir, "")
	return b, pin, func() {
		t.Helper()
		if e.txt(t, ctx, "inspect", "--format", `{{.Id}} {{.HostConfig.NetworkMode}} {{index .Config.Labels "org.frequenciapp.qa"}}`, id) != id+" none receptor" || pin.Conferir() != nil {
			t.Fatal("limpeza do receptor recusada: inventário divergente")
		}
		e.txt(t, ctx, "stop", id)
		e.txt(t, ctx, "rm", id)
	}
}

func consultarCopiaQA(ctx context.Context, b copia.Banco, sql string) (string, error) {
	ctx, cancelar := context.WithTimeout(ctx, 8*time.Second)
	defer cancelar()
	cmd := exec.CommandContext(ctx, clientePGQA, "-XwqAt", "-v", "ON_ERROR_STOP=1", "-h", b.Socket, "-p", strconv.Itoa(b.Porta), "-U", b.Usuario, "-d", b.Nome, "-c", "BEGIN READ ONLY; "+sql+"; ROLLBACK;")
	cmd.Env = []string{"PATH=/usr/bin:/bin", "HOME=/nonexistent", "LC_ALL=C", "PGCONNECT_TIMEOUT=3", "PGREQUIREAUTH=none", "PGPASSFILE=/dev/null", "PGSERVICEFILE=/dev/null"}
	var saida bytes.Buffer
	cmd.Stdout = limiteQA{&saida}
	if err := cmd.Run(); err != nil {
		return "", err
	}
	return strings.TrimSpace(saida.String()), nil
}

const sqlRetratoCopiaQA = `SELECT json_build_object('testemunho',(SELECT array_agg(valor ORDER BY valor) FROM public.testemunho),'historico',
 (SELECT json_agg(json_build_object('Nome',migration_name,'SHA256',checksum,'Completa',finished_at IS NOT NULL AND rolled_back_at IS NULL AND applied_steps_count=1) ORDER BY migration_name) FROM public._prisma_migrations))`

func retratoCopiaQA(t *testing.T, ctx context.Context, b copia.Banco, h []lote.Registro) string {
	t.Helper()
	v, err := consultarCopiaQA(ctx, b, sqlRetratoCopiaQA)
	var r struct {
		Testemunho []string
		Historico  []lote.Registro
	}
	if err != nil || json.Unmarshal([]byte(v), &r) != nil || !slices.Equal(r.Testemunho, []string{"preservar"}) || !slices.Equal(r.Historico, h) {
		t.Fatal("retrato da origem não corresponde à fixture Git e PostgreSQL")
	}
	return v
}

func observarCopiaQA(ctx context.Context, b copia.Banco, schema string, receptor copia.Banco, retrato string, conferir func(context.Context) error) (string, error) {
	if b != receptor || schema != "public" || conferir(ctx) != nil {
		return "", errors.New("receptor descartável não conferido")
	}
	h, err := consultarCopiaQA(ctx, b, sqlRetratoCopiaQA)
	if err != nil || h != retrato || conferir(ctx) != nil {
		return "", errors.New("a restauração diverge do retrato independente")
	}
	return shaQA([]byte(h)), nil
}
