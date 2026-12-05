// Planeja a retenção de conjuntos completos, sem realizar I/O.
package retencao

import (
	"errors"
	"path"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// Copia distingue observações locais das observações do espelho.
type Copia string

const (
	Local   Copia = "local"
	Espelho Copia = "espelho"
)

// Escopo é fornecido pela instalação, nunca inferido de um recibo.
type Escopo struct{ Alvo, Banco, Schema, Destino string }

type Politica struct {
	Escopo             Escopo
	Copia              Copia
	Agora              time.Time
	ValidadeObservacao time.Duration
	Minimo, Dias       *int // Exigem valores explícitos, inclusive zero.
}

type Catalogo struct {
	Completo bool
	Recibos  []Recibo
}

// Recibo traz os bytes v1 e o hash de referência do catálogo confiável.
type Recibo struct {
	Nome   string
	Bytes  []byte
	SHA256 string
}

type Observacao struct {
	Completa bool
	Escopo   Escopo
	Copia    Copia
	Em       time.Time
	Membros  []MembroObservado
}

// MembroObservado registra um filho direto. SHA256 atesta a leitura integral do arquivo regular.
type MembroObservado struct {
	Nome, SHA256 string
	Regular      bool
}

// Pins contém as bases protegidas, conferidas pela autoridade que capturou o retrato.
type Pins struct {
	Completos bool
	Bases     []string
}

type Artefato struct{ Nome, SHA256 string }

type Conjunto struct {
	Base    string
	Membros []Artefato
}

type Plano struct {
	Confirmados int
	Candidatos  []Conjunto
}

// Planejar analisa um único local de armazenamento a partir de entradas independentes.
func Planejar(p Politica, c Catalogo, o Observacao, pins Pins) (Plano, error) {
	if err := validarPolitica(p); err != nil {
		return Plano{}, err
	}
	if !c.Completo || !pins.Completos {
		return Plano{}, errors.New("Catálogo ou inventário de pins incompleto.")
	}
	membros, err := validarObservacao(p, o)
	if err != nil {
		return Plano{}, err
	}

	protegidos := make(map[string]bool, len(pins.Bases))
	for _, base := range pins.Bases {
		if !baseValida(base) {
			return Plano{}, errors.New("Referência de pin inválida.")
		}
		protegidos[base] = true
	}
	bases := make(map[string]bool, len(c.Recibos))
	var confirmados []registro
	for _, entrada := range c.Recibos {
		r, err := lerRecibo(entrada)
		if err != nil {
			return Plano{}, err
		}
		if bases[r.Base] {
			return Plano{}, errors.New("Catálogo contém base repetida.")
		}
		bases[r.Base] = true
		if r.escopo == p.Escopo && !r.em.After(o.Em) && (p.Copia == Local || r.remotoVerificado) && r.disponivel(membros) {
			confirmados = append(confirmados, r)
		}
	}

	return selecionar(p, confirmados, protegidos), nil
}

func validarPolitica(p Politica) error {
	if !textoValido(p.Escopo.Alvo) || !textoValido(p.Escopo.Banco) || !textoValido(p.Escopo.Schema) ||
		(p.Escopo.Destino != "" && !textoValido(p.Escopo.Destino)) ||
		(p.Copia != Local && (p.Copia != Espelho || p.Escopo.Destino == "")) ||
		!instanteValido(p.Agora) || p.ValidadeObservacao <= 0 || p.Minimo == nil || p.Dias == nil ||
		*p.Minimo < 0 || *p.Dias < 0 || *p.Dias > 366*9999 {
		return errors.New("Política de retenção inválida.")
	}
	return nil
}

func validarObservacao(p Politica, o Observacao) (map[string]MembroObservado, error) {
	agora, em := p.Agora.UTC(), o.Em.UTC()
	if !o.Completa || o.Escopo != p.Escopo || o.Copia != p.Copia || !instanteValido(em) ||
		em.After(agora) || em.Before(agora.Add(-p.ValidadeObservacao)) {
		return nil, errors.New("Observação incompleta, divergente ou fora da validade.")
	}
	return indexarObservacao(o)
}

func selecionar(p Politica, confirmados []registro, protegidos map[string]bool) Plano {
	minimo, dias := *p.Minimo, *p.Dias
	plano := Plano{Confirmados: len(confirmados)}
	if dias == 0 || plano.Confirmados <= minimo {
		return plano
	}
	slices.SortFunc(confirmados, compararMaisRecentes)
	limite := p.Agora.UTC().AddDate(0, 0, -dias)
	for _, r := range confirmados[minimo:] {
		if !protegidos[r.Base] && r.em.Before(limite) {
			plano.Candidatos = append(plano.Candidatos, r.Conjunto)
		}
	}
	return plano
}

func compararMaisRecentes(a, b registro) int {
	if c := b.em.Compare(a.em); c != 0 {
		return c
	}
	return strings.Compare(b.Base, a.Base)
}

func instanteValido(t time.Time) bool {
	ano := t.UTC().Year()
	return !t.IsZero() && ano >= 1 && ano <= 9999
}

func textoValido(s string) bool {
	return s != "" && s == strings.TrimSpace(s) && utf8.ValidString(s) && strings.IndexFunc(s, unicode.IsControl) == -1
}

func indexarObservacao(o Observacao) (map[string]MembroObservado, error) {
	membros := make(map[string]MembroObservado, len(o.Membros))
	nomes := make(map[string]bool, len(o.Membros))
	for _, m := range o.Membros {
		chave := m.Nome
		if o.Copia == Espelho {
			chave = strings.ToLower(chave)
		}
		if m.Nome == "" || m.Nome == "." || m.Nome == ".." || path.Base(m.Nome) != m.Nome ||
			strings.ContainsAny(m.Nome, `/\`) || !utf8.ValidString(m.Nome) ||
			strings.IndexFunc(m.Nome, unicode.IsControl) != -1 || nomes[chave] {
			return nil, errors.New("Observação contém nomes inválidos ou ambíguos.")
		}
		nomes[chave] = true
		membros[m.Nome] = m
	}
	return membros, nil
}

func (r registro) disponivel(membros map[string]MembroObservado) bool {
	for _, a := range r.Membros {
		m := membros[a.Nome]
		if !m.Regular || m.SHA256 != a.SHA256 {
			return false
		}
	}
	return true
}
