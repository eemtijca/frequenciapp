// Interface operacional mínima da manutenção em Go.
//
// O pacote concentra o contrato de CLI, perfil protegido, estado de tentativas
// e a coordenação de backup/restauração. Ele não importa o plano de controle
// protegido (execucao, custodia, catalogo, adocao, guardiao, lancador).
package manutencao
