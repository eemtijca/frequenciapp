// Exercita o despacho de restauração e retenção com dados descartáveis.
package lancador

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retencao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

func TestDespachoProtegidoQA(t *testing.T) {
	if os.Getenv("FREQUENCIAPP_SUPERVISOR_QA") != "1" {
		t.Skip("Ensaio opt-in em namespace descartável.")
	}
	precisa(t, sandboxQA(false))
	q := prepararQA(t)
	f := fonte{filepath.Join(q.raiz, "admin"), uint32(os.Geteuid())}
	c, err := f.carregar()
	precisa(t, err)
	a := c.adocao()
	trancada := func() bool {
		err := syscall.Flock(int(q.trava.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
		if err == nil {
			precisa(t, syscall.Flock(int(q.trava.Fd()), syscall.LOCK_UN))
		}
		return errors.Is(err, syscall.EWOULDBLOCK)
	}
	raizSelecao := filepath.Join(q.raiz, "geracoes")
	_, primeira := selecaoQA(t, raizSelecao)
	s := abrirSelecaoQA(t, raizSelecao)
	defer s.Fechar()
	pedidoEsperado := operacao{modo: rotina.Agendado}
	var pedidoRecusado operacao
	prova := &autoridade{selecao: s, conferir: func(_ context.Context, m geracoes.Manifesto, pedido operacao, atual rotina.Adocao) error {
		if atual != a || !bytes.Equal(serializar(t, m), primeira.Manifesto) || !trancada() || !travaOcupadaQA(filepath.Join(raizSelecao, "trava")) {
			t.Fatal("Verificador recebeu adoção ou manifesto divergente, ou executou sem as duas travas.")
		}
		if pedido != pedidoEsperado {
			pedidoRecusado = pedido
			return rotina.ErrAutoridade
		}
		return nil
	}}
	chamar := func(codigo int, esperado string, args ...string) resposta {
		t.Helper()
		var out bytes.Buffer
		rc := executar(q.ctx, args, &out, f, prova)
		r := formatoJSON(t, out.Bytes())
		if rc != codigo || r.Resultado != esperado || strings.Contains(out.String(), q.raiz) {
			t.Fatalf("Esperava %d/%s, recebido %d/%s", codigo, esperado, rc, out.String())
		}
		return r
	}
	const retratoSQL = "BEGIN READ ONLY; SELECT id, valor FROM public.medidas ORDER BY id; SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'public.medidas'::regclass ORDER BY conname; COMMIT;"
	antes := q.consultarDespacho(a.Banco, a.Banco.Nome, retratoSQL)
	if antes != "17|testemunha-supervisor-qa\nPRIMARY KEY (id)" {
		t.Fatal("Referência da origem incompleta.")
	}
	piso, dias := 1, 1
	pin, candidato := "frequenciapp-20000502T000000Z-aaaaaaaa", "frequenciapp-20000501T000000Z-bbbbbbbb"
	escopo := retencao.Escopo{Alvo: "url-cluster-" + a.Banco.Cluster, Banco: a.Banco.Nome, Schema: a.Schema}
	catalogo := retencao.Catalogo{Completo: true, Recibos: []retencao.Recibo{historicoDespacho(t, a, escopo, pin), historicoDespacho(t, a, escopo, candidato)}}
	consultas := 0
	prova.retencao = func(_ context.Context, atual rotina.Adocao, b rotina.BackupConfirmado) (estadoRetencao, error) {
		j, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, "")
		if err != nil || (consultas == 0 && (j.Encerradas != 1 || j.Pendente != "")) || atual != a || !trancada() ||
			!travaOcupadaQA(filepath.Join(raizSelecao, "trava")) ||
			b.Evidencia.Desfecho != execucao.Aplicado || b.Evidencia.ProvaSHA256 != b.Conjunto.ReciboSHA256 {
			t.Fatal("Retenção consultada sem a trava ou sem confirmação durável de backup.")
		}
		consultas++
		nome := b.Conjunto.Base + ".confirmado.json"
		dados, err := os.ReadFile(filepath.Join(a.DiretorioCopia, b.Conjunto.Base, nome))
		if err != nil || hashBytes(dados) != b.Conjunto.ReciboSHA256 {
			t.Fatal("Recibo novo não confere com a referência devolvida pelo backup.")
		}
		e := estadoRetencao{Politica: retencao.Politica{Escopo: escopo, Copia: retencao.Local, Minimo: &piso, Dias: &dias, ValidadeObservacao: time.Minute},
			Catalogo: catalogo, Pins: retencao.Pins{Completos: true, Bases: []string{pin}}}
		e.Catalogo.Recibos = append(e.Catalogo.Recibos, retencao.Recibo{Nome: nome, Bytes: dados, SHA256: b.Conjunto.ReciboSHA256})
		return e, nil
	}
	r := chamar(0, "backup_confirmado", "backup", "agendado")
	if r.RetencaoLocal != "confirmada" || r.Conjunto == nil || consultas < 2 {
		t.Fatal("Retenção não foi concluída e revalidada após o backup.")
	}
	for _, base := range []string{pin, r.Conjunto.Base} {
		_, err := os.Stat(filepath.Join(a.DiretorioCopia, base))
		precisa(t, err)
	}
	if _, err := os.Lstat(filepath.Join(a.DiretorioCopia, candidato)); !os.IsNotExist(err) {
		t.Fatal("Candidato sintético elegível não foi expurgado.")
	}
	contagem := consultas
	chamar(0, "encerrada_no_dia", "backup", "agendado")
	if consultas != contagem {
		t.Fatal("Disparo sem backup novo consultou a retenção.")
	}

	b := destinoDespacho(t, q, a.Banco)
	plano := planoRestauracao{conjunto: *r.Conjunto, banco: b, chaveiro: q.privado}
	pedidoEsperado = operacao{restauracao: pedidoRestauracao{formato: "local", conjunto: *r.Conjunto}}
	pins := []recurso{{caminho: b.Socket, tipo: diretorioPrivado}, {caminho: filepath.Join(b.Socket, fmt.Sprintf(".s.PGSQL.%d", b.Porta)), tipo: socketPrivado}, {caminho: q.privado, tipo: diretorioPrivado}}
	ids := make([]pino, len(pins))
	for i, p := range pins {
		ids[i], err = observarRecurso(p, f.uid)
		precisa(t, err)
	}
	var revogar bool
	prova.restauracao = origemRestauracao{
		selecionar: func(_ context.Context, atual rotina.Adocao, _ pedidoRestauracao) (planoRestauracao, error) {
			for i, p := range pins {
				if id, err := observarRecurso(p, f.uid); err != nil || id != ids[i] || atual != a {
					return planoRestauracao{}, rotina.ErrAutoridade
				}
			}
			j, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, "")
			if err != nil || (revogar && j.Pendente != "") {
				return planoRestauracao{}, rotina.ErrAutoridade
			}
			return plano, nil
		},
		observar: func(_ context.Context, banco copia.Banco, schema string) (string, error) {
			if banco != b || schema != "public" || !trancada() || q.consultarDespacho(banco, banco.Nome, retratoSQL) != antes {
				return "", rotina.ErrAutoridade
			}
			return hashBytes([]byte(antes)), nil
		},
	}
	args := []string{"restaurar", "local", r.Conjunto.Base, r.Conjunto.ReciboSHA256}
	travaSelecao, err := os.Open(filepath.Join(raizSelecao, "trava"))
	precisa(t, err)
	defer travaSelecao.Close()
	precisa(t, syscall.Flock(int(travaSelecao.Fd()), syscall.LOCK_EX|syscall.LOCK_NB))
	chamar(3, "selecao_ocupada", args...)
	precisa(t, syscall.Flock(int(travaSelecao.Fd()), syscall.LOCK_UN))
	chamar(3, "autoridade_nao_comprovada", "restaurar", "local", r.Conjunto.Base, strings.Repeat("3", 64))
	chamar(3, "autoridade_nao_comprovada", "restaurar", "legado", r.Conjunto.Base, r.Conjunto.ReciboSHA256)
	precisa(t, syscall.Flock(int(q.trava.Fd()), syscall.LOCK_EX|syscall.LOCK_NB))
	chamar(3, "trava_ocupada", args...)
	precisa(t, syscall.Flock(int(q.trava.Fd()), syscall.LOCK_UN))
	if j := chamar(0, "retrato_sem_autoridade", "status").Journal; j == nil || j.Encerradas != 2 || j.Pendente {
		t.Fatal("Recusa anterior à intenção mudou o journal.")
	}
	chamar(0, "restauracao_confirmada", args...)
	if j := chamar(0, "retrato_sem_autoridade", "status").Journal; j == nil || j.Encerradas != 3 || j.Pendente {
		t.Fatal("Restauração não concluiu no mesmo journal da retenção e backup.")
	}
	prova.retencao = func(_ context.Context, _ rotina.Adocao, _ rotina.BackupConfirmado) (estadoRetencao, error) {
		return estadoRetencao{}, rotina.ErrAutoridade
	}
	pedidoEsperado = operacao{modo: rotina.Manual}
	parcial := chamar(3, "backup_confirmado_retencao_nao_confirmada", "backup", "manual")
	if parcial.Conjunto == nil || parcial.RetencaoLocal == "" {
		t.Fatal("Recusa da retenção ocultou o backup já confirmado.")
	}
	if j := chamar(0, "retrato_sem_autoridade", "status").Journal; j == nil || j.Encerradas != 4 || j.Pendente {
		t.Fatal("A recusa prévia da retenção deveria concluir apenas o backup.")
	}
	// Outra base vazia no cluster descartável permite testar a revogação sem
	// confundir a guarda com a anterior presença da tabela no destino.
	q.consultarDespacho(b, "postgres", "CREATE DATABASE revogacao TEMPLATE template0")
	b.Nome, plano.banco.Nome = "revogacao", "revogacao"
	pedidoEsperado = operacao{restauracao: pedidoRestauracao{formato: "local", conjunto: *r.Conjunto}}
	// O segundo backup é um conjunto real, aceito pelo catálogo, mas não é
	// o pedido autorizado. A recusa deve passar pelo verificador sob as travas.
	plano.conjunto = *parcial.Conjunto
	chamar(3, "autoridade_nao_comprovada", "restaurar", "local", plano.conjunto.Base, plano.conjunto.ReciboSHA256)
	if pedidoRecusado != (operacao{restauracao: pedidoRestauracao{formato: "local", conjunto: plano.conjunto}}) {
		t.Fatal("O conjunto alternativo não chegou ao verificador independente como pedido de restauração.")
	}
	if j := chamar(0, "retrato_sem_autoridade", "status").Journal; j == nil || j.Encerradas != 4 || j.Pendente {
		t.Fatal("A recusa do pedido divergente alterou o journal.")
	}
	if q.consultarDespacho(b, b.Nome, "SELECT to_regclass('public.medidas') IS NULL") != "t" {
		t.Fatal("A recusa do pedido divergente alterou o destino.")
	}
	plano.conjunto = *r.Conjunto
	revogar = true
	chamar(3, "operacao_incerta", args...)
	if q.consultarDespacho(b, b.Nome, "SELECT to_regclass('public.medidas') IS NULL") != "t" {
		t.Fatal("Revogação tardia não impediu a primeira escrita.")
	}
	revogar = false
	chamar(3, "operacao_incerta", args...)
	chamar(3, "pendencia_sem_autoridade", "status")
}

func (q *fixtureQA) consultarDespacho(b copia.Banco, nome, sql string) string {
	return strings.TrimSpace(string(q.rodar(q.pg("psql"), nil, "-XwqAt", "-h", b.Socket, "-p", fmt.Sprint(b.Porta), "-U", b.Usuario, "-d", nome, "-v", "ON_ERROR_STOP=1", "-c", sql)))
}

func destinoDespacho(t *testing.T, q *fixtureQA, origem copia.Banco) copia.Banco {
	t.Helper()
	b := origem
	b.Socket, b.Porta = filepath.Join(q.raiz, "dest-sock"), 55432
	precisa(t, os.Mkdir(b.Socket, 0700))
	dados := filepath.Join(q.raiz, "destino")
	q.rodar(q.pg("initdb"), nil, "-D", dados, "--no-locale", "--encoding=UTF8", "--auth-local=peer", "--auth-host=reject", "--username="+b.Usuario)
	opcoes := fmt.Sprintf("-k %s -p %d -c listen_addresses='' -c shared_buffers=16MB -c max_connections=6", b.Socket, b.Porta)
	q.rodar(q.pg("pg_ctl"), nil, "-D", dados, "-w", "-t", "10", "-l", filepath.Join(q.raiz, "destino.log"), "-o", opcoes, "start")
	t.Cleanup(func() {
		ctx, cancelar := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancelar()
		runQA(t, ctx, q.pg("pg_ctl"), nil, "-D", dados, "-w", "-t", "5", "stop", "-m", "fast")
	})
	b.Cluster = q.consultarDespacho(b, "postgres", "SELECT system_identifier::text FROM pg_control_system()")
	if b.Cluster == origem.Cluster || q.consultarDespacho(b, "postgres", "SHOW data_directory") != dados {
		t.Fatal("Alvo descartável distinto não comprovado.")
	}
	q.consultarDespacho(b, "postgres", "CREATE DATABASE qa TEMPLATE template0")
	return b
}

func historicoDespacho(t *testing.T, a rotina.Adocao, e retencao.Escopo, base string) retencao.Recibo {
	t.Helper()
	diretorio := filepath.Join(a.DiretorioCopia, base)
	precisa(t, os.Mkdir(diretorio, 0700))
	cifra := base + ".dump.gpg"
	dados := []byte("cifra histórica sintética " + base)
	sidecar := []byte(hashBytes(dados) + "  " + cifra + "\n")
	em, err := time.Parse("20060102T150405Z", base[len("frequenciapp-"):len(base)-9])
	precisa(t, err)
	recibo := serializar(t, map[string]any{
		"versao": 1, "base": base, "em": em, "criptografia": "gpg", "destinatario": a.DestinatarioGPG, "remoto": "",
		"escopo":    map[string]string{"tipo": "schema", "alvo": e.Alvo, "banco": e.Banco, "schema": e.Schema},
		"etapas":    map[string]bool{"local": true, "remotoVerificado": false, "recuperacaoExercitada": false},
		"artefatos": []map[string]string{{"nome": cifra, "sha256": hashBytes(dados)}, {"nome": cifra + ".sha256", "sha256": hashBytes(sidecar)}},
	})
	gravar(t, filepath.Join(diretorio, cifra), dados)
	gravar(t, filepath.Join(diretorio, cifra+".sha256"), sidecar)
	nome := base + ".confirmado.json"
	gravar(t, filepath.Join(diretorio, nome), recibo)
	return retencao.Recibo{Nome: nome, Bytes: recibo, SHA256: hashBytes(recibo)}
}
