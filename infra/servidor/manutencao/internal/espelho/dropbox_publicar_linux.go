// Envia artefatos sem sobrescrita e confirma a cópia pela releitura integral.
package espelho

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"strings"
	"unicode"
)

const blocoDropbox = 4 << 20
const parteDropbox = 8 << 20

func hashDropbox(ctx context.Context, r io.Reader, n int64) (string, error) {
	total := sha256.New()
	bloco := sha256.New()
	for n > 0 {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		b := min(n, blocoDropbox)
		if _, err := io.CopyN(bloco, r, b); err != nil {
			return "", erroDropboxObjeto
		}
		_, _ = total.Write(bloco.Sum(nil))
		bloco.Reset()
		n -= b
	}
	return hex.EncodeToString(total.Sum(nil)), nil
}

type origemDropbox struct {
	arquivo *os.File
	partes  []string
}

func conferirOrigemDropbox(ctx context.Context, r *os.Root, m Membro) (origemDropbox, error) {
	f, i, err := abrirArquivoDropbox(r, m.Nome, os.O_RDONLY)
	if err != nil {
		return origemDropbox{}, err
	}
	manter := false
	defer func() {
		if !manter {
			_ = f.Close()
		}
	}()
	if i.Size() != m.Bytes {
		return origemDropbox{}, erroDropboxObjeto
	}
	origem := origemDropbox{arquivo: f}
	soma := sha256.New()
	for pos := int64(0); pos < m.Bytes; {
		n := min(m.Bytes-pos, parteDropbox)
		parte := io.NewSectionReader(f, pos, n)
		h, err := hashDropbox(ctx, io.TeeReader(parte, soma), n)
		if err != nil {
			return origemDropbox{}, err
		}
		origem.partes = append(origem.partes, h)
		pos += n
	}
	if hex.EncodeToString(soma.Sum(nil)) != m.SHA256 {
		return origemDropbox{}, erroDropboxObjeto
	}
	manter = true
	return origem, nil
}

type cursorDropbox struct {
	ID     string `json:"session_id"`
	Offset int64  `json:"offset"`
}

type commitDropbox struct {
	Caminho  string `json:"path"`
	Modo     string `json:"mode"`
	Renomear bool   `json:"autorename"`
	Estrito  bool   `json:"strict_conflict"`
}

func (s *sessaoDropbox) enviar(ctx context.Context, m Membro, o origemDropbox) (metadadoDropbox, error) {
	var resultado metadadoDropbox
	commit := commitDropbox{Caminho: s.c.PastaID + "/" + m.Nome, Modo: "add", Renomear: false, Estrito: true}
	var cursor cursorDropbox
	for i, hash := range o.partes {
		tamanho := min(m.Bytes-cursor.Offset, parteDropbox)
		args := map[string]any{"content_hash": hash}
		var argumento any = args
		var destino any = &resultado
		var retorno cursorDropbox
		rota := rotaUpload
		switch {
		case len(o.partes) == 1:
			argumento = struct {
				commitDropbox
				Hash string `json:"content_hash"`
			}{commit, hash}
		case i == 0:
			rota = rotaInicia
			args["close"] = false
			destino = &retorno
		case i == len(o.partes)-1:
			rota = rotaFecha
			args["cursor"], args["commit"] = cursor, commit
		default:
			rota = rotaAcrescenta
			args["cursor"], args["close"] = cursor, false
			destino = nil
		}
		r, err := s.pedido(ctx, rota, "application/octet-stream", io.NewSectionReader(o.arquivo, cursor.Offset, tamanho), tamanho, argumento, 64<<10)
		if err != nil {
			return resultado, err
		}
		if err := respostaDropbox(r, 64<<10, destino); err != nil {
			return resultado, err
		}
		if rota == rotaInicia {
			if retorno.ID == "" || len(retorno.ID) > 512 || strings.ContainsFunc(retorno.ID, unicode.IsControl) {
				return resultado, erroDropboxTLS
			}
			cursor.ID = retorno.ID
		}
		cursor.Offset += tamanho
	}
	if !s.confereMetadado(resultado, m) {
		return resultado, erroDropboxObjeto
	}
	resultado.Tag = ""
	return resultado, nil
}

func (s *sessaoDropbox) reler(ctx context.Context, m Membro, esperado metadadoDropbox) error {
	return s.baixarMembro(ctx, m, esperado, io.Discard)
}

func (s *sessaoDropbox) baixarMembro(ctx context.Context, m Membro, esperado metadadoDropbox, destino io.Writer) error {
	if !s.confereMetadado(esperado, m) {
		return erroDropboxObjeto
	}
	r, err := s.pedido(ctx, rotaDownload, "application/octet-stream", nil, 0, map[string]string{"path": "rev:" + esperado.Revisao}, m.Bytes)
	if err != nil {
		return err
	}
	defer r.Body.Close()
	var observado metadadoDropbox
	valores := r.Header.Values("Dropbox-API-Result")
	if len(valores) != 1 || decodificarDropbox([]byte(valores[0]), &observado) != nil || !s.confereMetadado(observado, m) ||
		observado.ID != esperado.ID || observado.Revisao != esperado.Revisao || (r.ContentLength >= 0 && r.ContentLength != m.Bytes) {
		return erroDropboxObjeto
	}
	h := sha256.New()
	if _, err := io.CopyN(io.MultiWriter(destino, h), r.Body, m.Bytes); err != nil {
		return erroDropboxObjeto
	}
	var extra [1]byte
	if _, err := io.ReadFull(r.Body, extra[:]); err != io.EOF || hex.EncodeToString(h.Sum(nil)) != m.SHA256 {
		return erroDropboxObjeto
	}
	return ctx.Err()
}

func (s *sessaoDropbox) relerTodos(ctx context.Context, membros []Membro, objetos map[string]metadadoDropbox) error {
	for _, m := range membros {
		if err := s.reler(ctx, m, objetos[m.Nome]); err != nil {
			return fmt.Errorf("%s: %w", m.Nome, err)
		}
	}
	return nil
}

func (s *sessaoDropbox) reobservar(ctx context.Context, membros []Membro, objetos map[string]metadadoDropbox) error {
	if err := s.identificar(ctx); err != nil {
		return err
	}
	atuais, err := s.inventario(ctx, membros)
	if err != nil {
		return err
	}
	if !maps.Equal(atuais, objetos) {
		return erroDropboxObjeto
	}
	if err := s.trava.conferir(); err != nil {
		return err
	}
	return ctx.Err()
}

func (d *Dropbox) comSessao(ctx context.Context, m Manifesto, semPendencia bool, fn func(context.Context, *sessaoDropbox, []Membro) error) error {
	if ctx == nil || d == nil || d.discar == nil || m.Destino != d.adocao.Destino() {
		return erroDropboxEscopo
	}
	membros, ok := m.ordenar()
	if !ok {
		return erroDropboxEscopo
	}
	for _, m := range membros {
		if m.Bytes > d.adocao.LimiteBytes {
			return erroDropboxObjeto
		}
	}
	ctx, cancelar := context.WithTimeout(ctx, prazo)
	defer cancelar()
	if err := ctx.Err(); err != nil {
		return err
	}
	t, err := abrirTravaDropbox(d.adocao.Trava)
	if err != nil {
		return err
	}
	defer t.fechar()
	if semPendencia && t.semIntencao() != nil {
		return erroDropboxIntencao
	}
	c, err := d.credencial()
	if err != nil {
		return err
	}
	s := d.sessao(t)
	if err := s.autenticar(ctx, c); err != nil {
		return err
	}
	return fn(ctx, s, membros)
}

// Verificar relê por revisão exata e reconfirma o inventário atual. É somente
// leitura: a verificação não remove intenção pendente nem autoriza expurgo.
func (d *Dropbox) Verificar(ctx context.Context, m Manifesto) error {
	return d.comSessao(ctx, m, false, func(ctx context.Context, s *sessaoDropbox, membros []Membro) error {
		objetos, err := s.inventario(ctx, membros)
		if err != nil {
			return err
		}
		if err := s.relerTodos(ctx, membros, objetos); err != nil {
			return err
		}
		return s.reobservar(ctx, membros, objetos)
	})
}

// Publicar recebe o diretório privado que contém os bytes já cifrados e seu
// recibo autenticado pelo chamador. Nunca altera a origem, o catálogo ou um
// nome remoto existente. Em erro após a intenção, não repete nem apaga objetos.
func (d *Dropbox) Publicar(ctx context.Context, diretorioOrigem string, m Manifesto) error {
	return d.publicarConjunto(ctx, diretorioOrigem, m, "", nil)
}

// PublicarAutorizado vincula o marcador à intenção durável externa e revalida
// a autoridade na sessão antes do primeiro efeito e de cada envio.
func (d *Dropbox) PublicarAutorizado(ctx context.Context, origem string, m Manifesto, intencaoSHA256 string, autorizar func(context.Context) error) error {
	if !padraoHash.MatchString(intencaoSHA256) || autorizar == nil {
		return erroDropboxEscopo
	}
	return d.publicarConjunto(ctx, origem, m, intencaoSHA256, autorizar)
}

func (d *Dropbox) publicarConjunto(ctx context.Context, diretorioOrigem string, m Manifesto, intencao string, autorizar func(context.Context) error) error {
	return d.comSessao(ctx, m, true, func(ctx context.Context, s *sessaoDropbox, membros []Membro) error {
		objetos, err := s.inventario(ctx, membros)
		if err != nil {
			return err
		}
		ultimo := len(membros) - 1
		recibo := membros[ultimo]
		if objetos[recibo.Nome].ID != "" {
			if err := s.relerTodos(ctx, membros, objetos); err != nil {
				return err
			}
			return s.reobservar(ctx, membros, objetos)
		}
		if len(objetos) != 0 {
			return erroDropboxObjeto // Não reparar um conjunto incompleto, mesmo sem marcador.
		}
		raiz, _, err := abrirDiretorioDropbox(diretorioOrigem)
		if err != nil {
			return err
		}
		defer raiz.Close()
		fontes := make(map[string]origemDropbox, len(membros))
		for _, membro := range membros {
			fonte, err := conferirOrigemDropbox(ctx, raiz, membro)
			if err != nil {
				return fmt.Errorf("Origem: %s: %w", membro.Nome, err)
			}
			defer fonte.arquivo.Close()
			fontes[membro.Nome] = fonte
		}
		if err := s.reobservar(ctx, membros, objetos); err != nil {
			return err
		}
		if autorizar != nil {
			if err := autorizar(ctx); err != nil {
				return err
			}
			s.autorizarEscrita = autorizar
		}
		if err := s.trava.iniciar(m.Base, intencao); err != nil {
			return err
		}
		err = s.publicar(ctx, membros, objetos, fontes, ultimo)
		if err != nil {
			return errors.Join(erroDropboxIntencao, err)
		}
		return s.trava.concluir()
	})
}

func (s *sessaoDropbox) publicar(ctx context.Context, membros []Membro, objetos map[string]metadadoDropbox, fontes map[string]origemDropbox, ultimo int) error {
	for i, m := range membros {
		if i == ultimo {
			if err := s.relerTodos(ctx, membros[:ultimo], objetos); err != nil {
				return err
			}
			if err := s.reobservar(ctx, membros, objetos); err != nil {
				return err
			}
		}
		o, err := s.enviar(ctx, m, fontes[m.Nome])
		if err != nil {
			return err
		}
		objetos[m.Nome] = o
	}
	if err := s.reler(ctx, membros[ultimo], objetos[membros[ultimo].Nome]); err != nil {
		return err
	}
	return s.reobservar(ctx, membros, objetos)
}
