// Exercita o pin administrativo contra dois sockets privados de um PostgreSQL real.

//go:build migrador_pg17

package migrador_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observacao"
)

func TestDestinoPinadoPostgres17(t *testing.T) {
	exigirIsolamento(t)
	dir := pastaSocket(t)
	a, b := filepath.Join(dir, "a"), filepath.Join(dir, "b")
	for _, p := range []string{a, b} {
		if err := os.Mkdir(p, 0700); err != nil {
			t.Fatal(err)
		}
	}
	data, log := filepath.Join(dir, "data"), filepath.Join(dir, "postgres.log")
	comando(t, "initdb", "-D", data, "-U", "ensaio", "--encoding=UTF8", "--locale=C", "--auth-local=peer", "--auth-host=reject")
	t.Cleanup(func() { comando(t, "pg_ctl", "-D", data, "-w", "-t", "8", "stop", "-m", "fast") })
	comando(t, "pg_ctl", "-D", data, "-w", "-t", "8", "-l", log, "-o",
		fmt.Sprintf("-p %d -k %s,%s -c listen_addresses='' -c unix_socket_permissions=0700 -c shared_buffers=12MB -c log_connections=on", porta, a, b), "start")
	sql := func(socket, banco, q string) string {
		t.Helper()
		return comando(t, "psql", "-XwqAt", "-h", socket, "-p", fmt.Sprint(porta), "-U", "ensaio", "-d", banco, "-c", q)
	}
	sql(a, "postgres", "CREATE DATABASE qa TEMPLATE template0;")
	const identidade = `SELECT json_build_object('Cluster',(SELECT system_identifier::text FROM pg_control_system()),
 'Banco',current_database(),'BancoOID',(SELECT oid::text FROM pg_database WHERE datname=current_database()),
 'Schema','public','SchemaOID','public'::regnamespace::oid::text,'Usuario',current_user);`
	ia, ib := sql(a, "qa", identidade), sql(b, "qa", identidade)
	if ia != ib {
		t.Fatal("O controle deve manter a identidade SQL igual nos dois sockets.")
	}
	p := pedido()
	p.Base, p.Alvo = baseReal, alvoReal
	p.Aprovacao.Base, p.Aprovacao.Alvo = baseReal, alvoReal
	p.Aprovacao.BackupSHA256 = hash("backup sintético")
	p.Aprovacao.Anteriores, p.Aprovacao.Novas, p.Arquivos = nil, loteReal, nil
	if err := json.Unmarshal([]byte(ia), &p.Aprovacao.Identidade); err != nil {
		t.Fatal(err)
	}
	entradas, err := os.ReadDir("/runtime/sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entradas {
		nome, ok := strings.CutSuffix(e.Name(), ".sql")
		if !ok || !e.Type().IsRegular() {
			t.Fatal("Entrada fora do inventário sintético.")
		}
		sql := ler(t, filepath.Join("/runtime/sql", e.Name()))
		p.Arquivos = append(p.Arquivos, migrador.Arquivo{Nome: nome, SQL: sql})
		if len(p.Arquivos) <= len(entradas)-len(loteReal) {
			p.Aprovacao.Anteriores = append(p.Aprovacao.Anteriores, migrador.Migracao{Nome: nome, SHA256: hash(sql)})
		}
	}
	if err := migrador.ValidarTransicao(p); err != nil {
		t.Fatal(err)
	}
	pin := func(dir string) observacao.SocketEsperado {
		t.Helper()
		nome := filepath.Join(dir, fmt.Sprintf(".s.PGSQL.%d", porta))
		var st syscall.Stat_t
		if err := syscall.Lstat(nome, &st); err != nil || st.Mode&syscall.S_IFMT != syscall.S_IFSOCK {
			t.Fatalf("Socket de ensaio indisponível: %v", err)
		}
		return observacao.SocketEsperado{Caminho: nome, UID: st.Uid, Dispositivo: uint64(st.Dev), Inode: uint64(st.Ino)}
	}
	d := migrador.Destino{PSQL: ferramentas + "psql", Socket: a, Porta: porta, Banco: "qa", Usuario: "ensaio", SocketEsperado: pin(a)}
	conexoes := func() int {
		t.Helper()
		return strings.Count(ler(t, log), "connection received:")
	}
	if antes := conexoes(); antes == 0 {
		t.Fatal("Não foi possível observar conexões no postmaster descartável.")
	} else {
		// O pin correto passa tanto pelo cliente de leitura quanto pelo de
		// escrita, mas a fixture ainda não tem o histórico exigido.
		if estado, err := migrador.ObservarTransicao(t.Context(), d, p); estado != migrador.Incerto || !errors.Is(err, migrador.ErrHistorico) {
			t.Fatalf("Observação com pin válido: %v, %v", estado, err)
		}
		if r, err := migrador.Executar(t.Context(), d, p); r.Estado != migrador.SemCommit || !errors.Is(err, migrador.ErrHistorico) {
			t.Fatalf("Execução com pin válido: %+v, %v", r, err)
		}
		if conexoes() != antes+2 {
			t.Fatal("O log não comprovou uma única conexão por sessão.")
		}
	}
	// Mesmo caminho e mesma identidade SQL; somente o inode esperado difere.
	outro := pin(b)
	if outro.Inode == d.SocketEsperado.Inode || outro.UID != d.SocketEsperado.UID || outro.Dispositivo != d.SocketEsperado.Dispositivo {
		t.Fatal("O controle exige dois inodes distintos com o mesmo dono e dispositivo.")
	}
	d.SocketEsperado.Inode = outro.Inode
	antes := conexoes()
	if estado, err := migrador.ObservarTransicao(t.Context(), d, p); estado != migrador.Incerto || !errors.Is(err, migrador.ErrDestino) {
		t.Fatalf("Observação com outro inode: %v, %v", estado, err)
	}
	if r, err := migrador.Executar(t.Context(), d, p); r.Estado != migrador.SemCommit || !errors.Is(err, migrador.ErrDestino) {
		t.Fatalf("Execução com outro inode: %+v, %v", r, err)
	}
	if conexoes() != antes {
		t.Fatal("O postmaster recebeu conexão com o inode divergente.")
	}

	// O cliente de ensaio retira o nome original depois de receber os
	// descritores. Ainda deve autenticar diretamente no postmaster pinado.
	d.SocketEsperado = pin(a)
	nome := d.SocketEsperado.Caminho
	retirado := nome + ".retirado"
	t.Cleanup(func() {
		if _, err := os.Lstat(retirado); err == nil {
			if err := os.Rename(retirado, nome); err != nil {
				t.Error(err)
			}
		}
	})
	d.PSQL = filepath.Join(dir, "cliente")
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cliente := fmt.Sprintf("#!/bin/sh\nFA_QA_SOCKET_RETIRAR=%q %q -test.run '^TestRetirarSocketAuxiliar$' >/dev/null || exit 70\nexec %q \"$@\"\n", nome, exe, ferramentas+"psql")
	if err := os.WriteFile(d.PSQL, []byte(cliente), 0700); err != nil {
		t.Fatal(err)
	}
	if estado, err := migrador.ObservarTransicao(t.Context(), d, p); estado != migrador.Incerto || !errors.Is(err, migrador.ErrHistorico) {
		t.Fatalf("Observação pelo descritor sem o nome original: %v, %v", estado, err)
	}
	if _, err := os.Lstat(nome); !errors.Is(err, os.ErrNotExist) || conexoes() != antes+1 {
		t.Fatal("A conexão não ficou vinculada ao descritor quando o nome desapareceu.")
	}
}

func TestRetirarSocketAuxiliar(t *testing.T) {
	nome := os.Getenv("FA_QA_SOCKET_RETIRAR")
	if nome == "" {
		t.Skip("Subprocesso da fixture de socket.")
	}
	if !strings.HasPrefix(nome, "/tmp/migrador-qa-") || filepath.Clean(nome) != nome || filepath.Base(nome) != fmt.Sprintf(".s.PGSQL.%d", porta) {
		t.Fatal("Caminho fora da fixture de socket.")
	}
	if err := os.Rename(nome, nome+".retirado"); err != nil {
		t.Fatal(err)
	}
}
