import { useState, useEffect, useCallback, useRef } from 'react';
import { Play, Eye, EyeOff, RefreshCw, Lock, ArrowLeftRight, ArrowRight, X, Undo2, SkipForward } from 'lucide-react';
import { errMsg, fechaCorta } from '../../utils/torneos';

/**
 * Grilla de partidos: orden de juego general del torneo (todas las divisiones juntas).
 *   Filas = órdenes (horarios), una tarjeta por cancha cedida al torneo.
 *   Intercambio: 1º toque selecciona (marca 1), 2º toque marca el otro (2) y se confirma en un panel
 *   que muestra las dos posiciones. El backend renumera las zonas afectadas (P1, P2…).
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
 * Color por DIVISIÓN (categoría + género). El índice lo da el backend (division_color, estable para el
 * torneo): no depende de cancha, orden ni intercambios, y no cambia al recargar.
 * Paleta de alto contraste entre sí, ordenada para que divisiones vecinas queden bien separadas.
 * Sin verde esmeralda ni amarillo (son EN CURSO / PRÓXIMO). Todos los tonos llevan texto blanco legible.
 * Se ve como: franja izquierda sólida + fondo tenue + etiqueta sólida con el nombre (nunca solo color).
 * Más de 12 divisiones: el color se repite pero la franja pasa a RAYADA y la etiqueta sigue escrita.
 */
const PALETA = ['#2563eb', '#ea580c', '#7c3aed', '#dc2626', '#0891b2', '#db2777', '#4338ca', '#92400e', '#0d9488', '#c026d3', '#475569', '#9f1239'];
const colorDiv = (p) => {
  const i = Math.max(0, Number(p?.division_color) || 0);
  const c = PALETA[i % PALETA.length];
  const rayada = i >= PALETA.length;
  return {
    c,
    franja: rayada ? `repeating-linear-gradient(180deg, ${c} 0 6px, transparent 6px 10px)` : c,
    fondo: `${c}1f`,   // ~12% de opacidad: legible en claro y oscuro
  };
};
/** Etiqueta sólida con el nombre de la división (identificación sin depender solo del color). */
const EtiquetaDiv = ({ p, className = '' }) => {
  const col = colorDiv(p);
  return <span className={`inline-block max-w-full truncate rounded px-1.5 py-0.5 text-[11px] font-bold text-white ${className}`} style={{ backgroundColor: col.c }}>{p.division}</span>;
};

function Tarjeta({ p, seleccion = 0, puedeMover, onTocar, compacta = false }) {
  const e = ESTADO[p.estado] || ESTADO.pendiente;
  const col = colorDiv(p);
  const tocable = puedeMover && p.intercambiable;
  // Selección: anillo NEUTRO (negro / blanco en oscuro) + número 1 / 2, distinto de los colores de división
  return (
    <button type="button" onClick={() => onTocar?.(p)} disabled={!onTocar}
      aria-pressed={seleccion > 0} aria-label={`Partido ${p.numero}, ${p.division}, ${p.cancha}, orden ${p.orden}, ${e.label}${seleccion ? `, seleccionado ${seleccion}º` : ''}`}
      style={{ backgroundColor: col.fondo }}
      className={`relative w-full min-w-0 text-left rounded-xl border-2 pl-4 pr-2.5 py-2.5 overflow-hidden transition-shadow touch-manipulation ${e.card}
        ${seleccion ? 'ring-4 ring-offset-2 ring-offset-background ring-foreground' : ''} ${tocable ? 'hover:shadow-md cursor-pointer' : 'cursor-default'}`}>
      <span className="absolute left-0 inset-y-0 w-2" style={{ background: col.franja }} aria-hidden="true" />
      {seleccion > 0 && <span className="absolute top-1 right-1 z-10 w-6 h-6 rounded-full bg-foreground text-background text-xs font-black flex items-center justify-center" aria-hidden="true">{seleccion}</span>}
      <div className={`flex items-center justify-between gap-2 ${seleccion ? 'pr-6' : ''}`}>
        <span className="font-bold text-sm">Partido {p.numero}</span>
        <span className={`text-[10px] font-bold rounded px-1.5 py-0.5 ${e.badge}`}>{e.label}</span>
      </div>
      <div className="mt-1 flex items-center gap-1.5 min-w-0">
        <EtiquetaDiv p={p} className="shrink min-w-0" />
        <span className="text-[11px] font-semibold text-foreground/80 truncate">{p.instancia}</span>
      </div>
      {!compacta && <div className="text-[11px] text-muted-foreground mt-0.5 truncate">{p.cancha} · Orden {p.orden} · {p.hora?.slice(0, 5)} hs</div>}
      <div className="mt-1.5 text-[13px] leading-snug space-y-0.5 min-w-0">
        {p.habilitado ? (
          <>
            <div className="break-words">{p.pareja1}</div>
            <div className="text-[10px] uppercase text-muted-foreground">vs</div>
            <div className="break-words">{p.pareja2}</div>
          </>
        ) : <div className="italic text-muted-foreground">Parejas a definir (esperan resultados)</div>}
      </div>
      {!p.intercambiable && <Lock className="absolute bottom-2 right-2 w-3 h-3 text-muted-foreground" aria-label="No se puede mover" />}
    </button>
  );
}

/** Texto corto de la posición de un partido: "Partido 3 · 4ta Femenino · Zona A · P2 — C1 · Orden 2 (18:00)". */
const posTxt = (p) => `${p.cancha} · Orden ${p.orden} · ${fechaCorta(p.fecha)} ${p.hora?.slice(0, 5)} hs`;

export default function GrillaPartidos({ svc, torneo, permisos = {}, onChange, todas = false }) {
  const [g, setG] = useState(null);
  const [sel, setSel] = useState(null);           // partido elegido con el 1º toque
  const [sel2, setSel2] = useState(null);         // 2º toque: queda a confirmar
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
  const cancelar = () => { setSel(null); setSel2(null); };
  useEffect(() => {
    const esc = (e) => { if (e.key === 'Escape') { setSel(null); setSel2(null); } };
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
      const ren = r.intercambio?.renumerados?.length ? ` Se actualizó la numeración de la zona (${r.intercambio.renumerados.map(x => `P${x.antes}→P${x.despues}`).join(', ')}).` : '';
      avisar(esDeshacer
        ? { tipo: 'ok', texto: `Intercambio deshecho.${ren}` }
        : { tipo: 'ok', texto: `Intercambio realizado: Partido ${a.numero} → ${na?.cancha} · Orden ${na?.orden}; Partido ${b.numero} → ${nb?.cancha} · Orden ${nb?.orden}.${ren}`, deshacer: () => intercambiar(na, nb, { esDeshacer: true }) });
      onChange?.();
    } catch (e) {
      avisar({ tipo: 'error', texto: errMsg(e) });
      cargar();
    } finally { setOcupado(false); setSel(null); setSel2(null); }
  };
  const tocar = (p) => {
    if (ocupado || !puedeMover) return;
    if (!sel) {
      if (!p.intercambiable) { avisar({ tipo: 'error', texto: p.estado === 'finalizado' ? 'Un partido finalizado no se mueve.' : 'Un partido EN CURSO no se mueve.' }); return; }
      setSel(p); return;
    }
    if (sel.id === p.id) { cancelar(); return; }   // tocar el 1º otra vez = cancelar
    if (sel2?.id === p.id) { setSel2(null); return; }   // tocar el 2º otra vez = elegir otro
    if (!p.intercambiable) { avisar({ tipo: 'error', texto: 'Ese partido no se puede mover (en curso o finalizado).' }); return; }
    setSel2(p);   // se confirma en el panel (muestra las dos posiciones)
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
        <p className="text-xs text-muted-foreground flex items-center gap-1.5"><ArrowLeftRight className="w-3.5 h-3.5 shrink-0" /> Tocá un partido y después otro para intercambiar su orden, horario y cancha (se confirma antes de aplicar). Los partidos en curso y finalizados no se mueven.</p>
      )}
      {sel && (
        <div className="sticky top-2 z-20 rounded-xl border-2 border-foreground bg-background/95 backdrop-blur px-3 py-2 text-sm shadow-lg space-y-2" role="status">
          {!sel2 ? (
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1"><strong>1</strong> · Partido {sel.numero} ({posTxt(sel)}). Tocá el partido con el que querés intercambiarlo.</span>
              <button type="button" className="btn-ghost min-h-[44px] shrink-0" onClick={cancelar}><X className="w-4 h-4" /> Cancelar</button>
            </div>
          ) : (
            <>
              <div className="font-semibold">¿Intercambiar estos partidos?</div>
              <ul className="space-y-1.5">
                {[[sel, sel2], [sel2, sel]].map(([x, destino], i) => (
                  <li key={x.id} className="flex flex-wrap items-center gap-1.5 min-w-0">
                    <span className="w-5 h-5 rounded-full bg-foreground text-background text-[11px] font-black flex items-center justify-center shrink-0">{i + 1}</span>
                    <strong>Partido {x.numero}</strong><EtiquetaDiv p={x} /><span className="text-xs text-muted-foreground">{x.instancia}</span>
                    <span className="basis-full sm:basis-auto text-xs pl-6 sm:pl-0">{posTxt(x)} <ArrowRight className="inline w-3 h-3" /> <strong>{posTxt(destino)}</strong></span>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground">Si cambia el orden dentro de una zona, la numeración (P1, P2…) se actualiza sola. Parejas, zona, categoría y resultados no cambian.</p>
              <div className="flex flex-wrap gap-2 justify-end">
                <button type="button" className="btn-outline min-h-[44px] flex-1 sm:flex-none" onClick={cancelar} disabled={ocupado}><X className="w-4 h-4" /> Cancelar</button>
                <button type="button" className="btn-primary min-h-[44px] flex-1 sm:flex-none" onClick={() => intercambiar(sel, sel2)} disabled={ocupado}><ArrowLeftRight className="w-4 h-4" /> {ocupado ? 'Intercambiando…' : 'Confirmar intercambio'}</button>
              </div>
            </>
          )}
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
              <li key={x.division_clave}><EtiquetaDiv p={x} className="text-xs px-2.5 py-1 rounded-full" /></li>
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
              ? <Tarjeta key={c.field_id} p={c.partido} seleccion={sel?.id === c.partido.id ? 1 : sel2?.id === c.partido.id ? 2 : 0} puedeMover={puedeMover} onTocar={puedeMover ? tocar : null} />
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
