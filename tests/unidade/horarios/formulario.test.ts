// Cobre o formato da grade do Forms, o vínculo por e-mail e a conferência antes da importação.
import { describe, expect, it } from "vitest";
import { esquemaPlanoSemanal } from "@/application/esquema-planejamento";
import {
  lerRespostasFormulario,
  modeloFormulario,
  previaFormulario,
  type RespostaFormulario,
} from "@/domain/gerador-horarios/formulario";
import {
  planoInicial,
  problemaNoPlano,
  type PlanoSemanal,
  type Professor,
} from "@/domain/gerador-horarios/plano";

const email = "ana.silva+qa@escola.exemplo";
const antiga = { dia: 6, tempoId: 45 };
const nova = { dia: 2, tempoId: 17 };
const professora: Professor = {
  id: 1,
  nome: "QA Ana",
  email,
  limiteSemanal: 3,
  indisponiveis: [antiga],
};
const plano: PlanoSemanal = {
  ...planoInicial(),
  dias: [2, 6],
  tempos: [
    { id: 17, inicio: "07:20", fim: "08:10" },
    { id: 45, inicio: "08:10", fim: "09:00" },
  ],
  professores: [professora],
};
const cabecalho = [
  "Endereço de e-mail",
  "Terça-feira [07:20 - 08:10]",
  "Terça-feira [08:10 - 09:00]",
  "Sábado [07:20 - 08:10]",
  "Sábado [08:10 - 09:00]",
];
const livre = "Disponível";
const ocupado = "Indisponível";

describe("e-mail opcional no rascunho compartilhado", () => {
  it("aceita o rascunho anterior e mantém o vínculo mesmo com espaços e caixa diferentes", () => {
    const antigo = { id: 3, nome: "QA Bia", limiteSemanal: null, indisponiveis: [] };
    const professores = [{ ...professora, email: "  ANA.SILVA+QA@Escola.Exemplo " }, antigo];
    expect(esquemaPlanoSemanal.parse({ ...plano, professores }).professores).toEqual([
      professora,
      antigo,
    ]);
  });

  it.each([
    "",
    "x",
    "@escola.exemplo",
    "duplo@@escola.exemplo",
    "nome..duplo@exemplo.org",
    "a b@escola.exemplo",
    "qa@escola..exemplo",
    "a".repeat(65) + "@escola.exemplo",
    "qa@" + "a.".repeat(125) + "br",
  ])("recusa vínculo inválido no domínio e na gravação (%s)", (valor) => {
    const alterado = { ...plano, professores: [{ ...professora, email: valor }] };
    expect(problemaNoPlano(alterado)).toContain("e-mail");
    expect(esquemaPlanoSemanal.safeParse(alterado).success).toBe(false);
  });

  it("impede que um e-mail sirva para dois docentes", () => {
    const outro = { ...professora, nome: "QA Bia", id: 2, email: " " + email.toUpperCase() + " " };
    const repetido = { ...plano, professores: [professora, outro] };
    expect(problemaNoPlano(repetido)).toContain("esse e-mail");
    expect(esquemaPlanoSemanal.safeParse(repetido).success).toBe(false);
  });
});

describe("respostas do Google Forms", () => {
  it("lê o próprio modelo e preserva os identificadores dos tempos", () => {
    const modelo = modeloFormulario(plano);
    expect(modelo).toEqual({
      titulos: ["Terça-feira", "Sábado"],
      linhas: ["07:20 - 08:10", "08:10 - 09:00"],
      opcoes: [livre, ocupado],
    });
    const colunas = modelo.titulos.flatMap((dia) =>
      modelo.linhas.map((tempo) => `${dia} [${tempo}]`),
    );
    expect(
      lerRespostasFormulario(plano, [
        ["Carimbo de data/hora", "Endereço de e-mail", ...colunas, "Observações"],
        ["data", email, ocupado, livre, livre, ocupado, "Dado que precisa ficar na origem"],
        ["", " "],
        ["outra data", "Outro@Escola.Exemplo", livre, livre, livre, livre],
      ]),
    ).toEqual({
      respostas: [
        { linha: 2, email, indisponiveis: [nova, antiga] },
        { linha: 4, email: "outro@escola.exemplo", indisponiveis: [] },
      ],
    });
  });

  it("aceita colunas reordenadas, abreviações, espaços e acentos", () => {
    expect(
      lerRespostasFormulario(plano, [
        [
          "Sáb. [8:10 às 9:00]",
          "E-mail",
          "TER [07:20-08:10]",
          "terca feira [08:10 \u2013 09:00]",
          "Sabado [ 7:20 - 8:10 ]",
        ],
        [ocupado, "  " + email.toUpperCase() + " ", "indisponivel", "   DISPONIVEL", livre],
      ]),
    ).toEqual({ respostas: [{ linha: 2, email, indisponiveis: [nova, antiga] }] });
  });

  it("distingue campo inválido, e-mail inválido e ausência de resposta", () => {
    const linhas = [
      ["Email Address", ...cabecalho.slice(1)],
      [email, livre, livre, livre],
      [email, livre, "Talvez", ocupado, livre],
      [email, ocupado, false, livre, livre],
      [email, " ", livre, livre, livre],
      ["endereço inválido", livre, livre, livre, livre],
    ];
    expect(lerRespostasFormulario(plano, linhas)).toEqual({
      respostas: [
        ...[2, 3, 4, 5].map((linha) => ({ linha, email, indisponiveis: null })),
        { linha: 6, email: null, indisponiveis: [] },
      ],
    });
  });

  it.each([
    ["sem e-mail", cabecalho.slice(1)],
    ["e-mail ambíguo", [...cabecalho, "Email Address"]],
    ["e-mail com sufixo de duplicata", [...cabecalho, "Endereço de e-mail (2)"]],
    ["sem um dos tempos", cabecalho.slice(0, -1)],
    ["coluna duplicada", [...cabecalho, "Ter [7:20 - 8:10]"]],
    ["coluna duplicada com sufixo", [...cabecalho, "Terça-feira [07:20 - 08:10] 2"]],
    ["dia extra", [...cabecalho, "Quarta-feira [07:20 - 08:10]"]],
    ["fim alterado", [...cabecalho.slice(0, -1), "Sábado [08:10 - 09:01]"]],
    ["tempo ambíguo", [...cabecalho, "Sáb [8:10]"]],
  ] as const)("recusa o cabeçalho com problema de %s", (_, colunas) => {
    expect(lerRespostasFormulario(plano, [[...colunas]])).toHaveProperty("erro");
  });

  it("permite validar somente o cabeçalho e impede a importação parcial por excesso de linhas", () => {
    const linhas = Array.from({ length: 1000 }, () => [email, livre, livre, livre, livre]);
    expect(lerRespostasFormulario(plano, [cabecalho])).toEqual({ respostas: [] });
    const lidas = lerRespostasFormulario(plano, [cabecalho, ...linhas]);
    expect("respostas" in lidas && lidas.respostas).toHaveLength(1000);
    expect(lerRespostasFormulario(plano, [cabecalho, ...linhas, [email]])).toHaveProperty("erro");
  });
});

describe("conferência por professor", () => {
  it("identifica bloqueios novos e retirados sem modificar o rascunho", () => {
    const resposta = { linha: 2, email, indisponiveis: [nova] };
    const { professores } = previaFormulario(plano, [resposta]);
    expect(professores).toEqual([
      {
        professor: professora,
        situacao: "alterada",
        linhas: [2],
        adicionados: [nova],
        liberados: [antiga],
        indisponiveis: [nova],
      },
    ]);
    expect(professora.indisponiveis).toEqual([antiga]);
    expect(
      previaFormulario(plano, [{ ...resposta, indisponiveis: [] }]).professores[0],
    ).toMatchObject({
      situacao: "alterada",
      liberados: [antiga],
      indisponiveis: [],
    });
  });

  it("exige conferência de duplicadas mesmo quando apenas uma resposta é completa", () => {
    const respostas = [
      { linha: 2, email, indisponiveis: [] },
      { linha: 8, email, indisponiveis: null },
    ];
    expect(previaFormulario(plano, respostas).professores[0]).toMatchObject({
      situacao: "duplicada",
      linhas: [2, 8],
      indisponiveis: null,
      liberados: [],
      adicionados: [],
    });
  });

  it("mostra pendências e não associa ninguém por semelhança de nome ou endereço", () => {
    const professores = [
      professora,
      { ...professora, id: 2, nome: "QA Bia", email: "bia@escola.exemplo" },
      { ...professora, id: 3, nome: "QA Caio", email: "caio@escola.exemplo" },
      { ...professora, id: 4, nome: "QA Eva", email: undefined },
    ];
    const semVinculo: RespostaFormulario[] = [
      { linha: 3, email: "ana.silva@escola.exemplo", indisponiveis: [] },
      { linha: 4, email: "ca.io@escola.exemplo", indisponiveis: [] },
      { linha: 5, email: null, indisponiveis: [] },
    ];
    const previa = previaFormulario({ ...plano, professores }, [
      { linha: 2, email, indisponiveis: [antiga] },
      ...semVinculo,
      { linha: 6, email: "bia@escola.exemplo", indisponiveis: null },
    ]);
    expect(previa.semVinculo).toEqual(semVinculo);
    expect(previa.professores.map((p) => [p.situacao, p.indisponiveis])).toEqual([
      ["igual", [antiga]],
      ["incompleta", null],
      ["pendente", null],
      ["semEmail", null],
    ]);
  });
});
