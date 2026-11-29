# ADR-091: Serviços geográficos em uma pilha privada opcional

**Status:** Aceita para a receita Compose opcional.

## Contexto

A [ADR-090](090-rota-da-prova.md) define os clientes OSRM e Nominatim. O servidor envia coordenadas de paradas ao primeiro e o texto de busca ao segundo. Serviços públicos impõem limites, podem registrar consultas e não são a origem padrão. Os índices geográficos podem ser reconstruídos de um extrato público; o banco escolar não é um insumo para essa tarefa.

## Decisão

A pilha geográfica tem projeto Compose próprio. Uma bridge interna isolada liga somente o app e o terminador HTTPS. Outra bridge contém os motores; o banco do Nominatim aceita apenas socket local. A pilha não publica porta no host. O operador confere a rede existente pelo daemon e fornece um certificado para o nome privado. A CA pública pode ser montada no processo Node; a chave privada fica somente no proxy.

A importação acontece sem rede em uma geração nova. OSRM e Nominatim só iniciam com o manifesto de conclusão produzido após os dois preparos. A próxima geração pode subir com outro nome, rede e projeto para validação sem parar a atual. A troca do consumidor é separada de migrações; a anterior permanece disponível para retorno até a conclusão do aceite. O provedor de tiles, a instalação padrão, a fila e o banco escolar não são alterados.

## Alternativas

- Colocar os motores no Compose padrão criaria dependências de operação e armazenamento para instalações que não usam os recursos.
- Reaproveitar a rede do proxy público aumentaria a exposição dos motores e o conjunto de serviços que precisam ser reconciliados durante a troca.
- Atualizar o índice ativo durante a partida acoplaria o atendimento a uma tarefa de alto consumo e dificultaria retorno após falha.

## Consequências

A instalação precisa reservar espaço para duas gerações, prover e renovar o certificado e medir a capacidade regional antes de adotar a receita. O perfil de carro não certifica restrições para ônibus. As verificações e o procedimento de retorno estão no [guia de geografia auto-hospedada](../geografia-auto-hospedada.md).
