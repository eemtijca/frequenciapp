// Confere o contrato HTTPS que os clientes do app usam, sem tocar em nenhum banco escolar.
import assert from "node:assert/strict";

const [host, nome] = process.argv.slice(2);
const base = `https://${host}:8443`;
const pontos = "1,1;1.004,1.008";
const op = () => ({ signal: AbortSignal.timeout(8000) });

async function json(path) {
  const req = await fetch(base + path, op());
  assert.equal(req.status, 200);
  return req.json();
}

const tabela = await json(`/osrm/table/v1/driving/${pontos}?annotations=duration,distance`);
assert.equal(tabela.code, "Ok");
for (const matriz of [tabela.durations, tabela.distances]) {
  assert.equal(matriz.length, 2);
  assert.ok(matriz.every((linha) => linha.length === 2 && linha.every(Number.isFinite)));
  assert.ok(matriz[0][1] > 0);
}
const rota = await json(
  `/osrm/route/v1/driving/${pontos}?overview=false&geometries=geojson&steps=true`,
);
assert.equal(rota.code, "Ok");
assert.ok(rota.routes[0].legs[0].steps.some((p) => p.geometry.coordinates.length > 1));
const resultado = await json(
  `/nominatim/search?format=jsonv2&limit=5&q=${encodeURIComponent(nome)}`,
);
assert.ok(
  resultado.some(
    (r) =>
      r.display_name.includes(nome) &&
      Number.isFinite(Number(r.lat)) &&
      Number.isFinite(Number(r.lon)),
  ),
);
assert.deepEqual(await json("/nominatim/search?format=jsonv2&q=InexistenteC2ZZZ"), []);
assert.equal((await fetch(base + "/nominatim/status", op())).status, 404);
assert.equal((await fetch(base + "/nominatim/search", { ...op(), method: "POST" })).status, 404);
process.stdout.write("Matriz, rota, busca e recusa de operações não autorizadas verificadas.\n");
