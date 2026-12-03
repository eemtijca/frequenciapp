// Confere o recibo e os artefatos locais sem restaurar, descifrar ou expurgar.
package diagnostico

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"regexp"
	"strings"
	"syscall"
	"time"
)

const sufixoRecibo = ".confirmado.json"

var padraoRecibo = regexp.MustCompile(`^frequenciapp-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{8}\.confirmado\.json$`)

// ReciboValido informa se o nome segue o formato de recibo aceito.
func ReciboValido(nome string) bool { return padraoRecibo.MatchString(nome) }

// EscopoBackup identifica o alvo, o banco e o schema esperados.
type EscopoBackup struct{ Alvo, Banco, Schema string }

// Backup é o resultado da conferência local de um conjunto.
type Backup struct {
	Versao          int    `json:"versao"`
	Resultado       string `json:"resultado"`
	Artefatos       int    `json:"artefatos_conferidos"`
	AutorizaMutacao bool   `json:"autoriza_mutacao"`
}

func shaHex(b []byte) string {
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}

// VerificarBackup confere o recibo e os artefatos locais de um conjunto.
func VerificarBackup(diretorio, nome, esperado string, escopo EscopoBackup) (Backup, int) {
	r := Backup{Versao: 1, Resultado: "entrada_invalida"}
	fs, err := os.OpenRoot(diretorio)
	if err != nil {
		return r, CodigoInvalido
	}
	defer fs.Close()
	r.Resultado = "recibo_divergente"
	b, err := ler(fs.OpenFile, nome, limiteRegistro)
	if err != nil || shaHex(b) != esperado {
		return r, CodigoDivergente
	}
	m, err := decodificar(b)
	if err != nil {
		return r, CodigoDivergente
	}
	a, err := artefatosRecibo(m, strings.TrimSuffix(nome, sufixoRecibo))
	if err != nil {
		return r, CodigoDivergente
	}
	e, ok := m["escopo"].(map[string]any)
	if !ok || e["tipo"] != "schema" || e["alvo"] != escopo.Alvo || e["banco"] != escopo.Banco || e["schema"] != escopo.Schema {
		r.Resultado = "escopo_divergente"
		return r, CodigoDivergente
	}
	r.Resultado = "artefato_divergente"
	for _, nome := range []string{a.dump, a.ambiente} {
		h, existe := a.hashes[nome]
		if !existe {
			continue
		}
		if err := verificarArtefato(fs, nome, h); err != nil {
			return r, CodigoDivergente
		}
		r.Artefatos++
		b, err := ler(fs.OpenFile, nome+".sha256", 1024)
		if err != nil || string(b) != h+"  "+nome+"\n" || shaHex(b) != a.hashes[nome+".sha256"] {
			return r, CodigoDivergente
		}
		r.Artefatos++
	}
	r.Resultado = "artefatos_locais_integros"
	return r, 0
}

type artefatosBackup struct {
	dump, ambiente string
	hashes         map[string]string
}

func artefatosRecibo(m map[string]any, base string) (artefatosBackup, error) {
	var a artefatosBackup
	c, _ := m["criptografia"].(string)
	if m["versao"] != json.Number("1") || m["base"] != base || (c != "gpg" && c != "age") {
		return a, errEntrada
	}
	em, _ := m["em"].(string)
	if _, err := time.Parse(time.RFC3339Nano, em); err != nil {
		return a, errEntrada
	}
	et, ok := m["etapas"].(map[string]any)
	if !ok || et["local"] != true || et["recuperacaoExercitada"] != false {
		return a, errEntrada
	}
	remotoVerificado, ok := et["remotoVerificado"].(bool)
	destino, destinoOK := m["remoto"].(string)
	destinatario, destinatarioOK := m["destinatario"].(string)
	if !ok || !destinoOK || (remotoVerificado && destino == "") || !destinatarioOK || destinatario == "" {
		return a, errEntrada
	}
	lista, ok := m["artefatos"].([]any)
	if !ok || (len(lista) != 2 && len(lista) != 4) {
		return a, errEntrada
	}
	a = artefatosBackup{dump: base + ".dump." + c, ambiente: base + "-ambiente.env." + c, hashes: map[string]string{}}
	for _, v := range lista {
		m, ok := v.(map[string]any)
		if !ok {
			return a, errEntrada
		}
		n, _ := m["nome"].(string)
		h, _ := m["sha256"].(string)
		if (n != a.dump && n != a.dump+".sha256" && n != a.ambiente && n != a.ambiente+".sha256") || !HashValido(h) || a.hashes[n] != "" {
			return a, errEntrada
		}
		a.hashes[n] = h
	}
	if a.hashes[a.dump] == "" || a.hashes[a.dump+".sha256"] == "" {
		return a, errEntrada
	}
	return a, nil
}

func verificarArtefato(fs *os.Root, nome, esperado string) error {
	f, err := fs.OpenFile(nome, os.O_RDONLY|syscall.O_NONBLOCK|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() <= 0 {
		return errEntrada
	}
	h := sha256.New()
	if _, err = io.CopyN(h, f, info.Size()); err != nil {
		return err
	}
	var extra [1]byte
	if n, err := f.Read(extra[:]); n != 0 || err != io.EOF || hex.EncodeToString(h.Sum(nil)) != esperado {
		return errEntrada
	}
	return nil
}
