// Vincula o backup one-shot do ensaio ao escritor revogado e ao journal físico.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"strings"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

const destinoBackup = "/backup"

type registroBackup struct {
	Revisao, Plano, Schema, Destinatario string
	Banco                                copia.Banco
	Socket, Destino                      identidade
}

func conhecerBackup() (registroBackup, error) {
	var b registroBackup
	dados, err := os.ReadFile("/registro/vinculo.json")
	if os.IsNotExist(err) {
		return b, nil // rodadas somente do efeito sintético
	}
	if err != nil || json.Unmarshal(dados, &b) != nil || len(b.Revisao) != 64 || len(b.Plano) != 64 || b.Banco.Socket != "/db-socket" {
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
	if b.Revisao == "" {
		return false
	}
	socket, es := identidadeDe(b.socket(), os.ModeSocket|0777)
	destino, ed := identidadeDe(destinoBackup, os.ModeDir|0700)
	return es == nil && ed == nil && socket == b.Socket && destino == b.Destino
}

func (a *autoridade) provarBackup(p pedido, r resposta, j execucao.Retrato, captura capturaJournal) resposta {
	s := a.s
	if p.Revisao != s.Backup.Revisao || !s.Backup.confere() {
		return r
	}
	if j.Pendente == "" {
		if !maps.Equal(s.Piso, captura.piso()) {
			return r
		}
	} else if !a.estendePiso(captura, j.Pendente, false) {
		return r
	}
	r.Estado, r.Alvo, r.Revisao = "autorizado", a.Alvo, s.Backup.Revisao
	return r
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
		i.Pedido == (execucao.Pedido{Acao: execucao.BackupBanco, PlanoSHA256: a.s.Backup.Plano})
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
