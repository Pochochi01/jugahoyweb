'use strict';
/**
 * middlewares/rateLimit.js — Limitador simple en memoria (ventana fija por IP + clave).
 * Para endpoints sensibles del portal de jugador (registro, búsqueda de compañero, inscripción).
 * Un proceso: suficiente para frenar abuso desde una IP; no reemplaza un WAF.
 */
const buckets = new Map();
setInterval(() => { const now = Date.now(); for (const [k, b] of buckets) if (b.reset <= now) buckets.delete(k); }, 60000).unref();

function rateLimit({ clave, max, ventanaMs }) {
  return (req, res, next) => {
    if (process.env.RATE_LIMIT_OFF === '1' && process.env.NODE_ENV !== 'production') return next();
    const k = `${clave}:${req.ip}`;
    const now = Date.now();
    let b = buckets.get(k);
    if (!b || b.reset <= now) { b = { n: 0, reset: now + ventanaMs }; buckets.set(k, b); }
    b.n += 1;
    if (b.n > max) {
      res.set('Retry-After', String(Math.ceil((b.reset - now) / 1000)));
      return res.status(429).json({ message: 'Demasiados intentos. Probá de nuevo en unos minutos.' });
    }
    next();
  };
}
const _reset = () => buckets.clear();
module.exports = { rateLimit, _reset };
