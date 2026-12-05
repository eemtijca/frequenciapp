// Fixa o banco, os papéis SQL e os vínculos de recuperação da fixture de primeiro pai.
package runtimecompose

import (
	"context"
	"maps"
	"net/url"
	"path/filepath"
	"slices"
	"strconv"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retratoapp"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

const (
	nomeBancoPrimeiroPaiQA      = "qa_primeiro_pai"
	aplicadorPrimeiroPaiQA      = "ensaio"
	appPrimeiroPaiQA            = "qa_app"
	leitorPrimeiroPaiQA         = "qa_leitura"
	adminPrimeiroPaiQA          = "postgres"
	schemaPrimeiroPaiQA         = "public"
	portaPrimeiroPaiQA          = 5432
	nomeTestemunhaPrimeiroPaiQA = "QA testemunha Go"
	identPrimeiroPaiQA          = "ddl ator " + aplicadorPrimeiroPaiQA + "\nleitor root " + leitorPrimeiroPaiQA + "\n"
	sqlSenhaAppPrimeiroPaiQA    = "ALTER ROLE " + appPrimeiroPaiQA + " PASSWORD :'senha_app';"
)

// Reutiliza o provisionamento do socket Compose: o bootstrap postgres usa
// SCRAM, o aplicador usa peer e só o app da pilha pode usar TCP.
func hbaPrimeiroPaiQA(comApp bool) string {
	hba := "local all " + adminPrimeiroPaiQA + " scram-sha-256\n" +
		"local " + nomeBancoPrimeiroPaiQA + " " + aplicadorPrimeiroPaiQA + " peer map=ddl\n" +
		"local " + nomeBancoPrimeiroPaiQA + " " + leitorPrimeiroPaiQA + " peer map=leitor\nlocal all all reject\n"
	if comApp {
		hba += "host " + nomeBancoPrimeiroPaiQA + " " + appPrimeiroPaiQA + " " + subredeTrocaQA + " scram-sha-256\n"
	}
	return hba + "host all all all reject\n"
}

const sqlLeitorPrimeiroPaiQA = `
CREATE ROLE ` + leitorPrimeiroPaiQA + ` LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT pg_read_all_settings TO ` + leitorPrimeiroPaiQA + `;
GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO ` + leitorPrimeiroPaiQA + `;
REVOKE ALL ON DATABASE ` + nomeBancoPrimeiroPaiQA + ` FROM PUBLIC;
GRANT CONNECT ON DATABASE ` + nomeBancoPrimeiroPaiQA + ` TO ` + leitorPrimeiroPaiQA + `;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO ` + leitorPrimeiroPaiQA + `;
ALTER ROLE ` + leitorPrimeiroPaiQA + ` IN DATABASE ` + nomeBancoPrimeiroPaiQA + ` SET default_transaction_read_only=on;
`

const sqlOrigemPrimeiroPaiQA = `
GRANT CONNECT ON DATABASE ` + nomeBancoPrimeiroPaiQA + ` TO ` + aplicadorPrimeiroPaiQA + `;
GRANT USAGE, CREATE ON SCHEMA public TO ` + aplicadorPrimeiroPaiQA + `;
`

const sqlAppPrimeiroPaiQA = `
CREATE ROLE ` + appPrimeiroPaiQA + ` LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT CONNECT ON DATABASE ` + nomeBancoPrimeiroPaiQA + ` TO ` + appPrimeiroPaiQA + `;
GRANT USAGE ON SCHEMA public TO ` + appPrimeiroPaiQA + `;
GRANT SELECT ON public.series, public._prisma_migrations TO ` + appPrimeiroPaiQA + `;
ALTER ROLE ` + appPrimeiroPaiQA + ` IN DATABASE ` + nomeBancoPrimeiroPaiQA + ` SET default_transaction_read_only=on;
`

// O receptor começa vazio. O pg_restore com --no-acl cria as relações como
// postgres; a ACL padrão desse papel no banco descartável permite a releitura.
const sqlReceptorPrimeiroPaiQA = sqlLeitorPrimeiroPaiQA + `
ALTER DEFAULT PRIVILEGES FOR ROLE ` + adminPrimeiroPaiQA + ` GRANT SELECT ON TABLES TO ` + leitorPrimeiroPaiQA + `;
`

type receitaBancoPrimeiroPaiQA struct {
	Banco, HBA, Ident, SQL, SQLSenhaApp string
}

// Preserva a imagem, o UID, o socket, os volumes e os limites da receita já
// atestada de engine_socket_pilha. Troca somente o nome da base do bootstrap.
func (r receitaBancoPrimeiroPaiQA) servicoDB(modelo map[string]any) (map[string]any, error) {
	ambiente, ok := modelo["environment"].(map[string]string)
	if !ok || ambiente["POSTGRES_USER"] != adminPrimeiroPaiQA || ambiente["POSTGRES_DB"] != bancoSocketQA || r.Banco != nomeBancoPrimeiroPaiQA {
		return nil, errObservacaoPrimeiroPaiQA
	}
	s := maps.Clone(modelo)
	a := maps.Clone(ambiente)
	a["POSTGRES_DB"] = r.Banco
	s["environment"] = a
	return s, nil
}

// Banco alimenta POSTGRES_DB; HBA e Ident alimentam os mesmos binds do
// provisionador do socket. SQL é executado por ID, só na instância atestada.
func (g genealogiaPrimeiroPaiQA) receitaBanco(receptor, comApp bool) (receitaBancoPrimeiroPaiQA, error) {
	if receptor && comApp {
		return receitaBancoPrimeiroPaiQA{}, errObservacaoPrimeiroPaiQA
	}
	r := receitaBancoPrimeiroPaiQA{Banco: nomeBancoPrimeiroPaiQA, HBA: hbaPrimeiroPaiQA(comApp), Ident: identPrimeiroPaiQA, SQL: sqlReceptorPrimeiroPaiQA}
	if !receptor {
		var err error
		r.SQL, err = g.sqlBaseComTestemunha(comApp)
		if err != nil {
			return receitaBancoPrimeiroPaiQA{}, err
		}
	}
	if comApp {
		r.SQLSenhaApp = sqlSenhaAppPrimeiroPaiQA
	}
	return r, nil
}

// O primeiro SQL e o checksum são os mesmos já lidos dos objetos Git. Não
// aplica o filho; a instância nasce na base, com a linha lida pelo app real da fixture.
func (g genealogiaPrimeiroPaiQA) sqlBaseComTestemunha(comApp bool) (string, error) {
	if len(g.arquivos) != 2 || len(g.historico) != 1 || g.arquivos[0].Nome != historicaPrimeiroPaiQA || g.arquivos[0].SQL != sqlBasePrimeiroPaiQA ||
		g.historico[0].Nome != historicaPrimeiroPaiQA || !g.historico[0].Completa || g.historico[0].SHA256 != shaQA([]byte(g.arquivos[0].SQL)) {
		return "", errObservacaoPrimeiroPaiQA
	}
	sql := sqlPapelSocketQA + sqlLeitorPrimeiroPaiQA + sqlOrigemPrimeiroPaiQA + `
SET ROLE ` + aplicadorPrimeiroPaiQA + `;
SET search_path=public,pg_catalog;
` + g.arquivos[0].SQL + `
CREATE TABLE public._prisma_migrations (
 id varchar(36) PRIMARY KEY, checksum varchar(64) NOT NULL, migration_name varchar(255) NOT NULL,
 logs text, started_at timestamptz NOT NULL, finished_at timestamptz,
 rolled_back_at timestamptz, applied_steps_count integer NOT NULL);
INSERT INTO public._prisma_migrations (id,checksum,migration_name,started_at,finished_at,applied_steps_count)
 VALUES ('historico-qa','` + g.historico[0].SHA256 + `','` + historicaPrimeiroPaiQA + `','2026-01-01T00:00:00Z','2026-01-01T00:00:01Z',1);
INSERT INTO public.series VALUES ('serie-qa','` + nomeTestemunhaPrimeiroPaiQA + `',1);
RESET ROLE;
GRANT SELECT ON public.series, public._prisma_migrations TO ` + leitorPrimeiroPaiQA + `;
`
	if comApp {
		sql += sqlAppPrimeiroPaiQA
	}
	return sql, nil
}

func modeloAppPrimeiroPaiQA(imagem, revisao, senha string) map[string]any {
	u := url.URL{Scheme: "postgresql", User: url.UserPassword(appPrimeiroPaiQA, senha), Host: "db:5432", Path: "/" + nomeBancoPrimeiroPaiQA}
	return modeloAppQA(imagem, revisao, u.String())
}

func identidadePositivaPrimeiroPaiQA(b retratoapp.BancoEsperado) bool {
	positivo := func(s string, bits int) bool {
		n, err := strconv.ParseUint(s, 10, bits)
		return err == nil && n != 0 && strconv.FormatUint(n, 10) == s
	}
	return positivo(b.Cluster, 64) && positivo(b.BancoOID, 32) && positivo(b.SchemaOID, 32) && positivo(b.InicioMicros, 63) &&
		filepath.IsAbs(b.DiretorioDados) && filepath.Clean(b.DiretorioDados) == b.DiretorioDados
}

// O retrato administrativo vem do psql já fixado no ID do contêiner, usando
// sqlIdentidadeSocketQA. A montagem e o peer devem ter sido atestados à parte.
func identidadeBancoPrimeiroPaiQA(i identidadeSocketQA, pin observador.SocketEsperado, clienteSHA string, comApp bool) (retratoapp.BancoEsperado, error) {
	escuta := ""
	if comApp {
		escuta = ipBancoTrocaQA
	}
	b := retratoapp.BancoEsperado{Socket: pin, SHA256Psql: clienteSHA, Porta: portaPrimeiroPaiQA, Nome: nomeBancoPrimeiroPaiQA,
		Schema: schemaPrimeiroPaiQA, UsuarioLeitura: leitorPrimeiroPaiQA, DiretorioDados: i.Dados,
		Cluster: i.Cluster, BancoOID: i.BancoOID, SchemaOID: i.SchemaOID, InicioMicros: i.Inicio}
	if i.Banco != b.Nome || i.Usuario != adminPrimeiroPaiQA || !i.Admin || !i.Unix || i.Rede != escuta || i.Porta != "5432" ||
		!identidadePositivaPrimeiroPaiQA(b) || !hashValido.MatchString(clienteSHA) || !caminhoPrivadoPrimeiroPaiQA(pin.Caminho) ||
		filepath.Base(pin.Caminho) != nomeSocketQA || pin.Inode == 0 || pin.Dispositivo == 0 || pin.UID != uidAtorSocketQA {
		return retratoapp.BancoEsperado{}, errObservacaoPrimeiroPaiQA
	}
	return b, nil
}

func qualificacaoAppPrimeiroPaiQA(imagemDB string) *observador.ContratoQualificacao {
	return &observador.ContratoQualificacao{ImagemDB: imagemDB, Banco: nomeBancoPrimeiroPaiQA, Schema: schemaPrimeiroPaiQA,
		UsuarioApp: appPrimeiroPaiQA, PortaDB: portaPrimeiroPaiQA}
}

func destinoDDLPrimeiroPaiQA(b retratoapp.BancoEsperado, alias observador.SocketEsperado) (migrador.Destino, migrador.Identidade, error) {
	if b.Nome != nomeBancoPrimeiroPaiQA || b.Schema != schemaPrimeiroPaiQA || b.Porta != portaPrimeiroPaiQA || !identidadePositivaPrimeiroPaiQA(b) ||
		b.Socket.Inode == 0 || b.Socket.Dispositivo == 0 || b.Socket.UID != uidAtorSocketQA || alias.Inode != b.Socket.Inode ||
		alias.Dispositivo != b.Socket.Dispositivo || alias.UID != b.Socket.UID || alias.Caminho != socketAdocaoPrimeiroPaiQA {
		return migrador.Destino{}, migrador.Identidade{}, errObservacaoPrimeiroPaiQA
	}
	return migrador.Destino{PSQL: clientePGQA, Socket: filepath.Dir(alias.Caminho), Porta: int(b.Porta), Banco: b.Nome,
			Usuario: aplicadorPrimeiroPaiQA, SocketEsperado: alias}, migrador.Identidade{Cluster: b.Cluster, Banco: b.Nome, BancoOID: b.BancoOID,
			Schema: b.Schema, SchemaOID: b.SchemaOID, Usuario: aplicadorPrimeiroPaiQA}, nil
}

type bancoPrimeiroPaiQA struct {
	Banco  retratoapp.BancoEsperado
	Volume string
}

func (b bancoPrimeiroPaiQA) deposito() depositoPrimeiroPaiQA {
	return depositoPrimeiroPaiQA{b.Banco.Cluster, b.Volume, b.Banco.Socket}
}

func (b bancoPrimeiroPaiQA) origemCopia(alias observador.SocketEsperado) (copia.Banco, error) {
	d, _, err := destinoDDLPrimeiroPaiQA(b.Banco, alias)
	if err != nil {
		return copia.Banco{}, err
	}
	return copia.Banco{Socket: d.Socket, Porta: d.Porta, Nome: d.Banco, Usuario: d.Usuario, Cluster: b.Banco.Cluster}, nil
}

// Executar isto antes de entregar a restauração a rotina. A origem fornece o
// retrato esperado; o callback só pode reler o receptor fixado e não recebe
// privilégios de escrita da restauração.
func (g genealogiaPrimeiroPaiQA) prepararRecuperacao(ctx context.Context, referencia, origem, receptor bancoPrimeiroPaiQA, escrita copia.Banco, cliente string) (string, rotina.ObservarRecuperacao, error) {
	if !bancosSeparadosPrimeiroPaiQA(referencia.deposito(), origem.deposito(), receptor.deposito()) ||
		escrita.Cluster != receptor.Banco.Cluster || escrita.Socket != filepath.Dir(receptor.Banco.Socket.Caminho) ||
		escrita.Nome != nomeBancoPrimeiroPaiQA || escrita.Nome != receptor.Banco.Nome || escrita.Usuario != adminPrimeiroPaiQA || escrita.Senha == "" ||
		escrita.Porta != portaPrimeiroPaiQA || escrita.Porta != int(receptor.Banco.Porta) || receptor.Banco.Schema != schemaPrimeiroPaiQA ||
		receptor.Banco.UsuarioLeitura != leitorPrimeiroPaiQA || !identidadePositivaPrimeiroPaiQA(receptor.Banco) ||
		len(g.historico) != 1 || g.historico[0].Nome != historicaPrimeiroPaiQA || !g.historico[0].Completa || !hashValido.MatchString(g.historico[0].SHA256) {
		return "", nil, errObservacaoPrimeiroPaiQA
	}
	// Confere a entrada sem conectar. A leitura posterior usa um novo pin.
	if receptor.Banco.Socket.Conferir() != nil {
		return "", nil, errObservacaoPrimeiroPaiQA
	}
	historico := slices.Clone(g.historico)
	h, err := medirMassaRecuperacaoPrimeiroPaiQA(ctx, origem.Banco, historico, cliente)
	if err != nil {
		return "", nil, err
	}
	return h, vincularLeitorRecuperacaoPrimeiroPaiQA(escrita, receptor.Banco, h, historico, cliente), nil
}
