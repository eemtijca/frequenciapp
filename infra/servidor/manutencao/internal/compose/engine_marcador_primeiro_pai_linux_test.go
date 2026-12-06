//go:build integration

// Projeta somente o inode do marcador de referência e confere sua revogação.
package compose

import (
	"os"
	"path/filepath"
	"syscall"
)

type projecaoMarcadorReferenciaQA struct {
	raiz           *os.Root
	alias, arquivo *os.File
	pastaAlias     string
	pin            pinoAtorPrimeiroPaiQA
}

func projetarMarcadorReferenciaQA(caminho, conteudo string) (*projecaoMarcadorReferenciaQA, error) {
	pasta := filepath.Dir(caminho)
	if filepath.Base(caminho) != "autorizar" {
		return nil, errReferenciaPrimeiroPaiQA
	}
	if real, err := filepath.EvalSymlinks(pasta); err != nil || real != pasta || !filepath.IsAbs(pasta) {
		return nil, errReferenciaPrimeiroPaiQA
	}
	raiz, err := os.OpenRoot(pasta)
	if err != nil {
		return nil, err
	}
	p := &projecaoMarcadorReferenciaQA{raiz: raiz}
	ok := false
	defer func() {
		if !ok {
			if p.arquivo != nil {
				_ = p.revogar()
			}
			p.fechar()
		}
	}()
	a, ea := os.Lstat(pasta)
	b, eb := raiz.Stat(".")
	if ea != nil || eb != nil || !os.SameFile(a, b) || !dirMarcadorPrivadoQA(b, uint32(os.Geteuid()), uint32(os.Getegid())) {
		return nil, errReferenciaPrimeiroPaiQA
	}
	// O destino do bind tem apenas um ponto de montagem vazio. A raiz
	// administrativa não aparece no sandbox, nem mesmo para leitura.
	p.pastaAlias, err = os.MkdirTemp(filepath.Dir(pasta), "projecao-marcador-")
	if err != nil {
		return nil, err
	}
	if os.WriteFile(filepath.Join(p.pastaAlias, "autorizar"), nil, 0400) != nil ||
		os.Chmod(p.pastaAlias, 0700) != nil || os.Chown(p.pastaAlias, uidAtorSocketQA, uidAtorSocketQA) != nil {
		return nil, errReferenciaPrimeiroPaiQA
	}
	p.alias, err = os.Open(p.pastaAlias)
	if err != nil {
		return nil, err
	}
	p.arquivo, err = raiz.OpenFile("autorizar", os.O_WRONLY|os.O_CREATE|os.O_EXCL|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return nil, err
	}
	if _, err = p.arquivo.WriteString(conteudo); err != nil || p.arquivo.Chmod(0400) != nil ||
		p.arquivo.Chown(uidAtorSocketQA, uidAtorSocketQA) != nil {
		return nil, errReferenciaPrimeiroPaiQA
	}
	info, err := p.arquivo.Stat()
	p.pin = pinoMarcadorAtorQA(info)
	if err != nil || !conferirMarcadorAtorQA(raiz, p.pin) {
		return nil, errReferenciaPrimeiroPaiQA
	}
	leitura, err := raiz.OpenFile("autorizar", os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	info, err = leitura.Stat()
	if err != nil || pinoMarcadorAtorQA(info) != p.pin {
		_ = leitura.Close()
		return nil, errReferenciaPrimeiroPaiQA
	}
	err = p.arquivo.Close()
	p.arquivo = leitura
	if err != nil {
		return nil, err
	}
	ok = true
	return p, nil
}

func (p *projecaoMarcadorReferenciaQA) anexar(args []string) ([]string, []*os.File) {
	return append(args, "--ro-bind-fd", "3", dirMarcadorAtorQA, "--ro-bind-fd", "4", dirMarcadorAtorQA+"/autorizar"), []*os.File{p.alias, p.arquivo}
}

func (p *projecaoMarcadorReferenciaQA) revogar() error {
	fixado, ef := p.arquivo.Stat()
	atual, ea := p.raiz.Lstat("autorizar")
	if ef != nil || ea != nil || !os.SameFile(fixado, atual) || p.raiz.Remove("autorizar") != nil {
		return errReferenciaPrimeiroPaiQA
	}
	_, ea = p.raiz.Lstat("autorizar")
	fixado, ef = p.arquivo.Stat()
	if ef != nil || !os.IsNotExist(ea) || fixado.Sys().(*syscall.Stat_t).Nlink != 0 {
		return errReferenciaPrimeiroPaiQA
	}
	return nil
}

func (p *projecaoMarcadorReferenciaQA) fechar() {
	if p.arquivo != nil {
		_ = p.arquivo.Close()
	}
	if p.alias != nil {
		_ = p.alias.Close()
	}
	if p.pastaAlias != "" {
		_ = os.Remove(filepath.Join(p.pastaAlias, "autorizar"))
		_ = os.Remove(p.pastaAlias)
	}
	_ = p.raiz.Close()
}

func abrirProjecaoMarcadorQA(caminho string, pin pinoAtorPrimeiroPaiQA) (*os.Root, error) {
	for _, nome := range []string{caminho, filepath.Join(caminho, "autorizar")} {
		var fs syscall.Statfs_t
		if syscall.Statfs(nome, &fs) != nil || fs.Flags&1 == 0 {
			return nil, errReferenciaPrimeiroPaiQA
		}
	}
	raiz, err := os.OpenRoot(caminho)
	if err != nil {
		return nil, err
	}
	info, err := raiz.Stat(".")
	if err == nil && dirMarcadorPrivadoQA(info, uidAtorSocketQA, uidAtorSocketQA) && conferirMarcadorAtorQA(raiz, pin) {
		return raiz, nil
	}
	_ = raiz.Close()
	return nil, errReferenciaPrimeiroPaiQA
}

func dirMarcadorPrivadoQA(info os.FileInfo, uid, gid uint32) bool {
	st := info.Sys().(*syscall.Stat_t)
	return info.Mode() == os.ModeDir|0700 && st.Uid == uid && st.Gid == gid
}

func conferirMarcadorAtorQA(raiz *os.Root, pin pinoAtorPrimeiroPaiQA) bool {
	info, err := raiz.Lstat("autorizar")
	return err == nil && pin != (pinoAtorPrimeiroPaiQA{}) && pinoMarcadorAtorQA(info) == pin
}

func pinoMarcadorAtorQA(info os.FileInfo) pinoAtorPrimeiroPaiQA {
	// Um bind do arquivo ainda é legível depois do unlink. A guarda
	// síncrona exige um link vivo para recusar esse inode revogado.
	if info != nil && info.Mode() == 0400 {
		st := info.Sys().(*syscall.Stat_t)
		if st.Nlink == 1 && st.Uid == uidAtorSocketQA && st.Gid == uidAtorSocketQA {
			return pinoAtorPrimeiroPaiQA{uint64(st.Dev), st.Ino}
		}
	}
	return pinoAtorPrimeiroPaiQA{}
}
