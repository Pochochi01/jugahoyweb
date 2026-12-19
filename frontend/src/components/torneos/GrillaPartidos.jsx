import { useState, useEffect, useCallback, useRef } from 'react';
import { Play, Eye, EyeOff, RefreshCw, Lock, ArrowLeftRight, X, Undo2, SkipForward } from 'lucide-react';
import { errMsg, fechaCorta } from '../../utils/torneos';

/**
 * Grilla de partidos: orden de juego general del torneo (todas las divisiones juntas).
 *   Filas = órdenes (horarios), una tarjeta por cancha cedida al torneo.
 *   Intercambio con DOS toques: 1º selecciona (borde azul), 2º intercambia orden + cancha.
 *   "Deshacer" en el aviso evita errores sin agregar un tercer toque.
 *   Estados: EN CURSO (verde) · PRÓXIMO (amarillo, calculado) · PENDIENTE · FINALIZADO, siempre con texto.
 * Todo se valida en el backend (services/torneos/grillaService.js).
 */
// Estado → BORDE + etiqueta (el fondo queda para la división: no se mezclan los dos significados)
const ESTADO = {
  en_curso:   { label: 'EN CURSO',   card: 'border-emerald-500',      badge: 'bg-emerald-600 text-white' },
  proximo:    { label: 'PRÓXIMO',    card: 'border-amber-400',        badge: 'bg-amber-400 text-black' },
  pendiente:  { label: 'PENDIENTE',  card: 'border-border',           badge: 'bg-muted text-muted-foreground' },
  finalizado: { label: 'FINALIZADO', card: 'border-border opacity-70', badge: 'bg-zinc-500 text-white' },
};
/**
 * Fondo suave y semitransparente por DIVISIÓN (categoría + género). El índice lo da el backend
 * (division_color, estable para el torneo): no depende de cancha, orden ni intercambios.
 * Sin verdes ni amarillos (son de EN CURSO / PRÓXIMO). Transparencia → se lee igual en modo claro y oscuro.
 */
const PALETA = [
  { bg: 'bg-sky-500/10',     dot: 'bg-sky-500' },
  { bg: 'bg-violet-500/10',  dot: 'bg-violet-500' },
  { bg: 'bg-orange-500/10',  dot: 'bg-orange-500' },
  { bg: 'bg-pink-500/10',    dot: 'bg-pink-500' },
  { bg: 'bg-cyan-500/10',    dot: 'bg-cyan-500' },
  { bg: 'bg-indigo-500/10',  dot: 'bg-indigo-500' },
  { bg: 'bg-rose-500/10',    dot: 'bg-rose-500' },
  { bg: 'bg-teal-500/10',    dot: 'bg-teal-500' },
  { bg: 'bg-fuchsia-500/10', dot: 'bg-fuchsia-500' },
  { bg: 'bg-blue-500/10',    dot: 'bg-blue-500' },
  { bg: 'bg-red-500/10',     dot: 'bg-red-500' },
  { bg: 'bg-purple-500/10',  dot: 'bg-purple-500' },
];
const colorDiv = (p) => PALETA[(Number(p?.division_color) || 0) % PALETA.length];

function Tarjeta({ p, seleccionado, puedeMover, onTocar, compacta = false }) {
  const e = ESTADO[p.estado] || ESTADO.pendiente;
  const color = colorDiv(p);
  const tocable = puedeMover && p.intercambiable;
  return (
    <button type="button" onClick={() => onTocar?.(p)} disabled={!onTocar}
      aria-pressed={seleccionado} aria-label={`Partido ${p.numero}, ${p.cancha}, ${e.label}`}
      className={`w-full min-w-0 text-left rounded-xl border-2 p-2.5 transition-shadow ${color.bg} ${e.card}
        ${seleccionado ? 'ring-4 ring-blue-500 border-blue-500' : ''} ${tocable ? 'hover:shadow-md cursor-pointer' : 'cursor-default'}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="font-bold text-sm">Partido {p.numero}</span>
        <span className={`text-[10px] font-bold rounded px-1.5 py-0.5 ${e.badge}`}>{e.label}</span>
      </div>
      {!compacta && <div className="text-[11px] text-muted-foreground mt-0.5 truncate">{p.cancha} · Orden {p.orden}</div>}
      <div className="mt-1.5 text-[13px] leading-snug space-y-0.5 min-w-0">
        {p.habilitado ? (
          <>
            <div className="break-words">{p.pareja1}</div>
            <div className="text-[10px] uppercase text-muted-foreground">vs</div>
            <div className="break-words">{p.pareja2}</div>
          </>
        ) : <div className="italic text-muted-foreground">Parejas a definir (esperan resultados)</div>}
      </div>
      <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="truncate inline-flex items-center gap-1.5 min-w-0"><span className={`w-2 h-2 rounded-full shrink-0 ${color.dot}`} aria-hidden="true" /><span className="truncate"><strong className="font-semibold text-foreground/80">{p.division}</strong> · {p.instancia}</span></span>
        {!p.intercambiable && <Lock className="w-3 h-3 shrink-0" aria-label="No se puede mover" />}
      </div>
    </button>
  );
}

export default function GrillaPartidos({ svc, torneo, permisos = {}, onChange, todas = false }) {
  const [g, setG] = useState(null);
  const [sel, setSel] = useState(null);           // partido elegido con el 1º toque
  const [verProximos, setVerProximos] = useState(false);
  const [aviso, setAviso] = useState(null);       // { tipo, texto, deshacer? }
  const [ocupado, setOcupado] = useState(false);
  const timer = useRef(null);
  const puedeMover = permisos['tournament.match.reschedule'] !== false;
  const puedeJugar = permisos['tournament.play.manage'] !== false;

  const cargar = useCallback(() => svc.grilla(torneo.id, { todas }).then(setG).catch(e => setAviso({ tipo: 'error', texto: errMsg(e) })), [svc, torneo.id, todas]);
  useEffect(() => { cargar(); }, [cargar]);
  // Se actualiza sola mientras se juega (resultados cargados desde otro dispositivo)
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden && !sel && !ocupado) cargar(); }, 20000);
    return () => clearInterval(t);
  }, [cargar, sel, ocupado]);
  useEffect(() => {
    const esc = (e) => e.key === 'Escape' && setSel(null);
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, []);
  const avisar = (a) => { clearTimeout(timer.current); setAviso(a); timer.current = setTimeout(() => setAviso(null), a.deshacer ? 8000 : 4500); };

  const intercambiar = async (a, b, { esDeshacer = false } = {}) => {
    setOcupado(true);
    try {
      const posiciones = Object.fromEntries([a, b].map(p => [p.id, { field_id: p.field_id, fecha: p.fecha, hora: p.hora }]));
      const r = await svc.grillaIntercambiar(torneo.id, { a: a.id, b: b.id, posiciones });
      if (todas) cargar(); else setG(r.grilla);
      const todos = r.grilla.ordenes.flatMap(o => o.celdas.map(c => c.partido).filter(Boolean));
      const na = todos.find(x => x.id === a.id), nb = todos.find(x => x.id === b.id);
      avisar(esDeshacer
        ? { tipo: 'ok', texto: 'Intercambio deshecho.' }
        : { tipo: 'ok', texto: `Intercambiados: Partido ${a.numero} → ${na?.cancha} · Orden ${na?.orden}; Partido ${b.numero} → ${nb?.cancha} · Orden ${nb?.orden}.`, deshacer: () => intercambiar(na, nb, { esDeshacer: true }) });
      onChange?.();
    } catch (e) {
      avisar({ tipo: 'error', texto: errMsg(e) });
      cargar();
    } finally { setOcupado(false); setSel(null); }
  };
  const tocar = (p) => {
    if (ocupado || !puedeMover) return;
    if (!sel) {
      if (!p.intercambiable) { avisar({ tipo: 'error', texto: p.estado === 'finalizado' ? 'Un partido finalizado no se mueve.' : 'Un partido EN CURSO no se mueve.' }); return; }
      setSel(p); return;
    }
    if (sel.id === p.id) { setSel(null); return; }   // tocar el mismo = cancelar
    if (!p.intercambiable) { avisar({ tipo: 'error', texto: 'Ese partido no se puede mover (en curso o finalizado).' }); return; }
    intercambiar(sel, p);
  };
  const accion = async (fn, ok) => {
    setOcupado(true);
    try { const r = await fn(); if (todas) cargar(); else setG(r.grilla); avisar({ tipo: 'ok', texto: ok(r) }); onChange?.(); }
    catch (e) { avisar({ tipo: 'error', texto: errMsg(e) }); cargar(); }
    finally { setOcupado(false); }
  };
  const iniciarTorneo = () => {
    if (!window.confirm('¿Iniciar el torneo? Se pone EN CURSO el primer partido habilitado de cada cancha.')) return;
    accion(() => svc.iniciarTorneo(torneo.id), r => (r.ya_iniciado ? 'El torneo ya estaba iniciado: no se cambió nada.' : `Torneo iniciado: ${r.iniciados.length} partido(s) EN CURSO.`));
  };
  const siguiente = (c) => accion(() => svc.iniciarSiguiente(torneo.id, c.field_id), () => `${c.cancha}: arrancó el siguiente partido.`);

  if (!g) return <div className="flex justify-center py-10"><div className="animate-spin rounded-full h-7 w-7 border-2 border-primary border-t-transparent" /></div>;
  const iniciado = Boolean(g.torneo.iniciado_at);
  const N = g.canchas.length;
  // Escritorio: una columna por cancha (si entran); celular / muchas canchas: se acomodan solas
  const columnas = N <= 6 ? { gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${N <= 3 ? 220 : 170}px), 1fr))` } : { gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 170px), 1fr))' };

  return (
    <div className="space-y-4 min-w-0">
      {/* Barra de acciones */}
      <div className="card flex flex-wrap items-center gap-2">
        <div className="min-w-0 mr-auto">
          <div className="font-semibold">Grilla de partidos</div>
          <div className="text-xs text-muted-foreground">
            {N} cancha(s) · {g.totales.partidos} partidos · {g.totales.finalizados} finalizados · {g.totales.en_curso} en curso
            {iniciado && ` · iniciado ${new Date(g.torneo.iniciado_at).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`}
          </div>
        </div>
        {!iniciado && puedeJugar && (
          <button type="button" className="btn-primary min-h-[44px]" disabled={ocupado || !N} onClick={iniciarTorneo}><Play className="w-4 h-4" /> INICIAR TORNEO</button>
        )}
        <button type="button" className={`min-h-[44px] ${verProximos ? 'btn-primary' : 'btn-outline'}`} onClick={() => setVerProximos(v => !v)} aria-pressed={verProximos}>
          {verProximos ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />} {verProximos ? 'Ocultar próximos' : 'VER PRÓXIMOS PARTIDOS'}
        </button>
        <button type="button" className="btn-ghost min-h-[44px]" onClick={cargar} aria-label="Actualizar"><RefreshCw className="w-4 h-4" /></button>
      </div>

      {puedeMover && (
        <p className="text-xs text-muted-foreground flex items-center gap-1.5"><ArrowLeftRight className="w-3.5 h-3.5 shrink-0" /> Tocá un partido y después otro para intercambiar su orden y su cancha. Los partidos en curso y finalizados no se mueven.</p>
      )}
      {sel && (
        <div className="sticky top-2 z-20 rounded-xl border-2 border-blue-500 bg-blue-500/10 backdrop-blur px-3 py-2 flex items-center gap-2 text-sm" role="status">
          <span className="min-w-0 flex-1"><strong>Partido {sel.numero}</strong> seleccionado ({sel.cancha} · Orden {sel.orden}). Tocá el partido con el que querés intercambiarlo.</span>
          <button type="button" className="btn-ghost min-h-[40px] shrink-0" onClick={() => setSel(null)}><X className="w-4 h-4" /> Cancelar</button>
        </div>
      )}
      {aviso && (
        <div className={`rounded-xl px-3 py-2 text-sm flex items-center gap-2 ${aviso.tipo === 'ok' ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'bg-red-500/10 text-red-500'}`} role="alert">
          <span className="min-w-0 flex-1 break-words">{aviso.texto}</span>
          {aviso.deshacer && <button type="button" className="btn-outline min-h-[40px] shrink-0" onClick={() => { setAviso(null); aviso.deshacer(); }}><Undo2 className="w-4 h-4" /> Deshacer</button>}
        </div>
      )}

      {/* En curso y próximos por cancha */}
      {(verProximos || iniciado) && (
        <section className="space-y-2" aria-label="Partidos en curso y próximos">
          <h3 className="font-semibold text-sm">{verProximos ? 'En curso y próximos por cancha' : 'En curso'}</h3>
          <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 240px), 1fr))' }}>
            {g.canchas.map((c, i) => {
              const ec = g.en_curso[i]?.partido, px = g.proximos[i]?.partido;
              return (
                <div key={c.field_id} className="rounded-xl border border-border p-2 space-y-2 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-sm truncate">{c.nombre}</span>
                    {iniciado && !ec && puedeJugar && (
                      <button type="button" className="btn-outline text-xs min-h-[36px]" disabled={ocupado} onClick={() => siguiente({ field_id: c.field_id, cancha: c.nombre })}><SkipForward className="w-3.5 h-3.5" /> Iniciar siguiente</button>
                    )}
                  </div>
                  {ec ? <Tarjeta p={ec} compacta /> : <div className="text-xs text-muted-foreground rounded-lg border border-dashed border-border px-2 py-3 text-center">{iniciado ? 'Cancha libre' : 'Sin iniciar'}</div>}
                  {verProximos && (px ? <Tarjeta p={px} compacta /> : <div className="text-xs text-muted-foreground px-2">Sin próximos en esta cancha</div>)}
                </div>
              );
            })}
          </div>
          {verProximos && !iniciado && <p className="text-xs text-muted-foreground">Los próximos se calculan cuando el torneo está iniciado.</p>}
        </section>
      )}

      {/* Referencia de colores por división (el color también va escrito en cada tarjeta) */}
      {(() => {
        const divs = new Map();
        for (const x of [...g.ordenes.flatMap(o => o.celdas.map(c => c.partido)), ...g.sin_programar]) if (x && !divs.has(x.division_clave)) divs.set(x.division_clave, x);
        return divs.size > 1 && (
          <ul className="flex flex-wrap gap-1.5" aria-label="Colores por división">
            {[...divs.values()].sort((a, b) => a.division_color - b.division_color).map(x => (
              <li key={x.division_clave} className={`inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1 text-xs ${colorDiv(x).bg}`}>
                <span className={`w-2 h-2 rounded-full ${colorDiv(x).dot}`} aria-hidden="true" />{x.division}
              </li>
            ))}
          </ul>
        );
      })()}

      {/* Grilla: orden por orden */}
      {!g.ordenes.length && <div className="card text-sm text-muted-foreground text-center py-8">Todavía no hay partidos programados: armá las zonas en "Partidos".</div>}
      {g.ordenes.map(o => (
        <section key={o.orden} className="space-y-2" aria-label={`Orden ${o.orden}`}>
          <h3 className="text-sm font-bold flex items-baseline gap-2">
            Orden {o.orden}<span className="text-xs font-normal text-muted-foreground">{fechaCorta(o.fecha)} · {o.hora} hs</span>
          </h3>
          <div className="grid gap-2" style={columnas}>
            {o.celdas.map(c => (c.partido
              ? <Tarjeta key={c.field_id} p={c.partido} seleccionado={sel?.id === c.partido.id} puedeMover={puedeMover} onTocar={puedeMover ? tocar : null} />
              : <div key={c.field_id} className="rounded-xl border-2 border-dashed border-border p-2.5 text-xs text-muted-foreground min-h-[72px] flex items-center justify-center">{g.canchas.find(x => x.field_id === c.field_id)?.nombre} · libre</div>))}
          </div>
        </section>
      ))}

      {g.sin_programar.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-sm font-bold">Sin programar ({g.sin_programar.length})</h3>
          <p className="text-xs text-muted-foreground">No tienen cancha ni horario: programalos desde "Partidos" para que entren en la grilla.</p>
          <ul className="text-sm space-y-1">{g.sin_programar.map(p => <li key={p.id} className="break-words">{p.division} · {p.instancia}: {p.habilitado ? `${p.pareja1} vs ${p.pareja2}` : 'parejas a definir'}</li>)}</ul>
        </section>
      )}
    </div>
  );
}
