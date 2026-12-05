// Produz e confere o recibo v1 local e o sidecar ligado ao nome exato do dump.
package copia

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"syscall"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/limites"
)

type escopo struct {
	Tipo   string `json:"tipo"`
	Schema string `json:"schema"`
	Alvo   string `json:"alvo"`
	Banco  string `json:"banco"`
}
type etapas struct {
	Local                 bool `json:"local"`
	RemotoVerificado      bool `json:"remotoVerificado"`
	RecuperacaoExercitada bool `json:"recuperacaoExercitada"`
}
type artefato struct {
	Nome   string `json:"nome"`
	SHA256 string `json:"sha256"`
}
type reciboV1 struct {
	Versao       int        `json:"versao"`
	Base         string     `json:"base"`
	Em           time.Time  `json:"em"`
	Escopo       escopo     `json:"escopo"`
	Criptografia string     `json:"criptografia"`
	Destinatario string     `json:"destinatario"`
	Remoto       string     `json:"remoto"`
	Etapas       etapas     `json:"etapas"`
	Artefatos    []artefato `json:"artefatos"`
}

func hash(b []byte) string                   { return fmt.Sprintf("%x", sha256.Sum256(b)) }
func checksumDoDump(sha, nome string) []byte { return []byte(sha + "  " + nome + "\n") }
func escopoDaOrigem(origem Banco, schema string) escopo {
	return escopo{Tipo: "schema", Schema: schema, Alvo: "url-cluster-" + origem.Cluster, Banco: origem.Nome}
}
func novoRecibo(base string, agora time.Time, origem Banco, schema, cifra, chave, nome, sha string, checksum []byte) reciboV1 {
	return reciboV1{Versao: 1, Base: base, Em: agora, Escopo: escopoDaOrigem(origem, schema), Criptografia: cifra, Destinatario: chave,
		Etapas: etapas{Local: true}, Artefatos: []artefato{{nome, sha}, {nome + ".sha256", hash(checksum)}}}
}

// Confere os membros pequenos e o ambiente cifrado. O chamador confere o dump
// em fluxo; na recuperação, são os mesmos bytes consumidos pela decifra.
func conferirRecibo(raiz *os.Root, c Conjunto, origem Banco, schema, cifra, chave string) (artefato, []espelho.Membro, error) {
	var r reciboV1
	falha := errors.New("Recibo local, escopo ou metadados do conjunto não conferem.")
	nomeRecibo := c.Base + ".confirmado.json"
	b, err := lerArtefato(raiz, filepath.Join(c.Base, nomeRecibo), limites.Recibo)
	if err != nil || hash(b) != c.ReciboSHA256 || json.Unmarshal(b, &r) != nil || r.Versao != 1 || r.Base != c.Base ||
		r.Em.IsZero() || r.Escopo != escopoDaOrigem(origem, schema) || r.Criptografia != cifra || r.Destinatario != chave ||
		r.Remoto != "" || r.Etapas != (etapas{Local: true}) || (len(r.Artefatos) != 2 && len(r.Artefatos) != 4) {
		return artefato{}, nil, falha
	}
	nomes := []string{c.Base + ".dump." + cifra}
	if len(r.Artefatos) == 4 {
		nomes = append(nomes, nomeAmbiente(c.Base, cifra))
	}
	var membros []espelho.Membro
	for i, nome := range nomes {
		a, s := r.Artefatos[2*i], r.Artefatos[2*i+1]
		if a.Nome != nome || s.Nome != nome+".sha256" || !padraoHash.MatchString(a.SHA256) {
			return artefato{}, nil, falha
		}
		checksum, err := lerArtefato(raiz, filepath.Join(c.Base, s.Nome), limites.Sidecar)
		if err != nil || hash(checksum) != s.SHA256 || !bytes.Equal(checksum, checksumDoDump(a.SHA256, nome)) {
			return artefato{}, nil, errors.New("Sidecar de checksum ausente ou não associado ao artefato.")
		}
		if i > 0 {
			n, err := conferirCifra(raiz, c.Base, a, limiteAmbienteCifrado)
			if err != nil {
				return artefato{}, nil, errors.New("Integridade do ambiente cifrado não confirmada.")
			}
			membros = append(membros, espelho.Membro{Nome: nome, SHA256: a.SHA256, Bytes: n})
		}
		membros = append(membros, espelho.Membro{Nome: s.Nome, SHA256: s.SHA256, Bytes: int64(len(checksum))})
	}
	return r.Artefatos[0], append(membros, espelho.Membro{Nome: nomeRecibo, SHA256: c.ReciboSHA256, Bytes: int64(len(b))}), nil
}

// Conferir relê uma cópia publicada contra seu recibo esperado, sem banco,
// decifragem ou escrita. O chamador mantém a exclusão de operações mutantes.
func (m Motor) Conferir(origem Banco, schema, diretorio string, c Conjunto, chave string) error {
	_, err := m.ConferirManifesto(origem, schema, diretorio, c, chave, "")
	return err
}

// ConferirManifesto deriva o conjunto de transporte do recibo local fixado e
// dos bytes relidos, nunca da listagem remota. Destino vem da adoção protegida.
func (m Motor) ConferirManifesto(origem Banco, schema, diretorio string, c Conjunto, chave, destino string) (espelho.Manifesto, error) {
	manifesto, _, err := m.ConferirManifestoComDigestDoDump(origem, schema, diretorio, c, chave, destino)
	return manifesto, err
}

// ConferirManifestoComDigestDoDump também devolve o SHA-256 do dump cifrado
// validado na mesma leitura, para vincular provas de recuperação ao conjunto.
func (m Motor) ConferirManifestoComDigestDoDump(origem Banco, schema, diretorio string, c Conjunto, chave, destino string) (espelho.Manifesto, string, error) {
	var zero espelho.Manifesto
	falha := errors.New("Integridade da cópia local não confirmada.")
	if !m.limiteDumpValido() || !origem.valido() || !diretorioPrivado(diretorio) || !padraoSchema.MatchString(schema) || !m.pinValido(chave) ||
		!padraoBase.MatchString(c.Base) || !padraoHash.MatchString(c.ReciboSHA256) {
		return zero, "", falha
	}
	raiz, err := os.OpenRoot(diretorio)
	if err != nil {
		return zero, "", falha
	}
	defer raiz.Close()
	if info, err := raiz.Lstat(c.Base); err != nil || !info.IsDir() || info.Mode().Perm() != 0700 || !donoAtual(info) {
		return zero, "", falha
	}
	a, membros, err := conferirRecibo(raiz, c, origem, schema, m.cifra(), chave)
	if err != nil {
		return zero, "", err
	}
	n, err := conferirCifra(raiz, c.Base, a, m.limiteCifra())
	if err != nil {
		return zero, "", err
	}
	return espelho.Manifesto{Base: c.Base, Destino: destino, Membros: append([]espelho.Membro{{Nome: a.Nome, SHA256: a.SHA256, Bytes: n}}, membros...)}, a.SHA256, nil
}

func conferirCifra(raiz *os.Root, base string, a artefato, limite int64) (int64, error) {
	f, err := abrirArtefato(raiz, filepath.Join(base, a.Nome), limite)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	soma := sha256.New()
	n, err := io.Copy(soma, io.LimitReader(f, limite+1))
	if err != nil || n == 0 || n > limite || fmt.Sprintf("%x", soma.Sum(nil)) != a.SHA256 {
		return 0, errors.New("Integridade do artefato cifrado não confirmada.")
	}
	return n, nil
}

func abrirArtefato(raiz *os.Root, nome string, limite int64) (*os.File, error) {
	erro := errors.New("Artefato privado regular não comprovado.")
	if limite <= 0 {
		return nil, erro
	}
	f, err := raiz.OpenFile(nome, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, erro
	}
	i, err := f.Stat()
	if err != nil || !i.Mode().IsRegular() || i.Mode().Perm() != 0600 || !donoAtual(i) || i.Size() <= 0 || i.Size() > limite {
		_ = f.Close()
		return nil, erro
	}
	return f, nil
}

func lerArtefato(raiz *os.Root, nome string, limite int64) ([]byte, error) {
	f, err := abrirArtefato(raiz, nome, limite)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, limite+1))
	if err != nil || int64(len(b)) > limite {
		return nil, errors.New("Não foi possível ler o artefato privado.")
	}
	return b, nil
}

func gravar(raiz *os.Root, nome string, b []byte) error {
	f, err := raiz.OpenFile(nome, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	_, escrita := f.Write(b)
	return errors.Join(escrita, f.Sync(), f.Close())
}

func sincronizar(raiz *os.Root, nome string) error {
	f, err := raiz.Open(nome)
	if err != nil {
		return err
	}
	return errors.Join(f.Sync(), f.Close())
}
