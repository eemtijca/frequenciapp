// Valida o deslocamento de horários cron usado na segunda chamada da automação.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deslocarHorarioCron } from "../../scripts/instalador/horario-cron.mjs";

describe("deslocamento de horário cron", () => {
  it("desloca a chamada diária em quarenta minutos", () => {
    assert.equal(deslocarHorarioCron("30 4 * * *", 40), "10 5 * * *");
    assert.equal(deslocarHorarioCron("0 0 * * *", 40), "40 0 * * *");
    assert.equal(deslocarHorarioCron("30 23 * * *", 40), "10 0 * * *");
  });

  it("aceita restrição de data sem cruzar a meia-noite", () => {
    assert.equal(deslocarHorarioCron("30 4 1-5 * 1", 40), "10 5 1-5 * 1");
  });

  it("recusa expressões não representáveis", () => {
    assert.equal(deslocarHorarioCron("*/15 * * * *", 40), null);
    assert.equal(deslocarHorarioCron("0,30 4 * * *", 40), null);
    assert.equal(deslocarHorarioCron("30 23 1 * *", 40), null);
    assert.equal(deslocarHorarioCron("30 4 * * *", -1), null);
    assert.equal(deslocarHorarioCron("horário inválido", 40), null);
  });
});
