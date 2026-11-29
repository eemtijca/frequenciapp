// Exercita a API autenticada do FrequenciApp com uma prova inteiramente sintética.
import assert from "node:assert/strict";

const base = "http://127.0.0.1:3000";
const [fase, entrada, busca, fonte] = process.argv.slice(2);
let cookie = "";

async function chamar(caminho, status, metodo = "GET", corpo) {
  const resposta = await fetch(`${base}${caminho}`, {
    method: metodo,
    headers: { Origin: base, Cookie: cookie, "Content-Type": "application/json" },
    ...(corpo === undefined ? {} : { body: JSON.stringify(corpo) }),
    signal: AbortSignal.timeout(20000),
  });
  assert.equal(resposta.status, status, `Status inesperado em ${metodo} ${caminho.split("?")[0]}`);
  return resposta;
}

const caminhoBusca = `/api/provas/geocodificar?q=${encodeURIComponent(busca)}`;
await chamar(caminhoBusca, 401);
const login = await chamar("/api/auth/entrar", 200, "POST", {
  email: "geografia@escola.exemplo",
  senha: process.env.GEO_QA_SENHA,
});
cookie = login.headers
  .getSetCookie()
  .map((item) => item.split(";")[0])
  .join("; ");
assert.ok(cookie.length > 0, "Não houve cookie de sessão.");

let id = entrada;
if (fase === "preparar") {
  const { serie } = await (
    await chamar("/api/series", 201, "POST", { nome: "QA Geografia", ordem: 97 })
  ).json();
  const { turma } = await (
    await chamar("/api/turmas", 201, "POST", { nome: "QA", serieId: serie.id })
  ).json();
  const { aluno } = await (
    await chamar("/api/alunos", 201, "POST", { nome: "QA Aluno Geografia", turmaId: turma.id })
  ).json();
  const { prova } = await (
    await chamar("/api/provas", 201, "POST", {
      nome: "QA Prova Geografia",
      dia: "2026-01-30",
      local: "QA Parada",
      latitude: 1.008,
      longitude: 1.004,
    })
  ).json();
  id = prova.id;
  await chamar(`/api/provas/${id}/participantes`, 200, "PUT", { alunoIds: [aluno.id] });
} else {
  assert.equal(fase, "conferir");
}
assert.match(id, /^[a-f0-9-]{36}$/);
const rota = await (
  await chamar(`/api/provas/${id}/rota/calcular`, 200, "POST", {
    origem: { texto: "QA Origem", latitude: 1, longitude: 1 },
  })
).json();
assert.equal(rota.fonte, fonte, "A fonte da rota diverge do modo esperado.");
assert.equal(rota.ordem.length, 1);
assert.ok(rota.trechos.length > 0 && rota.geometria.length > 0);
if (fonte === "ruas") assert.equal(rota.aviso, null, "O traçado viário não foi concluído.");
else assert.match(rota.aviso, /linha reta/i);

if (busca === "desativada") {
  await chamar(caminhoBusca, 404);
} else if (busca === "indisponivel") {
  await chamar(caminhoBusca, 503);
} else {
  const nomes = ["Biblioteca Arquipelago Sintetico", "Biblioteca Horizonte Sintetico"];
  const anterior = nomes.find((nome) => nome !== busca);
  assert.ok(nomes.includes(busca) && anterior);
  const { lugares } = await (await chamar(caminhoBusca, 200)).json();
  assert.ok(
    lugares.some(({ rotulo }) => rotulo.includes(busca)),
    "O índice esperado não respondeu.",
  );
  assert.ok(!lugares.some(({ rotulo }) => rotulo.includes(anterior)), "Respondeu o índice errado.");
  const vazio = await (await chamar("/api/provas/geocodificar?q=InexistenteC2ZZZ", 200)).json();
  assert.deepEqual(vazio.lugares, []);
}
if (fase === "preparar") process.stdout.write(`${id}\n`);
