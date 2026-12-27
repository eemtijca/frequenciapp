// A seleção do Forms e a reconexão da conta Google usam o mesmo vínculo de arquivo e aba.
import { z } from "zod";

export const arquivoFormulario = z.strictObject({ id: z.string().regex(/^[\w-]{10,200}$/) });
export const abaFormulario = arquivoFormulario.extend({ abaId: z.int().min(0).max(2_147_483_647) });
const vinculo = abaFormulario.extend({ arquivo: z.string().min(1), aba: z.string().min(1) });
export type VinculoFormulario = z.infer<typeof vinculo>;

export function lerVinculoFormulario(valor: unknown): VinculoFormulario | null {
  const dados = vinculo.safeParse(valor);
  return dados.success ? dados.data : null;
}
