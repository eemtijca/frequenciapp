// Confere recibos legados v1 e extrai somente os membros reconhecidos do conjunto.
package retencao

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"regexp"
	"strconv"
	"time"
	"unicode/utf8"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/limites"
)

const sufixoRecibo = ".confirmado.json"
const formatoEmLegado = "2006-01-02T15:04:05.000Z"

var (
	padraoBase     = regexp.MustCompile(`^frequenciapp-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{8}$`)
	padraoHash     = regexp.MustCompile(`^[a-f0-9]{64}$`)
	padraoEm       = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$`)
	padraoOperacao = regexp.MustCompile(`^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$`)
	padraoBanco    = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_]{0,62}$`)
	padraoSchema   = regexp.MustCompile(`^[a-z_][a-z0-9_]{0,62}$`)
	erroRecibo     = errors.New("Recibo inválido, ambíguo ou divergente do catálogo.")
)

type registro struct {
	Conjunto
	em               time.Time
	escopo           Escopo
	remotoVerificado bool
}

func baseValida(base string) bool {
	if !padraoBase.MatchString(base) {
		return false
	}
	const prefixo = "frequenciapp-"
	t, err := time.Parse("20060102T150405Z", base[len(prefixo):len(base)-9])
	return err == nil && instanteValido(t)
}

func hash(b []byte) string {
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}

func lerRecibo(r Recibo) (registro, error) {
	return lerReciboNoFormato(r, false)
}

func lerReciboNoFormato(r Recibo, legadoPlano bool) (registro, error) {
	var reg registro
	limite := limites.Recibo
	if legadoPlano {
		limite = limites.ReciboLegado
	}
	if !padraoHash.MatchString(r.SHA256) || len(r.Bytes) == 0 || int64(len(r.Bytes)) > limite ||
		!utf8.Valid(r.Bytes) || hash(r.Bytes) != r.SHA256 {
		return reg, erroRecibo
	}
	d := json.NewDecoder(bytes.NewReader(r.Bytes))
	d.UseNumber()
	v, err := valorJSON(d, 0)
	if err != nil {
		return reg, erroRecibo
	}
	if _, err = d.Token(); err != io.EOF {
		return reg, erroRecibo
	}
	m, _ := v.(map[string]any)
	base, _ := m["base"].(string)
	cifra, _ := m["criptografia"].(string)
	em, _ := m["em"].(string)
	destino, destinoOK := m["remoto"].(string)
	if m["versao"] != json.Number("1") || !baseValida(base) || r.Nome != base+sufixoRecibo ||
		(cifra != "age" && cifra != "gpg") || !padraoEm.MatchString(em) || !destinoOK {
		return reg, erroRecibo
	}
	if _, ok := m["destinatario"].(string); !ok {
		return reg, erroRecibo
	}
	reg.em, err = time.Parse(time.RFC3339Nano, em)
	// Só a forma canônica do produtor torna a ordenação textual do Node
	// equivalente à ordenação por instante, inclusive no piso.
	if err != nil || !instanteValido(reg.em) || (legadoPlano && em != reg.em.UTC().Format(formatoEmLegado)) {
		return reg, erroRecibo
	}
	e, _ := m["escopo"].(map[string]any)
	alvo, _ := e["alvo"].(string)
	schema, _ := e["schema"].(string)
	banco, bancoOK := e["banco"].(string)
	if e["tipo"] != "schema" || !textoValido(alvo) || !textoValido(schema) || (!bancoOK && e["banco"] != nil) {
		return reg, erroRecibo
	}
	t, _ := m["etapas"].(map[string]any)
	remoto, remotoOK := t["remotoVerificado"].(bool)
	if t["local"] != true || t["recuperacaoExercitada"] != false || !remotoOK || (remoto && !textoValido(destino)) {
		return reg, erroRecibo
	}
	if origem, existe := m["origem"]; existe && !origemValida(origem, banco, schema) {
		return reg, erroRecibo
	}

	membros, err := membrosDoRecibo(m["artefatos"], base, cifra, legadoPlano)
	if err != nil {
		return reg, err
	}
	reg.Conjunto = Conjunto{Base: base, Membros: append(membros, Artefato{Nome: r.Nome, SHA256: r.SHA256})}
	reg.escopo = Escopo{Alvo: alvo, Banco: banco, Schema: schema, Destino: destino}
	reg.remotoVerificado = remoto
	return reg, nil
}

func membrosDoRecibo(v any, base, cifra string, ordemDeclarada bool) ([]Artefato, error) {
	lista, _ := v.([]any)
	if len(lista) != 2 && len(lista) != 4 {
		return nil, erroRecibo
	}
	hashes := make(map[string]string, len(lista))
	membros := make([]Artefato, 0, len(lista)+1)
	for _, item := range lista {
		a, _ := item.(map[string]any)
		nome, _ := a["nome"].(string)
		sha, _ := a["sha256"].(string)
		if !padraoHash.MatchString(sha) || hashes[nome] != "" {
			return nil, erroRecibo
		}
		hashes[nome] = sha
		if ordemDeclarada {
			membros = append(membros, Artefato{Nome: nome, SHA256: sha})
		}
	}
	nomes := []string{base + ".dump." + cifra}
	if len(lista) == 4 {
		nomes = append(nomes, base+"-ambiente.env."+cifra)
	}
	for _, nome := range nomes {
		sidecar := nome + ".sha256"
		sha := hashes[nome]
		if sha == "" || hashes[sidecar] != hash([]byte(sha+"  "+nome+"\n")) {
			return nil, erroRecibo
		}
		if !ordemDeclarada {
			membros = append(membros, Artefato{Nome: nome, SHA256: sha}, Artefato{Nome: sidecar, SHA256: hashes[sidecar]})
		}
	}
	return membros, nil
}

// A origem opcional precisa ser coerente, mas não concede autoridade de origem física.
func origemValida(v any, banco, schema string) bool {
	o, _ := v.(map[string]any)
	operacao, _ := o["operacao"].(string)
	container, _ := o["container"].(string)
	return len(o) == 7 && padraoOperacao.MatchString(operacao) && padraoHash.MatchString(container) &&
		o["banco"] == banco && padraoBanco.MatchString(banco) && o["schema"] == schema && padraoSchema.MatchString(schema) &&
		uintPositivo(o["cluster"], 64) && uintPositivo(o["bancoOid"], 32) && uintPositivo(o["schemaOid"], 32)
}

func uintPositivo(v any, bits int) bool {
	s, _ := v.(string)
	n, err := strconv.ParseUint(s, 10, bits)
	return err == nil && n > 0 && strconv.FormatUint(n, 10) == s
}

// Lê chaves literalmente, sem o casamento por caixa e a aceitação de duplicatas do Unmarshal.
func valorJSON(d *json.Decoder, nivel int) (any, error) {
	if nivel > 8 {
		return nil, erroRecibo
	}
	t, err := d.Token()
	if err != nil {
		return nil, err
	}
	var valor any
	switch t {
	case json.Delim('{'):
		m := make(map[string]any)
		for d.More() {
			chave, err := d.Token()
			k, ok := chave.(string)
			if err != nil || !ok {
				return nil, erroRecibo
			}
			if _, existe := m[k]; existe {
				return nil, erroRecibo
			}
			m[k], err = valorJSON(d, nivel+1)
			if err != nil {
				return nil, err
			}
		}
		valor = m
	case json.Delim('['):
		var lista []any
		for d.More() {
			v, err := valorJSON(d, nivel+1)
			if err != nil {
				return nil, err
			}
			lista = append(lista, v)
		}
		valor = lista
	default:
		return t, nil
	}
	_, err = d.Token()
	return valor, err
}
