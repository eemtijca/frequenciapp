// Registra e reconfere a intenção de escrita no supervisor da referência descartável.
package runtimecompose

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"syscall"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
)

const nomeIntencaoDDLReferenciaQA = "intencao-ddl.json"

type reciboCifraReferenciaQA struct {
	SHA256 string
	Bytes  int
}

type intencaoDDLReferenciaQA struct {
	Formato     string
	Plano       implantacao.Vinculo
	Aprovacao   migrador.Aprovacao
	Socket      observador.SocketEsperado
	DadosSHA256 string
	ReciboCifra reciboCifraReferenciaQA
}

type registroIntencaoDDLReferenciaQA struct {
	raiz                     *os.Root
	pasta, digest, aprovacao string
	pastaInfo, arquivoInfo   os.FileInfo
	socket                   observador.SocketEsperado
	corpo                    []byte
	projetada                bool
}

func registrarIntencaoDDLReferenciaQA(marcador string, v implantacao.Vinculo, p migrador.Pedido,
	socket observador.SocketEsperado, dados string, recibo reciboCifraReferenciaQA) (*registroIntencaoDDLReferenciaQA, error) {
	if filepath.Base(marcador) != "autorizar" || !filepath.IsAbs(marcador) || filepath.Clean(marcador) != marcador ||
		v.Base != p.Base || v.Alvo != p.Alvo || v.Projeto == "" || v.Referencia == "" ||
		!hashValido.MatchString(v.SHA256ModeloBase) || !hashValido.MatchString(v.SHA256ModeloAlvo) ||
		!hashValido.MatchString(dados) || !hashValido.MatchString(recibo.SHA256) || recibo.Bytes <= 0 ||
		recibo.SHA256 != p.Aprovacao.BackupSHA256 || p.Autorizacao != nil || p.IntencaoSHA256 != "" ||
		socket.UID != uidAtorSocketQA || socket.Conferir() != nil || migrador.ValidarAditiva(p) != nil {
		return nil, errReferenciaPrimeiroPaiQA
	}
	corpo, err := json.Marshal(intencaoDDLReferenciaQA{
		Formato: "ddl-aditivo-referencia-v1", Plano: v, Aprovacao: p.Aprovacao,
		Socket: socket, DadosSHA256: dados, ReciboCifra: recibo,
	})
	if err != nil || len(corpo) > limiteAtorPrimeiroPaiQA {
		return nil, errReferenciaPrimeiroPaiQA
	}
	pasta := filepath.Dir(marcador)
	if real, err := filepath.EvalSymlinks(pasta); err != nil || real != pasta {
		return nil, errReferenciaPrimeiroPaiQA
	}
	raiz, err := os.OpenRoot(pasta)
	if err != nil {
		return nil, errReferenciaPrimeiroPaiQA
	}
	registro := &registroIntencaoDDLReferenciaQA{
		raiz: raiz, pasta: pasta, digest: shaQA(corpo), aprovacao: p.Aprovacao.Marcador(), socket: socket, corpo: corpo,
	}
	ok := false
	defer func() {
		if !ok {
			_ = raiz.Close()
		}
	}()
	registro.pastaInfo, err = raiz.Stat(".")
	if err != nil || !dirMarcadorPrivadoQA(registro.pastaInfo, uint32(os.Geteuid()), uint32(os.Getegid())) ||
		!registro.mesmaPasta() {
		return nil, errReferenciaPrimeiroPaiQA
	}
	if _, err := raiz.Lstat("autorizar"); !errors.Is(err, os.ErrNotExist) {
		return nil, errReferenciaPrimeiroPaiQA
	}
	// Nunca reabre uma intenção anterior para escrita, mesmo que já não haja
	// marcador. Qualquer falha depois da criação conserva o registro e veda reenvio.
	f, err := raiz.OpenFile(nomeIntencaoDDLReferenciaQA, os.O_WRONLY|os.O_CREATE|os.O_EXCL|syscall.O_NOFOLLOW, 0400)
	if err != nil {
		return nil, errReferenciaPrimeiroPaiQA
	}
	n, escrever := f.Write(corpo)
	sincronizar := f.Sync()
	registro.arquivoInfo, err = f.Stat()
	fechar := f.Close()
	if n != len(corpo) || errors.Join(escrever, sincronizar, err, fechar) != nil {
		return nil, errReferenciaPrimeiroPaiQA
	}
	dir, err := raiz.Open(".")
	if err != nil {
		return nil, errReferenciaPrimeiroPaiQA
	}
	sincronizar, fechar = dir.Sync(), dir.Close()
	if errors.Join(sincronizar, fechar) != nil || !registro.conferir() {
		return nil, errReferenciaPrimeiroPaiQA
	}
	ok = true
	return registro, nil
}

// projetar entrega ao filho apenas o digest e o pin do marcador. A intenção
// e o recibo permanecem na raiz que nunca é montada no ator.
func (r *registroIntencaoDDLReferenciaQA) projetar(i *entradaSQLPrimeiroPaiQA) (*projecaoMarcadorReferenciaQA, error) {
	socket := r.socket
	socket.Caminho = socketAdocaoPrimeiroPaiQA
	if r.projetada || i.IntencaoSHA256 != "" || i.Marcador != (pinoAtorPrimeiroPaiQA{}) || i.Pin != socket ||
		i.Aprovacao.Marcador() != r.aprovacao || !r.conferir() {
		return nil, errReferenciaPrimeiroPaiQA
	}
	// A referência serializa as chamadas e nunca repete a autorização.
	r.projetada = true
	p := migrador.Pedido{Aprovacao: i.Aprovacao, IntencaoSHA256: r.digest}
	proj, err := projetarMarcadorReferenciaQA(filepath.Join(r.pasta, "autorizar"), p.Marcador())
	if err != nil {
		return nil, err
	}
	i.IntencaoSHA256, i.Marcador = r.digest, proj.pin
	return proj, nil
}

func (r *registroIntencaoDDLReferenciaQA) mesmaPasta() bool {
	info, err := os.Lstat(r.pasta)
	return err == nil && os.SameFile(r.pastaInfo, info) && dirMarcadorPrivadoQA(info, uint32(os.Geteuid()), uint32(os.Getegid()))
}

func (r *registroIntencaoDDLReferenciaQA) conferir() bool {
	mesmoArquivo := func(info os.FileInfo) bool {
		if !os.SameFile(r.arquivoInfo, info) || info.Mode() != 0400 || info.Size() != int64(len(r.corpo)) {
			return false
		}
		st := info.Sys().(*syscall.Stat_t)
		return st.Uid == uint32(os.Geteuid()) && st.Gid == uint32(os.Getegid()) && st.Nlink == 1
	}
	if !r.mesmaPasta() {
		return false
	}
	info, err := r.raiz.Lstat(nomeIntencaoDDLReferenciaQA)
	if err != nil || !mesmoArquivo(info) {
		return false
	}
	f, err := r.raiz.OpenFile(nomeIntencaoDDLReferenciaQA, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return false
	}
	defer f.Close()
	info, err = f.Stat()
	if err != nil || !mesmoArquivo(info) {
		return false
	}
	corpo, err := io.ReadAll(io.LimitReader(f, int64(len(r.corpo)+1)))
	atual, e := r.raiz.Lstat(nomeIntencaoDDLReferenciaQA)
	return err == nil && e == nil && mesmoArquivo(atual) && bytes.Equal(corpo, r.corpo) && r.mesmaPasta()
}
