// Define as observações independentes da troca e da recuperação de primeiro pai.
package compose

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retrato"
)

var errObservacaoPrimeiroPaiQA = errors.New("observação independente da fixture não confirmada")

type fasePrimeiroPaiQA struct {
	Banco          retrato.BancoEsperado
	Volume         observacao.VolumeBanco
	Retrato        retrato.Retrato
	TestemunhaHash string
}

// Chamado pelo supervisor, não pelo ator DDL. O medidor de massa faz uma leitura
// separada e vinculada à identidade observada, depois da retirada do marcador.
//
//lint:ignore U1000 helper mantido para ensaio com build tag de integração.
func observarFasePrimeiroPaiQA(ctx context.Context, e retrato.Esperado, marcador string, medir func(context.Context, retrato.BancoEsperado) (string, error)) (fasePrimeiroPaiQA, error) {
	semMarcador := func() bool {
		_, err := os.Lstat(marcador)
		return errors.Is(err, os.ErrNotExist)
	}
	if ctx == nil || ctx.Err() != nil || medir == nil || !filepath.IsAbs(marcador) || filepath.Clean(marcador) != marcador || !semMarcador() {
		return fasePrimeiroPaiQA{}, errObservacaoPrimeiroPaiQA
	}
	r, err := retrato.Observar(ctx, e)
	if err != nil {
		return fasePrimeiroPaiQA{}, errObservacaoPrimeiroPaiQA
	}
	h, err := medir(ctx, e.Banco)
	if err != nil || !hashValido.MatchString(h) || !semMarcador() || e.Banco.Socket.Conferir() != nil || ctx.Err() != nil {
		return fasePrimeiroPaiQA{}, errObservacaoPrimeiroPaiQA
	}
	return fasePrimeiroPaiQA{e.Banco, e.Engine.VolumeBanco, r, h}, nil
}

func (g genealogiaPrimeiroPaiQA) confereFases(a, b, c fasePrimeiroPaiQA, testemunha string) bool {
	if len(g.arquivos) != 2 || !hashValido.MatchString(testemunha) || a.Volume.Origem == "" || a.Banco.Cluster == "" || a.Banco.Socket.Inode == 0 ||
		a.Retrato.Fisico.App.ID == "" || a.Retrato.Fisico.App.Inicio == "" || a.Retrato.Fisico.Preservados["db"].ID == "" || a.Retrato.Fisico.Preservados["db"].Inicio == "" ||
		a.Retrato.ImpressaoBanco == "" || !slices.Equal(a.Retrato.Historico, g.historico) || a.Retrato.RevisaoSaude != g.base.Revisao ||
		a.Retrato.Fisico.RevisaoApp != g.base.Revisao || !imagemIDAceitaPrimeiroPaiQA(a.Retrato.Fisico.ImagemCandidataID) || !imagemIDAceitaPrimeiroPaiQA(a.Retrato.Fisico.ImagemAppID) ||
		a.Retrato.Fisico.App != b.Retrato.Fisico.App || a.Retrato.Fisico.ImagemAppID != b.Retrato.Fisico.ImagemAppID ||
		b.Retrato.RevisaoSaude != g.base.Revisao || b.Retrato.Fisico.RevisaoApp != g.base.Revisao ||
		c.Retrato.RevisaoSaude != g.alvo.Revisao || c.Retrato.Fisico.RevisaoApp != g.alvo.Revisao ||
		c.Retrato.Fisico.ImagemAppID != a.Retrato.Fisico.ImagemCandidataID || c.Retrato.Fisico.ImagemAppID == a.Retrato.Fisico.ImagemAppID ||
		c.Retrato.Fisico.App.ID == "" || c.Retrato.Fisico.App.ID == a.Retrato.Fisico.App.ID || c.Retrato.Fisico.App.Inicio == "" {
		return false
	}
	depois := slices.Concat(g.historico, []lote.Registro{{Nome: g.arquivos[1].Nome, SHA256: shaQA([]byte(g.arquivos[1].SQL)), Completa: true}})
	f := a.Retrato.Fisico
	for _, fase := range []fasePrimeiroPaiQA{a, b, c} {
		if fase.TestemunhaHash != testemunha || fase.Banco != a.Banco || fase.Volume != a.Volume ||
			fase.Retrato.ImpressaoBanco != a.Retrato.ImpressaoBanco || fase.Retrato.Fisico.Daemon != f.Daemon || fase.Retrato.Fisico.Projeto != f.Projeto ||
			!maps.Equal(fase.Retrato.Fisico.Preservados, f.Preservados) || !maps.Equal(fase.Retrato.Fisico.Redes, f.Redes) {
			return false
		}
	}
	return slices.Equal(b.Retrato.Historico, depois) && slices.Equal(c.Retrato.Historico, depois)
}

func imagemIDAceitaPrimeiroPaiQA(id string) bool {
	h, ok := strings.CutPrefix(id, "sha256:")
	return ok && hashValido.MatchString(h)
}

// Para o receptor, Volume aponta para o armazenamento privado verificado pelo
// provisionador, não um nome lógico que possa se repetir entre os Engines.
type depositoPrimeiroPaiQA struct {
	Cluster, Volume string
	Socket          observacao.SocketEsperado
}

func bancosSeparadosPrimeiroPaiQA(referencia, origem, receptor depositoPrimeiroPaiQA) bool {
	bancos := []depositoPrimeiroPaiQA{referencia, origem, receptor}
	for i, a := range bancos {
		if a.Cluster == "" || a.Socket.Inode == 0 || a.Socket.Dispositivo == 0 || !caminhoPrivadoPrimeiroPaiQA(a.Socket.Caminho) || !caminhoPrivadoPrimeiroPaiQA(a.Volume) {
			return false
		}
		for _, b := range bancos[:i] {
			if a.Cluster == b.Cluster || a.Socket.Caminho == b.Socket.Caminho ||
				(a.Socket.Dispositivo == b.Socket.Dispositivo && a.Socket.Inode == b.Socket.Inode) ||
				a.Volume == b.Volume || strings.HasPrefix(a.Volume, b.Volume+"/") || strings.HasPrefix(b.Volume, a.Volume+"/") {
				return false
			}
		}
	}
	return strings.HasPrefix(referencia.Volume, referenciaQA+"/") && strings.HasPrefix(referencia.Socket.Caminho, referenciaQA+"/") &&
		strings.HasPrefix(origem.Volume, adocaoQA+"/") && strings.HasPrefix(origem.Socket.Caminho, adocaoQA+"/") &&
		strings.HasPrefix(receptor.Volume, adocaoQA+"/") && strings.HasPrefix(receptor.Socket.Caminho, adocaoQA+"/")
}

func caminhoPrivadoPrimeiroPaiQA(p string) bool {
	return filepath.Clean(p) == p && strings.HasPrefix(p, raizQA+"/") && !strings.ContainsAny(p, ",\r\n\x00")
}

const sqlRecuperacaoPrimeiroPaiQA = `SELECT json_build_object('cluster',(SELECT system_identifier::text FROM pg_control_system()),
 'banco',current_database(),'usuario',current_user,'schema',nspname,'porta',current_setting('port')::int,
 'banco_oid',(SELECT oid::text FROM pg_database WHERE datname=current_database()),'schema_oid',oid::text,
 'inicio',(extract(epoch FROM pg_postmaster_start_time())*1000000)::bigint::text,'dados',current_setting('data_directory'),
 'series',(SELECT coalesce(json_agg(json_build_array(id,nome,ordem) ORDER BY id),'[]') FROM public.series),
 'historico',(SELECT json_agg(json_build_object('Nome',migration_name,'SHA256',checksum,'Completa',
 finished_at IS NOT NULL AND rolled_back_at IS NULL AND applied_steps_count=1) ORDER BY migration_name) FROM public._prisma_migrations),
 'aditiva_existe',EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.series'::regclass AND attname='nota_qa' AND NOT attisdropped))
 FROM pg_namespace WHERE nspname='public' AND inet_server_addr() IS NULL AND inet_client_addr() IS NULL
 AND current_setting('server_version_num')::int / 10000 = 17 AND NOT pg_is_in_recovery()
 AND current_setting('transaction_read_only')='on' AND session_user=current_user
 AND EXISTS (SELECT FROM pg_roles WHERE rolname=current_user AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls))
 AND NOT has_schema_privilege('public','CREATE')
 AND NOT has_table_privilege('public.series','INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
 AND NOT has_table_privilege('public._prisma_migrations','INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')`

type massaPrimeiroPaiQA struct {
	Series        [][]json.RawMessage
	Historico     []lote.Registro
	AditivaExiste *bool `json:"aditiva_existe"`
}

func consultarRecuperacaoPrimeiroPaiQA(ctx context.Context, b copia.Banco, pin observacao.SocketEsperado, cliente, sha string) (string, error) {
	// O nome da fixture é literal. Uma string de conexão em -d poderia substituir -h.
	if ctx == nil || ctx.Err() != nil {
		registrarCadeiaQA("retrato_sql.contexto_inicial", false)
		return "", errObservacaoPrimeiroPaiQA
	}
	if b.Porta != portaPrimeiroPaiQA || b.Senha != "" || b.Nome != nomeBancoPrimeiroPaiQA || b.Usuario != leitorPrimeiroPaiQA ||
		pin.Caminho != filepath.Join(b.Socket, nomeSocketQA) {
		registrarCadeiaQA("retrato_sql.destino_leitura", false)
		return "", errObservacaoPrimeiroPaiQA
	}
	ctx, cancelar := context.WithTimeout(ctx, 8*time.Second)
	defer cancelar()
	cmd, fechar, err := retrato.PrepararClienteLocal(ctx, pin, uint16(b.Porta), cliente, sha,
		"-XwqAt", "-v", "ON_ERROR_STOP=1", "-h", retrato.DiretorioSocketLocal, "-p", "5432", "-U", b.Usuario, "-d", b.Nome,
		"-c", "BEGIN READ ONLY;", "-c", sqlRecuperacaoPrimeiroPaiQA, "-c", "ROLLBACK;")
	if err != nil {
		registrarCadeiaQA("retrato_sql.cliente_e_socket_pinados", false)
		return "", errObservacaoPrimeiroPaiQA
	}
	defer fechar()
	cmd.Env = []string{"PATH=/usr/bin:/bin", "HOME=/nonexistent", "LC_ALL=C", "PGCONNECT_TIMEOUT=3", "PGREQUIREAUTH=none", "PGPASSFILE=/dev/null", "PGSERVICEFILE=/dev/null", "PGSYSCONFDIR=/nonexistent",
		"PGSSLMODE=disable", "PGGSSENCMODE=disable", "PGOPTIONS=-c default_transaction_read_only=on -c search_path=pg_catalog -c statement_timeout=4000 -c lock_timeout=1000"}
	cmd.WaitDelay = time.Second
	var saida bytes.Buffer
	cmd.Stdout = limiteQA{&saida}
	if cmd.Run() != nil {
		registrarCadeiaQA("retrato_sql.consulta", false)
		return "", errObservacaoPrimeiroPaiQA
	}
	if ctx.Err() != nil {
		registrarCadeiaQA("retrato_sql.contexto_final", false)
		return "", errObservacaoPrimeiroPaiQA
	}
	if pin.Conferir() != nil {
		registrarCadeiaQA("retrato_sql.pin_final", false)
		return "", errObservacaoPrimeiroPaiQA
	}
	return strings.TrimSpace(saida.String()), nil
}

// Mede a origem antes de restaurar; o receptor precisa provar o mesmo retrato
// sem copiar conteúdo do recibo. Só o hash da massa cruza a fronteira do teste.
func medirMassaRecuperacaoPrimeiroPaiQA(ctx context.Context, b retrato.BancoEsperado, historico []lote.Registro, cliente string) (string, error) {
	if !caminhoPrivadoPrimeiroPaiQA(b.Socket.Caminho) || b.Schema != schemaPrimeiroPaiQA || !identidadePositivaPrimeiroPaiQA(b) {
		registrarCadeiaQA("retrato_sql.pin_esperado", false)
		return "", errObservacaoPrimeiroPaiQA
	}
	v, err := consultarRecuperacaoPrimeiroPaiQA(ctx, copia.Banco{Socket: filepath.Dir(b.Socket.Caminho), Porta: int(b.Porta), Nome: b.Nome, Usuario: b.UsuarioLeitura, Cluster: b.Cluster}, b.Socket, cliente, b.SHA256Psql)
	var r struct {
		Cluster, Banco, Usuario, Schema, Inicio, Dados string
		BancoOID                                       string `json:"banco_oid"`
		SchemaOID                                      string `json:"schema_oid"`
		Porta                                          uint16
		massaPrimeiroPaiQA
	}
	if err != nil {
		return "", errObservacaoPrimeiroPaiQA
	}
	if json.Unmarshal([]byte(v), &r) != nil {
		registrarCadeiaQA("retrato_sql.decodificacao", false)
		return "", errObservacaoPrimeiroPaiQA
	}
	if r.Cluster != b.Cluster || r.Banco != b.Nome || r.Usuario != b.UsuarioLeitura || r.Schema != b.Schema ||
		r.BancoOID != b.BancoOID || r.SchemaOID != b.SchemaOID || r.Inicio != b.InicioMicros || r.Dados != b.DiretorioDados || r.Porta != b.Porta {
		registrarCadeiaQA("retrato_sql.identidade", false)
		return "", errObservacaoPrimeiroPaiQA
	}
	if len(historico) != 1 || !slices.Equal(r.Historico, historico) {
		registrarCadeiaQA("retrato_sql.historico", false)
		return "", errObservacaoPrimeiroPaiQA
	}
	if len(r.Series) != 1 || len(r.Series[0]) != 3 || r.AditivaExiste == nil || *r.AditivaExiste {
		registrarCadeiaQA("retrato_sql.massa_base", false)
		return "", errObservacaoPrimeiroPaiQA
	}
	var id, nome string
	var ordem int
	linha := r.Series[0]
	if json.Unmarshal(linha[0], &id) != nil || id == "" || json.Unmarshal(linha[1], &nome) != nil || nome != nomeTestemunhaPrimeiroPaiQA ||
		json.Unmarshal(linha[2], &ordem) != nil || ordem != 1 {
		registrarCadeiaQA("retrato_sql.linha_testemunha", false)
		return "", errObservacaoPrimeiroPaiQA
	}
	massa, err := json.Marshal(r.massaPrimeiroPaiQA)
	registrarCadeiaQA("retrato_sql.retrato_base", err == nil)
	if err != nil {
		return "", errObservacaoPrimeiroPaiQA
	}
	return shaQA(massa), nil
}

func vincularLeitorRecuperacaoPrimeiroPaiQA(receptor copia.Banco, identidade retrato.BancoEsperado, testemunho string, historico []lote.Registro, cliente string) func(context.Context, copia.Banco, string) (string, error) {
	historico = slices.Clone(historico)
	return func(ctx context.Context, b copia.Banco, schema string) (string, error) {
		if b != receptor || b.Nome != identidade.Nome || b.Cluster != identidade.Cluster || b.Socket != filepath.Dir(identidade.Socket.Caminho) ||
			b.Porta != int(identidade.Porta) || schema != schemaPrimeiroPaiQA || !hashValido.MatchString(testemunho) {
			registrarCadeiaQA("recuperacao.vinculo_receptor", false)
			return "", errObservacaoPrimeiroPaiQA
		}
		registrarCadeiaQA("recuperacao.vinculo_receptor", true)
		h, err := medirMassaRecuperacaoPrimeiroPaiQA(ctx, identidade, historico, cliente)
		if err != nil {
			registrarCadeiaQA("recuperacao.reler_massa", false)
			return "", errObservacaoPrimeiroPaiQA
		}
		confere := h == testemunho
		registrarCadeiaQA("recuperacao.testemunha_confere", confere)
		if !confere {
			return "", errObservacaoPrimeiroPaiQA
		}
		return h, nil
	}
}
