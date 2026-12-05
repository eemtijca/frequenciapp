// Materializa uma cópia conferida em estágio privado, sem restaurar o banco.
package espelho

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// Baixar só entrega o caminho do estágio depois de conferir todos os bytes.
// Os membros ficam no subdiretório Base, no formato de entrada da cópia local.
// O chamador mantém a custódia e é responsável por remover o estágio entregue.
func (l *Local) Baixar(ctx context.Context, diretorioEstagio string, m Manifesto) (string, error) {
	membros, err := l.exigirEscopo(m)
	if err != nil {
		return "", err
	}
	if strings.HasPrefix(diretorioEstagio, l.destino+"/") {
		return "", erroEscopo
	}
	pai, id, err := abrirDiretorio(diretorioEstagio)
	if err != nil {
		return "", err
	}
	defer pai.Close()
	if os.SameFile(l.identidade, id) {
		return "", erroEscopo
	}
	ctx, cancelar := context.WithTimeout(ctx, prazo)
	defer cancelar()
	if err := ctx.Err(); err != nil {
		return "", err
	}
	nome, estagio, err := novoEstagio(pai)
	if err != nil {
		return "", err
	}
	entregue := false
	defer func() {
		_ = estagio.Close()
		if !entregue {
			_ = pai.RemoveAll(nome)
		}
	}()
	if err := estagio.Mkdir(m.Base, 0700); err != nil {
		return "", erroEstagio
	}
	conjunto, err := estagio.OpenRoot(m.Base)
	if err != nil {
		return "", erroEstagio
	}
	defer conjunto.Close()
	for _, membro := range membros {
		if err := l.copiar(ctx, l.raiz, conjunto, membro); err != nil {
			return "", fmt.Errorf("Download: %s: %w", membro.Nome, err)
		}
	}
	if sincronizar(conjunto) != nil || sincronizar(estagio) != nil || sincronizar(pai) != nil {
		return "", erroEstagio
	}
	if !l.destinoAtual() || !mesmoDiretorio(diretorioEstagio, id) {
		return "", erroEscopo
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	entregue = true
	return filepath.Join(diretorioEstagio, nome), nil
}
