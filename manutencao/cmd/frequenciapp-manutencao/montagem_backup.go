// Confere a montagem opt-in e fixa o diretório efetivo do backup por descritor.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/bits"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode"
)

type montagemBackup struct {
	Diretorio string `json:"diretorio"`
	UUID      string `json:"uuid"`
}

func (c *config) validarCaminhosMontagemBackup() error {
	m := c.MontagemBackup
	if !filepath.IsAbs(m.Diretorio) || filepath.Clean(m.Diretorio) != m.Diretorio ||
		m.Diretorio == "/" || strings.ContainsAny(m.Diretorio, "\r\n\x00") {
		return novaFalha(codigoUso, "configuracao_invalida", "montagemBackup.diretorio precisa ser um caminho absoluto e canônico, diferente da raiz.")
	}
	if m.UUID == "" || strings.ContainsFunc(m.UUID, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }) {
		return novaFalha(codigoUso, "configuracao_invalida", "montagemBackup.uuid precisa informar o UUID do sistema de arquivos, sem espaços.")
	}
	if !filepath.IsAbs(c.DiretorioBackup) || strings.ContainsAny(c.DiretorioBackup, "\r\n\x00") {
		return novaFalha(codigoUso, "configuracao_invalida", "diretorioBackup precisa ser um caminho absoluto.")
	}
	c.DiretorioBackup = filepath.Clean(c.DiretorioBackup)
	relativo, err := filepath.Rel(m.Diretorio, c.DiretorioBackup)
	if err != nil || relativo == ".." || strings.HasPrefix(relativo, "../") {
		return novaFalha(codigoUso, "configuracao_invalida", "diretorioBackup precisa ficar na árvore de montagemBackup.diretorio.")
	}
	return nil
}

func falhaMontagemBackup(motivo, mensagem string) *falha {
	return falhaComDica(codigoRecusa, motivo, mensagem, "Confira a montagem e o UUID do sistema de arquivos antes de repetir.")
}

func montagemBackupAusente() *falha {
	return falhaMontagemBackup("montagem_backup_ausente", "O ponto de montagem configurado para o backup não está montado.")
}

func montagemBackupAlterada() *falha {
	return falhaMontagemBackup("montagem_backup_alterada", "O destino do backup mudou durante a operação.")
}

func falhaConsultaMontagemBackup() *falha {
	return falhaComDica(codigoOperacional, "falha_consulta_montagem_backup", "Não foi possível conferir a montagem do backup no Linux.", "Confira se findmnt e /proc estão disponíveis e acessíveis.")
}

func (m *montagemBackup) consultar(ctx context.Context, ex Executor) (int, error) {
	ctx, cancelar := context.WithTimeout(ctx, 5*time.Second)
	defer cancelar()
	saida, diagnostico := bufferLimitado{limite: 1 << 20}, bufferLimitado{limite: 4096}
	err := ex.Executar(ctx, Comando{
		Nome: "/usr/bin/findmnt",
		Args: []string{"--kernel", "--list", "--json", "--notruncate",
			"--output", "TARGET,UUID,ID", "--mountpoint", m.Diretorio},
		Env: []string{"LC_ALL=C"}, Stdout: &saida, Stderr: &diagnostico, SemTerminal: true,
	})
	if ctx.Err() != nil || saida.excedeu || diagnostico.excedeu || diagnostico.buffer.Len() != 0 {
		return 0, falhaConsultaMontagemBackup()
	}
	if err != nil {
		var status *exec.ExitError
		if errors.As(err, &status) && status.ExitCode() == 1 && saida.buffer.Len() == 0 {
			return 0, montagemBackupAusente()
		}
		return 0, falhaConsultaMontagemBackup()
	}
	var tabela struct {
		Montagens []struct {
			Diretorio string      `json:"target"`
			UUID      string      `json:"uuid"`
			ID        json.Number `json:"id"`
		} `json:"filesystems"`
	}
	if json.Unmarshal(saida.buffer.Bytes(), &tabela) != nil || tabela.Montagens == nil {
		return 0, falhaConsultaMontagemBackup()
	}
	if len(tabela.Montagens) == 0 {
		return 0, montagemBackupAusente()
	}
	if len(tabela.Montagens) > 1 {
		return 0, falhaMontagemBackup("montagem_backup_ambigua", "Mais de uma montagem foi encontrada no ponto configurado para o backup.")
	}
	montagem := tabela.Montagens[0]
	if montagem.Diretorio != m.Diretorio {
		return 0, montagemBackupAusente()
	}
	id, err := strconv.Atoi(string(montagem.ID))
	if err != nil || id <= 0 {
		return 0, falhaConsultaMontagemBackup()
	}
	// O utilitário informa o UUID do filesystem no registro da montagem exata.
	// O formato e a caixa dos dígitos podem depender do tipo de filesystem.
	if montagem.UUID != m.UUID {
		return 0, falhaMontagemBackup("montagem_backup_uuid_divergente", "O sistema de arquivos da montagem de backup não confirmou o UUID configurado.")
	}
	return id, nil
}

type diretorioBackupMontado struct {
	arquivo *os.File
	info    os.FileInfo
	id      int
}

func (d *diretorioBackupMontado) caminhoLocal(semGuarda string) string {
	if d == nil {
		return semGuarda
	}
	return fmt.Sprintf("/proc/self/fd/%d", d.arquivo.Fd())
}

func (d *diretorioBackupMontado) fechar() {
	if d != nil {
		_ = d.arquivo.Close()
	}
}

func idMontagemDescritor(arquivo *os.File) int {
	dados, err := os.ReadFile(fmt.Sprintf("/proc/self/fdinfo/%d", arquivo.Fd()))
	if err != nil {
		return 0
	}
	for linha := range strings.SplitSeq(string(dados), "\n") {
		if campo, ok := strings.CutPrefix(linha, "mnt_id:"); ok {
			id, err := strconv.Atoi(strings.TrimSpace(campo))
			if err == nil && id > 0 {
				return id
			}
			break
		}
	}
	return 0
}

func (c *config) abrirBackupMontado(ctx context.Context, ex Executor) (montado *diretorioBackupMontado, err error) {
	if c.MontagemBackup == nil {
		return nil, nil
	}
	_, err = exigirDiretorioCanonico("diretorioBackup", c.DiretorioBackup, true)
	if err != nil && !os.IsNotExist(err) {
		return nil, err
	}
	var arquivo *os.File
	if err == nil {
		arquivo, _ = os.OpenFile(c.DiretorioBackup, os.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW, 0)
	}
	if arquivo != nil {
		defer func() {
			if montado == nil {
				_ = arquivo.Close()
			}
		}()
	}
	// Abre antes de consultar a tabela: o descritor mantém o ID reservado
	// enquanto a identidade é conferida, mesmo depois de um desmonte.
	id, err := c.MontagemBackup.consultar(ctx, ex)
	if err != nil {
		return nil, err
	}
	if arquivo != nil {
		info, err := arquivo.Stat()
		idAberto := idMontagemDescritor(arquivo)
		if err != nil || idAberto == 0 {
			return nil, falhaConsultaMontagemBackup()
		}
		if info.Mode().Perm()&0o022 == 0 && idAberto == id {
			// Não aceite uma troca ocorrida enquanto findmnt estava em voo,
			// inclusive se o novo diretório tiver o mesmo UUID e ID da montagem.
			if _, err := exigirDiretorioCanonico("diretorioBackup", c.DiretorioBackup, true); err != nil {
				return nil, montagemBackupAlterada()
			}
			atual, err := os.OpenFile(c.DiretorioBackup, os.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW, 0)
			if err != nil {
				return nil, montagemBackupAlterada()
			}
			defer atual.Close()
			infoAtual, err := atual.Stat()
			idAtual := idMontagemDescritor(atual)
			if err != nil || idAtual == 0 {
				return nil, falhaConsultaMontagemBackup()
			}
			if idAtual != id || !os.SameFile(info, infoAtual) || infoAtual.Mode().Perm()&0o022 != 0 {
				return nil, montagemBackupAlterada()
			}
			return &diretorioBackupMontado{arquivo: arquivo, info: info, id: id}, nil
		}
	}
	return nil, falhaMontagemBackup("montagem_backup_destino_divergente", "Não foi possível abrir diretorioBackup na montagem de backup esperada.")
}

func (c *config) conferirMontagemBackup(ctx context.Context, ex Executor, anterior *diretorioBackupMontado) error {
	atual, err := c.abrirBackupMontado(ctx, ex)
	if err != nil || atual == nil {
		return err
	}
	defer atual.fechar()
	if anterior == nil || atual.id != anterior.id || !os.SameFile(atual.info, anterior.info) {
		return montagemBackupAlterada()
	}
	return nil
}

func (c *config) abrirBackupParaEfeito(ctx context.Context, ex Executor) (*diretorioBackupMontado, error) {
	montado, err := c.abrirBackupMontado(ctx, ex)
	if err != nil {
		return nil, err
	}
	if err := c.conferirCapacidadeBackup(montado); err != nil {
		montado.fechar()
		return nil, err
	}
	return montado, nil
}

func (c *config) conferirBackupParaEfeito(ctx context.Context, ex Executor, montado *diretorioBackupMontado) error {
	if err := c.conferirMontagemBackup(ctx, ex, montado); err != nil {
		return err
	}
	return c.conferirCapacidadeBackup(montado)
}

func (c *config) conferirCapacidadeBackup(montado *diretorioBackupMontado) error {
	if montado == nil {
		return nil // Mantém o comportamento sem o opt-in da montagem.
	}
	const chave = "BACKUP_ESPACO_MINIMO_MB"
	valores := make(map[string]string, 1)
	for _, arquivo := range []string{c.ArquivoEnvCompose, c.ArquivoEnvOperacao} {
		if err := lerSeletoresLauncher(arquivo, valores, chave); err != nil {
			return novaFalha(codigoUso, "configuracao_invalida", "Não foi possível ler a reserva de espaço do backup nos env-files.")
		}
	}
	valor := valores[chave]
	if valor == "" {
		valor = "512" // Mesma reserva padrão do backup legado (MiB).
	}
	minimo, err := strconv.ParseUint(valor, 10, 64)
	if err != nil {
		return novaFalha(codigoUso, "configuracao_invalida", "BACKUP_ESPACO_MINIMO_MB precisa ser um inteiro não negativo.")
	}
	var sistema syscall.Statfs_t
	if err := syscall.Fstatfs(int(montado.arquivo.Fd()), &sistema); err != nil {
		return novaFalha(codigoOperacional, "falha_consulta_capacidade_backup", "Não foi possível medir a capacidade no sistema de arquivos do backup.")
	}
	bloco := sistema.Frsize
	if bloco == 0 {
		bloco = sistema.Bsize
	}
	if bloco <= 0 {
		return novaFalha(codigoOperacional, "falha_consulta_capacidade_backup", "O tamanho do bloco do sistema de arquivos do backup é inválido.")
	}
	const stReadOnly = 1 // ST_RDONLY no Linux.
	if sistema.Flags&stReadOnly != 0 {
		return falhaMontagemBackup("montagem_backup_somente_leitura", "O sistema de arquivos do backup está somente para leitura.")
	}
	// Compara bytes disponíveis ao usuário, sem blocos reservados e sem
	// overflow, no descritor conferido. Não é uma previsão do tamanho do dump.
	livreHi, livreLo := bits.Mul64(sistema.Bavail, uint64(bloco))
	minHi, minLo := bits.Mul64(minimo, 1<<20)
	if livreHi < minHi || (livreHi == minHi && livreLo < minLo) {
		return falhaComDica(codigoRecusa, "espaco_backup_insuficiente", "O sistema de arquivos do backup não tem a reserva de espaço exigida.", "Confira a capacidade da montagem e BACKUP_ESPACO_MINIMO_MB antes de repetir.")
	}
	return nil
}
