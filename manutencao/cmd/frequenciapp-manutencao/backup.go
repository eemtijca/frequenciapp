// Cria o conjunto cifrado em streaming, publica a cópia remota e registra a confirmação.
package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"hash"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

func comandoBackup(ctx context.Context, ex Executor, op *opcoes, entrada io.Reader, erros io.Writer) (resposta, error) {
	caminho, err := op.caminhoConfig()
	if err != nil {
		return resposta{}, err
	}
	cfg, err := carregarConfig(caminho)
	if err != nil {
		return resposta{}, err
	}
	if op.recuperar {
		return comandoBackupRecuperacao(ctx, ex, cfg, op, erros)
	}
	if bloqueio := recusarEstadoBloqueado(cfg); bloqueio != nil {
		return resposta{}, bloqueio
	}
	montado, err := cfg.abrirBackupParaEfeito(ctx, ex)
	if err != nil {
		return resposta{}, err
	}
	defer montado.fechar()
	if op.simular {
		return backupSimulado(ctx, ex, cfg)
	}
	if err := cfg.validarCompose(ctx, ex); err != nil {
		return resposta{}, err
	}
	if ctx.Err() != nil {
		return resposta{}, backupCancelado()
	}
	if err := cfg.conferirBackupParaEfeito(ctx, ex, montado); err != nil {
		return resposta{}, err
	}
	guarda, err := travar(cfg)
	if err != nil {
		return resposta{}, err
	}
	defer guarda.liberar()
	if bloqueio := recusarEstadoBloqueado(cfg); bloqueio != nil {
		return resposta{}, bloqueio
	}
	if err := prepararDiretorioEstado(cfg); err != nil {
		return resposta{}, err
	}
	finalizarPendencia, err := iniciarPendencia(ex, cfg, "backup", "")
	if err != nil {
		return resposta{}, err
	}
	resp, err := criarConjunto(ctx, ex, cfg, montado, erros)
	if err := finalizarPendencia(err); err != nil {
		return resposta{}, err
	}
	return resp, nil
}

func comandoBackupRecuperacao(ctx context.Context, ex Executor, cfg *config, op *opcoes, erros io.Writer) (resposta, error) {
	if !op.confirmar {
		return resposta{}, falhaComDica(codigoUso, "confirmacao_ausente", "O backup de recuperação exige --confirmar.", "Revise a transação bloqueada e repita com --confirmar.")
	}
	montado, err := cfg.abrirBackupParaEfeito(ctx, ex)
	if err != nil {
		return resposta{}, err
	}
	defer montado.fechar()
	if err := cfg.validarCompose(ctx, ex); err != nil {
		return resposta{}, err
	}
	if err := cfg.conferirBackupParaEfeito(ctx, ex, montado); err != nil {
		return resposta{}, err
	}
	guarda, err := travar(cfg)
	if err != nil {
		return resposta{}, err
	}
	defer guarda.liberar()
	reg, caminhoRegistro, ativo, falhaBloqueio := registroAtivo(cfg)
	if falhaBloqueio != nil {
		return resposta{}, falhaBloqueio
	}
	if !ativo || reg == nil || reg.Id != op.transacao {
		return resposta{}, falhaComDica(codigoRecusa, "transacao_divergente", "A transação informada não corresponde ao estado bloqueado.", "Use o identificador exato do registro de atualização bloqueada.")
	}
	if err := cfg.escritoresDrenadosComRegistro(ctx, ex, reg, caminhoRegistro); err != nil {
		return resposta{}, err
	}
	if err := cfg.conferirBackupParaEfeito(ctx, ex, montado); err != nil {
		return resposta{}, err
	}
	if err := prepararDiretorioEstado(cfg); err != nil {
		return resposta{}, err
	}
	finalizarPendencia, err := iniciarPendencia(ex, cfg, "backup-recuperacao", "")
	if err != nil {
		return resposta{}, err
	}
	resp, err := criarConjunto(ctx, ex, cfg, montado, erros)
	if erroFinal := finalizarPendencia(err); erroFinal != nil {
		return resposta{}, erroFinal
	}
	if err != nil {
		return resposta{}, err
	}
	conjunto, _ := resp.Dados["conjunto"].(string)
	manifestoSha, _ := resp.Dados["manifestoSha256"].(string)
	remotoConfirmado, _ := resp.Dados["remotoConfirmado"].(bool)
	membroSha := ""
	if manifestoLocal, _, erroManifesto := lerManifesto(caminhoManifesto(montado.caminhoLocal(cfg.DiretorioBackup), conjunto)); erroManifesto == nil {
		if membro := membroDump(manifestoLocal); membro != nil {
			membroSha = membro.Sha256
		}
	}
	if !validarSha256(membroSha) {
		return resposta{}, novaFalha(codigoOperacional, "falha_operacional", "O backup de recuperação não devolveu um manifesto verificável.")
	}
	if err := cfg.conferirMontagemBackup(ctx, ex, montado); err != nil {
		return resposta{}, err
	}
	evento := eventoRecuperacao{Tipo: "recuperacao_backup", Conjunto: conjunto, ManifestoSha256: manifestoSha, MembroSha256: membroSha, RemotoConfirmado: remotoConfirmado}
	if err := registrarEventoRecuperacao(cfg, op.transacao, evento); err != nil {
		return resposta{}, err
	}
	dados := map[string]any{"conjunto": conjunto, "manifestoSha256": manifestoSha, "remotoConfirmado": remotoConfirmado, "transacao": op.transacao, "recuperacao": true}
	return respostaOk("backup", fmt.Sprintf("Backup de recuperação %s criado para a transação %s.", conjunto, op.transacao), dados), nil
}

func backupSimulado(ctx context.Context, ex Executor, cfg *config) (resposta, error) {
	if err := cfg.validarCompose(ctx, ex); err != nil {
		return resposta{}, err
	}
	ctx, cancelar := context.WithTimeout(ctx, 10*time.Second)
	defer cancelar()
	var saida bytes.Buffer
	err := ex.Executar(ctx, Comando{
		Nome: "docker",
		Args: cfg.argumentosExecFixado("frequenciapp-man-simulacao", "psql", "-X", "-w", "-qAt", "-v", "ON_ERROR_STOP=1",
			"-U", cfg.UsuarioBanco, "-d", cfg.NomeBanco, "-c", "BEGIN READ ONLY; SELECT 1; ROLLBACK;"),
		Dir: cfg.DiretorioCompose, Env: ambienteCompose(), Stdout: &saida, SemTerminal: true,
	})
	if err != nil {
		return resposta{}, novaFalha(codigoOperacional, "falha_banco", "Não foi possível consultar o banco na simulação.")
	}
	if strings.TrimSpace(saida.String()) != "1" {
		return resposta{}, novaFalha(codigoOperacional, "falha_banco", "O banco não respondeu à consulta de simulação.")
	}
	return respostaOk("backup", "Simulação concluída; nenhum arquivo foi criado.", map[string]any{
		"simulado":  true,
		"diretorio": cfg.DiretorioBackup,
		"destino":   cfg.Remoto,
		"cifra":     cfg.Cifra.Tipo,
	}), nil
}

func criarConjunto(ctx context.Context, ex Executor, cfg *config, montado *diretorioBackupMontado, erros io.Writer) (resp resposta, retErr error) {
	// O chamador mantém o descritor conferido antes dos efeitos. Ele ancora
	// as escritas locais e a limpeza, mesmo se o caminho textual mudar.
	diretorio := montado.caminhoLocal(cfg.DiretorioBackup)
	sessao, err := iniciarSessaoSQL(ctx, ex, cfg)
	if err != nil {
		return resposta{}, err
	}
	defer func() {
		if erroFechar := sessao.fechar(); erroFechar != nil {
			if retErr == nil {
				resp = resposta{}
				retErr = erroFechar
			} else if f, ok := erroFechar.(*falha); ok && f.motivo == "estado_incerto" {
				retErr = f
			}
		}
	}()

	nome, err := gerarNomeConjunto()
	if err != nil {
		return resposta{}, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível gerar o nome do conjunto.")
	}
	extensao := extensaoCifra(cfg)
	nomeMembro := nome + ".dump." + extensao
	caminhoFinal := filepath.Join(diretorio, nomeMembro)
	caminhoParcial := caminhoFinal + ".partial"
	if err := cfg.conferirBackupParaEfeito(ctx, ex, montado); err != nil {
		return resposta{}, err
	}
	arquivoParcial, err := os.OpenFile(caminhoParcial, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		if errors.Is(err, os.ErrExist) {
			return resposta{}, novaFalha(codigoRecusa, "conjunto_existente", "O nome do conjunto já foi reservado; nada foi substituído.")
		}
		return resposta{}, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível criar o arquivo parcial do backup.")
	}
	removerParcial := true
	arquivoFechado := false
	defer func() {
		if !arquivoFechado {
			if erroFechar := arquivoParcial.Close(); erroFechar != nil && retErr == nil {
				resp = resposta{}
				retErr = novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível fechar o arquivo do backup.")
			}
		}
		if removerParcial {
			_ = os.Remove(caminhoParcial)
		}
	}()

	nomeCifra, argsCifra, limparCifra, err := prepararCifra(ctx, ex, cfg)
	if err != nil {
		return resposta{}, err
	}
	defer limparCifra()

	controleDump, err := cfg.novoControleProcesso()
	if err != nil {
		return resposta{}, novaFalha(codigoOperacional, "falha_operacional", "Não foi possível preparar o controle do dump.")
	}
	var (
		stderrDump  bytes.Buffer
		stderrCifra bytes.Buffer
	)
	resultado := executarFluxo(ctx, ex,
		Comando{
			Nome: "docker",
			Args: cfg.argumentosNoBanco(controleDump, "pg_dump",
				"-w", "-U", cfg.UsuarioBanco, "-d", cfg.NomeBanco,
				"-Fc", "--no-owner", "--no-privileges", "--snapshot="+sessao.snapshot,
			),
			Dir: cfg.DiretorioCompose, Env: ambienteCompose(), Stderr: &stderrDump, SemTerminal: true,
		},
		Comando{
			Nome:        nomeCifra,
			Args:        argsCifra,
			Stdout:      arquivoParcial,
			Stderr:      &stderrCifra,
			SemTerminal: true,
		},
	)
	statusDump := -1
	if !comandoNaoIniciado(resultado.ErroProdutor) {
		var erroEncerramento error
		statusDump, erroEncerramento = cfg.confirmarTermino(ex, controleDump)
		if erroEncerramento != nil {
			return resposta{}, erroEncerramento
		}
	}
	falhaDump := func() *falha {
		diagnosticar(erros, "pg_dump", stderrDump.Bytes())
		f := falhaComDica(codigoOperacional, "falha_dump", "O dump do banco falhou.", "Confira o estado do PostgreSQL e o espaço em disco.")
		if statusDump >= 0 {
			f.dados = map[string]any{"statusProdutor": statusDump}
		}
		return f
	}
	if resultado.CanceladoExternamente {
		return resposta{}, backupCancelado()
	}
	switch resultado.LadoPrincipal {
	case "produtor":
		return resposta{}, falhaDump()
	case "consumidor":
		diagnosticar(erros, "cifrador", stderrCifra.Bytes())
		return resposta{}, falhaComDica(codigoOperacional, "falha_cifra", "A cifra do dump falhou.", "Confira a chave pública e a ferramenta de cifra.")
	default:
		if resultado.ErroProdutor != nil || statusDump != 0 {
			return resposta{}, falhaDump()
		}
		if resultado.ErroConsumidor != nil {
			diagnosticar(erros, "cifrador", stderrCifra.Bytes())
			return resposta{}, falhaComDica(codigoOperacional, "falha_cifra", "A cifra do dump falhou.", "Confira a chave pública e a ferramenta de cifra.")
		}
	}
	if err := arquivoParcial.Sync(); err != nil {
		return resposta{}, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível sincronizar o arquivo do backup.")
	}
	if err := arquivoParcial.Close(); err != nil {
		return resposta{}, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível fechar o arquivo do backup.")
	}
	arquivoFechado = true
	if info, err := os.Stat(caminhoParcial); err != nil || info.Size() < 1 {
		return resposta{}, novaFalha(codigoOperacional, "falha_cifra", "O pipeline não produziu bytes cifrados; nada foi publicado.")
	}

	primeiraConsulta := true
	consulta := func(sql string) (string, error) {
		if primeiraConsulta {
			primeiraConsulta = false
			sql = sqlSessaoDeterministica + sql
		}
		return sessao.Consultar(sql)
	}
	contagens, testemunha, err := consultarTabelas(consulta)
	if err != nil {
		return resposta{}, err
	}
	if err := sessao.fechar(); err != nil {
		if f, ok := err.(*falha); ok {
			return resposta{}, f
		}
		return resposta{}, novaFalha(codigoOperacional, "falha_banco", "A sessão de leitura do banco terminou com erro depois das contagens.")
	}

	hashMembro, bytesMembro, err := hashArquivo(caminhoParcial)
	if err != nil {
		return resposta{}, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível calcular o hash do conjunto.")
	}
	if bytesMembro < 1 {
		return resposta{}, novaFalha(codigoOperacional, "falha_cifra", "O arquivo final do conjunto está vazio; nada foi publicado.")
	}
	membro := membroManifesto{Nome: nomeMembro, Sha256: hashMembro, Bytes: bytesMembro}
	manifestoAtual := &manifesto{
		Conjunto:         nome,
		CriadoEm:         time.Now().UTC().Format(time.RFC3339),
		Banco:            cfg.NomeBanco,
		VersaoFormato:    1,
		TamanhoTotal:     bytesMembro,
		Membros:          []membroManifesto{membro},
		Tabelas:          contagens,
		TabelaTestemunha: testemunha,
	}
	dadosManifesto, hashManifesto, err := serializarManifesto(manifestoAtual)
	if err != nil {
		return resposta{}, err
	}
	if err := cfg.conferirMontagemBackup(ctx, ex, montado); err != nil {
		return resposta{}, err
	}
	if ctx.Err() != nil {
		return resposta{}, backupCancelado()
	}
	if err := publicarLinkExclusivo(caminhoParcial, caminhoFinal); err != nil {
		return resposta{}, err
	}
	removerParcial = false
	if err := criarShaLocal(diretorio, membro); err != nil {
		return resposta{}, novaFalhaPublicacaoParcial("O dump foi reservado, mas o checksum não pôde ser publicado: " + comoFalha(err).mensagem)
	}
	if err := escreverArquivoAtomico(caminhoManifesto(diretorio, nome), dadosManifesto, 0o600, false); err != nil {
		return resposta{}, novaFalhaPublicacaoParcial("O dump e o checksum foram reservados, mas o manifesto não pôde ser publicado: " + comoFalha(err).mensagem)
	}
	if err := cfg.conferirMontagemBackup(ctx, ex, montado); err != nil {
		f := novaFalhaPublicacaoParcial("O conjunto local foi publicado na montagem original, mas o destino não pôde ser reconfirmado: " + comoFalha(err).mensagem)
		f.dados = map[string]any{"conjunto": nome, "manifestoSha256": hashManifesto}
		return resposta{}, f
	}
	if err := escreverOrigemLocal(cfg, manifestoAtual, hashManifesto); err != nil {
		return resposta{}, novaFalhaPublicacaoParcial("O conjunto local foi criado, mas a evidência de origem não pôde ser gravada: " + comoFalha(err).mensagem)
	}
	dados := map[string]any{
		"conjunto":         nome,
		"manifestoSha256":  hashManifesto,
		"membros":          []membroManifesto{membro},
		"tabelas":          contagens,
		"tabelaTestemunha": testemunha,
		"remotoConfirmado": false,
	}
	mensagem := fmt.Sprintf("Conjunto %s criado e verificado localmente.", nome)
	if cfg.Remoto != "" {
		confirmadoEm, relidoEm, err := publicarRemoto(ctx, ex, cfg, montado, manifestoAtual, membro, hashManifesto)
		if err != nil {
			f := comoFalha(err)
			if f.dados == nil {
				f.dados = map[string]any{}
			}
			f.dados["conjunto"] = nome
			f.dados["manifestoSha256"] = hashManifesto
			f.dados["membros"] = dados["membros"]
			f.dados["copiaLocal"] = true
			f.dados["etapaRemota"] = "falhou"
			f.mensagem = fmt.Sprintf("%s O conjunto local %s foi preservado; apenas a etapa remota falhou.", f.mensagem, nome)
			return resposta{}, f
		}
		dados["remotoConfirmado"] = true
		dados["confirmadoEm"] = confirmadoEm
		dados["relidoEm"] = relidoEm
		dados["confirmacao"] = caminhoConfirmacao(cfg, nome)
		mensagem = fmt.Sprintf("Conjunto %s criado e cópia remota conferida.", nome)
	} else {
		mensagem += " Destino remoto não configurado."
	}
	return respostaOk("backup", mensagem, dados), nil
}

func backupCancelado() *falha {
	return falhaComDica(codigoOperacional, "operacao_cancelada", "A operação foi interrompida antes de publicar o conjunto.", "Nenhum conjunto final foi publicado.")
}

func gerarNomeConjunto() (string, error) {
	var aleatorio [4]byte
	if _, err := rand.Read(aleatorio[:]); err != nil {
		return "", err
	}
	return "frequenciapp-" + time.Now().UTC().Format("20060102T150405Z") + "-" + hex.EncodeToString(aleatorio[:]), nil
}

func extensaoCifra(cfg *config) string {
	if cfg.Cifra.Tipo == "age" {
		return "age"
	}
	return "gpg"
}

func prepararCifra(ctx context.Context, ex Executor, cfg *config) (string, []string, func(), error) {
	if cfg.Cifra.Tipo == "age" {
		return "age", []string{"--encrypt", "--recipient", cfg.Cifra.Destinatario}, func() {}, nil
	}
	home, err := os.MkdirTemp("", "frequenciapp-gpg-")
	if err != nil {
		return "", nil, nil, novaFalha(codigoOperacional, "falha_cifra", "Não foi possível preparar o ambiente temporário do GPG.")
	}
	limpar := func() {
		_ = ex.Executar(context.Background(), Comando{Nome: "gpgconf", Args: []string{"--homedir", home, "--kill", "all"}, SemTerminal: true})
		_ = os.RemoveAll(home)
	}
	var stdout, stderr bytes.Buffer
	if err := ex.Executar(ctx, Comando{
		Nome:        "gpg",
		Args:        []string{"--batch", "--homedir", home, "--import", cfg.Cifra.ArquivoChavePublica},
		Stdout:      &stdout,
		Stderr:      &stderr,
		SemTerminal: true,
	}); err != nil {
		limpar()
		return "", nil, nil, falhaComDica(codigoOperacional, "falha_cifra", "Não foi possível importar a chave pública GPG.", "Confira o arquivo da chave pública.")
	}
	return "gpg", []string{
		"--batch", "--yes", "--pinentry-mode", "error", "--trust-model", "always", "--homedir", home,
		"--recipient", cfg.Cifra.Destinatario, "--encrypt", "--output", "-",
	}, limpar, nil
}

func diagnosticar(erros io.Writer, prefixo string, conteudo []byte) {
	if erros == nil || len(conteudo) == 0 {
		return
	}
	texto := strings.TrimSpace(string(conteudo))
	if texto == "" {
		return
	}
	if len(texto) > 4000 {
		texto = texto[:4000] + "\n..."
	}
	fmt.Fprintf(erros, "%s: %s\n", prefixo, texto)
}

func publicarRemoto(ctx context.Context, ex Executor, cfg *config, montado *diretorioBackupMontado, manifestoAtual *manifesto, membro membroManifesto, hashManifesto string) (conferido, relido string, retErr error) {
	fase := "antes_do_manifesto"
	defer func() {
		if retErr == nil {
			return
		}
		f := comoFalha(retErr)
		if f.dados == nil {
			f.dados = map[string]any{}
		}
		f.dados["faseRemota"] = fase
		nome := manifestoAtual.Conjunto
		f.dica = "Preserve o conjunto local; confira o transporte e use verificar --remoto --conjunto " + nome + " para diagnosticar o mesmo ID."
		if fase == "manifesto_relido" {
			f.dica = "Após corrigir a gravação do estado, use confirmar-remoto --conjunto " + nome + " --confirmar para reler e registrar a cópia."
		}
		retErr = f
	}()
	destino := strings.TrimRight(cfg.Remoto, "/")
	var stderr bytes.Buffer
	copiar := func(nome, faseEnvio, mensagemFalha string) error {
		local := filepath.Join(cfg.DiretorioBackup, nome)
		if montado != nil {
			// /proc/self é do rclone: ExtraFiles[0] chega no fd 3. O filho
			// nunca reabre a grafia configurada do diretório, nem em retry.
			local = filepath.Join("/proc/self/fd/3", nome)
		}
		cmd := cfg.comandoRclone(nil, io.Discard, &stderr, "copy", "--immutable", "--checksum", local, destino)
		if montado != nil {
			cmd.ArquivosExtras = []*os.File{montado.arquivo}
		}
		if err := cfg.conferirMontagemBackup(ctx, ex, montado); err != nil {
			return err
		}
		fase = faseEnvio
		if err := ex.Executar(ctx, cmd); err != nil {
			return falhaComDica(codigoOperacional, "falha_envio", mensagemFalha, "Confira o destino rclone e a configuração de transporte.")
		}
		return nil
	}
	for _, nome := range []string{membro.Nome, membro.Nome + ".sha256"} {
		if err := copiar(nome, "antes_do_manifesto", "A publicação remota do conjunto falhou."); err != nil {
			return "", "", err
		}
	}
	if objeto, err := cfg.obterObjetoRemoto(ctx, ex, destino+"/"+membro.Nome, membro.Bytes); err != nil {
		return "", "", falhaComDica(codigoOperacional, "falha_envio", "O objeto remoto do membro não confere com a publicação.", "Confira o destino rclone e a configuração de transporte.")
	} else if objeto.Size != membro.Bytes {
		return "", "", novaFalha(codigoOperacional, "falha_envio", "O tamanho remoto do membro diverge do manifesto.")
	}
	contador := &contadorHash{hasher: sha256.New(), limite: membro.Bytes}
	if err := cfg.executarRclone(ctx, ex, nil, contador, &stderr, "cat", destino+"/"+membro.Nome); err != nil {
		if contador.excedeu {
			return "", "", novaFalha(codigoOperacional, "falha_envio", "O membro remoto excede o tamanho declarado.")
		}
		return "", "", falhaComDica(codigoOperacional, "falha_envio", "Não foi possível reler o membro remoto.", "Confira o destino rclone e a configuração de transporte.")
	}
	if contador.hex() != membro.Sha256 || contador.bytes != membro.Bytes {
		return "", "", novaFalha(codigoOperacional, "falha_envio", "A cópia remota do membro diverge do manifesto.")
	}
	shaEsperado := membro.Sha256 + "  " + membro.Nome + "\n"
	if _, err := cfg.obterObjetoRemoto(ctx, ex, destino+"/"+membro.Nome+".sha256", int64(len(shaEsperado))); err != nil {
		return "", "", falhaComDica(codigoOperacional, "falha_envio", "O objeto remoto do checksum não confere com a publicação.", "Confira o destino rclone e a configuração de transporte.")
	}
	var shaRemoto bufferLimitado
	shaRemoto.limite = int64(len(shaEsperado))
	if err := cfg.executarRclone(ctx, ex, nil, &shaRemoto, &stderr, "cat", destino+"/"+membro.Nome+".sha256"); err != nil {
		if shaRemoto.excedeu {
			return "", "", novaFalha(codigoOperacional, "falha_envio", "O checksum remoto excede o limite permitido.")
		}
		return "", "", falhaComDica(codigoOperacional, "falha_envio", "Não foi possível reler o checksum remoto.", "Confira o destino rclone e a configuração de transporte.")
	}
	if shaRemoto.buffer.String() != shaEsperado {
		return "", "", novaFalha(codigoOperacional, "falha_envio", "O checksum remoto diverge do manifesto.")
	}
	conferidoEm := time.Now().UTC()
	if err := copiar(manifestoAtual.Conjunto+".json", "publicacao_incerta", "A publicação remota do manifesto falhou."); err != nil {
		return "", "", err
	}
	infoManifesto, err := os.Stat(caminhoManifesto(montado.caminhoLocal(cfg.DiretorioBackup), manifestoAtual.Conjunto))
	if err != nil {
		return "", "", novaFalha(codigoOperacional, "falha_envio", "Não foi possível consultar o manifesto local.")
	}
	if objeto, err := cfg.obterObjetoRemoto(ctx, ex, destino+"/"+manifestoAtual.Conjunto+".json", infoManifesto.Size()); err != nil {
		return "", "", falhaComDica(codigoOperacional, "falha_envio", "O objeto remoto do manifesto não confere com a publicação.", "Confira o destino rclone e a configuração de transporte.")
	} else if objeto.Size != infoManifesto.Size() {
		return "", "", novaFalha(codigoOperacional, "falha_envio", "O tamanho remoto do manifesto diverge do local.")
	}
	var manifestoRemoto bufferLimitado
	manifestoRemoto.limite = limiteManifestoBytes
	if err := cfg.executarRclone(ctx, ex, nil, &manifestoRemoto, &stderr, "cat", destino+"/"+manifestoAtual.Conjunto+".json"); err != nil {
		if manifestoRemoto.excedeu {
			return "", "", novaFalha(codigoOperacional, "falha_envio", "O manifesto remoto excede o limite permitido.")
		}
		return "", "", falhaComDica(codigoOperacional, "falha_envio", "Não foi possível reler o manifesto remoto.", "Confira o destino rclone e a configuração de transporte.")
	}
	relidoEm := time.Now().UTC()
	if hashBytes(manifestoRemoto.buffer.Bytes()) != hashManifesto {
		return "", "", novaFalha(codigoOperacional, "falha_envio", "O manifesto remoto diverge do manifesto local.")
	}
	fase = "manifesto_relido"
	if err := verificarOrigemLocal(cfg, manifestoAtual.Conjunto, manifestoAtual, hashManifesto); err != nil {
		return "", "", err
	}
	if err := cfg.conferirMontagemBackup(ctx, ex, montado); err != nil {
		return "", "", err
	}
	confirmacaoAtual := &confirmacao{
		Conjunto:        manifestoAtual.Conjunto,
		Destino:         cfg.Remoto,
		EvidenciaOrigem: evidenciaOrigemLocal,
		ManifestoSha256: hashManifesto,
		MembroSha256:    membro.Sha256,
		ConferidoEm:     conferidoEm.Format(time.RFC3339),
		RelidoEm:        relidoEm.Format(time.RFC3339),
	}
	if err := escreverConfirmacao(caminhoConfirmacao(cfg, manifestoAtual.Conjunto), confirmacaoAtual); err != nil {
		return "", "", err
	}
	return confirmacaoAtual.ConferidoEm, confirmacaoAtual.RelidoEm, nil
}

type contadorHash struct {
	hasher  hash.Hash
	bytes   int64
	limite  int64
	excedeu bool
}

func (c *contadorHash) Write(dados []byte) (int, error) {
	if c.limite > 0 && c.bytes+int64(len(dados)) > c.limite {
		c.excedeu = true
		return 0, errLimiteExcedido
	}
	c.bytes += int64(len(dados))
	return c.hasher.Write(dados)
}

func (c *contadorHash) hex() string {
	return hex.EncodeToString(c.hasher.Sum(nil))
}
