// Fixa o contrato de tamanho dos artefatos de cópia usados pela custódia e retenção.
package limites

import "strings"

const (
	// Dump é o teto do dump claro produzido pelo ensaio de cópia.
	Dump int64 = 4 << 30
	// blocoCifra e tagCifra reproduzem o bloco e a autenticação do age v1.
	blocoCifra int64 = 64 << 10
	tagCifra   int64 = 16
	// cabecalhoCifra cobre o nonce e o cabeçalho do envelope. O destinatário é
	// único; um cabeçalho maior que esta folga falha no limite do produtor.
	cabecalhoCifra int64 = 64 << 10
	// CifraMargem cobre as tags de autenticação por bloco e o cabeçalho do
	// envelope. Para o dump de 4 GiB são 1 MiB de tags mais 64 KiB de folga.
	CifraMargem = (Dump+blocoCifra-1)/blocoCifra*tagCifra + cabecalhoCifra
	// Cifra é o teto global do dump cifrado.
	Cifra = Dump + CifraMargem
	// Ambiente é o teto do arquivo de ambiente claro.
	Ambiente int64 = 1 << 20
	// AmbienteCifrado é o teto do ambiente cifrado.
	AmbienteCifrado = Ambiente + (64 << 10)
	// Sidecar é o teto de um sidecar de checksum.
	Sidecar int64 = 1 << 10
	// Recibo é o teto do recibo de conjunto e dos registros de custódia.
	Recibo int64 = 16 << 10
	// ReciboLegado é o teto histórico dos recibos planos anteriores ao contrato
	// novo. O parser legado continua aceitando essa faixa.
	ReciboLegado int64 = 1 << 20
)

// DeNome classifica um membro pelo nome literal do conjunto e devolve o teto
// que a custódia, o espelho e a retenção devem aplicar. Nomes fora do contrato
// são recusados, nunca tratados como metadados genéricos.
func DeNome(nome string) (int64, bool) {
	switch {
	case strings.HasSuffix(nome, ".dump.age"), strings.HasSuffix(nome, ".dump.gpg"):
		return Cifra, true
	case strings.HasSuffix(nome, "-ambiente.env.age"), strings.HasSuffix(nome, "-ambiente.env.gpg"):
		return AmbienteCifrado, true
	case strings.HasSuffix(nome, ".sha256"):
		return Sidecar, true
	case strings.HasSuffix(nome, ".confirmado.json"):
		return Recibo, true
	}
	return 0, false
}
