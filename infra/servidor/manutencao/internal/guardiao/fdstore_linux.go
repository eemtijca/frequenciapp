// Prova pelo D-Bus do gerenciador que o descritor foi realmente retido.
package guardiao

import (
	"context"
	"encoding/json"
	"os/exec"
	"strings"
	"syscall"
	"time"
)

const busctl = "/usr/bin/busctl"

type fdStoreEntry struct {
	Nome     string
	Modo     uint32
	MajorDev uint64
	MinorDev uint64
	Inode    uint64
}

func (s *Servidor) provarRetencao() error {
	fim := time.Now().Add(5 * time.Second)
	for {
		if err := s.provarRetencaoUma(); err == nil {
			return nil
		}
		if time.Now().After(fim) {
			return ErrGuardiao
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func (s *Servidor) provarRetencaoUma() error {
	if s == nil || s.trava == nil || s.cfg.Unidade == "" {
		return ErrGuardiao
	}
	i, err := s.trava.Stat()
	if err != nil {
		return ErrGuardiao
	}
	st, ok := i.Sys().(*syscall.Stat_t)
	if !ok {
		return ErrGuardiao
	}
	ctx, cancelar := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancelar()
	caminho, err := caminhoUnidade(ctx, s.cfg.Unidade)
	if err != nil {
		return ErrGuardiao
	}
	cmd := exec.CommandContext(ctx, busctl, "--json=short", "call", "org.freedesktop.systemd1", caminho,
		"org.freedesktop.systemd1.Service", "DumpFileDescriptorStore")
	cmd.Env = []string{"PATH=/usr/bin:/bin", "LC_ALL=C"}
	saida, err := cmd.Output()
	if err != nil {
		return ErrGuardiao
	}
	var resposta struct {
		Type string            `json:"type"`
		Data []json.RawMessage `json:"data"`
	}
	if json.Unmarshal(saida, &resposta) != nil || resposta.Type != "a(suuutuusu)" || len(resposta.Data) != 1 {
		return ErrGuardiao
	}
	entrada, err := decodificarEntrada(resposta.Data[0])
	if err != nil || entrada.Nome != "trava" || entrada.Modo != uint32(st.Mode) ||
		entrada.MajorDev != major(st.Dev) || entrada.MinorDev != minor(st.Dev) || entrada.Inode != st.Ino {
		return ErrGuardiao
	}
	return nil
}

func caminhoUnidade(ctx context.Context, unidade string) (string, error) {
	if unidade == "" || strings.ContainsAny(unidade, "/\x00") {
		return "", ErrGuardiao
	}
	cmd := exec.CommandContext(ctx, busctl, "--json=short", "call", "org.freedesktop.systemd1",
		"/org/freedesktop/systemd1", "org.freedesktop.systemd1.Manager", "GetUnit", "s", unidade)
	cmd.Env = []string{"PATH=/usr/bin:/bin", "LC_ALL=C"}
	saida, err := cmd.Output()
	if err != nil {
		return "", ErrGuardiao
	}
	var resposta struct {
		Type string   `json:"type"`
		Data []string `json:"data"`
	}
	if json.Unmarshal(saida, &resposta) != nil || resposta.Type != "o" || len(resposta.Data) != 1 {
		return "", ErrGuardiao
	}
	return resposta.Data[0], nil
}

func decodificarEntrada(raw json.RawMessage) (fdStoreEntry, error) {
	var campos []json.RawMessage
	if json.Unmarshal(raw, &campos) != nil || len(campos) != 9 {
		return fdStoreEntry{}, ErrGuardiao
	}
	var nome, caminho string
	var modo, majDev, minDev, inode, majRdev, minRdev, flags uint64
	for i, destino := range []any{&nome, &modo, &majDev, &minDev, &inode, &majRdev, &minRdev, &caminho, &flags} {
		if json.Unmarshal(campos[i], destino) != nil {
			return fdStoreEntry{}, ErrGuardiao
		}
	}
	if majRdev != 0 || minRdev != 0 {
		return fdStoreEntry{}, ErrGuardiao
	}
	return fdStoreEntry{Nome: nome, Modo: uint32(modo), MajorDev: majDev, MinorDev: minDev, Inode: inode}, nil
}
