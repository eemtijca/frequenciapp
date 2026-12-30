// Gramática de horário usada pelo agendador de cron do instalador.
const MESES = "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split(" ");
const DIAS_SEMANA = "SUN MON TUE WED THU FRI SAT".split(" ");
const CAMPOS = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12, MESES],
  [0, 7, DIAS_SEMANA],
];

function valorCampo(token, minimo, nomes) {
  const indice = nomes?.indexOf(token.toUpperCase()) ?? -1;
  if (indice >= 0) return indice + minimo;
  return /^\d+$/.test(token) ? Number(token) : NaN;
}

function campoValido(campo, [minimo, maximo, nomes]) {
  return campo.split(",").every((parte) => {
    const segmentos = parte.split("/");
    if (segmentos.length > 2) return false;
    const [base, passo] = segmentos;
    if (
      passo !== undefined &&
      (!/^\d+$/.test(passo) ||
        !Number.isSafeInteger(Number(passo)) ||
        Number(passo) < 1 ||
        (base !== "*" && !base.includes("-")))
    )
      return false;
    if (base === "*") return true;
    const faixa = base.split("-");
    if (faixa.length > 2) return false;
    const valores = faixa.map((token) => valorCampo(token, minimo, nomes));
    return (
      valores.every((n) => n >= minimo && n <= maximo) &&
      (valores.length !== 2 || valores[0] <= valores[1])
    );
  });
}

export function normalizarHorarioCron(valor) {
  if (typeof valor !== "string" || /[\r\n]/.test(valor)) return null;
  const campos = valor.trim().split(/\s+/);
  if (
    campos.length !== CAMPOS.length ||
    !campos.every((campo, i) => campoValido(campo, CAMPOS[i]))
  ) {
    return null;
  }
  return campos.join(" ");
}

export function deslocarHorarioCron(valor, minutos) {
  const normalizado = normalizarHorarioCron(valor);
  if (!normalizado || !Number.isInteger(minutos) || minutos < 0) return null;
  const campos = normalizado.split(" ");
  if (!/^\d+$/.test(campos[0]) || !/^\d+$/.test(campos[1])) return null;
  const total = Number(campos[1]) * 60 + Number(campos[0]) + minutos;
  if (total < 0) return null;
  const diaAvancou = total >= 1440;
  if (diaAvancou && (campos[2] !== "*" || campos[3] !== "*" || campos[4] !== "*")) return null;
  if (total >= 2880) return null;
  const novoMinuto = total % 60;
  const novaHora = Math.floor(total / 60) % 24;
  const resultado = `${novoMinuto} ${novaHora} ${campos[2]} ${campos[3]} ${campos[4]}`;
  return normalizarHorarioCron(resultado) === resultado ? resultado : null;
}
