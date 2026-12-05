//go:build integration

// Define o perímetro e o journal privativo da fixture hospedada.
package compose

import (
	"context"
	"crypto/rand"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"net"
	"os"
	"path/filepath"
	"syscall"
	"testing"
)

const (
	raizQA         = "/run/fa-go"
	adocaoQA       = raizQA + "/adocao"
	referenciaQA   = raizQA + "/referencia"
	projetoQA      = "fa-go-qa"
	redeQA         = "fa-go-qa-rede"
	volumeQA       = "fa-go-qa-pg"
	pgDadosQA      = "/var/lib/postgresql/data"
	hostnameDBQA   = "db-qa"
	clientePGQA    = "/usr/lib/postgresql/17/bin/psql"
	revisaoBaseQA  = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	revisaoAlvoQA  = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	sqlHistoricoQA = "20260101000000_ensaio"
	sqlTabelaQA    = "CREATE TABLE testemunho (valor text NOT NULL);"
	urlBancoQA     = "postgresql://qa_app:senha-qa-sem-uso@db:5432/qa"
	programaAppQA  = "./docker/app/entrypoint.sh"
)

// A variável só opta pelo teste. Não autoriza abrir Docker nem iniciar processos.
func perimetroQA(referencia bool) bool {
	if os.Geteuid() != 0 {
		return false
	}
	pid1, err := os.ReadFile("/proc/1/comm")
	if err != nil || string(pid1) != "bash\n" {
		return false
	}
	var fs syscall.Statfs_t
	var st syscall.Stat_t
	if syscall.Statfs("/run", &fs) != nil || fs.Type != 0x01021994 || syscall.Lstat(raizQA, &st) != nil || st.Mode != syscall.S_IFDIR|0700 || st.Uid != 0 {
		return false
	}
	if referencia {
		if _, err := os.Lstat(adocaoQA); !os.IsNotExist(err) {
			return false
		}
	} else if _, err := os.Lstat("/var/run/docker.sock"); !os.IsNotExist(err) {
		return false
	}
	if entries, err := os.ReadDir(raizQA); err != nil || len(entries) != 0 {
		return false
	}
	ifs, err := net.Interfaces()
	return err == nil && len(ifs) == 1 && ifs[0].Name == "lo" && ifs[0].Flags&net.FlagUp != 0
}

func ambienteAppQA(rev string) map[string]string {
	return map[string]string{"COMMIT_SHA": rev, "MIGRAR_NA_PARTIDA": "false", "MIGRACAO_AUTOMATICA": "false", "MIGRACAO_MANUAL_PROTEGIDA": "false",
		"ADMIN_EMAIL": "", "ADMIN_SENHA": "", "ADMIN_NOME": "", "MIGRACAO_LOTE_APROVADO": "", "FILA_TIPOS_HABILITADOS": "", "NOMINATIM_URL": "", "OSRM_URL": "",
		"DATABASE_URL": urlBancoQA, "DIRECT_URL": urlBancoQA}
}

func motorQA(t *testing.T) (*execucao.Motor, string, string, string) {
	t.Helper()
	trava, dir := adocaoQA+"/trava", adocaoQA+"/journal"
	for _, p := range []string{trava, dir} {
		if os.Mkdir(p, 0700) != nil {
			t.Fatal("diretório privado recusado")
		}
	}
	local := shaQA([]byte("alvo sintético da rodada"))
	var ancora [32]byte
	if _, err := rand.Read(ancora[:]); err != nil {
		t.Fatal("âncora sintética não criada")
	}
	hash := shaQA(ancora[:])
	if os.WriteFile(filepath.Join(trava, "operacoes-"+local+".lock"), nil, 0600) != nil || os.WriteFile(filepath.Join(dir, "ancora-qualificacao"), ancora[:], 0600) != nil {
		t.Fatal("estado privado não criado")
	}
	return abrirMotorQA(t, dir, local, hash), local, dir, hash
}

func abrirMotorQA(t *testing.T, dir, local, hash string) *execucao.Motor {
	t.Helper()
	m, err := execucao.Abrir(execucao.Configuracao{Alvo: local, RaizTrava: adocaoQA + "/trava", RaizJournal: dir, AncoraQualificacaoSHA256: hash, ConferirLegado: func(context.Context) (string, error) { return local, nil }})
	if err != nil {
		t.Fatal("motor não abriu o estado privado")
	}
	return m
}

func exigirJournalQA(t *testing.T, dir, alvo, ancora string, encerradas int) {
	t.Helper()
	j, err := execucao.InspecionarRetrato(dir, alvo, ancora)
	if err != nil || j.Encerradas != encerradas || j.Pendente != "" {
		t.Fatal("journal incompatível com o efeito observado")
	}
}
