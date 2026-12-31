// Lista da Chamada: a chamada salva só mostra a marca e o motivo, e o acumulado do aluno
// acompanha a correção e o mês consultado.
import { test, expect, type Page } from "@playwright/test";
import { comBanco } from "../helpers/banco";
import {
  abrirChamada,
  abrirDiaSeResumo,
  desbloquearChamada,
  escolherDataNoPeriodo,
  salvarChamada,
} from "../helpers/pagina";
import { diaDeChamada } from "../helpers/dia";
import { medirAreaToque } from "../../apoio/area-toque";
import { diaDaSemanaIso, diasDoMes } from "@/domain/frequencia";

test.use({ serviceWorkers: "block" });
const prefixo = "E2E Lista Mensal";
let turmaId = "";
const ids: string[] = [];
const dia = diaDeChamada();
const mes = dia.slice(0, 7);
const anterior = new Date(`${mes}-01T12:00:00Z`);
anterior.setUTCDate(0);
const mesAnterior = anterior.toISOString().slice(0, 7);
const diasAnteriores = diasDoMes(mesAnterior).filter((d) => diaDaSemanaIso(d) === 1);
const primeiro = diasAnteriores[0] ?? `${mesAnterior}-01`;
const segundo = diasAnteriores[1] ?? `${mesAnterior}-08`;

async function limpar() {
  await comBanco(async (banco) => {
    await banco.query(
      "delete from frequencias where turma_id in (select t.id from turmas t join series s on s.id=t.serie_id where s.nome=$1)",
      [prefixo],
    );
    await banco.query("delete from alunos where nome like $1", [`${prefixo}%`]);
    await banco.query(
      "delete from turmas where serie_id in (select id from series where nome=$1)",
      [prefixo],
    );
    await banco.query("delete from series where nome=$1", [prefixo]);
  });
}
test.beforeAll(async () => {
  await limpar();
  await comBanco(async (banco) => {
    const serie = (
      await banco.query<{ id: string }>(
        "insert into series (nome,ordem) values ($1,98) returning id",
        [prefixo],
      )
    ).rows[0]?.id;
    turmaId =
      (
        await banco.query<{ id: string }>(
          "insert into turmas (nome,serie_id,criado_em) values ('A',$1,'2020-01-01T12:00:00Z') returning id",
          [serie],
        )
      ).rows[0]?.id ?? "";
    for (const [i, nome] of ["Falta", "Justificada", "Presente"].entries()) {
      const r = await banco.query<{ id: string }>(
        "insert into alunos (nome,turma_id,turma_original_id,ordem,criado_em) values ($1,$2,$2,$3,'2020-01-01T12:00:00Z') returning id",
        [`${prefixo} ${nome}`, turmaId, i + 1],
      );
      ids.push(r.rows[0]?.id ?? "");
    }
    await banco.query(
      "insert into horarios (turma_id,ordem,inicio,fim,dias_semana) values ($1,1,'07:00','07:50',array[1,2,3,4,5,6])",
      [turmaId],
    );
  });
});
test.afterAll(limpar);
test.beforeEach(async ({ page }) => {
  await comBanco((banco) => banco.query("delete from frequencias where turma_id=$1", [turmaId]));
  for (const data of [primeiro, segundo, dia]) {
    const resposta = await page.request.post("/api/frequencias", {
      data: {
        dia: data,
        turmaId,
        revisao: 0,
        ...(diaDaSemanaIso(data) === 6 ? { sabadoLetivo: true } : {}),
        faltas: [
          { alunoId: ids[0] },
          ...(data === segundo
            ? []
            : [{ alunoId: ids[1], justificativa: "O", observacao: "Motivo de demonstração" }]),
        ],
      },
    });
    expect(resposta.ok()).toBe(true);
  }
});
const TURMA = new RegExp(`^${prefixo} A$`);

test("a chamada salva mostra só a marca e o motivo, e a correção atualiza o mês do aluno", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const secao = await abrirChamada(page, TURMA);
  const lista = secao.getByRole("list", { name: "Alunos da chamada", exact: true });
  const falta = lista.getByRole("button", { name: new RegExp(`^${prefixo} Falta:`) });
  const justificada = lista.getByRole("button", { name: new RegExp(`^${prefixo} Justificada:`) });
  await expect(lista.locator("[data-numero]")).toHaveText(["01", "02", "03"]);
  await expect(falta).toHaveAccessibleName(
    `${prefixo} Falta: falta. No mês. Acumulado: 1 falta e 0 faltas justificadas.`,
  );
  await expect(falta).toContainText("Sem justificativa");
  await expect(justificada).toContainText("Outros: Motivo de demonstração");
  await expect(lista.getByRole("group", { name: /^Marcação de / })).toHaveCount(0);
  await expect(lista.getByRole("combobox")).toHaveCount(0);
  // Filtrada pelo Resumo, a lista conserva o número do aluno na turma.
  const resumo = secao.getByRole("button", { name: "Resumo", exact: true });
  await resumo.click();
  await secao
    .getByRole("group", { name: "Mostrar na lista", exact: true })
    .getByRole("button", { name: /Presentes/ })
    .click();
  await expect(lista.locator("[data-numero]")).toHaveText(["03"]);
  await resumo.click();

  await desbloquearChamada(secao);
  for (const controle of [
    falta,
    ...["Presente", "Falta"].map((marca) =>
      lista.getByRole("button", { name: `${marca}: ${prefixo} Falta`, exact: true }),
    ),
  ]) {
    const area = await medirAreaToque(controle);
    expect(area.width).toBeGreaterThanOrEqual(48);
    expect(area.height).toBeGreaterThanOrEqual(48);
  }

  // Uma justificativa aberta por vez, sem passar da largura da tela.
  await justificada.click();
  const observacao = lista.getByRole("textbox", {
    name: `Observação da falta de ${prefixo} Justificada`,
    exact: true,
  });
  await expect(observacao).toHaveValue("Motivo de demonstração");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await falta.click();
  await expect(observacao).toHaveCount(0);
  await lista
    .getByRole("combobox", { name: `Justificativa da falta de ${prefixo} Falta`, exact: true })
    .click();
  await page.getByRole("option", { name: "Doente", exact: true }).click();
  await salvarChamada(secao);
  await expect(falta).toHaveAccessibleName(
    `${prefixo} Falta: falta justificada, Doente. No mês. Acumulado: 0 faltas e 1 falta justificada.`,
  );
  await expect(lista.getByRole("combobox")).toHaveCount(0);
});

test("o acumulado acompanha o mês consultado e ignora a resposta atrasada", async ({ page }) => {
  const secao = await abrirChamada(page, TURMA);
  const aluno = secao.getByRole("button", { name: new RegExp(`^${prefixo} Falta:`) });
  const conferirFaltas = (faltas: string) =>
    expect(aluno).toHaveAccessibleName(new RegExp(`Acumulado: ${faltas} e `));
  await conferirFaltas("1 falta");
  await escolherDataNoPeriodo(page, "Data da chamada", primeiro);
  await conferirFaltas("2 faltas");
  await voltarParaHoje(page);
  await conferirFaltas("1 falta");

  let liberar: () => void = () => undefined;
  const pendente = new Promise<void>((resolver) => {
    liberar = resolver;
  });
  await page.route(`**/api/frequencias/resumo?de=${mesAnterior}-01&**`, async (rota) => {
    await pendente;
    await rota.continue();
  });
  const atrasada = page.waitForResponse((r) => r.url().includes(`resumo?de=${mesAnterior}-01`));
  await escolherDataNoPeriodo(page, "Data da chamada", primeiro);
  await voltarParaHoje(page);
  await conferirFaltas("1 falta");
  liberar();
  await (await atrasada).finished();
  await page.evaluate(
    () =>
      new Promise<void>((resolver) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolver())),
      ),
  );
  await conferirFaltas("1 falta");
});

async function voltarParaHoje(page: Page): Promise<void> {
  await page.locator("#dia-frequencia").click();
  await page
    .getByRole("dialog", { name: "Data da chamada", exact: true })
    .getByRole("button", { name: "Hoje", exact: true })
    .click();
  await abrirDiaSeResumo(page);
}
