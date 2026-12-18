// Verificação somente leitura dos conjuntos locais e remotos.
package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"
)

type resultadoRemoto struct {
	Manifesto       *manifesto
	ManifestoSha256 string
	ConferidoEm     time.Time
	RelidoEm        time.Time
}

type bufferLimitado struct {
	buffer  bytes.Buffer
	limite  int64
	excedeu bool
}

var errLimiteExcedido = errors.New("limite de leitura excedido")

func (b *bufferLimitado) Write(dados []byte) (int, error) {
	if int64(b.buffer.Len()+len(dados)) > b.limite {
		b.excedeu = true
		return 0, errLimiteExcedido
	}
	return b.buffer.Write(dados)
}

func comandoVerificar(ctx context.Context, ex Executor, op *opcoes, erros io.Writer) (resposta, error) {
	caminho, err := op.caminhoConfig()
	if err != nil {
		return resposta{}, err
	}
	cfg, err := carregarConfig(caminho)
	if err != nil {
		return resposta{}, err
	}
	if err := validarNomeConjunto(op.conjunto); err != nil {
		return resposta{}, err
	}
	if op.remoto {
		resultado, err := verificarRemoto(ctx, ex, cfg, op.conjunto)
		if err != nil {
			return resposta{}, err
		}
		return respostaOk("verificar", fmt.Sprintf("Conjunto %s verificado na origem remota.", op.conjunto), dadosDoManifesto(resultado.Manifesto, resultado.ManifestoSha256, "remoto", cfg.Remoto)), nil
	}
	manifestoAtual, bytesManifesto, err := lerManifesto(caminhoManifesto(cfg.DiretorioBackup, op.conjunto))
	if err != nil {
		return resposta{}, err
	}
	for _, membro := range manifestoAtual.Membros {
		if err := verificarMembroLocal(cfg.DiretorioBackup, membro); err != nil {
			return resposta{}, err
		}
	}
	return respostaOk("verificar", fmt.Sprintf("Conjunto %s verificado na origem local.", op.conjunto), dadosDoManifesto(manifestoAtual, hashBytes(bytesManifesto), "local", "")), nil
}

func dadosDoManifesto(m *manifesto, hashManifesto, origem, destino string) map[string]any {
	dados := map[string]any{
		"conjunto":         m.Conjunto,
		"origem":           origem,
		"manifestoSha256":  hashManifesto,
		"membros":          m.Membros,
		"tabelas":          m.Tabelas,
		"tabelaTestemunha": m.TabelaTestemunha,
	}
	if destino != "" {
		dados["destino"] = destino
	}
	return dados
}

func verificarRemoto(ctx context.Context, ex Executor, cfg *config, conjunto string) (*resultadoRemoto, error) {
	if cfg.Remoto == "" {
		return nil, falhaComDica(codigoUso, "sem_destino_remoto", "Não há destino remoto configurado.", "Informe remoto e arquivoRclone na configuração.")
	}
	cfgRclone, limpar, err := prepararRcloneTemporario(cfg)
	if err != nil {
		return nil, err
	}
	defer limpar()
	manifestoAtual, bytesManifesto, err := lerManifestoRemoto(ctx, ex, cfgRclone, conjunto)
	if err != nil {
		return nil, err
	}
	for _, membro := range manifestoAtual.Membros {
		if err := conferirMembroRemoto(ctx, ex, cfgRclone, membro); err != nil {
			return nil, err
		}
	}
	conferidoEm := time.Now().UTC()
	_, bytesRelidos, err := lerManifestoRemoto(ctx, ex, cfgRclone, conjunto)
	if err != nil {
		return nil, err
	}
	relidoEm := time.Now().UTC()
	if hashBytes(bytesManifesto) != hashBytes(bytesRelidos) {
		return nil, novaFalha(codigoRecusa, "divergencia_hash", "O manifesto remoto mudou durante a verificação.")
	}
	return &resultadoRemoto{
		Manifesto:       manifestoAtual,
		ManifestoSha256: hashBytes(bytesManifesto),
		ConferidoEm:     conferidoEm,
		RelidoEm:        relidoEm,
	}, nil
}

func lerManifestoRemoto(ctx context.Context, ex Executor, cfg *config, conjunto string) (*manifesto, []byte, error) {
	objeto, err := cfg.obterObjetoRemoto(ctx, ex, caminhoNoRemoto(cfg, conjunto+".json"), 0)
	if err != nil {
		return nil, nil, err
	}
	if objeto.Size > limiteManifestoBytes {
		return nil, nil, novaFalha(codigoRecusa, "formato_invalido", "O manifesto excede o limite de 1 MiB.")
	}
	var saida bufferLimitado
	saida.limite = limiteManifestoBytes
	var stderr bytes.Buffer
	if err := cfg.executarRclone(ctx, ex, nil, &saida, &stderr, "cat", caminhoNoRemoto(cfg, conjunto+".json")); err != nil {
		if saida.excedeu {
			return nil, nil, novaFalha(codigoRecusa, "formato_invalido", "O manifesto remoto excede o limite permitido.")
		}
		return nil, nil, falhaComDica(codigoOperacional, "falha_envio", "Não foi possível ler o manifesto remoto.", "Confira o destino rclone e a configuração de transporte.")
	}
	dados := saida.buffer.Bytes()
	manifestoAtual, err := decodificarManifestoV1(dados, conjunto)
	if err != nil {
		return nil, nil, err
	}
	return manifestoAtual, dados, nil
}

func conferirChecksumRemoto(ctx context.Context, ex Executor, cfg *config, caminho, esperado string) error {
	if _, err := cfg.obterObjetoRemoto(ctx, ex, caminho, int64(len(esperado))); err != nil {
		return err
	}
	var sha bufferLimitado
	sha.limite = int64(len(esperado))
	var stderr bytes.Buffer
	if err := cfg.executarRclone(ctx, ex, nil, &sha, &stderr, "cat", caminho); err != nil {
		if sha.excedeu {
			return novaFalha(codigoRecusa, "divergencia_hash", "O checksum remoto excede o limite permitido.")
		}
		return falhaComDica(codigoOperacional, "falha_envio", "Não foi possível ler o checksum remoto.", "Confira o destino rclone e a configuração de transporte.")
	}
	if sha.buffer.String() != esperado {
		return novaFalha(codigoRecusa, "divergencia_hash", "O checksum remoto diverge do manifesto.")
	}
	return nil
}

func conferirMembroRemoto(ctx context.Context, ex Executor, cfg *config, membro membroManifesto) error {
	if _, err := cfg.obterObjetoRemoto(ctx, ex, caminhoNoRemoto(cfg, membro.Nome), membro.Bytes); err != nil {
		return err
	}
	contador := &contadorHash{hasher: sha256.New(), limite: membro.Bytes}
	var stderr bytes.Buffer
	if err := cfg.executarRclone(ctx, ex, nil, contador, &stderr, "cat", caminhoNoRemoto(cfg, membro.Nome)); err != nil {
		if contador.excedeu {
			return novaFalha(codigoRecusa, "divergencia_hash", fmt.Sprintf("O membro remoto %s excede o tamanho declarado.", membro.Nome))
		}
		return falhaComDica(codigoOperacional, "falha_envio", fmt.Sprintf("Não foi possível ler o membro remoto %s.", membro.Nome), "Confira o destino rclone e a configuração de transporte.")
	}
	if contador.hex() != membro.Sha256 || contador.bytes != membro.Bytes {
		return novaFalha(codigoRecusa, "divergencia_hash", fmt.Sprintf("O membro remoto %s diverge do manifesto.", membro.Nome))
	}
	shaEsperado := membro.Sha256 + "  " + membro.Nome + "\n"
	if err := conferirChecksumRemoto(ctx, ex, cfg, caminhoNoRemoto(cfg, membro.Nome+".sha256"), shaEsperado); err != nil {
		if f, ok := err.(*falha); ok && f.motivo == "divergencia_hash" {
			return f
		}
		return err
	}
	return nil
}

func caminhoNoRemoto(cfg *config, nome string) string {
	return strings.TrimRight(cfg.Remoto, "/") + "/" + nome
}

func comandoConfirmarRemoto(ctx context.Context, ex Executor, op *opcoes, entrada io.Reader, erros io.Writer) (resposta, error) {
	caminho, err := op.caminhoConfig()
	if err != nil {
		return resposta{}, err
	}
	cfg, err := carregarConfig(caminho)
	if err != nil {
		return resposta{}, err
	}
	if err := validarNomeConjunto(op.conjunto); err != nil {
		return resposta{}, err
	}
	if bloqueio := recusarEstadoBloqueado(cfg); bloqueio != nil {
		return resposta{}, bloqueio
	}
	if !op.confirmar {
		if op.json || !ehTerminal(entrada) {
			return resposta{}, falhaComDica(codigoUso, "confirmacao_ausente", "confirmar-remoto exige --confirmar em modo máquina.", "Repita com --confirmar depois de revisar o conjunto.")
		}
		fmt.Fprintf(erros, "Confirmação remota\nConjunto: %s\nDestino: %s\n", op.conjunto, cfg.Remoto)
		confirmado, err := pedirConfirmacao(bufio.NewReader(entrada), erros, "Digite SIM para gravar a confirmação remota: ")
		if err != nil {
			return resposta{}, err
		}
		if !confirmado {
			return resposta{}, novaFalha(codigoUso, "confirmacao_ausente", "A confirmação remota não foi autorizada.")
		}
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
	resultado, err := verificarRemoto(ctx, ex, cfg, op.conjunto)
	if err != nil {
		return resposta{}, err
	}
	espelho, bytesEspelho, err := lerManifesto(caminhoManifesto(cfg.DiretorioBackup, op.conjunto))
	if err != nil {
		return resposta{}, falhaComDica(
			codigoRecusa,
			"origem_remota_sem_espelho",
			"A confirmação remota exige o manifesto local como evidência de origem.",
			"Recupere o manifesto original e a evidência de origem da custódia independente.",
		)
	}
	if err := verificarOrigemLocal(cfg, op.conjunto, espelho, hashBytes(bytesEspelho)); err != nil {
		return resposta{}, err
	}
	if hashBytes(bytesEspelho) != resultado.ManifestoSha256 {
		return resposta{}, novaFalha(codigoRecusa, "divergencia_hash", "O manifesto remoto diverge do espelho local.")
	}
	membro := membroDump(espelho)
	if membro == nil {
		return resposta{}, novaFalha(codigoRecusa, "formato_invalido", "O manifesto não informa o membro do dump.")
	}
	confirmacaoAtual := &confirmacao{
		Conjunto:        resultado.Manifesto.Conjunto,
		Destino:         cfg.Remoto,
		EvidenciaOrigem: evidenciaOrigemLocal,
		ManifestoSha256: resultado.ManifestoSha256,
		MembroSha256:    membro.Sha256,
		ConferidoEm:     resultado.ConferidoEm.Format(time.RFC3339),
		RelidoEm:        resultado.RelidoEm.Format(time.RFC3339),
	}
	caminhoRegistro := caminhoConfirmacao(cfg, op.conjunto)
	if err := escreverConfirmacao(caminhoRegistro, confirmacaoAtual); err != nil {
		return resposta{}, err
	}
	return respostaOk("confirmar-remoto", fmt.Sprintf("Confirmação remota do conjunto %s gravada.", op.conjunto), map[string]any{
		"conjunto":        op.conjunto,
		"manifestoSha256": resultado.ManifestoSha256,
		"membroSha256":    membro.Sha256,
		"confirmacao":     caminhoRegistro,
		"conferidoEm":     confirmacaoAtual.ConferidoEm,
		"relidoEm":        confirmacaoAtual.RelidoEm,
	}), nil
}
