// Vincula a cifra age ao pin do destinatário e confere a identidade antes da decifra.
package copia

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"syscall"
)

// ConfiguracaoAge exige caminhos absolutos para o binário age e o arquivo de
// um único destinatário X25519 nativo. Linhas vazias e comentários são aceitos;
// o pin cobre todos os bytes do arquivo. Só a restauração usa BinarioKeygen
// (age-keygen) e Identidade, que deve estar em diretório 0700 e ter modo 0400
// ou 0600. Nenhuma chave privada precisa estar disponível para gerar backup.
type ConfiguracaoAge struct {
	Binario, BinarioKeygen, Destinatarios, Identidade string
}

const limiteMaterialAge = 4 << 10

var (
	padraoDestinatarioAge = regexp.MustCompile(`^age1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{58}$`)
	padraoIdentidadeAge   = regexp.MustCompile(`^AGE-SECRET-KEY-1[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{58}$`)
)

func lerMaterialAge(caminho string, privado bool) ([]byte, error) {
	falha := errors.New("Arquivo de chave age ausente ou sem proteção comprovada.")
	if !caminhoAbsoluto(caminho) || (privado && !diretorioPrivado(filepath.Dir(caminho))) {
		return nil, falha
	}
	f, err := os.OpenFile(caminho, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, falha
	}
	defer f.Close()
	i, err := f.Stat()
	if err != nil || !i.Mode().IsRegular() || !donoAtual(i) || i.Size() <= 0 || i.Size() > limiteMaterialAge {
		return nil, falha
	}
	modo := i.Mode().Perm()
	if modo&0022 != 0 || (privado && modo != 0400 && modo != 0600) {
		return nil, falha
	}
	b, err := io.ReadAll(io.LimitReader(f, limiteMaterialAge+1))
	if err != nil || len(b) > limiteMaterialAge {
		return nil, falha
	}
	return b, nil
}

func unicaChaveAge(b []byte, formato *regexp.Regexp) []byte {
	var chave []byte
	for l := range bytes.SplitSeq(b, []byte{'\n'}) {
		l = bytes.TrimSpace(l)
		if len(l) == 0 || l[0] == '#' {
			continue
		}
		if chave != nil || !formato.Match(l) {
			return nil
		}
		chave = l
	}
	return chave
}

func (a ConfiguracaoAge) destinatario(pin string) (string, error) {
	b, err := lerMaterialAge(a.Destinatarios, false)
	if err != nil {
		return "", err
	}
	defer clear(b)
	if hash(b) != pin {
		return "", errors.New("Arquivo de destinatário age diverge do SHA-256 independente.")
	}
	chave := unicaChaveAge(b, padraoDestinatarioAge)
	if chave == nil {
		return "", errors.New("Esperado um único destinatário age X25519 nativo.")
	}
	// O binário recebe somente a chave pública dos bytes já verificados.
	return string(chave), nil
}

func (a ConfiguracaoAge) decifrar(ctx context.Context, pin string, entrada io.Reader, saida io.Writer) error {
	falha := errors.New("Identidade age X25519 não comprovada para o destinatário fixado.")
	if !caminhoAbsoluto(a.BinarioKeygen) {
		return falha
	}
	destinatario, err := a.destinatario(pin)
	if err != nil {
		return err
	}
	b, err := lerMaterialAge(a.Identidade, true)
	if err != nil {
		return err
	}
	defer clear(b)
	chave := unicaChaveAge(b, padraoIdentidadeAge)
	if chave == nil {
		return falha
	}
	identidade := make([]byte, len(chave)+1)
	copy(identidade, chave)
	identidade[len(chave)] = '\n'
	defer clear(identidade)
	derivar := comando(ctx, a.BinarioKeygen, "-y")
	derivar.Stdin = bytes.NewReader(identidade)
	var pub bytes.Buffer
	derivar.Stdout = &escritaLimitada{w: &pub, restante: 128}
	if derivar.Run() != nil || !bytes.Equal(pub.Bytes(), []byte(destinatario+"\n")) {
		return falha
	}

	// A mesma identidade atestada, de uma única linha curta, cabe no pipe
	// sem leitor concorrente. Não reabrimos o caminho e não criamos arquivo.
	leitura, escrita, err := os.Pipe()
	if err != nil {
		return falha
	}
	defer leitura.Close()
	_, escreveu := escrita.Write(identidade)
	fechou := escrita.Close()
	if escreveu != nil || fechou != nil {
		return falha
	}
	cmd := comando(ctx, a.Binario, "--decrypt", "--identity", "/proc/self/fd/3")
	cmd.ExtraFiles = []*os.File{leitura}
	cmd.Stdin, cmd.Stdout = entrada, saida
	if cmd.Run() != nil {
		return errors.New("A cifra age não pôde ser autenticada e decifrada.")
	}
	return nil
}
