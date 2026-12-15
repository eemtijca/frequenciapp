// Restauração exclusiva em banco scratch, com conferência de contagens e testemunha.
package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

func comandoRestaurar(ctx context.Context, ex Executor, op *opcoes, entrada io.Reader, erros io.Writer) (resp resposta, retErr error) {
	caminho, err := op.caminhoConfig()
	if err != nil {
		return resposta{}, err
	}
	cfg, err := carregarConfig(caminho)
	if err != nil {
		return resposta{}, err
	}
	leitor := bufio.NewReader(entrada)
	interativo := ehTerminal(entrada)
	if op.conjunto == "" {
		if op.json || !interativo {
			return resposta{}, falhaComDica(codigoUso, "uso_invalido", "restaurar exige --conjunto em modo máquina.", "Informe o nome exato do conjunto.")
		}
		lista, err := listarConjuntos(cfg)
		if err != nil {
			return resposta{}, err
		}
		disponiveis := 0
		for _, conjunto := range lista {
			if conjunto.LocalDisponivel {
				disponiveis++
				fmt.Fprintln(erros, conjunto.Nome)
			}
		}
		if disponiveis == 0 {
			return resposta{}, novaFalha(codigoRecusa, "conjunto_nao_encontrado", "Não há conjuntos locais disponíveis para restaurar.")
		}
		op.conjunto, err = pedirTexto(leitor, erros, "Nome exato do conjunto: ")
		if err != nil {
			return resposta{}, err
		}
	}
	if err := validarNomeConjunto(op.conjunto); err != nil {
		return resposta{}, err
	}
	if op.origem == "" {
		if op.json || !interativo {
			return resposta{}, falhaComDica(codigoUso, "uso_invalido", "restaurar exige --origem em modo máquina.", "Informe --origem local ou --origem remoto.")
		}
		op.origem, err = pedirTexto(leitor, erros, "Origem (local ou remoto): ")
		if err != nil {
			return resposta{}, err
		}
	}
	op.origem = strings.TrimSpace(strings.ToLower(op.origem))
	if op.origem != "local" && op.origem != "remoto" {
		return resposta{}, novaFalha(codigoUso, "uso_invalido", "A origem precisa ser local ou remoto.")
	}
	if err := cfg.validarCompose(ctx, ex); err != nil {
		return resposta{}, err
	}
	cfgRestauracao := *cfg
	cfgRestauracao.UsuarioBanco = cfg.usuarioRestauracaoEfetivo()
	if !op.json {
		fmt.Fprintf(erros, "Restauração para banco scratch\nConjunto: %s\nOrigem: %s\n", op.conjunto, op.origem)
		if op.origem == "remoto" {
			fmt.Fprintf(erros, "Destino: %s\n", cfg.Remoto)
		}
		fmt.Fprintf(erros, "Usuário de restauração: %s\nO banco vivo não será alterado.\n", cfgRestauracao.UsuarioBanco)
	}
	if !op.confirmar {
		if op.json || !interativo {
			return resposta{}, falhaComDica(codigoUso, "confirmacao_ausente", "A restauração exige --confirmar em modo máquina.", "Repita com --confirmar depois de revisar o conjunto.")
		}
		confirmado, err := pedirConfirmacao(leitor, erros, "Digite SIM para restaurar: ")
		if err != nil {
			return resposta{}, err
		}
		if !confirmado {
			return resposta{}, novaFalha(codigoUso, "confirmacao_ausente", "A restauração não foi autorizada.")
		}
	}
	if cfg.Cifra.Tipo == "age" {
		if op.identidade == "" {
			if op.json || !interativo {
				return resposta{}, falhaComDica(codigoUso, "uso_invalido", "A restauração com age exige --identidade.", "Informe o arquivo da chave privada age.")
			}
			op.identidade, err = pedirTexto(leitor, erros, "Arquivo de identidade age: ")
			if err != nil {
				return resposta{}, err
			}
		}
		if err := validarIdentidadeAge(op.identidade); err != nil {
			return resposta{}, err
		}
	}
	guarda, err := travar(cfg)
	if err != nil {
		return resposta{}, err
	}
	defer guarda.liberar()

	var (
		manifestoAtual *manifesto
		membro         membroManifesto
		arquivoDump    *os.File
		limparOrigem   func()
	)
	if op.origem == "local" {
		manifestoAtual, membro, arquivoDump, limparOrigem, err = obterConjuntoLocal(cfg, op.conjunto)
	} else {
		manifestoAtual, membro, arquivoDump, limparOrigem, err = obterConjuntoRemoto(ctx, ex, cfg, op.conjunto)
	}
	if limparOrigem != nil {
		defer limparOrigem()
	}
	if arquivoDump != nil {
		defer func() {
			if erroFechar := arquivoDump.Close(); erroFechar != nil && retErr == nil {
				resp = resposta{}
				retErr = novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível fechar o membro do conjunto.")
			}
		}()
	}
	if err != nil {
		return resposta{}, err
	}
	scratch, err := nomeScratch(cfg.NomeBanco)
	if err != nil {
		return resposta{}, err
	}
	finalizarPendencia, err := iniciarPendencia(&cfgRestauracao, "restaurar", scratch)
	if err != nil {
		return resposta{}, err
	}
	_, contagens, testemunha, err := restaurarScratch(ctx, ex, &cfgRestauracao, scratch, manifestoAtual, membro, arquivoDump, op.identidade)
	if err := finalizarPendencia(err); err != nil {
		return resposta{}, err
	}
	return respostaOk("restaurar", fmt.Sprintf("Restauração concluída no banco scratch %s; contagens e testemunha conferidas.", scratch), map[string]any{
		"conjunto":           op.conjunto,
		"origem":             op.origem,
		"bancoOriginal":      cfg.NomeBanco,
		"usuarioRestauracao": cfgRestauracao.UsuarioBanco,
		"scratch":            scratch,
		"tabelas":            contagens,
		"tabelaTestemunha":   testemunha,
	}), nil
}

func pedirTexto(leitor *bufio.Reader, saida io.Writer, pergunta string) (string, error) {
	if saida != nil {
		fmt.Fprint(saida, pergunta)
	}
	texto, err := pedirLinha(leitor)
	if err != nil {
		return "", novaFalha(codigoUso, "uso_invalido", "A resposta não foi lida.")
	}
	return texto, nil
}

func validarIdentidadeAge(caminho string) error {
	if strings.TrimSpace(caminho) == "" || !filepath.IsAbs(caminho) {
		return novaFalha(codigoUso, "uso_invalido", "A identidade age precisa ser um caminho absoluto.")
	}
	info, err := os.Lstat(caminho)
	if err != nil || info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() || info.Mode().Perm()&0o077 != 0 {
		return novaFalha(codigoUso, "uso_invalido", "A identidade age precisa ser um arquivo regular privado, sem link simbólico.")
	}
	return nil
}

func extensaoDoMembro(nome string) string {
	switch {
	case strings.HasSuffix(nome, ".dump.age"):
		return "age"
	case strings.HasSuffix(nome, ".dump.gpg"):
		return "gpg"
	default:
		return ""
	}
}

func conferirCifraDoMembro(cfg *config, membro membroManifesto) error {
	if extensaoDoMembro(membro.Nome) != cfg.Cifra.Tipo {
		return novaFalha(codigoRecusa, "cifra_incompativel", "A cifra do membro não corresponde à configuração atual.")
	}
	return nil
}

func obterConjuntoLocal(cfg *config, conjunto string) (*manifesto, membroManifesto, *os.File, func(), error) {
	manifestoAtual, bytesManifesto, err := lerManifesto(caminhoManifesto(cfg.DiretorioBackup, conjunto))
	if err != nil {
		return nil, membroManifesto{}, nil, nil, err
	}
	if err := verificarOrigemLocal(cfg, conjunto, manifestoAtual, hashBytes(bytesManifesto)); err != nil {
		return nil, membroManifesto{}, nil, nil, err
	}
	membro := membroDump(manifestoAtual)
	if membro == nil {
		return nil, membroManifesto{}, nil, nil, novaFalha(codigoRecusa, "formato_invalido", "O manifesto não informa o membro do dump.")
	}
	if err := conferirCifraDoMembro(cfg, *membro); err != nil {
		return nil, membroManifesto{}, nil, nil, err
	}
	caminhoDump := filepath.Join(cfg.DiretorioBackup, membro.Nome)
	origem, err := os.OpenFile(caminhoDump, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return nil, membroManifesto{}, nil, nil, novaFalha(codigoRecusa, "divergencia_hash", "O membro do conjunto não foi encontrado.")
	}
	info, err := origem.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() != membro.Bytes {
		_ = origem.Close()
		return nil, membroManifesto{}, nil, nil, novaFalha(codigoRecusa, "divergencia_hash", "O membro do conjunto diverge do manifesto.")
	}
	sha, err := lerSha(caminhoShaMembro(cfg.DiretorioBackup, membro.Nome), membro.Nome)
	if err != nil || sha != membro.Sha256 {
		_ = origem.Close()
		return nil, membroManifesto{}, nil, nil, novaFalha(codigoRecusa, "divergencia_hash", "O checksum auxiliar do membro diverge do manifesto.")
	}
	diretorio, err := os.MkdirTemp("", "frequenciapp-restaurar-")
	if err != nil {
		_ = origem.Close()
		return nil, membroManifesto{}, nil, nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível preparar o estágio privado da restauração.")
	}
	limpar := func() { _ = os.RemoveAll(diretorio) }
	estagio, err := os.OpenFile(filepath.Join(diretorio, membro.Nome), os.O_CREATE|os.O_EXCL|os.O_RDWR, 0o600)
	if err != nil {
		_ = origem.Close()
		limpar()
		return nil, membroManifesto{}, nil, nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível criar o estágio privado do membro local.")
	}
	falharCopia := func(erro error) (*manifesto, membroManifesto, *os.File, func(), error) {
		erroFechar := estagio.Close()
		_ = origem.Close()
		limpar()
		if erroFechar != nil {
			return nil, membroManifesto{}, nil, nil, falhaEstadoIncerto("Não foi possível fechar o estágio do membro local; o estado é incerto.", "Confira o espaço em disco e os temporários antes de repetir.")
		}
		return nil, membroManifesto{}, nil, nil, erro
	}
	if _, err := io.Copy(estagio, io.LimitReader(origem, membro.Bytes+1)); err != nil {
		return falharCopia(novaFalha(codigoRecusa, "divergencia_hash", "Não foi possível copiar o membro do conjunto para o estágio privado."))
	}
	if erroFechar := origem.Close(); erroFechar != nil {
		return falharCopia(novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível fechar o membro de origem do estágio."))
	}
	if _, err := estagio.Seek(0, io.SeekStart); err != nil {
		return falharCopia(novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível posicionar o estágio do membro local."))
	}
	hash, tamanho, err := hashArquivoAberto(estagio)
	if err != nil || hash != membro.Sha256 || tamanho != membro.Bytes {
		return falharCopia(novaFalha(codigoRecusa, "divergencia_hash", "O membro do conjunto diverge do manifesto depois da conferência."))
	}
	if err := estagio.Sync(); err != nil {
		return falharCopia(novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível sincronizar o estágio do membro local."))
	}
	return manifestoAtual, *membro, estagio, limpar, nil
}

func obterConjuntoRemoto(ctx context.Context, ex Executor, cfg *config, conjunto string) (*manifesto, membroManifesto, *os.File, func(), error) {
	if cfg.Remoto == "" {
		return nil, membroManifesto{}, nil, nil, falhaComDica(codigoUso, "sem_destino_remoto", "Não há destino remoto configurado.", "Informe remoto e arquivoRclone na configuração.")
	}
	confirmacaoAtual, err := lerConfirmacao(caminhoConfirmacao(cfg, conjunto), cfg, conjunto)
	if err != nil {
		return nil, membroManifesto{}, nil, nil, falhaComDica(codigoRecusa, "origem_remota_nao_confirmada", "A cópia remota não tem confirmação local com evidência de origem; a restauração no serviço em uso foi recusada.", "Preserve o espelho local e confirme o conjunto, ou use uma instância descartável isolada.")
	}
	espelho, bytesEspelho, err := lerManifesto(caminhoManifesto(cfg.DiretorioBackup, conjunto))
	if err != nil {
		return nil, membroManifesto{}, nil, nil, falhaComDica(codigoRecusa, "origem_nao_comprovada", "O manifesto local de origem está ausente; a restauração remota no serviço em uso foi recusada.", "Preserve o espelho local do conjunto ou use uma instância descartável isolada.")
	}
	if err := verificarOrigemLocal(cfg, conjunto, espelho, hashBytes(bytesEspelho)); err != nil {
		return nil, membroManifesto{}, nil, nil, err
	}
	if hashBytes(bytesEspelho) != confirmacaoAtual.ManifestoSha256 {
		return nil, membroManifesto{}, nil, nil, falhaComDica(codigoRecusa, "divergencia_hash", "O espelho local diverge da confirmação remota.", "Preserve o espelho original ou use uma instância descartável isolada.")
	}
	if membroEspelho := membroDump(espelho); membroEspelho == nil || membroEspelho.Sha256 != confirmacaoAtual.MembroSha256 {
		return nil, membroManifesto{}, nil, nil, falhaComDica(codigoRecusa, "divergencia_hash", "O membro do espelho local diverge da confirmação remota.", "Preserve o espelho original ou use uma instância descartável isolada.")
	}
	cfgRclone, limparRclone, err := prepararRcloneTemporario(cfg)
	if err != nil {
		return nil, membroManifesto{}, nil, nil, err
	}
	diretorio, err := os.MkdirTemp("", "frequenciapp-restaurar-")
	if err != nil {
		limparRclone()
		return nil, membroManifesto{}, nil, nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível preparar o estágio privado da restauração.")
	}
	limpar := func() {
		_ = os.RemoveAll(diretorio)
		limparRclone()
	}
	manifestoAtual, bytesManifesto, err := lerManifestoRemoto(ctx, ex, cfgRclone, conjunto)
	if err != nil {
		limpar()
		return nil, membroManifesto{}, nil, nil, err
	}
	if hashBytes(bytesManifesto) != confirmacaoAtual.ManifestoSha256 {
		limpar()
		return nil, membroManifesto{}, nil, nil, novaFalha(codigoRecusa, "divergencia_hash", "O manifesto remoto diverge da confirmação local.")
	}
	membro := membroDump(manifestoAtual)
	if membro == nil {
		limpar()
		return nil, membroManifesto{}, nil, nil, novaFalha(codigoRecusa, "formato_invalido", "O manifesto não informa o membro do dump.")
	}
	if membro.Sha256 != confirmacaoAtual.MembroSha256 {
		limpar()
		return nil, membroManifesto{}, nil, nil, novaFalha(codigoRecusa, "divergencia_hash", "O membro remoto diverge da confirmação local.")
	}
	if err := conferirCifraDoMembro(cfg, *membro); err != nil {
		limpar()
		return nil, membroManifesto{}, nil, nil, err
	}
	caminhoDump := filepath.Join(diretorio, membro.Nome)
	arquivo, err := os.OpenFile(caminhoDump, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0o600)
	if err != nil {
		limpar()
		return nil, membroManifesto{}, nil, nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível criar o estágio privado do membro remoto.")
	}
	fecharLimpar := func(erro error) (*manifesto, membroManifesto, *os.File, func(), error) {
		erroFechar := arquivo.Close()
		limpar()
		if erroFechar != nil {
			return nil, membroManifesto{}, nil, nil, falhaComDica(codigoOperacional, "falha_arquivo", "Não foi possível fechar o estágio do membro remoto.", "Confira o espaço em disco e repita.")
		}
		return nil, membroManifesto{}, nil, nil, erro
	}
	if _, err := cfgRclone.obterObjetoRemoto(ctx, ex, caminhoNoRemoto(cfgRclone, membro.Nome), membro.Bytes); err != nil {
		return fecharLimpar(err)
	}
	limitado := &escritorLimitado{escritor: arquivo, restante: membro.Bytes}
	var stderr bytes.Buffer
	if err := cfgRclone.executarRclone(ctx, ex, nil, limitado, &stderr, "cat", caminhoNoRemoto(cfgRclone, membro.Nome)); err != nil {
		erroFechar := arquivo.Close()
		limpar()
		if limitado.excedeu {
			return nil, membroManifesto{}, nil, nil, novaFalha(codigoRecusa, "divergencia_hash", "O membro remoto excede o tamanho declarado.")
		}
		if erroFechar != nil {
			return nil, membroManifesto{}, nil, nil, falhaComDica(codigoOperacional, "falha_envio", "Não foi possível baixar o membro remoto e fechar o estágio.", "Confira o destino rclone e a configuração de transporte.")
		}
		return nil, membroManifesto{}, nil, nil, falhaComDica(codigoOperacional, "falha_envio", "Não foi possível baixar o membro remoto.", "Confira o destino rclone e a configuração de transporte.")
	}
	if limitado.excedeu || limitado.restante != 0 {
		return fecharLimpar(novaFalha(codigoRecusa, "divergencia_hash", "O membro remoto não tem o tamanho declarado."))
	}
	if err := arquivo.Sync(); err != nil {
		return fecharLimpar(novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível sincronizar o membro remoto baixado."))
	}
	hash, tamanho, err := hashArquivoAberto(arquivo)
	if err != nil || hash != membro.Sha256 || tamanho != membro.Bytes {
		return fecharLimpar(novaFalha(codigoRecusa, "divergencia_hash", "O membro remoto baixado diverge do manifesto."))
	}
	shaEsperado := membro.Sha256 + "  " + membro.Nome + "\n"
	if err := conferirChecksumRemoto(ctx, ex, cfgRclone, caminhoNoRemoto(cfgRclone, membro.Nome+".sha256"), shaEsperado); err != nil {
		return fecharLimpar(err)
	}
	return manifestoAtual, *membro, arquivo, limpar, nil
}

type privilegioRestauracao struct {
	Super        bool `json:"super"`
	CriaPapel    bool `json:"criaPapel"`
	Replica      bool `json:"replica"`
	Bypass       bool `json:"bypass"`
	CriaBanco    bool `json:"criaBanco"`
	DonoBanco    bool `json:"donoBanco"`
	CriaNoBanco  bool `json:"criaNoBanco"`
	PapelEscrita bool `json:"papelEscrita"`
	Schemas      int  `json:"schemas"`
	Relacoes     int  `json:"relacoes"`
}

func verificarPrivilegioRestauracao(ctx context.Context, ex Executor, cfg *config) error {
	const consulta = `/* privilegio_restauracao */ SELECT json_build_object(
  'super', r.rolsuper,
  'criaPapel', r.rolcreaterole,
  'replica', r.rolreplication,
  'bypass', r.rolbypassrls,
  'criaBanco', r.rolcreatedb,
  'donoBanco', EXISTS (SELECT 1 FROM pg_database d WHERE d.datname = current_database() AND pg_has_role(current_user, d.datdba, 'MEMBER')),
  'criaNoBanco', has_database_privilege(current_user, current_database(), 'CREATE'),
  'papelEscrita', pg_has_role(current_user, 'pg_write_all_data', 'MEMBER'),
  'schemas', (SELECT count(*) FROM pg_namespace n WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema' AND (pg_has_role(current_user, n.nspowner, 'MEMBER') OR has_schema_privilege(current_user, n.oid, 'CREATE'))),
  'relacoes', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema' AND c.relkind IN ('r','p','v','m','f','S') AND (pg_has_role(current_user, c.relowner, 'MEMBER') OR CASE WHEN c.relkind = 'S' THEN has_sequence_privilege(current_user, c.oid, 'USAGE, UPDATE') ELSE has_table_privilege(current_user, c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') END))
)::text FROM pg_roles r WHERE r.rolname = current_user;`
	saida, err := consultaOneShot(ctx, ex, cfg, cfg.NomeBanco, consulta)
	if err != nil {
		if f, ok := err.(*falha); ok && f.motivo == "estado_incerto" {
			return f
		}
		return falhaComDica(codigoUso, "usuario_restauracao_inacessivel", "Não foi possível comprovar o privilégio do usuário de restauração.", "Informe usuarioRestauracao com uma conta capaz de acessar o banco e criar o scratch.")
	}
	var privilegios privilegioRestauracao
	if err := json.Unmarshal([]byte(strings.TrimSpace(saida)), &privilegios); err != nil {
		return falhaComDica(codigoUso, "usuario_restauracao_inacessivel", "Não foi possível interpretar o privilégio do usuário de restauração.", "Informe usuarioRestauracao com uma conta capaz de acessar o banco e criar o scratch.")
	}
	if privilegios.Super {
		return falhaComDica(codigoRecusa, "privilegio_excessivo", "A restauração exige um usuário sem superusuário.", "Configure usuarioRestauracao com uma conta de privilégio limitado.")
	}
	if privilegios.CriaPapel || privilegios.Replica || privilegios.Bypass || privilegios.DonoBanco ||
		privilegios.CriaNoBanco || privilegios.PapelEscrita || privilegios.Schemas > 0 || privilegios.Relacoes > 0 {
		return falhaComDica(codigoRecusa, "privilegio_excessivo", "O usuário de restauração não pode ter escrita ou propriedade no banco vivo.", "Configure usuarioRestauracao com uma conta sem escrita no banco vivo; material sem essa prova exige instância descartável isolada.")
	}
	if !privilegios.CriaBanco {
		return falhaComDica(codigoUso, "usuario_restauracao_sem_createdb", "O usuário de restauração precisa ter CREATEDB.", "Conceda CREATEDB à conta de restauração sem privilégios de escrita no banco vivo.")
	}
	return nil
}

func preservarScratchIncerto(scratch, mensagem string) (string, map[string]int64, *testemunha, error) {
	return "", nil, nil, falhaEstadoIncerto(
		mensagem+" Nenhum descarte do scratch "+scratch+" foi solicitado.",
		"Inspecione o banco scratch "+scratch+" e o serviço do banco antes de removê-lo.",
	)
}

func restaurarScratch(ctx context.Context, ex Executor, cfg *config, scratch string, manifestoAtual *manifesto, membro membroManifesto, arquivoCifrado *os.File, identidade string) (string, map[string]int64, *testemunha, error) {
	if err := verificarPrivilegioRestauracao(ctx, ex, cfg); err != nil {
		return "", nil, nil, err
	}
	if ctx.Err() != nil {
		return "", nil, nil, novaFalha(codigoOperacional, "operacao_cancelada", "A restauração foi interrompida antes de criar o banco scratch.")
	}
	var stdout, stderr bytes.Buffer
	if err := cfg.executarNoBanco(ctx, ex, nil, &stdout, &stderr,
		"createdb", "-w", "-U", cfg.UsuarioBanco, "-O", cfg.UsuarioBanco, "-T", "template0", scratch,
	); err != nil {
		return preservarScratchIncerto(scratch, "O resultado da criação do banco scratch não pôde ser comprovado.")
	}
	oidSaida, err := consultaOneShot(ctx, ex, cfg, cfg.NomeBanco, "SELECT oid::text FROM pg_database WHERE datname = '"+scratch+"';")
	if err != nil || strings.TrimSpace(oidSaida) == "" {
		return preservarScratchIncerto(scratch, "Não foi possível comprovar a identidade do banco scratch recém-criado.")
	}
	oidScratch := strings.TrimSpace(oidSaida)
	vazio, err := consultaOneShot(ctx, ex, cfg, scratch, "SELECT count(*) FROM pg_tables WHERE schemaname = 'public';")
	if err != nil {
		return preservarScratchIncerto(scratch, "Não foi possível provar que o banco scratch está vazio.")
	}
	if strings.TrimSpace(vazio) != "0" {
		return "", nil, nil, falhaComDica(codigoRecusa, "destino_nao_vazio", "O banco scratch não estava vazio; a restauração foi recusada e o banco foi preservado.", "Inspecione o banco scratch "+scratch+" antes de removê-lo.")
	}
	descartar := func(erroOriginal error) (string, map[string]int64, *testemunha, error) {
		ctxVerificacao, cancelarVerificacao := context.WithTimeout(context.Background(), 15*time.Second)
		consulta := fmt.Sprintf(
			"SELECT json_build_object('oid', (SELECT oid::text FROM pg_database WHERE datname = '%s'), 'sessoes', (SELECT count(*) FROM pg_stat_activity WHERE datname = '%s' AND pid <> pg_backend_pid()))::text;",
			scratch, scratch,
		)
		saida, err := consultaOneShot(ctxVerificacao, ex, cfg, cfg.NomeBanco, consulta)
		cancelarVerificacao()
		if err != nil {
			return preservarScratchIncerto(scratch, "Não foi possível verificar a identidade e as sessões do banco scratch antes do descarte.")
		}
		var estado struct {
			Oid     string `json:"oid"`
			Sessoes int64  `json:"sessoes"`
		}
		if err := json.Unmarshal([]byte(strings.TrimSpace(saida)), &estado); err != nil || estado.Oid != oidScratch || estado.Sessoes != 0 {
			return preservarScratchIncerto(scratch, "O banco scratch não pôde ser confirmado como o da própria tentativa sem trabalho ativo.")
		}
		ctxLimpeza, cancelarLimpeza := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancelarLimpeza()
		if err := descartarScratch(ctxLimpeza, ex, cfg, scratch); err != nil {
			return "", nil, nil, falhaEstadoIncerto(
				"O descarte do banco scratch "+scratch+" não pôde ser confirmado; o estado é incerto.",
				"Inspecione o banco scratch "+scratch+" e o serviço do banco antes de repetir.",
			)
		}
		return "", nil, nil, erroOriginal
	}
	if _, err := arquivoCifrado.Seek(0, io.SeekStart); err != nil {
		return descartar(novaFalha(codigoOperacional, "falha_restauracao", "Não foi possível reposicionar o dump cifrado."))
	}
	nomeDecifra, argsDecifra := prepararDecifra(cfg, identidade)
	controleRestaura, err := cfg.novoControleProcesso()
	if err != nil {
		return descartar(novaFalha(codigoOperacional, "falha_restauracao", "Não foi possível preparar o controle do pg_restore."))
	}
	var stderrDecifra, stderrRestaura bytes.Buffer
	produtor := Comando{
		Nome:        nomeDecifra,
		Args:        argsDecifra,
		Stdin:       arquivoCifrado,
		Stderr:      &stderrDecifra,
		SemTerminal: true,
	}
	consumidor := Comando{
		Nome: "docker",
		Args: cfg.argumentosNoBanco(controleRestaura,
			"pg_restore", "-w", "-U", cfg.UsuarioBanco, "--exit-on-error", "--single-transaction", "--no-owner", "--no-privileges",
			"--dbname", scratch,
		),
		Dir:    cfg.DiretorioCompose,
		Env:    ambienteCompose(),
		Stdout: &stdout,
		Stderr: &stderrRestaura, SemTerminal: true,
	}
	resultado := executarFluxo(ctx, ex, produtor, consumidor)
	statusRestaura, erroEncerramento := cfg.confirmarTermino(ex, controleRestaura)
	if erroEncerramento != nil {
		return preservarScratchIncerto(scratch, "Não foi possível confirmar o término do pg_restore.")
	}
	if resultado.CanceladoExternamente {
		return descartar(falhaComDica(codigoOperacional, "operacao_cancelada", "A restauração foi interrompida antes de concluir.", "O scratch só é descartado se a própria tentativa e a ausência de trabalho forem comprovadas."))
	}
	switch resultado.LadoPrincipal {
	case "consumidor":
		return descartar(falhaComDica(codigoOperacional, "falha_restauracao", "O pg_restore falhou.", "O descarte do scratch só ocorre após a prova de identidade e ausência de trabalho."))
	case "produtor":
		return descartar(novaFalha(codigoOperacional, "falha_cifra", "A decifração do dump falhou."))
	default:
		if resultado.ErroProdutor != nil {
			return descartar(novaFalha(codigoOperacional, "falha_cifra", "A decifração do dump falhou."))
		}
		if resultado.ErroConsumidor != nil || statusRestaura != 0 {
			return descartar(falhaComDica(codigoOperacional, "falha_restauracao", "O pg_restore falhou.", "O descarte do scratch só ocorre após a prova de identidade e ausência de trabalho."))
		}
	}
	contagens, testemunhaAtual, err := consultarTabelas(func(sql string) (string, error) {
		return consultaOneShot(ctx, ex, cfg, scratch, sql)
	})
	if err != nil {
		if f, ok := err.(*falha); ok && f.motivo == "estado_incerto" {
			return preservarScratchIncerto(scratch, "O término de uma consulta ao banco scratch não pôde ser comprovado.")
		}
		return descartar(err)
	}
	if err := compararTabelas(manifestoAtual, contagens, testemunhaAtual); err != nil {
		return descartar(err)
	}
	return scratch, contagens, testemunhaAtual, nil
}

func prepararDecifra(cfg *config, identidade string) (string, []string) {
	if cfg.Cifra.Tipo == "age" {
		return "age", []string{"--decrypt", "--identity", identidade}
	}
	return "gpg", []string{"--batch", "--pinentry-mode", "error", "--decrypt"}
}

func nomeScratch(nomeBanco string) (string, error) {
	var aleatorio [4]byte
	if _, err := rand.Read(aleatorio[:]); err != nil {
		return "", novaFalha(codigoOperacional, "falha_restauracao", "Não foi possível gerar o nome do banco scratch.")
	}
	sufixo := "-restore-" + hex.EncodeToString(aleatorio[:])
	base := nomeBanco
	if len(base)+len(sufixo) > 63 {
		base = base[:63-len(sufixo)]
	}
	return base + sufixo, nil
}

func descartarScratch(ctx context.Context, ex Executor, cfg *config, scratch string) error {
	var stdout, stderr bytes.Buffer
	if err := cfg.executarNoBanco(ctx, ex, nil, &stdout, &stderr, "dropdb", "-w", "-U", cfg.UsuarioBanco, "--if-exists", scratch); err != nil {
		return novaFalha(codigoOperacional, "falha_restauracao", "Não foi possível descartar o banco scratch.")
	}
	return nil
}
