// Guarda a capacidade sintética e a testemunha externa ao journal do executor.
package main

import (
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

type pedido struct {
	Acao, Alvo, Intencao string
	Expurgo              *pedidoExpurgo `json:",omitempty"`
}
type resposta struct {
	Estado, Alvo string
	Motivo       string `json:",omitempty"`
	Evidencia    execucao.Evidencia
	Expurgo      *respostaExpurgo `json:",omitempty"`
}
type identidade struct{ Dispositivo, Inode uint64 }
type estado struct {
	Instalacao                          instalacao
	Trava, Journal                      identidade
	Revogado                            bool
	EmCurso                             bool
	Marcador                            bool
	Legados                             int
	EfeitosGo                           int
	Intencao                            string
	Piso                                map[string]string
	Backup                              registroBackup `json:",omitzero"`
	ManutencaoSuspensa, ExpurgoSuspenso bool           `json:",omitempty"`
}
type autoridade struct {
	instalacao
	mu          sync.Mutex
	s           estado
	expurgo     *guardiaoExpurgo
	chaveBackup ed25519.PrivateKey
}

const arquivoEstado = "/estado/autoridade.json"

func discar(p string) (net.Conn, error) {
	c, err := net.DialTimeout("unix", p, time.Second)
	if err != nil {
		return nil, err
	}
	if err := c.SetDeadline(time.Now().Add(12 * time.Second)); err != nil {
		c.Close()
		return nil, err
	}
	return c, nil
}

func trocar(c net.Conn, d *json.Decoder, p pedido) (resposta, error) {
	var r resposta
	if err := json.NewEncoder(c).Encode(p); err != nil {
		return r, err
	}
	err := d.Decode(&r)
	return r, err
}

func consultar(p string, q pedido) (resposta, error) {
	c, err := discar(p)
	if err != nil {
		return resposta{}, err
	}
	defer c.Close()
	return trocar(c, json.NewDecoder(io.LimitReader(c, 4096)), q)
}

func identidadeDe(p string, modo os.FileMode) (identidade, error) {
	fi, err := os.Lstat(p)
	if err != nil {
		return identidade{}, err
	}
	st := fi.Sys().(*syscall.Stat_t)
	if fi.Mode() != modo || st.Uid != uint32(os.Geteuid()) || (modo.IsRegular() && st.Nlink != 1) {
		return identidade{}, errors.New("recurso físico recusado")
	}
	return identidade{st.Dev, st.Ino}, nil
}

func (a *autoridade) persistir(s estado) error {
	b, err := json.Marshal(s)
	if err != nil {
		return err
	}
	f, err := os.CreateTemp("/estado", "provisorio-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(append(b, '\n'))
	if err == nil {
		err = f.Sync()
	}
	if err = errors.Join(err, f.Close()); err != nil {
		return err
	}
	if err := os.Rename(f.Name(), arquivoEstado); err != nil {
		return err
	}
	d, err := os.Open("/estado")
	if err != nil {
		return err
	}
	defer d.Close()
	if err := d.Sync(); err != nil {
		return err
	}
	a.s = s
	return nil
}

func (i instalacao) servir() error {
	a := &autoridade{instalacao: i}
	lock, el := identidadeDe(i.caminhoTrava(), 0600)
	dir, ed := identidadeDe(journal, os.ModeDir|0700)
	if el != nil || ed != nil {
		return errors.Join(el, ed)
	}
	b, err := os.ReadFile(arquivoEstado)
	backup, ec := conhecerBackup()
	if ec != nil {
		return ec
	}
	if os.IsNotExist(err) && len(os.Args) == 5 && os.Args[4] == "inicializar" {
		r, captura, err := i.lerJournalAdotado(dir)
		piso := captura.piso()
		if err != nil || r.Encerradas != 0 || r.Pendente != "" || len(piso) != 1 || piso[nomeAncoraJournal] != i.Ancora {
			return errors.New("origem do ensaio não está vazia")
		}
		if err := a.persistir(estado{Instalacao: i, Trava: lock, Journal: dir, Piso: piso, Marcador: true, Backup: backup}); err != nil {
			return err
		}
	} else if len(os.Args) != 4 || err != nil || json.Unmarshal(b, &a.s) != nil || a.s.Instalacao != i || a.s.Trava != lock || a.s.Journal != dir || a.s.Backup != backup || a.s.Piso[nomeAncoraJournal] != i.Ancora {
		return errors.New("continuidade externa ausente")
	}
	papeis := []string{"antigo", "novo", "admin"}
	if _, err := identidadeDe("/registro-expurgo", os.ModeDir|0700); err == nil {
		papeis = append(papeis, "expurgo-canal")
	} else if !os.IsNotExist(err) {
		return err
	}
	if backup.Vinculo.Alvo != "" {
		if backup.Vinculo.Alvo != i.Alvo || a.carregarChaveBackup() != nil {
			return errors.New("chave ou alvo do guardião de backup inválido")
		}
		papeis = append(papeis, "backup-canal")
	}
	for _, papel := range papeis {
		p := "/" + papel + "/socket"
		// Só a autoridade monta os diretórios de sockets como graváveis.
		if err := os.Remove(p); err != nil && !os.IsNotExist(err) {
			return err
		}
		rede := "unix"
		if papel == "expurgo-canal" || papel == "backup-canal" {
			rede = "unixpacket"
		}
		l, err := net.Listen(rede, p)
		if err != nil {
			return err
		}
		defer l.Close()
		go a.aceitar(l, papel)
	}
	fmt.Println("pronta")
	_, err = io.Copy(io.Discard, os.Stdin)
	return err
}

func (a *autoridade) aceitar(l net.Listener, papel string) {
	for {
		c, err := l.Accept()
		if err != nil {
			return
		}
		if papel == "expurgo-canal" {
			go a.atenderExpurgo(c.(*net.UnixConn))
		} else if papel == "backup-canal" {
			go a.atenderBackup(c.(*net.UnixConn))
		} else {
			go a.atender(c, papel)
		}
	}
}

func (a *autoridade) salvar(s estado) {
	if err := a.persistir(s); err != nil {
		// Uma gravação incerta não pode deixar o processo atendendo com memória velha.
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
}

func (a *autoridade) atender(c net.Conn, papel string) {
	defer c.Close()
	d := json.NewDecoder(io.LimitReader(c, 8192))
	e := json.NewEncoder(c)
	sessao := false
	defer func() {
		if sessao {
			a.mu.Lock()
			defer a.mu.Unlock()
			s := a.s
			s.EmCurso = false
			a.salvar(s)
		}
	}()
	for {
		var p pedido
		if err := d.Decode(&p); err != nil {
			return
		}
		a.mu.Lock()
		r := a.decidir(papel, p, &sessao)
		a.mu.Unlock()
		if e.Encode(r) != nil {
			return
		}
	}
}

func (a *autoridade) decidir(papel string, p pedido, sessao *bool) resposta {
	s := a.s
	r := resposta{Estado: "recusado"}
	if p.Alvo != a.Alvo {
		return r
	}
	switch papel {
	case "antigo":
		if s.Revogado {
			r.Estado = "revogado"
			return r
		}
		switch p.Acao {
		case "abrir":
			if !s.EmCurso && !*sessao {
				s.EmCurso = true
				a.salvar(s)
				*sessao = true
				r.Estado = "aberto"
			}
		case "escrever":
			s.Legados++
			a.salvar(s)
			r.Estado = "escrito"
		}
	case "admin":
		switch p.Acao {
		case "revogar":
			s.Revogado = true
			a.salvar(s)
			r.Estado = "revogado"
		case "estado":
			r.Estado = "drenado"
			if s.EmCurso {
				r.Estado = "em_curso"
			}
		case "resolver-legado":
			if s.Revogado && !s.EmCurso {
				s.Marcador = false
				a.salvar(s)
				r.Estado = "resolvido"
			}
		case "selar":
			return a.selar(r)
		case "selar-backup":
			return a.selarBackup(r)
		case "registrar-expurgo", "suspender-manutencao", "suspender-expurgo":
			return a.administrarExpurgo(p.Acao, r)
		}
	case "novo":
		return a.conferirNovo(p, r)
	}
	return r
}

func (a *autoridade) conferirNovo(p pedido, r resposta) resposta {
	s := a.s
	if !a.corteVigente() {
		return r
	}
	j, captura, err := a.lerJournal()
	if err != nil {
		return r
	}
	atual := captura.piso()
	switch p.Acao {

	case "provar":
		if maps.Equal(s.Piso, atual) {
			r.Estado, r.Alvo = "autorizado", a.Alvo
		}
	case "aplicar":
		pasta := j.Pendente + "/intencao.json"
		if s.EfeitosGo != 0 || j.Pendente == "" || len(atual) != len(s.Piso)+1 || atual[pasta] != p.Intencao || p.Intencao == "" {
			return r
		}
		anterior := maps.Clone(atual)
		delete(anterior, pasta)
		if !maps.Equal(s.Piso, anterior) {
			return r
		}
		// A capacidade de efeito é exclusiva deste processo. Persiste efeito e
		// hash da intenção juntos, antes de informar sucesso ao executor Go.
		s.Piso, s.Intencao, s.EfeitosGo = atual, p.Intencao, 1
		a.salvar(s)
		r.Estado = "aplicado"
	case "observar":
		if j.Pendente != "" && maps.Equal(s.Piso, atual) && s.EfeitosGo == 1 && s.Intencao == p.Intencao && atual[j.Pendente+"/intencao.json"] == s.Intencao {
			r.Estado = "aplicado"
			r.Evidencia = a.evidencia(s)
		}
	}
	return r
}

func (a *autoridade) evidencia(s estado) execucao.Evidencia {
	return execucao.Evidencia{IntencaoSHA256: s.Intencao, Desfecho: execucao.Aplicado, ProvaSHA256: hash([]byte(a.Alvo + ":efeito-concluido:" + s.Intencao))}
}

func (a *autoridade) selar(r resposta) resposta {
	s := a.s
	if !s.Revogado || s.EmCurso || s.Marcador || s.EfeitosGo != 1 {
		return r
	}
	f, err := a.bloquear()
	if err != nil {
		return r
	}
	defer f.Close()
	lock, el := identidadeDe(a.caminhoTrava(), 0600)
	dir, ed := identidadeDe(journal, os.ModeDir|0700)
	j, captura, err := a.lerJournal()
	if err != nil || el != nil || ed != nil || lock != s.Trava || dir != s.Journal || j.Pendente != "" || j.Encerradas != 1 || len(captura) != len(s.Piso)+1 {
		return r
	}
	atual := captura.piso()
	for p, h := range s.Piso {
		if atual[p] != h {
			return r
		}
	}
	for p, h := range s.Piso {
		if h != s.Intencao || !strings.HasSuffix(p, "/intencao.json") {
			continue
		}
		b := captura[filepath.Join(filepath.Dir(p), "desfecho.json")]
		var d struct{ Evidencia execucao.Evidencia }
		if json.Unmarshal(b, &d) == nil && d.Evidencia == a.evidencia(s) {
			s.Piso = atual
			a.salvar(s)
			r.Estado = "selado"
		}
	}
	return r
}

func (a *autoridade) corteAutorizado() bool {
	s := a.s
	lock, el := identidadeDe(a.caminhoTrava(), 0600)
	dir, ed := identidadeDe(journal, os.ModeDir|0700)
	return s.Revogado && !s.EmCurso && !s.Marcador && !s.ManutencaoSuspensa && el == nil && ed == nil && lock == s.Trava && dir == s.Journal
}

func (a *autoridade) corteVigente() bool {
	if !a.corteAutorizado() {
		return false
	}
	if f, err := a.bloquear(); !errors.Is(err, syscall.EWOULDBLOCK) {
		if f != nil {
			f.Close()
		}
		return false
	}
	return true
}
