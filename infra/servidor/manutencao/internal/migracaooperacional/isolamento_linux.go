// Restringe a integração à receita descartável, antes de abrir o cliente PostgreSQL.
package migracaooperacional

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

const pgEnsaio = "/usr/lib/postgresql/17/bin/psql"

// AmbienteSHA256 fixa a identidade física do ensaio para impedir que uma
// retomada procure o marcador em outra raiz ou consulte outro namespace.
func (e Ensaio) AmbienteSHA256() string {
	return e.ambienteSHA256(true)
}

// AmbienteCompostoSHA256 não depende da disponibilidade da origem depois de fixada.
func (e Ensaio) AmbienteCompostoSHA256() string { return e.ambienteSHA256(false) }

func (e Ensaio) ambienteSHA256(comOrigem bool) string {
	if !e.isolado(comOrigem) {
		return ""
	}
	rede, err := os.Readlink("/proc/self/ns/net")
	if err != nil {
		return ""
	}
	caminhos := []string{e.RaizAutorizacao}
	if comOrigem {
		caminhos = append(caminhos, e.Backup.Diretorio)
	}
	caminhos = append(caminhos, filepath.Join(e.Destino.Socket, fmt.Sprintf(".s.PGSQL.%d", e.Destino.Porta)))
	type pin struct {
		Caminho  string
		Dev, Ino uint64
	}
	pins := make([]pin, 0, len(caminhos))
	for i, caminho := range caminhos {
		info, err := os.Lstat(caminho)
		if err != nil || (i == len(caminhos)-1 && info.Mode()&os.ModeSocket == 0) {
			return ""
		}
		st, ok := info.Sys().(*syscall.Stat_t)
		if !ok || st.Uid != uint32(os.Geteuid()) {
			return ""
		}
		pins = append(pins, pin{caminho, uint64(st.Dev), st.Ino})
	}
	return hashJSON(struct {
		Rede string
		Pins []pin
	}{rede, pins})
}

func (e Ensaio) isolado(comOrigem bool) bool {
	rede, err := os.Readlink("/proc/self/ns/net")
	if err != nil || e.RedeDoHost == "" || rede == e.RedeDoHost || os.Getuid() != os.Geteuid() || os.Geteuid() == 0 ||
		e.Destino.PSQL != pgEnsaio || e.Destino.Usuario != "ensaio" || !strings.HasPrefix(e.Destino.Banco, "qa_") {
		return false
	}
	status, err := os.ReadFile("/proc/self/status")
	if err != nil || !strings.Contains(string(status), "\nNoNewPrivs:\t1\n") || !strings.Contains(string(status), "\nCapEff:\t0000000000000000\n") {
		return false
	}
	dispositivos, err := os.ReadFile("/proc/net/dev")
	interfaces := strings.Split(strings.TrimSpace(string(dispositivos)), "\n")
	if err != nil || len(interfaces) != 3 || !strings.HasPrefix(strings.TrimSpace(interfaces[2]), "lo:") {
		return false
	}
	for _, externo := range []string{"/run/docker.sock", "/var/run/docker.sock", "/home/ubuntu", "/opt/frequenciapp"} {
		if _, err := os.Lstat(externo); !errors.Is(err, os.ErrNotExist) {
			return false
		}
	}
	raizes := []string{e.RaizAutorizacao, e.Destino.Socket}
	if comOrigem {
		raizes = append(raizes, e.Backup.Diretorio)
	}
	for _, raiz := range raizes {
		if !privadoTmpfs(raiz) {
			return false
		}
	}
	for _, par := range [][2]string{{e.RaizAutorizacao, e.Backup.Diretorio}, {e.RaizAutorizacao, e.Destino.Socket}, {e.Destino.Socket, e.Backup.Diretorio}} {
		if strings.HasPrefix(par[0]+"/", par[1]+"/") || strings.HasPrefix(par[1]+"/", par[0]+"/") {
			return false
		}
	}
	return true
}

func privadoTmpfs(p string) bool {
	if !strings.HasPrefix(p, "/tmp/") || filepath.Clean(p) != p {
		return false
	}
	real, err := filepath.EvalSymlinks(p)
	if err != nil || real != p {
		return false
	}
	i, err := os.Lstat(p)
	if err != nil || i.Mode() != os.ModeDir|0700 {
		return false
	}
	st, ok := i.Sys().(*syscall.Stat_t)
	var fs syscall.Statfs_t
	return ok && st.Uid == uint32(os.Geteuid()) && syscall.Statfs(p, &fs) == nil && fs.Type == 0x01021994
}

func mesmaRaiz(r *os.Root, caminho string) bool {
	a, err := r.Stat(".")
	if err != nil {
		return false
	}
	b, err := os.Lstat(caminho)
	return err == nil && os.SameFile(a, b)
}
