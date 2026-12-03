//go:build integration

// Confere o inventário do Engine dedicado e descarta apenas seus caminhos pinados.
package compose

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

type descarteEnginePrimeiroPaiQA struct {
	engine                 *engineQA
	raiz                   *os.Root
	itens, preservados     map[string]os.FileInfo
	origem, receptor       instanciaPrimeiroPaiQA
	volume, volumeReceptor execucao.IdentidadeArquivo
	rede                   string
}

func identidadeFisicaPrimeiroPaiQA(i os.FileInfo) execucao.IdentidadeArquivo {
	s := i.Sys().(*syscall.Stat_t)
	return execucao.IdentidadeArquivo{Dev: uint64(s.Dev), Ino: s.Ino}
}

func prepararDescarteEnginePrimeiroPaiQA(e *engineQA, origem, receptor instanciaPrimeiroPaiQA, rede string) (*descarteEnginePrimeiroPaiQA, error) {
	if e.instancia == nil || e.raiz != adocaoQA || !hashValido.MatchString(rede) {
		return nil, errEngineQA
	}
	r, err := os.OpenRoot(e.raiz)
	if err != nil {
		return nil, err
	}
	d := &descarteEnginePrimeiroPaiQA{engine: e, raiz: r, origem: origem, receptor: receptor, rede: rede, itens: make(map[string]os.FileInfo)}
	for _, nome := range []string{".", "dados", "exec", "docker", "config.json", "pid", "engine.sock"} {
		i, err := r.Lstat(nome)
		if err != nil || i.Sys().(*syscall.Stat_t).Uid != 0 || (nome != "engine.sock" && i.Mode()&0022 != 0) || i.Mode()&os.ModeSymlink != 0 {
			r.Close()
			return nil, errEngineQA
		}
		if nome == "engine.sock" && (i.Mode()&os.ModeSocket == 0 || identidadeFisicaPrimeiroPaiQA(i) != (execucao.IdentidadeArquivo{Dev: e.pin.Dispositivo, Ino: e.pin.Inode})) {
			r.Close()
			return nil, errEngineQA
		}
		d.itens[nome] = i
	}
	if d.volume, err = d.pinoVolume(volumeQA, origem.Volume); err != nil {
		r.Close()
		return nil, err
	}
	if d.volumeReceptor, err = d.pinoVolume(volumeReceptorPrimeiroPaiQA, receptor.Volume); err != nil || d.volume == d.volumeReceptor {
		r.Close()
		return nil, errEngineQA
	}
	return d, nil
}

func (d *descarteEnginePrimeiroPaiQA) pinoVolume(nome, caminho string) (execucao.IdentidadeArquivo, error) {
	rel := filepath.Join("dados", "volumes", nome, "_data")
	if caminho != filepath.Join(d.engine.raiz, rel) {
		return execucao.IdentidadeArquivo{}, errEngineQA
	}
	if real, err := filepath.EvalSymlinks(caminho); err != nil || real != caminho {
		return execucao.IdentidadeArquivo{}, errEngineQA
	}
	i, err := d.raiz.Lstat(rel)
	if err != nil || !i.IsDir() || i.Sys().(*syscall.Stat_t).Uid != 0 || i.Mode()&0022 != 0 {
		return execucao.IdentidadeArquivo{}, errEngineQA
	}
	return identidadeFisicaPrimeiroPaiQA(i), nil
}

func (d *descarteEnginePrimeiroPaiQA) ler(ctx context.Context, app string) (inventarioPartidaPrimeiroPaiQA, error) {
	var zero inventarioPartidaPrimeiroPaiQA
	e := d.engine
	if !hashValido.MatchString(app) || d.conferirArmazenamento(false) != nil {
		return zero, errEngineQA
	}
	info, err := e.docker(ctx, nil, "info", "--format", "{{.ID}} {{.DockerRootDir}}")
	if err != nil || strings.TrimSpace(string(info)) != e.id+" "+e.dados {
		return zero, errEngineQA
	}
	ids, err := e.docker(ctx, nil, "ps", "-aq", "--no-trunc")
	if err != nil || !mesmosItensEngineQA(string(ids), app, d.origem.id, d.receptor.id) {
		return zero, errEngineQA
	}
	// Não aceita contêiner parado, em reinício ou com uma tarefa exec aberta.
	bruto, err := e.docker(ctx, nil, "inspect", "--type=container", app, d.origem.id, d.receptor.id)
	var cs []struct {
		ID      string
		ExecIDs []string
		State   struct {
			Status                    string
			Running, Restarting, Dead bool
		}
		HostConfig struct {
			RestartPolicy          struct{ Name string }
			AutoRemove, Privileged bool
		}
	}
	if err != nil || json.Unmarshal(bruto, &cs) != nil || len(cs) != 3 {
		return zero, errEngineQA
	}
	for i, c := range cs {
		if c.ID != []string{app, d.origem.id, d.receptor.id}[i] || c.State.Status != "running" || !c.State.Running || c.State.Restarting || c.State.Dead || len(c.ExecIDs) != 0 ||
			c.HostConfig.AutoRemove || c.HostConfig.Privileged || (c.HostConfig.RestartPolicy.Name != "" && c.HostConfig.RestartPolicy.Name != "no") {
			return zero, errEngineQA
		}
	}
	if d.origem.conferir(ctx) != nil || d.receptor.conferir(ctx) != nil {
		return zero, errEngineQA
	}
	redes, err := e.docker(ctx, nil, "network", "ls", "--no-trunc", "--format", "{{.ID}} {{.Name}} {{.Driver}} {{.Scope}}")
	if err != nil || !inventarioRedesPrimeiroPaiQA(string(redes), d.rede) {
		return zero, errEngineQA
	}
	volumes, err := e.docker(ctx, nil, "volume", "ls", "-q")
	if err != nil || !mesmosItensEngineQA(string(volumes), volumeQA, volumeReceptorPrimeiroPaiQA) {
		return zero, errEngineQA
	}
	for _, v := range []struct{ nome, caminho string }{{volumeQA, d.origem.Volume}, {volumeReceptorPrimeiroPaiQA, d.receptor.Volume}} {
		b, err := e.docker(ctx, nil, "volume", "inspect", "--format", `{{.Name}} {{.Mountpoint}} {{.Driver}} {{index .Labels "org.frequenciapp.qa"}}`, v.nome)
		if err != nil || strings.TrimSpace(string(b)) != v.nome+" "+v.caminho+" local "+rotuloSocketQA {
			return zero, errEngineQA
		}
	}
	if d.conferirArmazenamento(false) != nil || ctx.Err() != nil {
		return zero, errEngineQA
	}
	return inventarioPartidaPrimeiroPaiQA{e.id, app, d.origem.id, d.rede, volumeQA, pinoAtorPrimeiroPaiQA{d.volume.Dev, d.volume.Ino}}, nil
}

func mesmosItensEngineQA(s string, esperados ...string) bool {
	itens := strings.Fields(s)
	slices.Sort(itens)
	slices.Sort(esperados)
	return slices.Equal(itens, esperados)
}

func inventarioRedesPrimeiroPaiQA(s, rede string) bool {
	falta := map[string][3]string{"host": {"", "host", "local"}, "none": {"", "null", "local"}, redeQA: {rede, "bridge", "local"}}
	for linha := range strings.SplitSeq(strings.TrimSpace(s), "\n") {
		f := strings.Fields(linha)
		if len(f) != 4 || !hashValido.MatchString(f[0]) {
			return false
		}
		esperado, ok := falta[f[1]]
		if !ok || (esperado[0] != "" && esperado[0] != f[0]) || esperado[1] != f[2] || esperado[2] != f[3] {
			return false
		}
		delete(falta, f[1])
	}
	return len(falta) == 0
}

// Após montar os insumos do ator, fecha o inventário físico da raiz. As
// evidências não pertencem ao armazenamento descartável do daemon.
func (d *descarteEnginePrimeiroPaiQA) selarRaiz() error {
	entradas, err := os.ReadDir(d.engine.raiz)
	if err != nil || d.preservados != nil {
		return errEngineQA
	}
	inertes := map[string]bool{"rodada": true, "custodia": true, "autorizacao-rodada": true, "entrada-rodada": true, "entrada-rodada-socket": true}
	preservados := make(map[string]os.FileInfo)
	atores := 0
	for _, e := range entradas {
		n := e.Name()
		if _, ok := d.itens[n]; ok {
			continue
		}
		switch {
		case inertes[n]:
			delete(inertes, n)
		case strings.HasPrefix(n, "ator-") && e.IsDir():
			atores++
		default:
			return errEngineQA
		}
		i, err := d.raiz.Lstat(n)
		if err != nil || i.Mode()&os.ModeSymlink != 0 {
			return errEngineQA
		}
		preservados[n] = i
	}
	if len(inertes) != 0 || atores != 1 {
		return errEngineQA
	}
	d.preservados = preservados
	return nil
}

func (d *descarteEnginePrimeiroPaiQA) conferirRaiz() ([]string, error) {
	atual, err := os.Lstat(d.engine.raiz)
	if err != nil || !os.SameFile(atual, d.itens["."]) || d.preservados == nil {
		return nil, errEngineQA
	}
	entradas, err := os.ReadDir(d.engine.raiz)
	if err != nil {
		return nil, err
	}
	var restos []string
	conferidos := 0
	for _, e := range entradas {
		p, ok := d.preservados[e.Name()]
		if !ok {
			if _, conhecido := d.itens[e.Name()]; !conhecido {
				restos = append(restos, e.Name())
			}
			continue
		}
		i, err := d.raiz.Lstat(e.Name())
		if err != nil || !os.SameFile(i, p) || i.Mode() != p.Mode() {
			return nil, errEngineQA
		}
		conferidos++
	}
	if conferidos != len(d.preservados) {
		return nil, errEngineQA
	}
	return restos, nil
}

func (d *descarteEnginePrimeiroPaiQA) conferirArmazenamento(parado bool) error {
	if restos, err := d.conferirRaiz(); err != nil || len(restos) != 0 {
		return errEngineQA
	}
	for n, p := range d.itens {
		i, err := d.raiz.Lstat(n)
		if parado && (n == "pid" || n == "engine.sock") && errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil || !os.SameFile(i, p) || i.Mode() != p.Mode() {
			return errEngineQA
		}
	}
	a, ea := d.pinoVolume(volumeQA, d.origem.Volume)
	b, eb := d.pinoVolume(volumeReceptorPrimeiroPaiQA, d.receptor.Volume)
	if ea != nil || eb != nil || a != d.volume || b != d.volumeReceptor {
		return errEngineQA
	}
	// RemoveAll nunca deve atravessar montagens, inclusive binds da mesma fs.
	// As montagens de overlay/containerd pertencem só ao namespace do init.
	if _, err := montagensDoEngineQA(d.engine.raiz); err != nil {
		return err
	}
	return nil
}

func montagensDoEngineQA(raiz string) ([]string, error) {
	b, err := os.ReadFile("/proc/self/mountinfo")
	if err != nil {
		return nil, err
	}
	for l := range strings.SplitSeq(strings.TrimSpace(string(b)), "\n") {
		f := strings.Fields(l)
		if len(f) < 7 || f[4] == raiz || strings.HasPrefix(f[4], raiz+"/") {
			return []string{"montagem"}, errEngineQA
		}
	}
	return nil, nil
}

func (d *descarteEnginePrimeiroPaiQA) descartar(ctx context.Context, i inventarioPartidaPrimeiroPaiQA) error {
	if ctx.Err() != nil || i.Engine != d.engine.id || i.Banco != d.origem.id || i.Rede != d.rede || i.Volume != volumeQA ||
		i.PinoVolume != (pinoAtorPrimeiroPaiQA{d.volume.Dev, d.volume.Ino}) || d.conferirArmazenamento(true) != nil {
		return errEngineQA
	}
	// Não consulta daemon, não usa prune e jamais inclui a raiz que contém
	// journal, trava, cópias e cofre. O Engine não pode voltar a abrir o socket.
	for _, nome := range []string{"dados", "exec", "docker", "config.json", "pid", "engine.sock"} {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err := d.raiz.RemoveAll(nome); err != nil {
			return err
		}
	}
	return nil
}

func (d *descarteEnginePrimeiroPaiQA) residuos(ctx context.Context) ([]string, error) {
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	restos, err := d.conferirRaiz()
	if err != nil {
		return nil, err
	}
	for nome := range d.itens {
		if nome == "." {
			continue
		}
		if _, err := d.raiz.Lstat(nome); err == nil {
			restos = append(restos, nome)
		} else if !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}
	}
	montagens, err := montagensDoEngineQA(d.engine.raiz)
	return append(restos, montagens...), err
}
