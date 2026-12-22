// Időkorlát egy művelethez; a böngésző és a szerver is ezt használja.

export class TimeoutError extends Error {}

/**
 * Lefuttatja az fn(signal)-t, de legfeljebb ms ezredmásodpercig vár rá: utána a signal megszakad
 * (a fetch leáll), és TimeoutError jön, akkor is, ha az fn nem figyeli a signalt.
 */
export async function withTimeout(fn, ms, message = `${Math.round(ms / 1000)} mp alatt nem jött válasz`) {
  const ctrl = new AbortController();
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new TimeoutError(message)); // előbb ez, hogy ne az AbortError nyerjen
      ctrl.abort();
    }, ms);
  });
  try {
    return await Promise.race([fn(ctrl.signal), expired]);
  } finally {
    clearTimeout(timer);
  }
}
