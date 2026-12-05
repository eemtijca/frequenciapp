// Confere e recupera conjuntos planos do Compose legado sem reescrever seus recibos.
package copia

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"strconv"
	"unicode/utf8"
)

// PinosLegado vem de catálogo e autoridade independentes do conjunto lido.
// Cluster identifica a origem esperada para excluir o mesmo cluster da recuperação.
// Origem é obrigatória se, e somente se, o recibo contiver a prova pré-migração.
// Sem essa prova a conferência de integridade não atesta a origem física do dump.
type PinosLegado struct {
	Conjunto
	Alvo, Banco, Schema, Cluster       string
	Criptografia, Destinatario, Remoto string
	RemotoVerificado                   bool
	Origem                             OrigemLegado
}

// OrigemLegado é a identidade física e a operação gravadas no backup pré-migração.
type OrigemLegado struct {
	Container string `json:"container"`
	Cluster   string `json:"cluster"`
	Banco     string `json:"banco"`
	BancoOID  string `json:"bancoOid"`
	Schema    string `json:"schema"`
	SchemaOID string `json:"schemaOid"`
	Operacao  string `json:"operacao"`
}

var (
	errReciboLegado      = errors.New("Recibo legado, origem ou escopo não conferem com os pinos independentes.")
	errMembroLegado      = errors.New("Artefato legado ou checksum associado ausente ou divergente.")
	padraoOperacaoLegado = regexp.MustCompile(`^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$`)
)

func decimalPositivo(s string, bits int) bool {
	n, err := strconv.ParseUint(s, 10, bits)
	return err == nil && n != 0 && strconv.FormatUint(n, 10) == s
}

func (p PinosLegado) valido() bool {
	cifraValida := p.Criptografia == "age" && padraoHash.MatchString(p.Destinatario) ||
		p.Criptografia == "gpg" && padraoChave.MatchString(p.Destinatario)
	if !padraoBase.MatchString(p.Base) || !padraoHash.MatchString(p.ReciboSHA256) || !cifraValida ||
		!padraoHash.MatchString(p.Alvo) || !identificador.MatchString(p.Banco) || !padraoSchema.MatchString(p.Schema) ||
		!decimalPositivo(p.Cluster, 64) || (p.RemotoVerificado && p.Remoto == "") {
		return false
	}
	o := p.Origem
	return o == (OrigemLegado{}) || (o.Cluster == p.Cluster && o.Banco == p.Banco && o.Schema == p.Schema &&
		padraoHash.MatchString(o.Container) && padraoOperacaoLegado.MatchString(o.Operacao) &&
		decimalPositivo(o.BancoOID, 32) && decimalPositivo(o.SchemaOID, 32))
}

// ConferirLegado verifica o recibo escolhido e todos os membros declarados, sem
// escrever, consultar o banco, decifrar nem comprovar a disponibilidade remota.
func ConferirLegado(ctx context.Context, diretorio string, p PinosLegado) error {
	ctx, cancelar := context.WithTimeout(ctx, prazo)
	defer cancelar()
	f, _, err := abrirConjuntoLegado(ctx, diretorio, p)
	if err != nil {
		return err
	}
	return f.Close()
}

// RestaurarLegado exercita um PostgreSQL 17 descartável, distinto e vazio, sem
// conferir autoridade operacional. O ambiente opcional é apenas verificado.
func (m Motor) RestaurarLegado(ctx context.Context, destino Banco, diretorio string, p PinosLegado) error {
	return m.restaurarLegado(ctx, destino, diretorio, p, nil)
}

// RestaurarLegadoAutorizado exige os pinos independentes da origem física. O
// chamador mantém a exclusividade do destino e revalida a autoridade após
// autenticar a cifra e conferir o destino vazio, antes de pg_restore escrever.
func (m Motor) RestaurarLegadoAutorizado(ctx context.Context, destino Banco, diretorio string, p PinosLegado, autorizar func(context.Context) error) error {
	if autorizar == nil || p.Origem == (OrigemLegado{}) {
		return errReciboLegado
	}
	return m.restaurarLegado(ctx, destino, diretorio, p, autorizar)
}

func (m Motor) restaurarLegado(ctx context.Context, destino Banco, diretorio string, p PinosLegado, autorizar func(context.Context) error) error {
	if m.cifra() != p.Criptografia || !destino.valido() || p.Cluster == destino.Cluster {
		return errors.New("Cifra ou destino descartável distinto não comprovado.")
	}
	if err := m.validar(p.Schema, p.Destinatario); err != nil {
		return err
	}
	ctx, cancelar := context.WithTimeout(ctx, prazo)
	defer cancelar()
	f, sha, err := abrirConjuntoLegado(ctx, diretorio, p)
	if err != nil {
		return err
	}
	defer f.Close()
	return m.restaurarDump(ctx, destino, p.Schema, p.Destinatario, f, sha, autorizar)
}

func abrirConjuntoLegado(ctx context.Context, diretorio string, p PinosLegado) (*os.File, string, error) {
	if !p.valido() || !diretorioPrivado(diretorio) || ctx.Err() != nil {
		return nil, "", errReciboLegado
	}
	info, err := os.Lstat(diretorio)
	if err != nil || !info.IsDir() || info.Mode().Perm() != 0700 || !donoAtual(info) {
		return nil, "", errReciboLegado
	}
	raiz, err := os.OpenRoot(diretorio)
	if err != nil {
		return nil, "", errReciboLegado
	}
	defer raiz.Close()
	aberto, err := raiz.Stat(".")
	if err != nil || !os.SameFile(aberto, info) {
		return nil, "", errReciboLegado
	}
	b, err := lerArtefato(raiz, p.Base+".confirmado.json", 16<<10)
	if err != nil || hash(b) != p.ReciboSHA256 {
		return nil, "", errReciboLegado
	}
	membros, err := lerReciboLegado(b, p)
	if err != nil {
		return nil, "", err
	}
	for _, a := range membros {
		c, err := lerArtefato(raiz, a.Nome+".sha256", 1024)
		if err != nil || hash(c) != a.Checksum || !bytes.Equal(c, checksumDoDump(a.SHA256, a.Nome)) {
			return nil, "", errMembroLegado
		}
	}
	// O ambiente precede o dump, que permanece aberto para a etapa de decifra.
	for i, a := range membros {
		f, err := abrirArtefato(raiz, a.Nome, limiteCifraLegado)
		if err != nil {
			return nil, "", errMembroLegado
		}
		soma := sha256.New()
		n, err := io.Copy(soma, io.LimitReader(f, limiteCifraLegado+1))
		if err != nil || ctx.Err() != nil || n == 0 || n > limiteCifraLegado || fmt.Sprintf("%x", soma.Sum(nil)) != a.SHA256 {
			_ = f.Close()
			return nil, "", errMembroLegado
		}
		if i == len(membros)-1 {
			if _, err := f.Seek(0, io.SeekStart); err != nil {
				_ = f.Close()
				return nil, "", errMembroLegado
			}
			return f, a.SHA256, nil
		}
		_ = f.Close()
	}
	return nil, "", errMembroLegado
}

type membroLegado struct {
	artefato
	Checksum string
}

func lerReciboLegado(b []byte, p PinosLegado) ([]membroLegado, error) {
	campos := []string{"versao", "base", "em", "escopo", "criptografia", "destinatario", "remoto", "etapas", "artefatos"}
	if p.Origem != (OrigemLegado{}) {
		campos = append(campos, "origem")
	}
	var r reciboV1
	m, ok := objetoLegado(b, campos...)
	if !ok || json.Unmarshal(b, &r) != nil || r.Versao != 1 || r.Base != p.Base || r.Em.IsZero() ||
		r.Escopo != (escopo{Tipo: "schema", Schema: p.Schema, Alvo: p.Alvo, Banco: p.Banco}) ||
		r.Criptografia != p.Criptografia || r.Destinatario != p.Destinatario || r.Remoto != p.Remoto ||
		r.Etapas != (etapas{Local: true, RemotoVerificado: p.RemotoVerificado}) {
		return nil, errReciboLegado
	}
	if _, ok := objetoLegado(m["escopo"], "tipo", "schema", "alvo", "banco"); !ok {
		return nil, errReciboLegado
	}
	if _, ok := objetoLegado(m["etapas"], "local", "remotoVerificado", "recuperacaoExercitada"); !ok {
		return nil, errReciboLegado
	}
	if m["origem"] != nil {
		var o OrigemLegado
		if _, ok := objetoLegado(m["origem"], "container", "cluster", "banco", "bancoOid", "schema", "schemaOid", "operacao"); !ok || json.Unmarshal(m["origem"], &o) != nil || o != p.Origem {
			return nil, errReciboLegado
		}
	}
	var brutos []json.RawMessage
	if json.Unmarshal(m["artefatos"], &brutos) != nil || len(brutos) != 2 && len(brutos) != 4 {
		return nil, errMembroLegado
	}
	hashes := make(map[string]string, len(brutos))
	for i, bruto := range brutos {
		a := r.Artefatos[i]
		if _, ok := objetoLegado(bruto, "nome", "sha256"); !ok || !padraoHash.MatchString(a.SHA256) || hashes[a.Nome] != "" {
			return nil, errMembroLegado
		}
		hashes[a.Nome] = a.SHA256
	}
	dump := p.Base + ".dump." + p.Criptografia
	nomes := []string{dump}
	if len(brutos) == 4 {
		nomes = []string{p.Base + "-ambiente.env." + p.Criptografia, dump}
	}
	membros := make([]membroLegado, 0, len(nomes))
	for _, nome := range nomes {
		sha, checksum := hashes[nome], hashes[nome+".sha256"]
		if sha == "" || checksum == "" {
			return nil, errMembroLegado
		}
		membros = append(membros, membroLegado{artefato{nome, sha}, checksum})
	}
	return membros, nil
}

// objetoLegado exige os nomes exatos e não deixa o decodificador aceitar
// duplicatas, diferenças de caixa ou null como valores zero da estrutura.
func objetoLegado(b []byte, campos ...string) (map[string]json.RawMessage, bool) {
	if !utf8.Valid(b) {
		return nil, false
	}
	d := json.NewDecoder(bytes.NewReader(b))
	if t, err := d.Token(); err != nil || t != json.Delim('{') {
		return nil, false
	}
	m := make(map[string]json.RawMessage, len(campos))
	for d.More() {
		t, err := d.Token()
		k, ok := t.(string)
		var v json.RawMessage
		if err != nil || !ok || m[k] != nil || d.Decode(&v) != nil || bytes.Equal(v, []byte("null")) {
			return nil, false
		}
		m[k] = v
	}
	if t, err := d.Token(); err != nil || t != json.Delim('}') || len(m) != len(campos) {
		return nil, false
	}
	if _, err := d.Token(); err != io.EOF {
		return nil, false
	}
	for _, k := range campos {
		if m[k] == nil {
			return nil, false
		}
	}
	return m, true
}
