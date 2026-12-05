// Mede nomes, identidades e bytes dos arquivos planos sem alterar o armazenamento.
package retencao

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"syscall"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/limites"
)

const (
	limiteEntradasLegado = 100000
	limiteMetadadoLegado = limites.ReciboLegado
	limiteCatalogoLegado = 64 << 20
	limiteCifraLegada    = 1 << 40
	abrirSomenteInode    = 0x200000 // O_PATH no Linux; não lê dispositivos ou FIFOs.
)

var ErrRetratoLegado = errors.New("Retrato administrativo dos backups planos não comprovado.")

type fotoLegada struct {
	ctx      context.Context
	entradas int
	dirs     []*pastaLegada
	ids      map[[2]uint64]bool
	prova    []byte
}

type pastaLegada struct {
	*diretorioLocal
	caminho  string
	info     os.FileInfo
	entradas map[string]os.FileInfo
	lidos    map[string]identidadeLocal
}

func abrirPastaLegada(caminho string) (*diretorioLocal, error) {
	r, err := execucao.AbrirRaizLeitura(caminho)
	if err != nil {
		return nil, ErrRetratoLegado
	}
	defer r.Close()
	return abrirDiretorioLocal(r, ".", 0)
}

func (f *fotoLegada) abrir(caminho string, pai *pastaLegada) (*pastaLegada, error) {
	if err := f.ctx.Err(); err != nil {
		return nil, err
	}
	var d *diretorioLocal
	var err error
	if pai == nil {
		d, err = abrirPastaLegada(caminho)
	} else {
		nome := caminho
		caminho = filepath.Join(pai.caminho, nome)
		d, err = abrirDiretorioLocal(pai.r, nome, pai.id.Montagem)
		if err == nil {
			i, erro := d.f.Stat()
			if erro != nil || !mesmaEntradaLegada(pai.entradas[nome], i) {
				d.fechar()
				return nil, ErrRetratoLegado
			}
		}
	}
	if err != nil {
		return nil, ErrRetratoLegado
	}
	p := &pastaLegada{diretorioLocal: d, caminho: caminho, lidos: make(map[string]identidadeLocal)}
	id := [2]uint64{d.id.Dev, d.id.Inode}
	p.info, err = d.f.Stat()
	if err != nil || f.ids[id] {
		d.fechar()
		return nil, ErrRetratoLegado
	}
	p.entradas, err = inventarioLegado(f.ctx, d, limiteEntradasLegado-f.entradas)
	if err != nil {
		d.fechar()
		return nil, err
	}
	f.entradas += len(p.entradas)
	f.ids[id] = true
	f.dirs = append(f.dirs, p)
	return p, nil
}

func inventarioLegado(ctx context.Context, d *diretorioLocal, limite int) (map[string]os.FileInfo, error) {
	nomes, err := d.f.Readdirnames(limite + 1)
	if (err != nil && err != io.EOF) || len(nomes) > limite {
		return nil, ErrRetratoLegado
	}
	entradas := make(map[string]os.FileInfo, len(nomes))
	for _, nome := range nomes {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		i, err := d.r.Lstat(nome)
		if err != nil || entradas[nome] != nil {
			return nil, ErrRetratoLegado
		}
		entradas[nome] = i
	}
	return entradas, nil
}

func mesmaEntradaLegada(a, b os.FileInfo) bool {
	if a == nil || b == nil || !os.SameFile(a, b) || a.Mode() != b.Mode() || a.Size() != b.Size() {
		return false
	}
	x, y := a.Sys().(*syscall.Stat_t), b.Sys().(*syscall.Stat_t)
	return x.Ctim == y.Ctim && x.Mtim == y.Mtim && x.Uid == y.Uid && x.Gid == y.Gid && x.Nlink == y.Nlink
}

func (p *pastaLegada) ler(ctx context.Context, nome string, destino io.Writer, limite int64) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	antes := p.entradas[nome]
	var id identidadeLocal
	f, i, err := execucao.AbrirArquivoLeitura(p.r, nome, func(pino *os.File, observado os.FileInfo) bool {
		if !mesmaEntradaLegada(antes, observado) || observado.Size() > limite {
			return false
		}
		var err error
		id, err = identidade(pino, observado)
		return err == nil && id.Montagem == p.id.Montagem
	})
	if err != nil {
		return "", ErrRetratoLegado
	}
	defer f.Close()

	h := sha256.New()
	if destino == nil {
		destino = h
	} else {
		destino = io.MultiWriter(h, destino)
	}
	n, err := io.Copy(destino, io.LimitReader(leituraLocal{ctx, f}, i.Size()+1))
	if err != nil || n != i.Size() {
		return "", ErrRetratoLegado
	}
	depois, err := f.Stat()
	if err != nil || !mesmaEntradaLegada(i, depois) {
		return "", ErrRetratoLegado
	}
	p.lidos[nome] = id
	return hex.EncodeToString(h.Sum(nil)), nil
}

func (f *fotoLegada) conferir() error { return f.conferirComMudancas(nil) }

// Mudanças previstas são restritas aos nomes escritos pela própria tentativa.
func (f *fotoLegada) conferirComMudancas(mudancas map[string]mudancaLegada) error {
	for _, p := range f.dirs {
		d, err := abrirPastaLegada(p.caminho)
		if err != nil {
			return err
		}
		err = p.conferir(f.ctx, d, mudancas[p.caminho])
		d.fechar()
		if err != nil {
			return err
		}
	}
	return f.ctx.Err()
}

type mudancaLegada struct {
	incluir string
	remover map[string]bool
}

func (p *pastaLegada) conferir(ctx context.Context, d *diretorioLocal, m mudancaLegada) error {
	i, err := d.f.Stat()
	if err != nil || d.id != p.id || i.Mode() != p.info.Mode() || donoLegado(i).Gid != donoLegado(p.info).Gid {
		return ErrRetratoLegado
	}
	total := len(p.entradas) - len(m.remover)
	if m.incluir != "" {
		total++
	} else if len(m.remover) == 0 && !mesmaEntradaLegada(p.info, i) {
		return ErrRetratoLegado
	}
	atuais, err := inventarioLegado(ctx, d, total)
	if err != nil || len(atuais) != total || (m.incluir != "" && atuais[m.incluir] == nil) {
		return ErrRetratoLegado
	}
	for nome, antes := range p.entradas {
		if m.remover[nome] {
			if atuais[nome] != nil {
				return ErrRetratoLegado
			}
		} else if !mesmaEntradaLegada(antes, atuais[nome]) {
			return ErrRetratoLegado
		}
	}
	for nome, id := range p.lidos {
		if !m.remover[nome] && !d.mesmoMembroLegado(nome, id, p.entradas[nome], false) {
			return ErrRetratoLegado
		}
	}
	return nil
}

func donoLegado(i os.FileInfo) *syscall.Stat_t { return i.Sys().(*syscall.Stat_t) }

func (d *diretorioLocal) mesmoMembroLegado(nome string, id identidadeLocal, antes os.FileInfo, movido bool) bool {
	f, err := d.r.OpenFile(nome, abrirSomenteInode|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return false
	}
	defer f.Close()
	i, err := f.Stat()
	if err != nil || !privado(i, 0600) || donoLegado(i).Nlink != 1 || antes == nil {
		return false
	}
	atual, err := identidade(f, i)
	if err != nil || atual != id || atual.Montagem != d.id.Montagem {
		return false
	}
	if movido { // rename pode modificar o ctime, mas não o tamanho, mtime ou dono do membro.
		return i.Size() == antes.Size() && donoLegado(i).Mtim == donoLegado(antes).Mtim && donoLegado(i).Gid == donoLegado(antes).Gid
	}
	return mesmaEntradaLegada(antes, i)
}
