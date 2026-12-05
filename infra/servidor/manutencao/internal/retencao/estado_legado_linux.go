// Vincula o journal legado, os pins físicos e o ponteiro aos recibos independentes.
package retencao

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"strings"
	"unicode/utf8"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

func objetoLegado(ctx context.Context, d *pastaLegada, nome string) (map[string]any, string, error) {
	var b bytes.Buffer
	sha, err := d.ler(ctx, nome, &b, limiteMetadadoLegado)
	if err != nil || !utf8.Valid(b.Bytes()) {
		return nil, "", ErrRetratoLegado
	}
	dec := json.NewDecoder(&b)
	dec.UseNumber()
	v, err := valorJSON(dec, 0)
	m, ok := v.(map[string]any)
	if err != nil || !ok {
		return nil, "", ErrRetratoLegado
	}
	if _, err := dec.Token(); err != io.EOF {
		return nil, "", ErrRetratoLegado
	}
	return m, sha, nil
}

type operacaoLegada struct {
	acao           string
	pinObrigatorio bool
	pinSHA256      string
}

func (f *fotoLegada) journalLegado(raiz *pastaLegada, prova ProvaLegada) (map[string]operacaoLegada, error) {
	if len(raiz.entradas) != len(prova.Journal) {
		return nil, execucao.ErrJournal
	}
	ops := make(map[string]operacaoLegada, len(prova.Journal))
	for id := range raiz.entradas {
		esperados, ok := prova.Journal[id]
		if !ok {
			return nil, execucao.ErrJournal
		}
		d, err := f.abrir(id, raiz)
		if err != nil {
			return nil, err
		}
		op, err := conferirOperacaoLegada(f.ctx, d, id, prova.Escopo.Alvo, esperados)
		d.fechar()
		if err != nil {
			return nil, err
		}
		ops[id] = op
	}
	return ops, nil
}

func conferirOperacaoLegada(ctx context.Context, d *pastaLegada, id, alvo string, esperados map[string]string) (operacaoLegada, error) {
	var op operacaoLegada
	concluida, abortada := d.entradas["concluida.json"] != nil, d.entradas["abortada.json"] != nil
	if d.entradas["incerta.json"] != nil || concluida == abortada {
		return op, execucao.ErrIncerta
	}
	if len(d.entradas) != len(esperados) {
		return op, execucao.ErrJournal
	}
	intencao, sha, err := objetoLegado(ctx, d, "intencao.json")
	acao, _ := intencao["acao"].(string)
	if err != nil || sha != esperados["intencao.json"] || intencao["versao"] != json.Number("1") || intencao["alvo"] != alvo ||
		intencao["operacao"] != id || !textoValido(acao) {
		return op, execucao.ErrJournal
	}
	fimNome := "concluida.json"
	if abortada {
		fimNome = "abortada.json"
	}
	fim, shaFim, err := objetoLegado(ctx, d, fimNome)
	if err != nil || shaFim != esperados[fimNome] || fim["versao"] != json.Number("1") || fim["alvo"] != alvo ||
		fim["operacao"] != id || fim["intencaoSha256"] != sha || (concluida && fim["status"] != json.Number("0")) {
		return op, execucao.ErrJournal
	}
	// A autoridade já validou a semântica histórica; confira os vínculos físicos.
	for nome := range d.entradas {
		switch nome {
		case "intencao.json", fimNome:
			continue
		case "migracoes-auto.json":
			if esperados[nome] == "" {
				return op, execucao.ErrJournal
			}
			continue
		case "observado-antes.json", "observado-depois.json", "recusa-migracoes-auto.json":
		default:
			return op, execucao.ErrJournal
		}
		lido, err := d.ler(ctx, nome, nil, limiteMetadadoLegado)
		if err != nil || lido != esperados[nome] {
			return op, execucao.ErrJournal
		}
	}
	if abortada {
		if acao != "atualizar" || intencao["migracoesAuto"] != true || fim["status"] != json.Number("20") ||
			esperados["recusa-migracoes-auto.json"] == "" || fim["recusaSha256"] != esperados["recusa-migracoes-auto.json"] ||
			esperados["migracoes-auto.json"] != "" {
			return op, execucao.ErrJournal
		}
	} else if esperados["recusa-migracoes-auto.json"] != "" ||
		(!vinculoOpcionalLegado(fim, "migracoesAutoSha256", esperados["migracoes-auto.json"])) ||
		(acao == "atualizar" && intencao["migracoesAuto"] == true) != (esperados["migracoes-auto.json"] != "") {
		return op, execucao.ErrJournal
	}
	if esperados["migracoes-auto.json"] != "" {
		a, sha, err := objetoLegado(ctx, d, "migracoes-auto.json")
		op.pinSHA256, _ = a["pinSha256"].(string)
		if err != nil || sha != esperados["migracoes-auto.json"] || !padraoHash.MatchString(op.pinSHA256) {
			return op, execucao.ErrJournal
		}
	}
	op.acao, op.pinObrigatorio = acao, concluida && acao == "atualizar"
	return op, nil
}

func vinculoOpcionalLegado(m map[string]any, chave, sha string) bool {
	v, existe := m[chave]
	if sha == "" {
		return !existe
	}
	return v == sha
}

func lerPonteiro(ctx context.Context, d *pastaLegada, nome, esperado string, registros map[string]registro, escopo Escopo) (registro, Artefato, error) {
	p, lido, err := objetoLegado(ctx, d, nome)
	recibo, _ := p["recibo"].(string)
	base, sufixo := strings.CutSuffix(recibo, sufixoRecibo)
	r, ok := registros[base]
	if err != nil || lido != esperado || !sufixo || !ok || r.escopo != escopo || p["em"] != r.em.UTC().Format(formatoEmLegado) ||
		p["schema"] != escopo.Schema || p["remoto"] != escopo.Destino || p["verificadoRemoto"] != r.remotoVerificado {
		return registro{}, Artefato{}, ErrRetratoLegado
	}
	var dump, ambiente Artefato
	var cifra string
	for _, a := range r.Membros {
		if c, ok := strings.CutPrefix(a.Nome, r.Base+".dump."); ok && (c == "age" || c == "gpg") {
			dump, cifra = a, c
		}
		if a.Nome == r.Base+"-ambiente.env.age" || a.Nome == r.Base+"-ambiente.env.gpg" {
			ambiente = a
		}
	}
	if p["arquivo"] != dump.Nome || p["sha256"] != dump.SHA256 || p["criptografia"] != cifra ||
		p["ambiente"] != ambiente.Nome || p["ambienteSha256"] != ambiente.SHA256 {
		return registro{}, Artefato{}, ErrRetratoLegado
	}
	return r, r.Membros[len(r.Membros)-1], nil
}

func (f *fotoLegada) pinsLegados(raiz *pastaLegada, prova ProvaLegada, registros map[string]registro, ops map[string]operacaoLegada) (Pins, error) {
	var pins Pins
	if len(raiz.entradas) != len(prova.Pins) {
		return pins, ErrRetratoLegado
	}
	for id, op := range ops {
		if (op.pinObrigatorio && prova.Pins[id] == "") || (op.pinSHA256 != "" && prova.Pins[id] != op.pinSHA256) {
			return pins, ErrRetratoLegado
		}
	}
	for id := range raiz.entradas {
		esperado := prova.Pins[id]
		if esperado == "" || ops[id].acao != "atualizar" {
			return Pins{}, ErrRetratoLegado
		}
		d, err := f.abrir(id, raiz)
		if err != nil {
			return Pins{}, err
		}
		base, err := conferirPinLegado(f.ctx, d, id, esperado, prova.Escopo, registros)
		d.fechar()
		if err != nil {
			return Pins{}, err
		}
		pins.Bases = append(pins.Bases, base)
	}
	pins.Completos = true
	return pins, nil
}

func conferirPinLegado(ctx context.Context, d *pastaLegada, id, esperado string, escopo Escopo, registros map[string]registro) (string, error) {
	p, sha, err := objetoLegado(ctx, d, "pin.json")
	arquivos, ok := p["arquivos"].([]any)
	if err != nil || sha != esperado || !ok || (len(arquivos) != 4 && len(arquivos) != 6) ||
		len(d.entradas) != len(arquivos)+1 || p["versao"] != json.Number("1") || p["operacao"] != id || p["alvo"] != escopo.Alvo {
		return "", ErrRetratoLegado
	}
	hashes := make(map[string]string, len(arquivos))
	for _, item := range arquivos {
		a, _ := item.(map[string]any)
		nome, _ := a["nome"].(string)
		sha, _ := a["sha256"].(string)
		if d.entradas[nome] == nil || nome == "pin.json" || !padraoHash.MatchString(sha) || hashes[nome] != "" {
			return "", ErrRetratoLegado
		}
		hashes[nome] = sha
	}
	r, _, err := lerPonteiro(ctx, d, "ponteiro.json", hashes["ponteiro.json"], registros, escopo)
	if err != nil || len(hashes) != len(r.Membros)+1 {
		return "", ErrRetratoLegado
	}
	for _, a := range r.Membros {
		lido, err := d.ler(ctx, a.Nome, nil, limiteCifraLegada)
		if err != nil || lido != a.SHA256 || lido != hashes[a.Nome] {
			return "", ErrRetratoLegado
		}
	}
	return r.Base, nil
}
