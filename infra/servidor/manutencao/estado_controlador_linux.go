// Lê o estado nos caminhos efetivos do perfil Compose, sem acionar o controlador legado.
package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

func estadoControlador(prefixo, alvo string) (diagnosticoEstado, int) {
	r := diagnosticoEstado{Versao: 1, Resultado: "entrada_invalida", Pendencias: []pendencia{}}
	fs, err := execucao.AbrirRaizLeitura(prefixo)
	if err != nil {
		return r, invalido
	}
	defer fs.Close()
	p, err := lerPerfilControlador(fs)
	if err != nil || p["tipo"] != "compose-host" || p["alvo"] != alvo || p["prefixo"] != prefixo ||
		(p["versao"] != json.Number("1") && p["versao"] != json.Number("2")) {
		return r, invalido
	}
	dados := filepath.Join(prefixo, "dados")
	estado, _ := p["estado"].(string)
	legado, _ := p["estadoLegado"].(string)
	if p["dados"] != dados || !diretorioDoPerfil(legado) || (estado != filepath.Join(dados, "estado") && estado != legado) {
		return r, invalido
	}

	inspecionarEstadoAtivo(estado, false, "estado_efetivo_nao_verificado", &r)
	if legado != estado {
		inspecionarEstadoAtivo(legado, true, "estado_legado_nao_verificado", &r)
	}
	return inspecionarJournal(fs, alvo, r)
}

func lerPerfilControlador(fs *os.Root) (map[string]any, error) {
	// O leitor verifica modo, dono e tipo no descritor antes de ler os bytes.
	b, err := ler(func(nome string, _ int, _ os.FileMode) (*os.File, error) {
		f, _, err := execucao.AbrirArquivoLeitura(fs, nome, nil)
		return f, err
	}, "perfil.json", limiteRegistro)
	if err != nil {
		return nil, err
	}
	return decodificar(b)
}

func diretorioDoPerfil(nome string) bool {
	return nome != "/" && filepath.IsAbs(nome) && filepath.Clean(nome) == nome && !strings.ContainsAny(nome, "\x00\r\n")
}

func inspecionarEstadoAtivo(nome string, ausentePermitido bool, motivo string, r *diagnosticoEstado) {
	fs, err := execucao.AbrirRaizLeitura(nome)
	if err != nil {
		if !ausentePermitido || !errors.Is(err, os.ErrNotExist) {
			r.Pendencias = append(r.Pendencias, pendencia{Motivo: motivo})
		}
		return
	}
	defer fs.Close()
	for _, nome := range []string{"atualizacao-em-andamento.json", "atualizacao-manual-pendente.json"} {
		if existe(fs, nome) {
			r.Pendencias = append(r.Pendencias, pendencia{Motivo: "marcador_presente_ou_ilegivel"})
		}
	}
	inspecionarFalha(fs, "falha.json", r)
}
