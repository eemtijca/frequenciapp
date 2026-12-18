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
	"strconv"
	"strings"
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
	var registroRecuperacao *registroAtualizacao
	if op.recuperar {
		if err := cfg.validarCompose(ctx, ex); err != nil {
			return resposta{}, err
		}
		reg, _, ativo, falhaBloqueio := registroAtivo(cfg)
		if falhaBloqueio != nil {
			return resposta{}, falhaBloqueio
		}
		if !ativo || reg == nil || reg.Id != op.transacao {
			return resposta{}, falhaComDica(codigoRecusa, "transacao_divergente", "A transação informada não corresponde ao estado bloqueado.", "Use o identificador exato do registro de atualização bloqueada.")
		}
		registroRecuperacao = reg
	} else if bloqueio := recusarEstadoBloqueado(cfg); bloqueio != nil {
		return resposta{}, bloqueio
	}
	leitor := bufio.NewReader(entrada)
	interativo := ehTerminal(entrada)
	if op.conjunto == "" {
		if strings.EqualFold(strings.TrimSpace(op.origem), "remoto") {
			return resposta{}, novaFalha(codigoUso, "uso_invalido", "Para restauração remota, informe o ID exato com --conjunto.")
		}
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
		fmt.Fprintf(erros, "Contêiner: %s\nUsuário de restauração: %s\nO destino será um novo banco scratch.\n", cfg.alvoBanco, cfgRestauracao.UsuarioBanco)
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
	if ctx.Err() != nil {
		return resposta{}, restauracaoCanceladaAntesDoScratch()
	}
	guarda, err := travar(cfg)
	if err != nil {
		return resposta{}, err
	}
	defer guarda.liberar()
	if op.recuperar {
		reg, _, ativo, falhaBloqueio := registroAtivo(cfg)
		if falhaBloqueio != nil {
			return resposta{}, falhaBloqueio
		}
		if !ativo || reg == nil || reg.Id != op.transacao {
			return resposta{}, falhaComDica(codigoRecusa, "transacao_divergente", "A transação informada não corresponde ao estado bloqueado.", "Use o identificador exato do registro de atualização bloqueada.")
		}
		registroRecuperacao = reg
		if err := cfg.escritoresDrenados(ctx, ex, registroRecuperacao); err != nil {
			return resposta{}, err
		}
	} else if bloqueio := recusarEstadoBloqueado(cfg); bloqueio != nil {
		return resposta{}, bloqueio
	}

	var (
		manifestoAtual *manifesto
		hashManifesto  string
		membro         membroManifesto
		arquivoDump    *os.File
		limparOrigem   func()
	)
	if op.origem == "local" {
		manifestoAtual, hashManifesto, membro, arquivoDump, limparOrigem, err = obterConjuntoLocal(cfg, op.conjunto)
	} else {
		manifestoAtual, hashManifesto, membro, arquivoDump, limparOrigem, err = obterConjuntoRemoto(ctx, ex, cfg, op.conjunto)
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
	if ctx.Err() != nil {
		return resposta{}, restauracaoCanceladaAntesDoScratch()
	}
	scratch, err := nomeScratch(cfg.NomeBanco)
	if err != nil {
		return resposta{}, err
	}
	finalizarPendencia, err := iniciarPendencia(ex, &cfgRestauracao, "restaurar", scratch)
	if err != nil {
		return resposta{}, err
	}
	_, oidRestaurado, contagens, testemunha, err := restaurarScratch(ctx, ex, &cfgRestauracao, scratch, manifestoAtual, membro, arquivoDump, op.identidade)
	if err := finalizarPendencia(err); err != nil {
		return resposta{}, err
	}
	if op.recuperar {
		evento := eventoRecuperacao{
			Tipo: "recuperacao_restauracao", Conjunto: manifestoAtual.Conjunto, Origem: op.origem,
			ManifestoSha256: hashManifesto, MembroSha256: membro.Sha256,
			RemotoConfirmado: op.origem == "remoto", BancoRestaurado: scratch, OidRestaurado: oidRestaurado,
		}
		if errEvento := registrarEventoRecuperacao(cfg, op.transacao, evento); errEvento != nil {
			return resposta{}, errEvento
		}
	}
	dados := map[string]any{
		"conjunto":           op.conjunto,
		"origem":             op.origem,
		"bancoOriginal":      cfg.NomeBanco,
		"usuarioRestauracao": cfgRestauracao.UsuarioBanco,
		"scratch":            scratch,
		"tabelas":            contagens,
		"tabelaTestemunha":   testemunha,
	}
	if op.recuperar {
		dados["transacao"] = op.transacao
		dados["recuperacao"] = true
	}
	return respostaOk("restaurar", fmt.Sprintf("Restauração concluída no banco scratch %s; contagens e testemunha conferidas.", scratch), dados), nil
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

func obterConjuntoLocal(cfg *config, conjunto string) (*manifesto, string, membroManifesto, *os.File, func(), error) {
	manifestoAtual, bytesManifesto, err := lerManifesto(caminhoManifesto(cfg.DiretorioBackup, conjunto))
	if err != nil {
		return nil, "", membroManifesto{}, nil, nil, err
	}
	hashManifesto := hashBytes(bytesManifesto)
	if err := verificarOrigemLocal(cfg, conjunto, manifestoAtual, hashManifesto); err != nil {
		return nil, "", membroManifesto{}, nil, nil, err
	}
	membro := membroDump(manifestoAtual)
	if membro == nil {
		return nil, "", membroManifesto{}, nil, nil, novaFalha(codigoRecusa, "formato_invalido", "O manifesto não informa o membro do dump.")
	}
	if err := conferirCifraDoMembro(cfg, *membro); err != nil {
		return nil, "", membroManifesto{}, nil, nil, err
	}
	origem, err := abrirMembroLocal(cfg.DiretorioBackup, *membro)
	if err != nil {
		return nil, "", membroManifesto{}, nil, nil, err
	}
	sha, err := lerSha(caminhoShaMembro(cfg.DiretorioBackup, membro.Nome), membro.Nome)
	if err != nil || sha != membro.Sha256 {
		_ = origem.Close()
		return nil, "", membroManifesto{}, nil, nil, novaFalha(codigoRecusa, "divergencia_hash", "O checksum auxiliar do membro diverge do manifesto.")
	}
	diretorio, err := os.MkdirTemp("", "frequenciapp-restaurar-")
	if err != nil {
		_ = origem.Close()
		return nil, "", membroManifesto{}, nil, nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível preparar o estágio privado da restauração.")
	}
	limpar := func() { _ = os.RemoveAll(diretorio) }
	estagio, err := os.OpenFile(filepath.Join(diretorio, membro.Nome), os.O_CREATE|os.O_EXCL|os.O_RDWR, 0o600)
	if err != nil {
		_ = origem.Close()
		limpar()
		return nil, "", membroManifesto{}, nil, nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível criar o estágio privado do membro local.")
	}
	falharCopia := func(erro error) (*manifesto, string, membroManifesto, *os.File, func(), error) {
		erroFechar := estagio.Close()
		_ = origem.Close()
		limpar()
		if erroFechar != nil {
			return nil, "", membroManifesto{}, nil, nil, falhaEstadoIncerto("Não foi possível fechar o estágio do membro local; o estado é incerto.", "Confira o espaço em disco e os temporários antes de repetir.")
		}
		return nil, "", membroManifesto{}, nil, nil, erro
	}
	if err := copiarMembroExato(estagio, origem, membro.Bytes); err != nil {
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
	return manifestoAtual, hashManifesto, *membro, estagio, limpar, nil
}

func obterConjuntoRemoto(ctx context.Context, ex Executor, cfg *config, conjunto string) (*manifesto, string, membroManifesto, *os.File, func(), error) {
	if cfg.Remoto == "" {
		return nil, "", membroManifesto{}, nil, nil, falhaComDica(codigoUso, "sem_destino_remoto", "Não há destino remoto configurado.", "Informe remoto e arquivoRclone na configuração.")
	}
	confirmacaoAtual, err := lerConfirmacao(caminhoConfirmacao(cfg, conjunto), cfg, conjunto)
	if err != nil {
		return nil, "", membroManifesto{}, nil, nil, falhaComDica(codigoRecusa, "origem_remota_nao_confirmada", "A cópia remota não tem confirmação local válida; a restauração foi recusada.", "Recupere a confirmação da custódia ou confirme usando o manifesto e a evidência originais.")
	}
	espelho, bytesEspelho, err := lerManifesto(caminhoManifesto(cfg.DiretorioBackup, conjunto))
	if err != nil {
		return nil, "", membroManifesto{}, nil, nil, falhaComDica(codigoRecusa, "origem_nao_comprovada", "Não foi possível conferir o manifesto de origem local; a restauração remota foi recusada.", "Recupere o manifesto original da custódia independente.")
	}
	if err := verificarOrigemLocal(cfg, conjunto, espelho, hashBytes(bytesEspelho)); err != nil {
		return nil, "", membroManifesto{}, nil, nil, err
	}
	if hashBytes(bytesEspelho) != confirmacaoAtual.ManifestoSha256 {
		return nil, "", membroManifesto{}, nil, nil, falhaComDica(codigoRecusa, "divergencia_hash", "O espelho local diverge da confirmação remota.", "Preserve os arquivos e confira o manifesto original e a confirmação.")
	}
	if membroEspelho := membroDump(espelho); membroEspelho == nil || membroEspelho.Sha256 != confirmacaoAtual.MembroSha256 {
		return nil, "", membroManifesto{}, nil, nil, falhaComDica(codigoRecusa, "divergencia_hash", "O membro do espelho local diverge da confirmação remota.", "Confira o manifesto e a confirmação da custódia independente.")
	}
	cfgRclone, limparRclone, err := prepararRcloneTemporario(cfg)
	if err != nil {
		return nil, "", membroManifesto{}, nil, nil, err
	}
	diretorio, err := os.MkdirTemp("", "frequenciapp-restaurar-")
	if err != nil {
		limparRclone()
		return nil, "", membroManifesto{}, nil, nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível preparar o estágio privado da restauração.")
	}
	limpar := func() {
		_ = os.RemoveAll(diretorio)
		limparRclone()
	}
	manifestoAtual, bytesManifesto, err := lerManifestoRemoto(ctx, ex, cfgRclone, conjunto)
	if err != nil {
		limpar()
		return nil, "", membroManifesto{}, nil, nil, err
	}
	if hashBytes(bytesManifesto) != confirmacaoAtual.ManifestoSha256 {
		limpar()
		return nil, "", membroManifesto{}, nil, nil, novaFalha(codigoRecusa, "divergencia_hash", "O manifesto remoto diverge da confirmação local.")
	}
	membro := membroDump(manifestoAtual)
	if membro == nil {
		limpar()
		return nil, "", membroManifesto{}, nil, nil, novaFalha(codigoRecusa, "formato_invalido", "O manifesto não informa o membro do dump.")
	}
	if membro.Sha256 != confirmacaoAtual.MembroSha256 {
		limpar()
		return nil, "", membroManifesto{}, nil, nil, novaFalha(codigoRecusa, "divergencia_hash", "O membro remoto diverge da confirmação local.")
	}
	if err := conferirCifraDoMembro(cfg, *membro); err != nil {
		limpar()
		return nil, "", membroManifesto{}, nil, nil, err
	}
	caminhoDump := filepath.Join(diretorio, membro.Nome)
	arquivo, err := os.OpenFile(caminhoDump, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0o600)
	if err != nil {
		limpar()
		return nil, "", membroManifesto{}, nil, nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível criar o estágio privado do membro remoto.")
	}
	fecharLimpar := func(erro error) (*manifesto, string, membroManifesto, *os.File, func(), error) {
		erroFechar := arquivo.Close()
		limpar()
		if erroFechar != nil {
			return nil, "", membroManifesto{}, nil, nil, falhaComDica(codigoOperacional, "falha_arquivo", "Não foi possível fechar o estágio do membro remoto.", "Confira o espaço em disco e repita.")
		}
		return nil, "", membroManifesto{}, nil, nil, erro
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
			return nil, "", membroManifesto{}, nil, nil, novaFalha(codigoRecusa, "divergencia_hash", "O membro remoto excede o tamanho declarado.")
		}
		if erroFechar != nil {
			return nil, "", membroManifesto{}, nil, nil, falhaComDica(codigoOperacional, "falha_envio", "Não foi possível baixar o membro remoto e fechar o estágio.", "Confira o destino rclone e a configuração de transporte.")
		}
		return nil, "", membroManifesto{}, nil, nil, falhaComDica(codigoOperacional, "falha_envio", "Não foi possível baixar o membro remoto.", "Confira o destino rclone e a configuração de transporte.")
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
	return manifestoAtual, hashBytes(bytesManifesto), *membro, arquivo, limpar, nil
}

const bancoControleRestauracao = "postgres"

func verificarPrivilegioRestauracao(ctx context.Context, ex Executor, cfg *config, bancoOriginal string) error {
	if !regexIdentificador.MatchString(bancoOriginal) || bancoOriginal == bancoControleRestauracao {
		return novaFalha(codigoUso, "uso_invalido", "A restauração exige que o banco protegido seja distinto do banco de controle postgres.")
	}
	// Impede admissão no banco vivo em vez de tentar enumerar todas as ACLs de escrita.
	consulta := fmt.Sprintf(`/* privilegio_restauracao */ SELECT pg_catalog.json_build_object(
  'papel', current_user,
  'criaBanco', r.rolcreatedb,
  'limitado', r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member = r.oid),
  'isolado', NOT d.datistemplate AND d.datdba <> r.oid
    AND NOT pg_catalog.has_database_privilege(r.oid, d.oid, 'CONNECT')
    AND NOT pg_catalog.has_database_privilege('pg_database_owner', d.oid, 'CONNECT')
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_stat_activity a WHERE a.datid = d.oid AND a.usesysid = r.oid)
)::text FROM pg_catalog.pg_roles r CROSS JOIN pg_catalog.pg_database d
WHERE r.rolname = current_user AND current_user = session_user AND d.datname = '%s';`, bancoOriginal)
	saida, err := consultaOneShot(ctx, ex, cfg, bancoControleRestauracao, consulta)
	if err != nil {
		if f, ok := err.(*falha); ok && f.motivo == "estado_incerto" {
			return f
		}
		if ctx.Err() != nil {
			return restauracaoCanceladaAntesDoScratch()
		}
		return falhaComDica(codigoUso, "usuario_restauracao_inacessivel", "Não foi possível consultar o papel de restauração no banco de controle postgres.", "Confira o papel dedicado e seu acesso ao banco de controle.")
	}
	var prova struct {
		Papel     string `json:"papel"`
		CriaBanco bool   `json:"criaBanco"`
		Limitado  bool   `json:"limitado"`
		Isolado   bool   `json:"isolado"`
	}
	if err := json.Unmarshal([]byte(saida), &prova); err != nil || prova.Papel != cfg.UsuarioBanco {
		return novaFalha(codigoUso, "usuario_restauracao_inacessivel", "Não foi possível identificar o papel e o banco protegido no PostgreSQL.")
	}
	if !prova.Limitado || !prova.Isolado {
		return falhaComDica(codigoRecusa, "privilegio_excessivo", "O papel de restauração precisa ser dedicado, sem privilégios especiais, sem outros papéis e sem acesso ao banco protegido.", "Se não puder comprovar essa separação no serviço em uso, use uma instância descartável isolada.")
	}
	if !prova.CriaBanco {
		return novaFalha(codigoUso, "usuario_restauracao_sem_createdb", "O papel de restauração precisa ter CREATEDB.")
	}
	return nil
}

func preservarScratchIncerto(scratch, mensagem string) (string, uint32, map[string]int64, *testemunha, error) {
	return "", 0, nil, nil, falhaEstadoIncerto(
		mensagem+" Nenhum descarte do scratch "+scratch+" foi solicitado.",
		"Inspecione o banco scratch "+scratch+" e o serviço do banco antes de removê-lo.",
	)
}

func restauracaoCanceladaAntesDoScratch() *falha {
	return novaFalha(codigoOperacional, "operacao_cancelada", "A restauração foi interrompida antes de criar o banco scratch.")
}

func restaurarScratch(ctx context.Context, ex Executor, cfg *config, scratch string, manifestoAtual *manifesto, membro membroManifesto, arquivoCifrado *os.File, identidade string) (string, uint32, map[string]int64, *testemunha, error) {
	bancoOriginal := cfg.NomeBanco
	controle := *cfg
	controle.NomeBanco = bancoControleRestauracao
	cfg = &controle
	if err := verificarPrivilegioRestauracao(ctx, ex, cfg, bancoOriginal); err != nil {
		return "", 0, nil, nil, err
	}
	if ctx.Err() != nil {
		return "", 0, nil, nil, restauracaoCanceladaAntesDoScratch()
	}
	var stdout, stderr bytes.Buffer
	if err := cfg.executarNoBanco(ctx, ex, nil, &stdout, &stderr,
		"createdb", "-w", "-U", cfg.UsuarioBanco, "--maintenance-db", cfg.NomeBanco, "-O", cfg.UsuarioBanco, "-T", "template0", scratch,
	); err != nil {
		if comandoNaoIniciado(err) {
			if ctx.Err() != nil {
				return "", 0, nil, nil, restauracaoCanceladaAntesDoScratch()
			}
			return "", 0, nil, nil, novaFalha(codigoOperacional, "falha_restauracao", "O cliente de criação do scratch não chegou a iniciar.")
		}
		return preservarScratchIncerto(scratch, "O resultado da criação do banco scratch não pôde ser comprovado.")
	}
	oidSaida, err := consultaOneShot(ctx, ex, cfg, cfg.NomeBanco, "SELECT oid::text FROM pg_database WHERE datname = '"+scratch+"';")
	oidScratch, erroOID := strconv.ParseUint(oidSaida, 10, 32)
	if err != nil || erroOID != nil || oidScratch == 0 {
		return preservarScratchIncerto(scratch, "Não foi possível comprovar a identidade do banco scratch recém-criado.")
	}
	vazio, err := consultaOneShot(ctx, ex, cfg, scratch, "SELECT count(*) FROM pg_tables WHERE schemaname = 'public';")
	if err != nil {
		return preservarScratchIncerto(scratch, "Não foi possível provar que o banco scratch está vazio.")
	}
	if strings.TrimSpace(vazio) != "0" {
		return "", 0, nil, nil, falhaComDica(codigoRecusa, "destino_nao_vazio", "O banco scratch não estava vazio; a restauração foi recusada e o banco foi preservado.", "Inspecione o banco scratch "+scratch+" antes de removê-lo.")
	}
	descartar := func(erroOriginal error) (string, uint32, map[string]int64, *testemunha, error) {
		ctxLimpeza, cancelarLimpeza := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancelarLimpeza()
		descartado, err := descartarScratch(ctxLimpeza, ex, cfg, scratch, oidScratch)
		if err != nil {
			return "", 0, nil, nil, falhaEstadoIncerto(
				"Não foi possível confirmar o resultado da reserva e do descarte do scratch "+scratch+".",
				"Inspecione o contêiner, o scratch e o nome reservado no registro antes de repetir.",
			)
		}
		if !descartado {
			return preservarScratchIncerto(scratch, "Não foi possível reservar o banco scratch com o OID da tentativa.")
		}
		return "", 0, nil, nil, erroOriginal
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
	statusRestaura := 0
	if !comandoNaoIniciado(resultado.ErroConsumidor) {
		var erroEncerramento error
		statusRestaura, erroEncerramento = cfg.confirmarTermino(ex, controleRestaura)
		if erroEncerramento != nil {
			return preservarScratchIncerto(scratch, "Não foi possível confirmar o término do pg_restore.")
		}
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
	return scratch, uint32(oidScratch), contagens, testemunhaAtual, nil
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

func descartarScratch(ctx context.Context, ex Executor, cfg *config, scratch string, oid uint64) (bool, error) {
	if cfg.tentativaBanco == nil || cfg.tentativaBanco.scratchDescarte == "" {
		return false, nil
	}
	// O RENAME bloqueia o banco até o fim da transação. Só confirma a reserva
	// se o objeto renomeado ainda tiver o OID esperado. DROP nunca usa o nome antigo.
	const sql = `SET lock_timeout = '5s';
BEGIN;
SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_database WHERE oid = :'oid'::oid AND datname = :'scratch') AS proprio \gset
\if :proprio
  ALTER DATABASE :"scratch" RENAME TO :"reserva";
  SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_database WHERE oid = :'oid'::oid AND datname = :'reserva') AS proprio \gset
\endif
\if :proprio
  COMMIT;
  DROP DATABASE :"reserva";
  \echo descartado
\else
  ROLLBACK;
  \echo preservado
\endif
`
	var stdout, stderr bytes.Buffer
	if err := cfg.executarNoBanco(ctx, ex, strings.NewReader(sql), &stdout, &stderr,
		"psql", "-X", "-w", "-qAt", "-v", "ON_ERROR_STOP=1", "-U", cfg.UsuarioBanco, "-d", cfg.NomeBanco, "-f", "-",
		"-v", "scratch="+scratch, "-v", "reserva="+cfg.tentativaBanco.scratchDescarte, "-v", "oid="+strconv.FormatUint(oid, 10),
	); err != nil {
		return false, err
	}
	switch strings.TrimSpace(stdout.String()) {
	case "descartado":
		return true, nil
	case "preservado":
		return false, nil
	default:
		return false, novaFalha(codigoOperacional, "falha_restauracao", "O descarte não devolveu um resultado reconhecido.")
	}
}
