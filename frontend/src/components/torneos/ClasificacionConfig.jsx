import { useState } from 'react';
import { Trophy } from 'lucide-react';

/**
 * Clasificación a la llave (torneos.clasificacion). El backend valida, decide y arma la llave
 * (services/torneos/clasificacion.js); acá solo se elige la regla y se muestra un RESUMEN estimado
 * con la misma lógica (plan), que se recalcula con cada cambio.
 *
 * value: null (tradicional anterior: clasifican `clasifican_por_zona`) | { modo, extra? }
 */
export const MODOS = [
  ['tradicional', 'Clasifican los dos primeros de cada zona'],
  ['terceros_zonas4', 'Dos primeros + terceros de las zonas de 4 (si completan la llave)'],
  ['mejores_terceros', 'Dos primeros + los mejores terceros necesarios'],
  ['personalizada', 'Clasificación personalizada'],
];
const RONDA = { 2: 'Final', 4: 'Semifinales', 8: 'Cuartos de final', 16: 'Octavos de final', 32: '16avos de final' };
const esPot2 = (n) => n >= 2 && (n & (n - 1)) === 0;
const pot2 = (n) => { let t = 2; while (t < n) t *= 2; return t; };

/** Tamaños de zona estimados con n parejas (misma cuenta que el backend). */
export function tamaniosEstimados(n, parejasPorZona, todosContraTodos) {
  if (n < 2) return [];
  let k;
  if (todosContraTodos) { k = n < 4 ? 1 : (n % 4 <= Math.floor(n / 4) ? Math.floor(n / 4) : Math.ceil(n / 4)); }
  else k = Math.max(1, Math.floor(n / Math.max(2, parejasPorZona || 3)));
  return Array.from({ length: k }, (_, i) => Math.floor(n / k) + (i < n % k ? 1 : 0));
}

/** Espejo de clasificacion.plan del backend (solo para el resumen). */
export function plan(K, tamanios, cfg) {
  const base = tamanios.reduce((a, n) => a + Math.min(K, n), 0);
  const cand = tamanios.filter(n => n > K + 1).length;
  let adicionales = 0, aviso = null;
  if (cfg?.modo === 'terceros_zonas4') {
    if (cand && esPot2(base + cand)) adicionales = cand;
    else if (cand) aviso = `Los ${cand} tercero(s) no completan una llave (${base} + ${cand}): no se suman y se usan pases directos.`;
  } else if (cfg?.modo === 'mejores_terceros') {
    const faltan = esPot2(base) ? 0 : pot2(base) - base;
    if (faltan && cand >= faltan) adicionales = faltan;
    else if (faltan) aviso = `Para completar la llave faltan ${faltan} y hay ${cand} tercero(s) candidato(s): se usan pases directos.`;
  } else if (cfg?.modo === 'personalizada' && cfg.extra) {
    adicionales = Math.min(cfg.extra, cand);
    if (adicionales < cfg.extra) aviso = `Se pidieron ${cfg.extra} adicionales pero solo hay ${cand} candidato(s).`;
  }
  const total = Math.min(32, base + adicionales);
  const llave = total >= 2 ? pot2(total) : 0;
  return { base, cand, adicionales, total, llave, byes: llave ? llave - total : 0, aviso };
}

export default function ClasificacionConfig({ value, onChange, clasifican, onClasifican, parejasPorZona, todosContraTodos, parejasDefault, zonasReales, disabled }) {
  const modo = value?.modo || '';
  const [n, setN] = useState(parejasDefault || 12);
  const tamanios = zonasReales?.length ? zonasReales : tamaniosEstimados(Number(n) || 0, parejasPorZona, todosContraTodos);
  const K = modo && modo !== 'personalizada' ? 2 : Number(clasifican) || 2;
  const p = plan(K, tamanios, value);
  const set = (m) => {
    if (!m) return onChange(null);
    onChange(m === 'personalizada' ? { modo: m, extra: value?.extra ?? 0 } : { modo: m });
    if (m !== 'personalizada') onClasifican(2);
  };
  return (
    <fieldset className="md:col-span-2 min-w-0 rounded-xl border border-border p-3 space-y-3">
      <legend className="px-1 text-sm font-semibold flex items-center gap-1.5"><Trophy className="w-4 h-4 text-primary" /> Clasificación a eliminatorias</legend>
      <div className="grid gap-2">
        <label className={`flex items-start gap-2 min-h-[44px] px-3 py-2 rounded-lg border cursor-pointer ${!modo ? 'border-primary bg-primary/10' : 'border-border'}`}>
          <input type="radio" name="clasif" className="mt-1" checked={!modo} disabled={disabled} onChange={() => set('')} />
          <span className="text-sm">Según "Clasifican por zona" (configuración anterior)</span>
        </label>
        {MODOS.map(([k, l]) => (
          <label key={k} className={`flex items-start gap-2 min-h-[44px] px-3 py-2 rounded-lg border cursor-pointer ${modo === k ? 'border-primary bg-primary/10' : 'border-border'}`}>
            <input type="radio" name="clasif" className="mt-1" checked={modo === k} disabled={disabled} onChange={() => set(k)} />
            <span className="text-sm">{l}</span>
          </label>
        ))}
      </div>
      {modo === 'personalizada' && (
        <div className="grid grid-cols-2 gap-2">
          <label className="block"><span className="text-xs text-muted-foreground mb-1 block">Clasifican por zona</span>
            <input type="number" min="1" max="4" className="input" value={clasifican} disabled={disabled} onChange={e => onClasifican(e.target.value === '' ? '' : Number(e.target.value))} /></label>
          <label className="block"><span className="text-xs text-muted-foreground mb-1 block">Mejores {K + 1}° adicionales</span>
            <input type="number" min="0" max="16" className="input" value={value?.extra ?? 0} disabled={disabled} onChange={e => onChange({ modo: 'personalizada', extra: Math.max(0, Math.min(16, Number(e.target.value) || 0)) })} /></label>
        </div>
      )}
      <div className="rounded-lg bg-muted/40 p-3 text-sm space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold">Resumen</span>
          {zonasReales?.length
            ? <span className="text-[11px] text-muted-foreground">con las zonas armadas</span>
            : <label className="text-[11px] text-muted-foreground flex items-center gap-1">Simular con
                <input type="number" min="2" max="64" className="input !py-1 !px-2 w-16 text-xs" value={n} onChange={e => setN(e.target.value)} /> parejas</label>}
        </div>
        <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 text-xs">
          <dt className="text-muted-foreground">Cantidad de zonas</dt><dd>{tamanios.length}</dd>
          <dt className="text-muted-foreground">Zonas de cuatro o más parejas</dt><dd>{tamanios.filter(x => x >= 4).length}</dd>
          <dt className="text-muted-foreground">Zonas de tres parejas o menos</dt><dd>{tamanios.filter(x => x <= 3).length}</dd>
          <dt className="text-muted-foreground">Clasificados por posición</dt><dd>{p.base}</dd>
          <dt className="text-muted-foreground">Terceros adicionales</dt><dd>{p.adicionales}</dd>
          <dt className="font-semibold">Total de clasificados</dt><dd className="font-semibold">{p.total}</dd>
          <dt className="font-semibold">Llave resultante</dt><dd className="font-semibold text-right">{RONDA[p.llave] || '—'}</dd>
        </dl>
        {p.byes > 0 && <p className="text-[11px] text-muted-foreground">No completa una llave convencional: {p.byes} pase(s) directo(s) a la ronda siguiente{K === 3 && tamanios.length === 2 ? ' (los 1° pasan directo a semifinales; 2° y 3° juegan una ronda previa cruzada)' : ''}.</p>}
        {p.aviso && <p className="text-[11px] text-amber-500">{p.aviso}</p>}
      </div>
    </fieldset>
  );
}
