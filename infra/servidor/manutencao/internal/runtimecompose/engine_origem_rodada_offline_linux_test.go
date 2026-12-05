// Exercita a origem da rodada sob a guarda ambiental real, sem banco ou Engine.
package runtimecompose

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

// O lançador testa separadamente a guarda em tmpfs e os binds da rodada.
func TestDDLPrimeiroPaiOrigemProjetada(t *testing.T) {
	switch os.Getenv("FA_QA_ORIGEM_RODADA_OFFLINE") {
	case "montagens":
		exigirPerimetroOrigemQA(t)
		fonte := os.Getenv("FA_QA_FONTE_RODADA_OFFLINE")
		if fonte == "" || !filepath.IsAbs(fonte) {
			t.Fatal("fonte do estado descartável ausente")
		}
		p := projecaoRodadaPrimeiroPaiQA{estado: fonte + "/estado", autorizacao: fonte + "/autorizacao"}
		exigirEtapaPrimeiroPaiQA(t, "argumentos da projeção", json.NewEncoder(os.Stdout).Encode(struct {
			Origem string
			Args   []string
		}{DiretorioCopiasRodadaPrimeiroPaiQA, p.projetarEstado(nil)}))
	case "guarda":
		exigirPerimetroOrigemQA(t)
		testarGuardaOrigemRodada(t)
	case "ator":
		testarBindsOrigemRodada(t)
	default:
		t.Skip("exige a projeção isolada da origem da rodada")
	}
}

func testarGuardaOrigemRodada(t *testing.T) {
	t.Helper()
	const antigo = estadoRodadaPrimeiroPaiQA + "/copias"
	local := DiretorioCopiasRodadaPrimeiroPaiQA
	dadosSocketQA(t, local)
	e := migracaooperacional.Ensaio{RedeDoHost: os.Getenv("FA_DDL_QA_REDE_HOST"), RaizAutorizacao: autorizarAdocaoPrimeiroPaiQA,
		Destino: migrador.Destino{PSQL: clientePGQA, Usuario: "ensaio", Banco: "qa_primeiro_pai", Socket: dirAtorSocketQA, Porta: 5432}}
	e.Backup.Diretorio = local
	composto := e.AmbienteCompostoSHA256()
	if !hashValido.MatchString(composto) || !somenteLeituraAtorQA(dirAtorSocketQA) || !somenteLeituraAtorQA(estadoRodadaPrimeiroPaiQA+"/trava") {
		t.Fatal("controles da guarda composta ou das montagens protegidas não satisfeitos")
	}
	if !hashValido.MatchString(e.AmbienteSHA256()) {
		t.Fatalf("AmbienteSHA256 recusou a origem da rodada: %s", local)
	}
	t.Log("AmbienteSHA256 confirmou a origem da rodada")

	for _, caso := range []struct {
		nome  string
		mudar func(*migracaooperacional.Ensaio)
	}{
		{"prefixo antigo", func(e *migracaooperacional.Ensaio) { e.Backup.Diretorio = antigo }},
		{"modo não privado", func(e *migracaooperacional.Ensaio) { e.Backup.Diretorio = "/tmp/controle-modo" }},
		{"pin sem inode de socket", func(e *migracaooperacional.Ensaio) { e.Destino.Socket = "/tmp/controle-pin" }},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			negativo := e
			caso.mudar(&negativo)
			if negativo.AmbienteSHA256() != "" {
				t.Fatal("a guarda ambiental aceitou o controle negativo")
			}
		})
	}
	confereCopiaOrigemProjetada(t, local)
}

func testarBindsOrigemRodada(t *testing.T) {
	t.Helper()
	exigirPerimetroOrigemQA(t)
	local := DiretorioCopiasRodadaPrimeiroPaiQA
	origem := abrirOrigemCanarioQA(t, local, false)
	antigo := abrirOrigemCanarioQA(t, estadoRodadaPrimeiroPaiQA+"/copias", true)
	if err := criarCanarioOrigemQA(antigo, "sonda-alias-antigo", ""); !errors.Is(err, syscall.EROFS) {
		t.Fatal("alias antigo não recusou a escrita como somente leitura")
	}
	err := criarCanarioOrigemQA(origem, "sonda-inerte", "origem QA\n")
	if errors.Is(err, syscall.EEXIST) {
		t.Fatal("canário da origem já existe")
	}
	exigirEtapaPrimeiroPaiQA(t, "criação exclusiva do canário na origem", err)

	confereCopiaOrigemProjetada(t, local)
}

func TestDDLPrimeiroPaiOrigemCustodianteRO(t *testing.T) {
	if os.Getenv("FA_QA_ORIGEM_RODADA_OFFLINE") != "custodiante" {
		t.Skip("exige a montagem de leitura da origem no custodiante")
	}

	exigirPerimetroOrigemQA(t)
	origem := abrirOrigemCanarioQA(t, "/origem", true)
	if lerCanarioOrigemQA(t, origem, "sonda-inerte", 32) != "origem QA\n" {
		t.Fatal("a escrita do ator não foi observada pelo custodiante")
	}
	if err := criarCanarioOrigemQA(origem, "sonda-custodiante", ""); !errors.Is(err, syscall.EROFS) {
		t.Fatal("a origem não recusou escrita no custodiante")
	}
	confereCopiaOrigemProjetada(t, "/origem")
}

func exigirPerimetroOrigemQA(t *testing.T) {
	t.Helper()
	var raiz, temporario syscall.Statfs_t
	status, err := os.ReadFile("/proc/self/status")
	if err != nil || os.Getuid() != 1000 || os.Geteuid() != 1000 || os.Getgid() != 1000 || os.Getegid() != 1000 ||
		syscall.Statfs("/", &raiz) != nil || raiz.Flags&1 == 0 || // ST_RDONLY
		syscall.Statfs("/tmp", &temporario) != nil || temporario.Type != 0x01021994 ||
		!strings.Contains(string(status), "\nNoNewPrivs:	1\n") {
		t.Fatal("perímetro offline da origem não confirmado")
	}
	for _, cap := range []string{"CapInh", "CapPrm", "CapEff", "CapBnd", "CapAmb"} {
		if !strings.Contains(string(status), "\n"+cap+":	0000000000000000\n") {
			t.Fatal("capacidade presente no perímetro offline da origem")
		}
	}
	for _, ns := range []string{"net", "mnt", "pid", "user"} {
		pai := os.Getenv("FA_QA_NS_PAI_" + ns)
		filho, err := os.Readlink("/proc/self/ns/" + ns)
		if err != nil || !strings.HasPrefix(pai, ns+":[") || filho == pai {
			t.Fatalf("namespace %s da origem não isolado", ns)
		}
	}
}

func abrirOrigemCanarioQA(t *testing.T, caminho string, somenteLeitura bool) int {
	t.Helper()
	fd, err := syscall.Open(caminho, syscall.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW|syscall.O_CLOEXEC, 0)
	exigirEtapaPrimeiroPaiQA(t, "abertura da origem descartável", err)
	t.Cleanup(func() { syscall.Close(fd) })
	var st syscall.Stat_t
	var fs syscall.Statfs_t
	if syscall.Fstat(fd, &st) != nil || syscall.Fstatfs(fd, &fs) != nil ||
		st.Uid != 1000 || st.Gid != 1000 || st.Mode != syscall.S_IFDIR|0700 ||
		fmt.Sprintf("%d:%d", st.Dev, st.Ino) != os.Getenv("FA_QA_PIN_ORIGEM") {
		t.Fatal("pin da origem descartável divergente")
	}
	if (fs.Flags&1 != 0) != somenteLeitura { // ST_RDONLY
		t.Fatal("modo da montagem da origem descartável divergente")
	}
	marca := os.Getenv("FA_QA_MARCA_ORIGEM")
	if !hashValido.MatchString(marca) || marca != lerCanarioOrigemQA(t, fd, ".marca-ensaio-origem", 64) {
		t.Fatal("marca exclusiva da origem descartável divergente")
	}
	return fd
}

func lerCanarioOrigemQA(t *testing.T, dir int, nome string, limite int64) string {
	t.Helper()
	fd, err := syscall.Openat(dir, nome, syscall.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK|syscall.O_CLOEXEC, 0)
	exigirEtapaPrimeiroPaiQA(t, "abertura do arquivo sintético", err)
	f := os.NewFile(uintptr(fd), nome)
	defer f.Close()
	st, err := f.Stat()
	if err != nil || st.Mode() != 0600 || st.Size() > limite {
		t.Fatal("arquivo sintético não é regular, privado e limitado")
	}
	b, err := io.ReadAll(io.LimitReader(f, limite+1))
	exigirEtapaPrimeiroPaiQA(t, "leitura do arquivo sintético", err)
	return string(b)
}

func criarCanarioOrigemQA(dir int, nome, dados string) error {
	fd, err := syscall.Openat(dir, nome, syscall.O_WRONLY|syscall.O_CREAT|syscall.O_EXCL|syscall.O_CLOEXEC, 0600)
	if err != nil {
		return err
	}
	f := os.NewFile(uintptr(fd), nome)
	_, err = f.WriteString(dados)
	return errors.Join(err, f.Close())
}

func confereCopiaOrigemProjetada(t *testing.T, local string) {
	t.Helper()
	origem := copia.Banco{Cluster: "100", Nome: "qa_primeiro_pai", Usuario: "ensaio", Socket: dirAtorSocketQA, Porta: 5432}
	conjunto := copia.Conjunto{Base: "frequenciapp-20261130T000000Z-aaaaaaaa", ReciboSHA256: os.Getenv("FA_QA_RECIBO_OFFLINE")}
	m, d, err := (copia.Motor{}).ConferirManifestoComDigestDoDump(origem, schemaPrimeiroPaiQA, local, conjunto, "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "ns:123/frequenciapp/banco")
	if err != nil || d != shaQA([]byte("artefato inerte de QA\n")) || len(m.Membros) != 3 {
		t.Fatalf("o leitor real da cópia não confirmou os bytes sintéticos: %v", err)
	}
}
