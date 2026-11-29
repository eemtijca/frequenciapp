// Fencing da reserva usado antes de gravar um vínculo local derivado de
// efeito externo. A linha de trabalhos é travada até o commit do chamador.
import { Prisma } from "../../generated/prisma/client";
import { objetoDoBanco } from "@/infra/banco";
import { ErroHttp } from "@/infra/erros";

export async function conferirReservaParaVinculo(
  tx: Prisma.TransactionClient,
  trabalho: { id: string; reservaId: string | null; reservadoAte: Date | null },
): Promise<void> {
  if (!trabalho.reservaId || !trabalho.reservadoAte) {
    throw new ErroHttp("A reserva do trabalho venceu antes de gravar o vínculo.", 409);
  }
  const linhas = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT id
    FROM ${objetoDoBanco("trabalhos")}
    WHERE id = ${trabalho.id}
      AND estado = 'EM_EXECUCAO'
      AND reserva_id = ${trabalho.reservaId}
      AND reservado_ate > now()
    FOR UPDATE
  `);
  if (linhas.length !== 1) {
    throw new ErroHttp("A reserva do trabalho venceu antes de gravar o vínculo.", 409);
  }
}
