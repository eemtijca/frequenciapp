// Leitor independente do registro custodiado, sem consultar autoridade viva.
package catalogo

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"syscall"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

type Verificacao struct {
	Operacao string `json:"operacao"`
	Base     string `json:"base"`
	Plano    string `json:"plano"`
	Digest   string `json:"digest"`
}

// VerificarRegistro exige envelope, intenção, plano, catálogo e desfecho
// exatamente vinculados. Não altera o journal nem o catálogo.
func VerificarRegistro(journalDir, catalogoDir, operacao, alvo, plano string) (Verificacao, error) {
	if !filepath.IsAbs(journalDir) || filepath.Clean(journalDir) != journalDir ||
		!filepath.IsAbs(catalogoDir) || filepath.Clean(catalogoDir) != catalogoDir ||
		!operacaoValidaCatalogo.MatchString(operacao) || !hashValido.MatchString(alvo) || !hashValido.MatchString(plano) {
		return Verificacao{}, errCatalogo
	}
	j, err := os.OpenRoot(journalDir)
	if err != nil {
		return Verificacao{}, errCatalogo
	}
	defer j.Close()
	c, err := os.OpenRoot(catalogoDir)
	if err != nil {
		return Verificacao{}, errCatalogo
	}
	defer c.Close()
	dir, err := j.OpenRoot(operacao)
	if err != nil {
		return Verificacao{}, errCatalogo
	}
	defer dir.Close()
	intencao, err := lerRegular(dir, "intencao.json")
	if err != nil {
		return Verificacao{}, errCatalogo
	}
	var i struct {
		Versao   int    `json:"versao"`
		Operacao string `json:"operacao"`
		Alvo     string `json:"alvo"`
		Pedido   struct {
			Acao        string `json:"acao"`
			PlanoSHA256 string `json:"planoSha256"`
		} `json:"pedido"`
	}
	if json.Unmarshal(intencao, &i) != nil || i.Versao != 1 || i.Operacao != operacao ||
		i.Alvo != alvo || i.Pedido.Acao != "backup-banco" || i.Pedido.PlanoSHA256 != plano {
		return Verificacao{}, errCatalogo
	}
	somaIntencao := sha256.Sum256(intencao)
	desfecho, err := lerRegular(dir, "desfecho.json")
	if err != nil {
		return Verificacao{}, errCatalogo
	}
	var f struct {
		Versao    int `json:"versao"`
		Evidencia struct {
			IntencaoSHA256 string `json:"intencaoSha256"`
			Desfecho       string `json:"desfecho"`
			ProvaSHA256    string `json:"provaSha256"`
		} `json:"evidencia"`
	}
	if json.Unmarshal(desfecho, &f) != nil || f.Versao != 1 ||
		f.Evidencia.IntencaoSHA256 != fmt.Sprintf("%x", somaIntencao) ||
		f.Evidencia.Desfecho != "aplicado" || !hashValido.MatchString(f.Evidencia.ProvaSHA256) {
		return Verificacao{}, errCatalogo
	}
	entradas, err := c.Stat(".")
	if err != nil {
		return Verificacao{}, errCatalogo
	}
	st, ok := entradas.Sys().(*syscall.Stat_t)
	if !ok || !entradas.IsDir() || (entradas.Mode().Perm() != 0700 && entradas.Mode().Perm() != 0750) ||
		(st.Uid != 0 && st.Uid != uint32(os.Geteuid())) {
		return Verificacao{}, errCatalogo
	}
	nomes, err := c.OpenFile(".", os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return Verificacao{}, errCatalogo
	}
	defer nomes.Close()
	lista, err := nomes.Readdirnames(-1)
	if err != nil {
		return Verificacao{}, errCatalogo
	}
	var base string
	for _, nome := range lista {
		if filepath.Ext(nome) == ".json" && len(nome) > len(".catalogo.json") &&
			nome[len(nome)-len(".catalogo.json"):] == ".catalogo.json" {
			candidato := nome[:len(nome)-len(".catalogo.json")]
			if !baseValida.MatchString(candidato) {
				continue
			}
			registro, err := lerRegistroCatalogo(c, nome, somaIntencao, f.Evidencia.ProvaSHA256, plano)
			if err != nil {
				return Verificacao{}, errCatalogo
			}
			if base != "" {
				return Verificacao{}, errCatalogo
			}
			base = candidato
			_ = registro
		}
	}
	if base == "" {
		return Verificacao{}, errCatalogo
	}
	return Verificacao{Operacao: operacao, Base: base, Plano: plano,
		Digest: f.Evidencia.ProvaSHA256}, nil
}

func lerRegistroCatalogo(c *os.Root, nome string, intencaoSHA256 [32]byte, digest, plano string) (rotina.CatalogoDropbox, error) {
	f, err := c.OpenFile(nome, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return rotina.CatalogoDropbox{}, errCatalogo
	}
	defer f.Close()
	i, err := f.Stat()
	if err != nil || !i.Mode().IsRegular() || i.Mode().Perm() != 0600 || i.Size() < 1 || i.Size() > limiteMensagem {
		return rotina.CatalogoDropbox{}, errCatalogo
	}
	b := make([]byte, i.Size())
	if _, err := io.ReadFull(f, b); err != nil {
		return rotina.CatalogoDropbox{}, errCatalogo
	}
	var registro struct {
		Versao         int                    `json:"Versao"`
		IntencaoSHA256 string                 `json:"IntencaoSHA256"`
		Catalogo       rotina.CatalogoDropbox `json:"Catalogo"`
	}
	if json.Unmarshal(b, &registro) != nil || registro.Versao != 1 ||
		registro.IntencaoSHA256 != fmt.Sprintf("%x", intencaoSHA256) ||
		!registro.Catalogo.Manifesto.Valido() || registro.Catalogo.Conjunto.Base != registro.Catalogo.Manifesto.Base ||
		!baseValida.MatchString(registro.Catalogo.Conjunto.Base) ||
		registro.Catalogo.Conjunto.ReciboSHA256 != registro.Catalogo.Manifesto.Membros[len(registro.Catalogo.Manifesto.Membros)-1].SHA256 {
		return rotina.CatalogoDropbox{}, errCatalogo
	}
	soma := sha256.Sum256(b)
	if hex.EncodeToString(soma[:]) != digest {
		return rotina.CatalogoDropbox{}, errCatalogo
	}
	_ = plano
	return registro.Catalogo, nil
}
