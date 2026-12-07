package manutencao

import (
	"context"
	"errors"
	"io"
	"os"
	"strings"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
)

func executarRestaurar(args []string, saida, erros io.Writer) int {
	fs := novoFlagSet("restaurar")
	conjunto := fs.String("conjunto", "", "identificador do conjunto")
	origem := fs.String("origem", "", "local ou remoto")
	destino := fs.String("destino", "", "perfil de destino de laboratório")
	confirmar := fs.Bool("confirmar", false, "confirma a intenção")
	jsonSaida := fs.Bool("json", false, "saída JSON")
	if fs.Parse(args) != nil || fs.NArg() != 0 || !regexpConjuntoValido(*conjunto) ||
		(*origem != "local" && *origem != "remoto") || *destino == "" || !*confirmar {
		return emitir("restaurar", falha(3, "aprovacao_necessaria", "Restauração exige conjunto, origem, destino de laboratório e confirmação."), *jsonSaida, saida, erros)
	}
	p, err := carregarPerfil()
	if err != nil || !perfilEhLaboratorio(p) || p.DestinoPerfil != *destino {
		return emitir("restaurar", falha(3, "perfil_nao_autorizado", "Destino não é o perfil de laboratório provisionado."), *jsonSaida, saida, erros)
	}
	estados, inventario, err := lerEstados(p)
	if err != nil || inventario != "conhecido" {
		return emitir("restaurar", falha(3, "inventario_desconhecido", "Inventário de backups desconhecido ou inválido."), *jsonSaida, saida, erros)
	}
	e, ok := buscarConjunto(estados, *conjunto)
	if !ok {
		return emitir("restaurar", falha(3, "conjunto_ausente", "Conjunto não consta do inventário."), *jsonSaida, saida, erros)
	}
	if *origem == "remoto" {
		if e.Remoto != estadoConfirmado || e.Manifesto == nil || e.Manifesto.Base != e.Conjunto {
			return emitir("restaurar", falha(3, "conjunto_divergente", "A cópia remota não está confirmada no estado."), *jsonSaida, saida, erros)
		}
	} else if e.Local != estadoConfirmado {
		return emitir("restaurar", falha(3, "conjunto_divergente", "A cópia local não está confirmada."), *jsonSaida, saida, erros)
	}

	ctx, cancelar := contextoOperacao()
	defer cancelar()
	sessao, err := copia.AbrirSessao(p.RaizCopia, p.Trava)
	if err != nil {
		return emitir("restaurar", falha(5, "trava_ocupada", "Não foi possível adquirir a exclusão de manutenção."), *jsonSaida, saida, erros)
	}
	defer sessao.Fechar()

	motor := copia.Motor{DiretorioPostgres: p.DiretorioPostgres, BinarioGPG: p.GPG.Binario, ChaveiroGPG: p.GPG.Chaveiro}
	conjuntoCopia := copia.Conjunto{Base: e.Conjunto, ReciboSHA256: e.ReciboSHA256}
	autorizar := func(contexto context.Context) error {
		if !*confirmar || !perfilEhLaboratorio(p) || p.DestinoPerfil != *destino {
			return errors.New("restauração não autorizada")
		}
		return contexto.Err()
	}

	diretorio := p.RaizCopia
	var stageRoot *os.Root
	if *origem == "remoto" {
		local, err := espelho.AbrirLocal(p.Espelho.Rclone, p.Espelho.Diretorio)
		if err != nil {
			return emitir("restaurar", falha(3, "espelho_indisponivel", "O espelho não está disponível."), *jsonSaida, saida, erros)
		}
		defer local.Close()
		stage, err := local.Baixar(ctx, p.RaizEstagio, *e.Manifesto)
		if err != nil {
			return emitir("restaurar", falha(4, "restauracao_incerta", "Não foi possível baixar e conferir o conjunto remoto."), *jsonSaida, saida, erros)
		}
		stageRoot, err = os.OpenRoot(stage)
		if err != nil {
			return emitir("restaurar", falha(4, "restauracao_incerta", "O estágio remoto não pôde ser aberto."), *jsonSaida, saida, erros)
		}
		defer stageRoot.Close()
		diretorio = stage
		sessao = &copia.Sessao{Raiz: stageRoot, Trava: sessao.Trava}
	}

	err = motor.RestaurarAutorizadoSessao(ctx, p.banco(), p.destino(), p.Schema, diretorio,
		conjuntoCopia, p.GPG.Destinatario, autorizar, sessao)
	if err != nil {
		codigo := 4
		motivo := "restauracao_incerta"
		mensagem := "A restauração não foi confirmada; a pendência deve ser conciliada."
		if strings.Contains(err.Error(), "inválido") || strings.Contains(err.Error(), "não comprovado") ||
			strings.Contains(err.Error(), "não distinto") || strings.Contains(err.Error(), "vazio") {
			codigo, motivo, mensagem = 3, "destino_nao_autorizado", "Destino de restauração recusado."
		}
		return emitir("restaurar", falha(codigo, motivo, mensagem), *jsonSaida, saida, erros)
	}
	tentativa, _ := novaTentativa()
	r := resultado{Codigo: 0, Motivo: "restauracao_confirmada", Mensagem: "Restauração confirmada em destino de laboratório.",
		Dados: map[string]any{"conjunto": e.Conjunto, "origem": *origem, "destino": *destino, "tentativa": tentativa}}
	return emitir("restaurar", r, *jsonSaida, saida, erros)
}
