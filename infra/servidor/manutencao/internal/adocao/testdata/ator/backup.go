// Vincula o backup one-shot do ensaio ao escritor revogado e ao journal físico.
package main

import (
	"bytes"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/adocao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

const destinoBackup = "/backup"

type registroBackup struct {
	Vinculo              adocao.VinculoBackup
	Schema, Destinatario string
	Banco                copia.Banco
	Socket, Destino      identidade
}

func conhecerBackup() (registroBackup, error) {
	var b registroBackup
	dados, err := os.ReadFile("/registro/vinculo.json")
	if os.IsNotExist(err) {
		return b, nil // rodadas somente do efeito sintético
	}
	if err != nil || json.Unmarshal(dados, &b) != nil || !(adocao.ConsultaBackup{Vinculo: b.Vinculo, Desafio: [32]byte{1}}).Valida() || b.Banco.Socket != "/db-socket" {
		return registroBackup{}, errors.New("registro de backup da fixture não confirmado")
	}
	b.Socket, err = identidadeDe(b.socket(), os.ModeSocket|0777)
	var ed error
	b.Destino, ed = identidadeDe(destinoBackup, os.ModeDir|0700)
	return b, errors.Join(err, ed)
}

func (b registroBackup) socket() string {
	return filepath.Join(b.Banco.Socket, fmt.Sprintf(".s.PGSQL.%d", b.Banco.Porta))
}

func (b registroBackup) confere() bool {
	if b.Vinculo.Alvo == "" {
		return false
	}
	socket, es := identidadeDe(b.socket(), os.ModeSocket|0777)
	destino, ed := identidadeDe(destinoBackup, os.ModeDir|0700)
	return es == nil && ed == nil && socket == b.Socket && destino == b.Destino
}

func (a *autoridade) carregarChaveBackup() error {
	seed, err := os.ReadFile("/assinatura/corte.key")
	if err != nil || len(seed) != ed25519.SeedSize {
		return errors.New("chave de consulta do ensaio ausente")
	}
	a.chaveBackup = ed25519.NewKeyFromSeed(seed)
	return nil
}

func (a *autoridade) atenderBackup(c *net.UnixConn) {
	defer c.Close()
	if c.SetDeadline(time.Now().Add(time.Second)) != nil {
		return
	}
	var q adocao.ConsultaBackup
	var b [adocao.LimiteConsultaBackup]byte
	n, _, flags, _, err := c.ReadMsgUnix(b[:], nil)
	if err != nil || flags&(syscall.MSG_TRUNC|syscall.MSG_CTRUNC) != 0 || json.Unmarshal(b[:n], &q) != nil || !q.Valida() {
		return
	}
	canonico, _ := json.Marshal(q)
	if !bytes.Equal(b[:n], canonico) {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.provarBackup(q.Vinculo) {
		_, _ = c.Write(ed25519.Sign(a.chaveBackup, q.Mensagem()))
	}
}

func (a *autoridade) provarBackup(v adocao.VinculoBackup) bool {
	s := a.s
	if v != s.Backup.Vinculo || !s.Backup.confere() || !a.corteVigente() {
		return false
	}
	j, captura, err := a.lerJournal()
	if err != nil {
		return false
	}
	if j.Pendente == "" {
		return maps.Equal(s.Piso, captura.piso())
	}
	return a.estendePiso(captura, j.Pendente, false)
}

// Aceita apenas a intenção exata que prolonga o piso, nunca um prefixo
// reconstruído pelo chamador. O retrato do motor já verificou o formato.
func (a *autoridade) estendePiso(captura capturaJournal, operacao string, concluida bool) bool {
	piso := captura.piso()
	p := operacao + "/intencao.json"
	if piso[p] == "" {
		return false
	}
	delete(piso, p)
	if concluida {
		delete(piso, operacao+"/desfecho.json")
	}
	if !maps.Equal(piso, a.s.Piso) {
		return false
	}
	var i struct{ Pedido execucao.Pedido }
	return json.Unmarshal(captura[p], &i) == nil &&
		i.Pedido == (execucao.Pedido{Acao: execucao.BackupBanco, PlanoSHA256: a.s.Backup.Vinculo.PlanoSHA256})
}

func (a *autoridade) selarBackup(r resposta) resposta {
	s := a.s
	if !s.Revogado || s.EmCurso || s.Marcador || !s.Backup.confere() {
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
	if err != nil || el != nil || ed != nil || lock != s.Trava || dir != s.Journal || j.Pendente != "" || j.Encerradas != 2 {
		return r
	}
	atual := captura.piso()
	for p := range atual {
		if s.Piso[p] != "" || !strings.HasSuffix(p, "/desfecho.json") {
			continue
		}
		op := filepath.Dir(p)
		if !a.estendePiso(captura, op, true) {
			return r
		}
		var d struct{ Evidencia execucao.Evidencia }
		if json.Unmarshal(captura[p], &d) != nil || d.Evidencia.Desfecho != execucao.Aplicado ||
			d.Evidencia.IntencaoSHA256 != atual[op+"/intencao.json"] || !s.Backup.confereConjunto(d.Evidencia.ProvaSHA256) {
			return r
		}
		s.Piso = atual
		a.salvar(s)
		r.Estado = "backup_selado"
		break
	}
	return r
}

func (b registroBackup) confereConjunto(recibo string) bool {
	itens, err := os.ReadDir(destinoBackup)
	if err != nil || len(itens) != 2 || itens[0].Name() != ".copia.lock" || !itens[1].IsDir() {
		return false
	}
	c := copia.Conjunto{Base: itens[1].Name(), ReciboSHA256: recibo}
	return (copia.Motor{}).Conferir(b.Banco, b.Schema, destinoBackup, c, b.Destinatario) == nil
}
