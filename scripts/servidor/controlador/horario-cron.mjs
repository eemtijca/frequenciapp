// Gramática de horário comum ao cron de transição e ao cron do controlador.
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
