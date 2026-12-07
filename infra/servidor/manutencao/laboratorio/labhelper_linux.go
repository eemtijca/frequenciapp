// Helper sintético para qualificar socket activation, Type=notify e FDSTORE.
package main

import (
	"encoding/json"
	"fmt"
	"net"
	"os"
	"strconv"
	"strings"
	"syscall"
	"time"
)

func main() {
	if len(os.Args) != 2 {
		os.Exit(2)
	}
	switch os.Args[1] {
	case "socket":
		socket()
	case "notify":
		notify()
	case "fdstore":
		fdstore()
	case "opener":
		opener()
	case "isolation":
		isolation()
	default:
		os.Exit(2)
	}
}

func socket() {
	if os.Getenv("LISTEN_PID") != strconv.Itoa(os.Getpid()) || os.Getenv("LISTEN_FDS") != "1" ||
		os.Getenv("LISTEN_FDNAMES") != "lab" {
		os.Exit(3)
	}
	f := os.NewFile(3, "lab")
	i, err := f.Stat()
	if err != nil || i.Mode()&os.ModeSocket == 0 {
		os.Exit(4)
	}
	_ = os.WriteFile("/run/lab/socket-ok", []byte("ok\n"), 0644)
	for {
		time.Sleep(time.Hour)
	}
}

func notify() {
	_ = os.WriteFile("/run/lab/notify-started", []byte("started\n"), 0644)
	time.Sleep(2 * time.Second)
	if err := sdNotify("READY=1\nSTATUS=notify pronto\n", nil); err != nil {
		os.Exit(3)
	}
	_ = os.WriteFile("/run/lab/notify-ready", []byte("ready\n"), 0644)
	for {
		time.Sleep(time.Hour)
	}
}

func fdstore() {
	if os.Getenv("LISTEN_PID") == strconv.Itoa(os.Getpid()) && os.Getenv("LISTEN_FDS") == "1" &&
		os.Getenv("FDSTORE") != "" {
		f := os.NewFile(3, "lab")
		i, err := f.Stat()
		st, ok := i.Sys().(*syscall.Stat_t)
		if err != nil || !ok || os.Getenv("LISTEN_FDNAMES") != "lab" {
			os.Exit(3)
		}
		b, _ := json.Marshal(map[string]any{"herdado": true, "dev": st.Dev, "ino": st.Ino, "modo": st.Mode})
		_ = os.WriteFile("/run/lab/fdstore-herdado.json", b, 0644)
		_ = sdNotify("READY=1\nSTATUS=fdstore herdado\n", nil)
		for {
			time.Sleep(time.Hour)
		}
	}
	f, err := os.OpenFile("/run/lab/lock", os.O_RDWR|os.O_CREATE, 0640)
	if err != nil {
		os.Exit(3)
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		os.Exit(4)
	}
	i, _ := f.Stat()
	st, _ := i.Sys().(*syscall.Stat_t)
	b, _ := json.Marshal(map[string]any{"herdado": false, "dev": st.Dev, "ino": st.Ino, "modo": st.Mode})
	_ = os.WriteFile("/run/lab/fdstore-primeiro.json", b, 0644)
	if err := sdNotify("READY=1\nFDSTORE=1\nFDNAME=lab\nSTATUS=fdstore armazenado\n", f); err != nil {
		os.Exit(5)
	}
	for {
		time.Sleep(time.Hour)
	}
}

func isolation() {
	resultado := map[string]any{}
	_, err := os.OpenFile("/etc/labhelper-test", os.O_WRONLY|os.O_CREATE, 0600)
	resultado["protect_system"] = err != nil
	_ = os.Remove("/etc/labhelper-test")
	err = os.WriteFile("/run/lab/isolation-ok", []byte("ok\n"), 0644)
	resultado["read_write_paths"] = err == nil
	fd, err := syscall.Socket(syscall.AF_INET, syscall.SOCK_STREAM, 0)
	resultado["restrict_af_inet"] = err != nil
	if err == nil {
		_ = syscall.Close(fd)
	}
	b, _ := os.ReadFile("/proc/self/status")
	for _, linha := range strings.Split(string(b), "\n") {
		if strings.HasPrefix(linha, "CapBnd:") || strings.HasPrefix(linha, "CapEff:") || strings.HasPrefix(linha, "NoNewPrivs:") {
			resultado[linha[:strings.Index(linha, ":")]] = strings.TrimSpace(linha[strings.Index(linha, ":")+1:])
		}
	}
	out, _ := json.Marshal(resultado)
	_ = os.WriteFile("/run/lab/isolation.json", out, 0644)
}

func opener() {
	f, err := os.OpenFile("/run/lab/lock", os.O_RDONLY, 0)
	if err != nil {
		os.Exit(2)
	}
	defer f.Close()
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		fmt.Println("bloqueado")
		os.Exit(1)
	}
	fmt.Println("adquirido")
	_ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
}

func sdNotify(message string, fd *os.File) error {
	socket := os.Getenv("NOTIFY_SOCKET")
	if socket == "" {
		return fmt.Errorf("NOTIFY_SOCKET ausente")
	}
	c, err := net.DialUnix("unixgram", nil, &net.UnixAddr{Name: socket, Net: "unixgram"})
	if err != nil {
		return err
	}
	defer c.Close()
	if fd == nil {
		_, err = c.Write([]byte(message))
		return err
	}
	raw, err := c.SyscallConn()
	if err != nil {
		return err
	}
	var sendErr error
	if err := raw.Write(func(fdRaw uintptr) bool {
		sendErr = syscall.Sendmsg(int(fdRaw), []byte(message), syscall.UnixRights(int(fd.Fd())), nil, 0)
		return sendErr != syscall.EAGAIN
	}); err != nil {
		return err
	}
	if sendErr != nil {
		return sendErr
	}
	return nil
}
