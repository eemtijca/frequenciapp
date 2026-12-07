// Executa backup, listagem e verificação de conjuntos sob perfil de laboratório.
package manutencao

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
)

func executarBackup(args []string, saida, erros io.Writer) int {
	if len(args) == 0 {
		return emitir("backup", falha(2, "uso_invalido", "Uso: frequenciapp-manutencao-lab backup <criar|listar|verificar|conciliar>"), false, saida, erros)
	}
	switch args[0] {
	case "criar":
		return executarBackupCriar(args[1:], saida, erros)
	case "listar":
		return executarBackupListar(args[1:], saida, erros)
	case "verificar":
		return executarBackupVerificar(args[1:], saida, erros)
	case "conciliar":
		return executarBackupConciliar(args[1:], saida, erros)
	default:
		return emitir("backup", falha(2, "uso_invalido", "Subcomando de backup desconhecido."), contemJSON(args), saida, erros)
	}
}

func executarBackupCriar(args []string, saida, erros io.Writer) int {
	fs := novoFlagSet("backup criar")
	motivo := fs.String("motivo", "manual", "motivo da cópia")
	simular := fs.Bool("simular", false, "mostra o plano sem efeito")
	fs.Bool("json", false, "saída JSON")
	jsonSaida := contemJSON(args)
	if fs.Parse(args) != nil || fs.NArg() != 0 || *motivo != "manual" {
		return emitir("backup criar", falha(2, "uso_invalido", "Uso: frequenciapp-manutencao-lab backup criar [--motivo manual] [--simular] [--json]"), jsonSaida, saida, erros)
	}
	p, err := carregarPerfil()
	if err != nil {
		return emitir("backup criar", falha(3, "perfil_nao_autorizado", "Perfil de manutenção inválido ou não autorizado."), jsonSaida, saida, erros)
	}
	if *simular {
		r := resultado{Codigo: 0, Motivo: "simulado", Mensagem: "Simulação: nenhum dump, estado ou efeito remoto foi criado.", Dados: map[string]any{
			"conjunto": nil, "tentativa": nil, "simulado": true, "perfil": p.Nome, "local": estadoAusente, "remoto": estadoAusente,
		}}
		return emitir("backup criar", r, jsonSaida, saida, erros)
	}

	ctx, cancelar := contextoOperacao()
	defer cancelar()

	sessao, err := copia.AbrirSessao(p.RaizCopia, p.Trava)
	if err != nil {
		return emitir("backup criar", falha(5, "trava_ocupada", "Não foi possível adquirir a exclusão de manutenção."), jsonSaida, saida, erros)
	}
	defer sessao.Fechar()

	estados, inventario, err := lerEstados(p)
	if err != nil {
		return emitir("backup criar", falha(3, "inventario_desconhecido", "Inventário de backups desconhecido ou inválido."), jsonSaida, saida, erros)
	}
	if inventario == estadoConhecido {
		if pendente := pendenciaBackup(estados); pendente != nil {
			return emitir("backup criar", falha(4, "pendencia_aberta",
				fmt.Sprintf("A tentativa %s precisa de conciliação antes de uma nova cópia.", pendente.Tentativa)), jsonSaida, saida, erros)
		}
	}

	tentativa, err := novaTentativa()
	if err != nil {
		return emitir("backup criar", falha(3, "tentativa_indisponivel", "Não foi possível reservar a tentativa."), jsonSaida, saida, erros)
	}
	inicio := time.Now().UTC()
	estado := Estado{Tentativa: tentativa, Operacao: operacaoBackup, Formato: "go", CapturaIniciadaEm: inicio,
		Local: estadoPendente, Remoto: estadoAusente}
	if err := gravarEstado(p, estado); err != nil {
		return emitir("backup criar", falha(3, "estado_indisponivel", "Não foi possível registrar a intenção da cópia."), jsonSaida, saida, erros)
	}
	registrarFalha := func(codigo int, local, remoto, motivo, mensagem string) resultado {
		estado.Local, estado.Remoto, estado.Erro = local, remoto, motivo
		_ = gravarEstado(p, estado)
		return falha(codigo, motivo, mensagem)
	}

	motor := copia.Motor{DiretorioPostgres: p.DiretorioPostgres, BinarioGPG: p.GPG.Binario, ChaveiroGPG: p.GPG.Chaveiro}
	conjunto, err := motor.GerarSessao(ctx, p.banco(), p.Schema, p.RaizCopia, p.GPG.Destinatario, sessao)
	if err != nil {
		return emitir("backup criar", registrarFalha(4, estadoIncerto, estadoAusente, "backup_local_incerto", "A cópia local não foi confirmada; a intenção permanece incerta."), jsonSaida, saida, erros)
	}
	estado.Conjunto = conjunto.Base
	estado.ReciboSHA256 = conjunto.ReciboSHA256
	estado.Local = estadoConfirmado
	// O remoto fica pendente antes de qualquer releitura ou upload para que
	// uma queda não pareça "nunca tentado" depois da cópia local confirmada.
	estado.Remoto = estadoPendente
	if err := gravarEstado(p, estado); err != nil {
		return emitir("backup criar", falha(4, "estado_incerto", "A cópia local existe, mas o estado não foi confirmado."), jsonSaida, saida, erros)
	}
	manifesto, err := motor.ConferirManifesto(p.banco(), p.Schema, p.RaizCopia, conjunto, p.GPG.Destinatario, p.Espelho.Diretorio)
	if err != nil {
		return emitir("backup criar", registrarFalha(4, estadoIncerto, estadoAusente, "backup_local_divergente", "A cópia local não passou na releitura do manifesto."), jsonSaida, saida, erros)
	}
	estado.Manifesto = &manifesto
	if err := gravarEstado(p, estado); err != nil {
		return emitir("backup criar", falha(4, "estado_incerto", "A cópia local existe, mas o manifesto não foi persistido."), jsonSaida, saida, erros)
	}
	local, err := espelho.AbrirLocal(p.Espelho.Rclone, p.Espelho.Diretorio)
	if err != nil {
		return emitir("backup criar", registrarFalha(6, estadoConfirmado, estadoAusente, "espelho_indisponivel", "A cópia local está confirmada; o espelho não foi iniciado."), jsonSaida, saida, erros)
	}
	defer local.Close()

	if err := local.Publicar(ctx, filepath.Join(p.RaizCopia, conjunto.Base), manifesto); err != nil {
		return emitir("backup criar", registrarFalha(4, estadoConfirmado, estadoIncerto, "backup_remoto_incerto", "A cópia local está confirmada; o espelho ficou incerto e não será repetido às cegas."), jsonSaida, saida, erros)
	}
	if err := local.Verificar(ctx, manifesto); err != nil {
		return emitir("backup criar", registrarFalha(4, estadoConfirmado, estadoIncerto, "backup_remoto_divergente", "A cópia local está confirmada; a releitura remota falhou."), jsonSaida, saida, erros)
	}
	agora := time.Now().UTC()
	estado.Remoto = estadoConfirmado
	estado.RemotoConfirmadoEm = &agora
	estado.Erro = ""
	if err := gravarEstado(p, estado); err != nil {
		return emitir("backup criar", falha(4, "estado_incerto", "As cópias existem, mas o estado final não foi confirmado."), jsonSaida, saida, erros)
	}
	r := resultado{Codigo: 0, Motivo: "backup_confirmado",
		Mensagem: fmt.Sprintf("Backup %s confirmado; local %s; remoto %s.", conjunto.Base, estado.Local, estado.Remoto),
		Dados: map[string]any{"conjunto": conjunto.Base, "tentativa": tentativa, "simulado": false, "perfil": p.Nome,
			"local": estado.Local, "remoto": estado.Remoto, "remoto_confirmado_em": estado.RemotoConfirmadoEm}}
	return emitir("backup criar", r, jsonSaida, saida, erros)
}

func executarBackupConciliar(args []string, saida, erros io.Writer) int {
	fs := novoFlagSet("backup conciliar")
	tentativa := fs.String("tentativa", "", "identificador da tentativa")
	decisao := fs.String("decisao", "", "recusar")
	confirmarEncerramento := fs.Bool("confirmar-encerramento", false, "confirma o fim do executor e da sessão PostgreSQL")
	fs.Bool("json", false, "saída JSON")
	jsonSaida := contemJSON(args)
	if fs.Parse(args) != nil || fs.NArg() != 0 || *tentativa == "" || *decisao != "recusar" {
		return emitir("backup conciliar", falha(2, "uso_invalido", "Uso: frequenciapp-manutencao-lab backup conciliar --tentativa ID --decisao recusar [--confirmar-encerramento] [--json]"), jsonSaida, saida, erros)
	}
	p, err := carregarPerfil()
	if err != nil {
		return emitir("backup conciliar", falha(3, "perfil_nao_autorizado", "Perfil de manutenção inválido ou não autorizado."), jsonSaida, saida, erros)
	}
	sessao, err := copia.AbrirSessao(p.RaizCopia, p.Trava)
	if err != nil {
		return emitir("backup conciliar", falha(5, "trava_ocupada", "Não foi possível adquirir a exclusão de manutenção."), jsonSaida, saida, erros)
	}
	defer sessao.Fechar()
	estados, inventario, err := lerEstados(p)
	if err != nil || inventario != estadoConhecido {
		return emitir("backup conciliar", falha(3, "inventario_desconhecido", "Inventário de backups desconhecido ou inválido."), jsonSaida, saida, erros)
	}
	var alvo *Estado
	for i := range estados {
		if estados[i].Tentativa == *tentativa {
			alvo = &estados[i]
			break
		}
	}
	if alvo == nil {
		return emitir("backup conciliar", falha(3, "tentativa_ausente", "Tentativa não consta do inventário."), jsonSaida, saida, erros)
	}
	if alvo.Conciliado {
		r := resultado{Codigo: 0, Motivo: "ja_conciliada", Mensagem: "Tentativa já estava conciliada.",
			Dados: map[string]any{"tentativa": alvo.Tentativa, "conciliado": true}}
		return emitir("backup conciliar", r, jsonSaida, saida, erros)
	}
	if !alvo.emPendencia() {
		return emitir("backup conciliar", falha(3, "tentativa_nao_pendente", "A tentativa não está pendente."), jsonSaida, saida, erros)
	}
	if operacaoDe(*alvo) == operacaoRestauracao && !*confirmarEncerramento {
		return emitir("backup conciliar", falha(3, "encerramento_nao_confirmado", "Restauração exige confirmação do fim do executor e da sessão PostgreSQL."), jsonSaida, saida, erros)
	}
	alvo.Conciliado = true
	if operacaoDe(*alvo) == operacaoRestauracao {
		if alvo.Efeito == efeitoPendente || alvo.Efeito == efeitoIncerto {
			alvo.Efeito = efeitoRecusado
		}
	} else {
		if alvo.Local == estadoPendente {
			alvo.Local = estadoIncerto
		}
		if alvo.Remoto == estadoPendente {
			alvo.Remoto = estadoIncerto
		}
	}
	alvo.Erro = "conciliado_recusado"
	if err := gravarEstado(p, *alvo); err != nil {
		return emitir("backup conciliar", falha(4, "estado_incerto", "A conciliação não foi persistida."), jsonSaida, saida, erros)
	}
	r := resultado{Codigo: 0, Motivo: "conciliada", Mensagem: "Tentativa marcada como recusada para conciliação.",
		Dados: map[string]any{"tentativa": alvo.Tentativa, "operacao": operacaoDe(*alvo), "conjunto": alvo.Conjunto, "conciliado": true}}
	return emitir("backup conciliar", r, jsonSaida, saida, erros)
}

func executarBackupListar(args []string, saida, erros io.Writer) int {
	fs := novoFlagSet("backup listar")
	fs.Bool("json", false, "saída JSON")
	jsonSaida := contemJSON(args)
	if fs.Parse(args) != nil || fs.NArg() != 0 {
		return emitir("backup listar", falha(2, "uso_invalido", "Uso: frequenciapp-manutencao-lab backup listar [--json]"), jsonSaida, saida, erros)
	}
	p, err := carregarPerfil()
	if err != nil {
		return emitir("backup listar", falha(3, "perfil_nao_autorizado", "Perfil de manutenção inválido ou não autorizado."), jsonSaida, saida, erros)
	}
	estados, inventario, err := lerEstados(p)
	if err != nil || inventario != estadoConhecido {
		return emitir("backup listar", falha(3, "inventario_desconhecido", "Inventário de backups desconhecido ou inválido."), jsonSaida, saida, erros)
	}
	agora := time.Now().UTC()
	lista := make([]resumoConjunto, 0, len(estados))
	for _, e := range estados {
		if operacaoDe(e) != operacaoBackup {
			continue
		}
		if e.Conjunto == "" && !e.emPendencia() && !e.Conciliado {
			continue
		}
		lista = append(lista, resumo(e, agora))
	}
	mensagem := "Nenhum conjunto conhecido."
	if len(lista) > 0 {
		nomes := make([]string, 0, len(lista))
		for _, c := range lista {
			if c.Conjunto == "" {
				nomes = append(nomes, "tentativa "+c.Tentativa)
				continue
			}
			nomes = append(nomes, c.Conjunto)
		}
		mensagem = fmt.Sprintf("%d conjunto(s) conhecido(s): %s.", len(lista), strings.Join(nomes, ", "))
	}
	r := resultado{Codigo: 0, Motivo: "conjuntos", Mensagem: mensagem,
		Dados: map[string]any{"conjuntos": lista}}
	return emitir("backup listar", r, jsonSaida, saida, erros)
}

func executarBackupVerificar(args []string, saida, erros io.Writer) int {
	fs := novoFlagSet("backup verificar")
	conjunto := fs.String("conjunto", "", "identificador do conjunto")
	remoto := fs.Bool("remoto", false, "verifica a cópia remota")
	fs.Bool("json", false, "saída JSON")
	jsonSaida := contemJSON(args)
	if fs.Parse(args) != nil || fs.NArg() != 0 || !regexpConjuntoValido(*conjunto) {
		return emitir("backup verificar", falha(2, "uso_invalido", "Uso: frequenciapp-manutencao-lab backup verificar --conjunto ID [--remoto] [--json]"), jsonSaida, saida, erros)
	}
	p, err := carregarPerfil()
	if err != nil {
		return emitir("backup verificar", falha(3, "perfil_nao_autorizado", "Perfil de manutenção inválido ou não autorizado."), jsonSaida, saida, erros)
	}
	estados, inventario, err := lerEstados(p)
	if err != nil || inventario != estadoConhecido {
		return emitir("backup verificar", falha(3, "inventario_desconhecido", "Inventário de backups desconhecido ou inválido."), jsonSaida, saida, erros)
	}
	e, ok := buscarConjunto(estados, *conjunto)
	if !ok {
		return emitir("backup verificar", falha(3, "conjunto_ausente", "Conjunto não consta do inventário."), jsonSaida, saida, erros)
	}
	if *remoto {
		if e.Remoto != estadoConfirmado {
			return emitir("backup verificar", falha(3, "conjunto_divergente", "A cópia remota não está confirmada."), jsonSaida, saida, erros)
		}
	} else if e.Local != estadoConfirmado {
		return emitir("backup verificar", falha(3, "conjunto_divergente", "A cópia local não está confirmada."), jsonSaida, saida, erros)
	}
	origem := "local"
	if *remoto {
		if e.Manifesto == nil || e.Manifesto.Base != e.Conjunto || e.Manifesto.Destino != p.Espelho.Diretorio {
			return emitir("backup verificar", falha(3, "conjunto_divergente", "O manifesto remoto não está disponível no estado."), jsonSaida, saida, erros)
		}
		origem = "remoto"
		local, err := espelho.AbrirLocal(p.Espelho.Rclone, p.Espelho.Diretorio)
		if err != nil {
			return emitir("backup verificar", falha(6, "espelho_indisponivel", "O espelho não está disponível."), jsonSaida, saida, erros)
		}
		defer local.Close()
		stage, err := local.Baixar(context.Background(), p.RaizEstagio, *e.Manifesto)
		if err != nil {
			return emitir("backup verificar", falha(3, "conjunto_divergente", "A cópia remota não confere."), jsonSaida, saida, erros)
		}
		defer os.RemoveAll(stage)
		motor := copia.Motor{DiretorioPostgres: p.DiretorioPostgres, BinarioGPG: p.GPG.Binario, ChaveiroGPG: p.GPG.Chaveiro}
		c := copia.Conjunto{Base: e.Conjunto, ReciboSHA256: e.ReciboSHA256}
		if _, err := motor.ConferirManifesto(p.banco(), p.Schema, stage, c, p.GPG.Destinatario, p.Espelho.Diretorio); err != nil {
			return emitir("backup verificar", falha(3, "conjunto_divergente", "O recibo remoto não confere com banco, schema ou destinatário."), jsonSaida, saida, erros)
		}
	} else {
		motor := copia.Motor{DiretorioPostgres: p.DiretorioPostgres, BinarioGPG: p.GPG.Binario, ChaveiroGPG: p.GPG.Chaveiro}
		c := copia.Conjunto{Base: e.Conjunto, ReciboSHA256: e.ReciboSHA256}
		if _, err := motor.ConferirManifesto(p.banco(), p.Schema, p.RaizCopia, c, p.GPG.Destinatario, p.Espelho.Diretorio); err != nil {
			return emitir("backup verificar", falha(3, "conjunto_divergente", "O recibo ou os membros locais não conferem."), jsonSaida, saida, erros)
		}
	}
	r := resultado{Codigo: 0, Motivo: "integro",
		Mensagem: fmt.Sprintf("Conjunto %s íntegro na origem %s.", e.Conjunto, origem),
		Dados:    map[string]any{"conjunto": e.Conjunto, "origem": origem, "integridade": "conferida"}}
	return emitir("backup verificar", r, jsonSaida, saida, erros)
}

var conjuntoValido = regexp.MustCompile(`^frequenciapp-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}$`)

func regexpConjuntoValido(s string) bool { return conjuntoValido.MatchString(s) }
