// Inclui, quando solicitado, a cifra do arquivo de ambiente no conjunto local.
package copia

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/limites"
)

const limiteAmbiente = limites.Ambiente
const limiteAmbienteCifrado = limites.AmbienteCifrado

// GerarComAmbiente inclui o arquivo explícito sob a mesma trava e com a mesma
// cifra e destinatário do dump. O chamador controla o caminho do arquivo e seus
// diretórios; o arquivo precisa ser privado, regular, não vazio e estável.
func (m Motor) GerarComAmbiente(ctx context.Context, origem Banco, schema, diretorio, chave, ambiente string) (Conjunto, error) {
	if !caminhoAbsoluto(ambiente) {
		return Conjunto{}, errAmbiente
	}
	raiz, trava, err := sobTrava(diretorio)
	if err != nil {
		return Conjunto{}, err
	}
	s := &Sessao{raiz: raiz, trava: trava, estado: &sessaoValidade{ativa: true}, dona: true}
	defer s.Fechar()
	return m.gerarComRaiz(ctx, origem, schema, diretorio, chave, ambiente, s.raiz, nil)
}

var errAmbiente = errors.New("Arquivo de ambiente privado ausente, inválido ou alterado.")

func nomeAmbiente(base, cifra string) string { return base + "-ambiente.env." + cifra }

func abrirAmbiente(caminho string) (*os.File, error) {
	pai := filepath.Dir(caminho)
	if !diretorioPrivado(pai) {
		return nil, errAmbiente
	}
	raiz, err := os.OpenRoot(pai)
	if err != nil {
		return nil, errAmbiente
	}
	defer raiz.Close()
	if i, err := raiz.Stat("."); err != nil || i.Mode().Perm() != 0700 || !donoAtual(i) {
		return nil, errAmbiente
	}
	f, err := abrirArtefato(raiz, filepath.Base(caminho), limiteAmbienteCifrado)
	if err != nil {
		return nil, errAmbiente
	}
	return f, nil
}

func (m Motor) cifrarAmbiente(ctx context.Context, raiz *os.Root, etapa, nome, destinatario string, fonte *os.File) (string, error) {
	antes, err := fonte.Stat()
	if err != nil || antes.Size() <= 0 || antes.Size() > limiteAmbiente || antes.Mode().Perm() != 0600 {
		return "", errAmbiente
	}
	falha := errors.New("Não foi possível cifrar e persistir o ambiente.")
	f, err := raiz.OpenFile(filepath.Join(etapa, nome), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return "", falha
	}
	soma := sha256.New()
	entrada := &io.LimitedReader{R: fonte, N: limiteAmbiente + 1}
	saida := &escritaLimitada{w: io.MultiWriter(f, soma), restante: limiteAmbienteCifrado}
	cmd := m.cifrador(ctx, destinatario)
	cmd.Stdin, cmd.Stdout = entrada, saida
	cifrou := cmd.Run()
	sinc, fechou := f.Sync(), f.Close()
	if cifrou != nil || sinc != nil || fechou != nil || saida.restante == limiteAmbienteCifrado {
		return "", falha
	}
	depois, err := fonte.Stat()
	if err != nil || depois.Mode() != antes.Mode() || depois.Size() != antes.Size() || !depois.ModTime().Equal(antes.ModTime()) ||
		entrada.N == 0 || limiteAmbiente+1-entrada.N != antes.Size() {
		return "", errAmbiente
	}
	return fmt.Sprintf("%x", soma.Sum(nil)), nil
}
