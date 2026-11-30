# Exclusão e journal do motor Go

Infraestrutura Linux para a futura entrada comum de backup do banco, restauração, retenção e atualização. Este pacote não habilita rotina, não chama o controlador antigo e não abre Docker ou PostgreSQL.

## Autoridade e trava

`Abrir` recebe a chave do alvo adotado (64 hexadecimais minúsculos), a raiz canônica da trava legada e outra raiz, dedicada ao journal do motor. As raízes devem existir, ter modo `0700` e pertencer ao UID efetivo. A entrada `operacoes-<alvo>.lock` precisa ser arquivo regular privado `0600`, sem links. O motor não cria, move, trunca nem substitui esse arquivo. `flock` exclusivo e sem espera usa o mesmo inode que o descritor 9 legado. Não existe fallback para outra trava.

O coordenador confiável fornece `ConferirLegado`: sob a trava, ele precisa revalidar a autoridade vigente, a identidade efetiva e o estado legado, incluindo marcadores e journal. Só retorna a chave observada se o legado permitir continuar. O motor não modifica a configuração, os recibos, os pins, os marcadores ou o journal legado. O pacote detecta divergência local de dispositivo/inode durante sua sessão, mas a continuidade física entre partidas é responsabilidade da adoção. A trava é local ao host e não protege contra um administrador que substitua seus arquivos.

## Tentativas e retomada

`InspecionarRetrato` reutiliza o leitor do journal sobre uma exportação privada e estável, sem `flock`, sincronização ou reconciliação. Seu resultado não autoriza operação, não prova a completude da exportação nem substitui os gates do motor. Para um journal com âncora, a expectativa vem da configuração protegida, não dos arquivos exportados.

`AbrirLeitorTerminal` é distinto do retrato: usa a projeção viva de leitura do journal e da trava original. O supervisor cadastra alvo, hash da âncora e dispositivo e inode da raiz do journal e do arquivo de trava, sem obtê-los do executor ou da projeção recebida. O leitor verifica os pins e a cadeia e segura o `flock` existente do motor enquanto relê e sincroniza os registros da tentativa solicitada. Só fornece o `aplicado` canônico da atualização composta exata, nunca um aplicador, retomada ou decisão sobre o alvo. O supervisor deve excluir outros escritores, aliases graváveis e mounts filhos indevidos e preservar a continuidade física. Inode, âncora e cadeia não protegem contra reversão integral ou administrador que controla o armazenamento.

`Executar` aceita uma ação tipada e o SHA-256 do plano exato. Na raiz dedicada, cria uma pasta por UUID e grava `intencao.json` versão 1, com sincronização do arquivo e de ambos os diretórios antes de chamar o aplicador. Um retorno zero do aplicador não é conclusão. Um observador confiável, só de leitura, verifica desfecho e quiescência no alvo efetivo e retorna uma prova vinculada ao SHA-256 dos bytes da intenção. O journal registra apenas os hashes e o veredito, nunca o conteúdo da prova ou dados do alvo.

`Retomar` não recebe aplicador: só reconcilia a intenção pendente sob a mesma trava. `aplicado` e `sem-efeito` são desfechos distintos. A prova da ausência de efeito também precisa demonstrar que a tentativa não pode mais escrever. Se a prova faltar, divergir ou não for conclusiva, conserve a pendência e bloqueie novas operações. O motor não repete a ação, não restaura e não executa rollback. Somente após verificar a evidência grava `desfecho.json` de modo exclusivo e durável. A leitura sincroniza novamente os registros válidos antes de liberar novas ações.

Journal incompleto ou ilegível, conclusão adulterada detectável e mais de uma intenção em aberto bloqueiam ambas as entradas. Uma escrita interrompida que deixe apenas uma intenção íntegra é reconciliável; um arquivo parcial ou diretório sem intenção íntegra exige revisão administrativa. Não apagar nem editar o histórico para liberar o bloqueio.

## Qualificação de app sem migração

`ExecutarQualificado` usa o mesmo `flock` e exige adoção explícita. A autoridade administrativa provisiona `ancora-qualificacao` na raiz do journal: arquivo regular privado `0600`, sem links, com 32 bytes aleatórios exclusivos da instalação. Somente após comprovar o estado inicial, a adoção sincroniza o arquivo e o diretório e fixa o SHA-256 em `Configuracao.AncoraQualificacaoSHA256`, fora da candidata. O motor nunca cria a âncora, nem presume um journal novo para reparar seu desaparecimento ou divergência. Uma configuração sem o pin não pode operar um journal que já contenha a âncora.

Sob a trava, o motor relê a cadeia de intenções qualificadas, bloqueia se houver pendência e só então prepara o plano. Valida a qualificação contra as expectativas do plano e o piso lido, usando o relógio local. Grava época, sequência, hash do manifesto e hash da intenção qualificada anterior (ou da âncora) na **mesma** `intencao.json` v1 que contém o plano. Só entrega o aplicador depois de sincronizar a intenção e os diretórios; o prazo do aplicador não ultrapassa a validade do recibo. Não grava o manifesto, a assinatura ou um contador em outro arquivo. Tentativas pendentes e conclusões `sem-efeito` também consomem o recibo. A sequência precisa subir na mesma época; uma época maior requer política confiável explícita e impede voltar às anteriores depois do primeiro consumo na nova época.

Registros v1 sem qualificação continuam legíveis e não alimentam o piso. As entradas genéricas continuam disponíveis para as outras ações; numa instalação com âncora não podem iniciar `Atualizar` sem qualificação. A raiz protegida deve preservar a cadeia inteira: não expurgue essas intenções nem restaure uma cópia antiga. A âncora e o encadeamento detectam ausência da âncora, lacunas internas e bifurcações, não a reversão de todo o journal para um prefixo válido por um administrador ou pelo armazenamento. Após perda de estado ou restauração, mantenha as mutações desabilitadas até estabelecer continuidade por evidência administrativa independente. O contrato legado de `status` não muda.

Para confirmar `Atualizar` com qualificação, o motor reconfirma a intenção, a continuidade física e a autoridade para o alvo sob a mesma trava, após observar o resultado e antes de gravar o desfecho. Se essa conferência falhar, a intenção permanece pendente e a qualificação continua consumida. A retomada continua observacional e o motor não consulta a agenda.

## Integração pendente

A futura entrada comum deve fornecer o verificador efetivo do legado e os observadores de cada ação, proteger a proveniência e a retenção das evidências, vincular o plano conferido à ação real e impedir dois escritores na adoção. O legado não consulta este journal. O pacote não exporta o descritor para filhos e não promete quiescência de um efeito externo após a morte do motor. Não habilitar chamadas mutantes em paralelo com o legado; o teste de `flock` prova exclusão enquanto o descritor está vivo, não o corte nem a exclusão após uma falha do executor. O journal é independente do estado de seleção de gerações.
