// Confere a integridade e a composição de um pin legado em um retrato exportado.
package diagnostico

import (
	"encoding/json"
	"os"
	"path"
	"strings"
)

// conferirPinSePresente valida o pin quando a ação o possui. Ações sem pin
// continuam aceitas; a atualização exige o pin no chamador.
func conferirPinSePresente(dados *os.Root, operacao, alvo string) error {
	if !existe(dados, "pins") {
		return nil
	}
	pins, err := abrirPasta(dados, "pins")
	if err != nil {
		return err
	}
	defer pins.Close()
	if !existe(pins, operacao) {
		return nil
	}
	return conferirPin(dados, operacao, alvo)
}

func conferirPin(dados *os.Root, operacao, alvo string) error {
	pins, err := abrirPasta(dados, "pins")
	if err != nil {
		return err
	}
	defer pins.Close()
	fs, err := abrirPasta(pins, operacao)
	if err != nil {
		return err
	}
	defer fs.Close()
	pin, _, err := registro(fs, "pin.json")
	if err != nil || pin["versao"] != json.Number("1") || pin["alvo"] != alvo || pin["operacao"] != operacao {
		return errEntrada
	}
	lista, ok := pin["arquivos"].([]any)
	if !ok || (len(lista) != 4 && len(lista) != 6) {
		return errEntrada
	}
	arquivos := make(map[string]string, len(lista))
	for _, v := range lista {
		a, ok := v.(map[string]any)
		if !ok {
			return errEntrada
		}
		nome, _ := a["nome"].(string)
		hash, _ := a["sha256"].(string)
		if nome == "" || nome == "." || nome == ".." || nome != path.Base(nome) || !HashValido(hash) || arquivos[nome] != "" {
			return errEntrada
		}
		arquivos[nome] = hash
	}
	ponteiro, bytes, err := registro(fs, "ponteiro.json")
	if err != nil || arquivos["ponteiro.json"] != shaHex(bytes) {
		return errEntrada
	}
	nomeRecibo, _ := ponteiro["recibo"].(string)
	if !padraoRecibo.MatchString(nomeRecibo) {
		return errEntrada
	}
	r, bytes, err := registro(fs, nomeRecibo)
	if err != nil || arquivos[nomeRecibo] != shaHex(bytes) {
		return errEntrada
	}
	escopo, ok := r["escopo"].(map[string]any)
	if !ok || escopo["tipo"] != "schema" || escopo["alvo"] != alvo {
		return errEntrada
	}
	artefatos, err := artefatosRecibo(r, strings.TrimSuffix(nomeRecibo, sufixoRecibo))
	if err != nil || len(artefatos.hashes)+2 != len(arquivos) || ponteiro["arquivo"] != artefatos.dump || ponteiro["sha256"] != artefatos.hashes[artefatos.dump] {
		return errEntrada
	}
	for _, nome := range []string{artefatos.dump, artefatos.ambiente} {
		hash, existe := artefatos.hashes[nome]
		if !existe {
			continue
		}
		sidecar := nome + ".sha256"
		bytes, err := ler(fs.OpenFile, sidecar, 1024)
		if err != nil || string(bytes) != hash+"  "+nome+"\n" || shaHex(bytes) != artefatos.hashes[sidecar] || arquivos[sidecar] != artefatos.hashes[sidecar] || arquivos[nome] != hash {
			return errEntrada
		}
		if err = verificarArtefato(fs, nome, hash); err != nil {
			return errEntrada
		}
	}
	return nil
}
