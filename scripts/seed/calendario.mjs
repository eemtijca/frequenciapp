// Calendário da semente: feriados, recessos e dias letivos do ano simulado. O dia corrente
// é o da escola, porque à noite o de Greenwich já virou.

function formatarDia(data) {
  return `${data.getUTCFullYear()}-${String(data.getUTCMonth() + 1).padStart(2, "0")}-${String(
    data.getUTCDate(),
  ).padStart(2, "0")}`;
}

/** Dia civil no fuso da escola, no formato YYYY-MM-DD. */
export function diaDaEscola(agora, fuso) {
  const formato = new Intl.DateTimeFormat("en-CA", {
    timeZone: fuso,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return formato.format(agora);
}

/** Domingo de Páscoa (algoritmo de Meeus/Jones/Butcher). */
function pascoa(anoBase) {
  const a = anoBase % 19;
  const b = Math.floor(anoBase / 100);
  const c = anoBase % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31);
  const dia = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(anoBase, mes - 1, dia));
}

function somarDias(data, dias) {
  const copia = new Date(data.getTime());
  copia.setUTCDate(copia.getUTCDate() + dias);
  return copia;
}

/** Feriados e recessos considerados no ano letivo sintético. */
export function diasSemAula(anoBase) {
  const mapa = new Map();
  const registrar = (data, nome) => mapa.set(formatarDia(data), nome);
  registrar(new Date(Date.UTC(anoBase, 0, 1)), "Confraternização Universal");
  registrar(new Date(Date.UTC(anoBase, 2, 25)), "Data Magna do Ceará");
  const domingoPascoa = pascoa(anoBase);
  registrar(somarDias(domingoPascoa, -48), "Segunda-feira de Carnaval");
  registrar(somarDias(domingoPascoa, -47), "Terça-feira de Carnaval");
  registrar(somarDias(domingoPascoa, -2), "Sexta-feira Santa");
  registrar(new Date(Date.UTC(anoBase, 3, 21)), "Tiradentes");
  registrar(new Date(Date.UTC(anoBase, 4, 1)), "Dia do Trabalho");
  registrar(somarDias(domingoPascoa, 60), "Corpus Christi");
  registrar(new Date(Date.UTC(anoBase, 5, 24)), "São João");
  registrar(new Date(Date.UTC(anoBase, 8, 7)), "Independência");
  registrar(new Date(Date.UTC(anoBase, 9, 12)), "Nossa Senhora Aparecida");
  registrar(new Date(Date.UTC(anoBase, 10, 2)), "Finados");
  registrar(new Date(Date.UTC(anoBase, 10, 15)), "Proclamação da República");
  registrar(new Date(Date.UTC(anoBase, 10, 20)), "Consciência Negra");
  registrar(new Date(Date.UTC(anoBase, 11, 25)), "Natal");
  // Recesso de julho: duas semanas e meia sem aula.
  for (let dia = 1; dia <= 19; dia += 1) {
    registrar(new Date(Date.UTC(anoBase, 6, dia)), "Recesso de julho");
  }
  return mapa;
}

/** Dias letivos do ano, de fevereiro até hoje (YYYY-MM-DD), sem os sem-aula. */
export function diasLetivos(anoBase, hoje) {
  const semAula = diasSemAula(anoBase);
  const dias = [];
  const data = new Date(Date.UTC(anoBase, 1, 1));
  const limite = new Date(Date.UTC(anoBase, 11, 20));
  while (data <= limite) {
    const diaSemana = data.getUTCDay();
    const texto = formatarDia(data);
    if (diaSemana !== 0 && diaSemana !== 6 && !semAula.has(texto) && texto <= hoje) {
      dias.push(texto);
    }
    data.setUTCDate(data.getUTCDate() + 1);
  }
  return dias;
}

/** Ano simulado: o corrente ou, antes do primeiro dia letivo, como em janeiro, o anterior. */
export function anoDaSemente(hoje) {
  const corrente = Number(hoje.slice(0, 4));
  return diasLetivos(corrente, hoje).length > 0 ? corrente : corrente - 1;
}
