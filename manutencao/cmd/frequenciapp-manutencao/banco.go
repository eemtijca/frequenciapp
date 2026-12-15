// Sessão SQL, contagens por tabela e tabela-testemunha no mesmo snapshot.
package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"strconv"
	"strings"
	"time"
)

type sessaoSQL struct {
	cfg      *config
	ex       Executor
	processo Processo
	controle *controleProcesso
	entrada  *bufio.Writer
	saida    *bufio.Scanner
	snapshot string
	fechada  bool
	quebrada bool
}

func iniciarSessaoSQL(ctx context.Context, ex Executor, cfg *config) (*sessaoSQL, error) {
	processo, controle, err := cfg.iniciarNoBanco(ctx, ex,
		"psql", "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1",
		"-U", cfg.UsuarioBanco, "-d", cfg.NomeBanco,
	)
	if err != nil {
		return nil, falhaComDica(codigoOperacional, "falha_banco", "Não foi possível abrir a sessão de leitura do banco.", "Confira o serviço do banco e o Compose.")
	}
	sessao := &sessaoSQL{
		cfg:      cfg,
		ex:       ex,
		processo: processo,
		controle: controle,
		entrada:  bufio.NewWriter(processo.Stdin()),
		saida:    bufio.NewScanner(processo.Stdout()),
	}
	sessao.saida.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	falharInicio := func(erro error) (*sessaoSQL, error) {
		sessao.quebrada = true
		if erroLimpeza := sessao.fechar(); erroLimpeza != nil {
			return nil, erroLimpeza
		}
		return nil, erro
	}
	if _, err := sessao.entrada.WriteString("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\nSELECT pg_export_snapshot();\n"); err != nil {
		return falharInicio(novaFalha(codigoOperacional, "falha_banco", "Não foi possível solicitar o snapshot ao banco."))
	}
	if err := sessao.entrada.Flush(); err != nil {
		return falharInicio(novaFalha(codigoOperacional, "falha_banco", "Não foi possível enviar o snapshot ao banco."))
	}
	for tentativa := 0; tentativa < 3; tentativa++ {
		if !sessao.saida.Scan() {
			return falharInicio(novaFalha(codigoOperacional, "falha_banco", "O banco não devolveu o identificador do snapshot."))
		}
		snapshot := strings.TrimSpace(sessao.saida.Text())
		if snapshot != "" {
			if !snapshotValido(snapshot) {
				return falharInicio(novaFalha(codigoOperacional, "falha_banco", "O identificador do snapshot é inválido."))
			}
			sessao.snapshot = snapshot
			return sessao, nil
		}
	}
	return falharInicio(novaFalha(codigoOperacional, "falha_banco", "O banco não devolveu o identificador do snapshot."))
}

func snapshotValido(valor string) bool {
	if valor == "" || len(valor) > 64 {
		return false
	}
	for _, caractere := range valor {
		if (caractere < '0' || caractere > '9') && (caractere < 'A' || caractere > 'F') && caractere != '-' {
			return false
		}
	}
	return true
}

func (s *sessaoSQL) Consultar(sql string) (string, error) {
	if s == nil || s.fechada || s.quebrada {
		return "", novaFalha(codigoOperacional, "falha_banco", "A sessão do banco já foi encerrada.")
	}
	if _, err := s.entrada.WriteString(sql + "\n"); err != nil {
		s.quebrada = true
		return "", novaFalha(codigoOperacional, "falha_banco", "Não foi possível enviar a consulta ao banco.")
	}
	if err := s.entrada.Flush(); err != nil {
		s.quebrada = true
		return "", novaFalha(codigoOperacional, "falha_banco", "Não foi possível enviar a consulta ao banco.")
	}
	if !s.saida.Scan() {
		s.quebrada = true
		return "", novaFalha(codigoOperacional, "falha_banco", "O banco não devolveu o resultado da consulta.")
	}
	return strings.TrimSpace(s.saida.Text()), nil
}

func (s *sessaoSQL) fechar() error {
	if s == nil || s.fechada {
		return nil
	}
	s.fechada = true
	if !s.quebrada {
		_, _ = s.entrada.WriteString("\\q\n")
		_ = s.entrada.Flush()
	}
	if fechavel, ok := s.processo.Stdin().(io.Closer); ok {
		_ = fechavel.Close()
	}
	if s.quebrada {
		if err := s.cfg.encerrarProcesso(s.ex, s.controle); err != nil {
			_ = s.processo.Stdout().Close()
			return err
		}
		_ = s.processo.Stdout().Close()
		return s.esperarTermino(5 * time.Second)
	}
	resultado := make(chan error, 1)
	go func() {
		_, _ = io.Copy(io.Discard, s.processo.Stdout())
		resultado <- s.processo.Wait()
	}()
	select {
	case err := <-resultado:
		if err == nil {
			return nil
		}
		if erroLimpeza := s.cfg.encerrarProcesso(s.ex, s.controle); erroLimpeza != nil {
			return erroLimpeza
		}
		return err
	case <-time.After(10 * time.Second):
		_ = s.processo.Stdout().Close()
		if erroLimpeza := s.cfg.encerrarProcesso(s.ex, s.controle); erroLimpeza != nil {
			return erroLimpeza
		}
		select {
		case <-resultado:
			return novaFalha(codigoOperacional, "falha_banco", "A sessão de leitura do banco não encerrou no prazo.")
		case <-time.After(5 * time.Second):
			return falhaEstadoIncerto(
				"A sessão de leitura do banco não encerrou no prazo; o estado é incerto.",
				"Inspecione o serviço do banco antes de repetir a operação.",
			)
		}
	}
}

func (s *sessaoSQL) esperarTermino(prazo time.Duration) error {
	resultado := make(chan error, 1)
	go func() {
		resultado <- s.processo.Wait()
	}()
	select {
	case <-resultado:
		return nil
	case <-time.After(prazo):
		return falhaEstadoIncerto(
			"O cliente da sessão SQL não encerrou depois da interrupção; o estado é incerto.",
			"Inspecione o serviço do banco antes de repetir a operação.",
		)
	}
}

type tabelaInfo struct {
	Nome string   `json:"nome"`
	Pk   []string `json:"pk"`
}

const sqlSessaoDeterministica = "SET DateStyle = 'ISO, YMD';\nSET TimeZone = 'UTC';\nSET IntervalStyle = 'postgres';\nSET extra_float_digits = 3;\n"

type consultaSQL func(sql string) (string, error)

func consultarTabelas(consulta consultaSQL) (map[string]int64, *testemunha, error) {
	lista, err := consulta(`
SELECT json_agg(json_build_object('nome', tabela.nome, 'pk', tabela.pk) ORDER BY tabela.nome)
FROM (
  SELECT c.relname AS nome, (
    SELECT json_agg(a.attname ORDER BY k.ord)
    FROM pg_constraint con
    JOIN unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord) ON true
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
    WHERE con.conrelid = c.oid AND con.contype = 'p'
  ) AS pk
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
) AS tabela;
`)
	if err != nil {
		return nil, nil, err
	}
	var tabelas []tabelaInfo
	if lista != "" && lista != "null" {
		if err := json.Unmarshal([]byte(lista), &tabelas); err != nil {
			return nil, nil, novaFalha(codigoOperacional, "falha_banco", "A lista de tabelas do banco é inválida.")
		}
	}
	contagens := make(map[string]int64, len(tabelas))
	var testemunhaAtual *testemunha
	for _, tabela := range tabelas {
		identificador := citarIdentificador(tabela.Nome)
		linhas, err := consulta(fmt.Sprintf("SELECT count(*) FROM public.%s;", identificador))
		if err != nil {
			return nil, nil, err
		}
		quantidade, err := strconv.ParseInt(strings.TrimSpace(linhas), 10, 64)
		if err != nil || quantidade < 0 {
			return nil, nil, novaFalha(codigoOperacional, "falha_banco", "A contagem de uma tabela do banco é inválida.")
		}
		contagens[tabela.Nome] = quantidade
		if testemunhaAtual == nil && len(tabela.Pk) > 0 {
			ordenacao := make([]string, 0, len(tabela.Pk))
			for _, coluna := range tabela.Pk {
				ordenacao = append(ordenacao, "t."+citarIdentificador(coluna))
			}
			ordenacaoTexto := strings.Join(ordenacao, ", ")
			valor, err := consulta(fmt.Sprintf(
				"SELECT md5(coalesce(string_agg(t::text, E'\\n' ORDER BY %s), '')) FROM public.%s t;",
				ordenacaoTexto, identificador,
			))
			if err != nil {
				return nil, nil, err
			}
			if !regexMd5.MatchString(strings.TrimSpace(valor)) {
				return nil, nil, novaFalha(codigoOperacional, "falha_banco", "O md5 da tabela-testemunha é inválido.")
			}
			testemunhaAtual = &testemunha{
				Nome:      tabela.Nome,
				Ordenacao: strings.Join(tabela.Pk, ", "),
				Md5:       strings.TrimSpace(valor),
			}
		}
	}
	return contagens, testemunhaAtual, nil
}

func consultaOneShot(ctx context.Context, ex Executor, cfg *config, banco, sql string) (string, error) {
	var stdout, stderr bytes.Buffer
	err := cfg.executarNoBanco(ctx, ex, nil, &stdout, &stderr,
		"psql", "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1",
		"-U", cfg.UsuarioBanco, "-d", banco, "-c", sqlSessaoDeterministica+sql,
	)
	if err != nil {
		if f, ok := err.(*falha); ok && f.motivo == "estado_incerto" {
			return "", f
		}
		return "", novaFalha(codigoOperacional, "falha_banco", "Não foi possível consultar o banco.")
	}
	return strings.TrimSpace(stdout.String()), nil
}

func citarIdentificador(nome string) string {
	return `"` + strings.ReplaceAll(nome, `"`, `""`) + `"`
}

func compararTabelas(manifestoAtual *manifesto, contagens map[string]int64, testemunhaAtual *testemunha) error {
	if len(manifestoAtual.Tabelas) != len(contagens) {
		return novaFalhaDivergencia("A quantidade de tabelas do banco restaurado diverge do manifesto.")
	}
	for nome, esperado := range manifestoAtual.Tabelas {
		encontrado, existe := contagens[nome]
		if !existe || encontrado != esperado {
			return novaFalhaDivergencia(fmt.Sprintf("A contagem da tabela %s diverge do manifesto.", nome))
		}
	}
	if manifestoAtual.TabelaTestemunha == nil {
		if testemunhaAtual != nil {
			return novaFalhaDivergencia("O banco restaurado tem tabela-testemunha, mas o manifesto não a registra.")
		}
		return nil
	}
	if testemunhaAtual == nil || *testemunhaAtual != *manifestoAtual.TabelaTestemunha {
		return novaFalhaDivergencia("A tabela-testemunha do banco restaurado diverge do manifesto.")
	}
	return nil
}

func novaFalhaDivergencia(mensagem string) error {
	return novaFalha(codigoRecusa, "divergencia_hash", mensagem)
}
