// Exercita a recuperação do recibo produzido pelo CLI legado com PostgreSQL 17 e age reais.
package copia

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func provarLegadoPostgres17(t *testing.T, ctx context.Context, backup string, origem, destino Banco, produtor, leitor Motor, chave string, sql func(Banco, string, string) string) {
	t.Helper()
	versao := sql(origem, origem.Nome, `SHOW server_version`)
	if !strings.HasPrefix(versao, "17.") {
		t.Fatal("A origem não é PostgreSQL 17.")
	}
	sql(origem, origem.Nome, `CREATE TABLE public._prisma_migrations (id text PRIMARY KEY, migration_name text NOT NULL, checksum text NOT NULL);
INSERT INTO public._prisma_migrations VALUES ('sintetica','20261129_sintetica',repeat('a',64));
CREATE TABLE public.detalhes (id bigint PRIMARY KEY REFERENCES public.medidas(id), peso integer CHECK (peso > 0));
INSERT INTO public.detalhes VALUES (1, 8);`)
	const retrato = `SELECT json_build_object(
'dados', (SELECT json_agg(m ORDER BY id) FROM public.medidas m),
'detalhes', (SELECT json_agg(m ORDER BY id) FROM public.detalhes m),
'migracoes', (SELECT json_agg(m ORDER BY id) FROM public._prisma_migrations m),
'constraints', (SELECT json_agg(pg_get_constraintdef(c.oid) ORDER BY c.conname) FROM pg_constraint c WHERE c.connamespace='public'::regnamespace));`
	antes := sql(origem, origem.Nome, retrato)
	if !strings.Contains(antes, "20261129_sintetica") || !strings.Contains(antes, "FOREIGN KEY") || !strings.Contains(antes, "CHECK") {
		t.Fatal("Retrato anterior não contém as migrações e constraints esperadas.")
	}
	gravarQA(t, filepath.Join(filepath.Dir(backup), "retrato-origem.json"), []byte(antes))
	// O alvo representa a expectativa independente da fixture, e não um valor
	// copiado da resposta do produtor ou do armazenamento.
	p := PinosLegado{
		Conjunto: Conjunto{Base: "frequenciapp-20261129T030000Z-0123abcd"},
		Alvo:     hash([]byte("identidade Compose sintética independente")), Banco: origem.Nome, Schema: "public", Cluster: origem.Cluster,
		Criptografia: "age", Destinatario: chave,
	}
	dump := filepath.Join(backup, p.Base+".dump.age")
	gerar := produtor.postgres(ctx, origem, "pg_dump", "-w", "-Fc", "--no-publications", "--no-subscriptions",
		"--strict-names", "--schema="+p.Schema, "--lock-wait-timeout=30s")
	fluxo, err := gerar.StdoutPipe()
	if err != nil || gerar.Start() != nil {
		t.Fatal("Não foi possível iniciar o dump sintético.")
	}
	cifrar := comando(ctx, produtor.Age.Binario, "--recipients-file", produtor.Age.Destinatarios, "--output", dump)
	cifrar.Stdin = fluxo
	cifraErr := cifrar.Run()
	_ = fluxo.Close()
	if dumpErr := gerar.Wait(); cifraErr != nil || dumpErr != nil {
		t.Fatalf("A produção do dump cifrado falhou: dump=%v cifra=%v", dumpErr, cifraErr)
	}
	ambiente := filepath.Join(backup, p.Base+"-ambiente.env.age")
	cifrar = comando(ctx, produtor.Age.Binario, "--recipients-file", produtor.Age.Destinatarios, "--output", ambiente)
	cifrar.Stdin = strings.NewReader("AMBIENTE_SINTETICO=true\n")
	if err := cifrar.Run(); err != nil {
		t.Fatalf("A cifra do ambiente sintético falhou: %v", err)
	}
	prepararRecibo := func() (string, []byte) {
		t.Helper()
		for _, caminho := range []string{dump, ambiente} {
			if err := os.Chmod(caminho, 0600); err != nil {
				t.Fatal(err)
			}
			b, err := os.ReadFile(caminho)
			if err != nil || len(b) == 0 {
				t.Fatal("Não foi possível conferir a cifra de fixture.")
			}
			gravarQA(t, caminho+".sha256", []byte(fmt.Sprintf("%s  %s\n", hash(b), filepath.Base(caminho))))
		}
		cmd := comando(ctx, "/runtime/node", "/runtime/recibos.mjs", "criar", backup, p.Base)
		cmd.Env = append(cmd.Env, "SERVIDOR_ALVO_CHAVE="+p.Alvo, "BACKUP_BANCO_VERIFICADO="+p.Banco,
			"DATABASE_SCHEMA="+p.Schema, "BACKUP_CRIPTOGRAFIA=age", "BACKUP_DESTINATARIO_VERIFICADO="+p.Destinatario,
			"BACKUP_REMOTO=", "RECIBO_REMOTO_VERIFICADO=false")
		b, err := cmd.Output()
		if err != nil || len(b) == 0 {
			t.Fatalf("O produtor Node legado não confirmou a fixture: %v", err)
		}
		gravarQA(t, filepath.Join(backup, p.Base+".confirmado.json"), b)
		return hash(b), b
	}
	var recibo []byte
	p.ReciboSHA256, recibo = prepararRecibo()
	if err := ConferirLegado(ctx, backup, p); err != nil {
		t.Fatalf("O Go não conferiu a saída exata do produtor legado: %v", err)
	}
	vazio := func() bool {
		return sql(destino, destino.Nome, `SELECT NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public')`) == "t"
	}
	recusar := func(alvo Banco, candidato PinosLegado, erroEsperado string) {
		t.Helper()
		err := leitor.RestaurarLegado(ctx, alvo, backup, candidato)
		if err == nil || !strings.Contains(err.Error(), erroEsperado) || !vazio() {
			t.Fatalf("A recusa esperada não preservou o destino vazio: %v", err)
		}
	}
	recusar(origem, p, "distinto")
	outro := p
	outro.Schema = "outro"
	recusar(destino, outro, "escopo")
	original, err := os.ReadFile(dump)
	if err != nil || len(original) < 2 {
		t.Fatal("Cifra original indisponível.")
	}
	alterado := bytes.Clone(original)
	alterado[len(alterado)-1] ^= 1
	gravarQA(t, dump, alterado)
	recusar(destino, p, "Artefato legado")
	// Mesmo com hashes e recibo coerentes, a autenticação da cifra deve recusar
	// a adulteração no fim do fluxo antes de o PostgreSQL receber texto claro.
	outro = p
	outro.ReciboSHA256, _ = prepararRecibo()
	recusar(destino, outro, "autenticada e decifrada")
	gravarQA(t, dump, original)
	gravarQA(t, dump+".sha256", []byte(fmt.Sprintf("%s  %s\n", hash(original), filepath.Base(dump))))
	caminhoRecibo := filepath.Join(backup, p.Base+".confirmado.json")
	gravarQA(t, caminhoRecibo, recibo)
	if sql(origem, origem.Nome, retrato) != antes {
		t.Fatal("As recusas alteraram a origem.")
	}
	if err := leitor.RestaurarLegado(ctx, destino, backup, p); err != nil {
		t.Fatalf("Falha na recuperação Go do conjunto legado: %v", err)
	}
	if depois := sql(destino, destino.Nome, retrato); depois != antes {
		t.Fatal("Dados, constraints ou histórico restaurados divergem do retrato anterior.")
	}
	if err := leitor.RestaurarLegado(ctx, destino, backup, p); err == nil || !strings.Contains(err.Error(), "vazio") || sql(destino, destino.Nome, retrato) != antes {
		t.Fatalf("A segunda tentativa não preservou o destino preenchido: %v", err)
	}
	if b, err := os.ReadFile(caminhoRecibo); err != nil || !bytes.Equal(b, recibo) {
		t.Fatal("O Go modificou os bytes do recibo legado.")
	}
	t.Logf("Recibo produzido por recibos.mjs criar com dump e ambiente age. Recuperação Go em outro PostgreSQL %s comparou dados, constraints e migrações com a origem; recusas preservaram o destino.", strings.Fields(versao)[0])
}

func gravarQA(t *testing.T, caminho string, dados []byte) {
	t.Helper()
	if err := os.WriteFile(caminho, dados, 0600); err != nil {
		t.Fatal(err)
	}
}
