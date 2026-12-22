import { useState, useEffect, useCallback, useRef } from 'react';
import { Clock, MapPin, Play, Eye, EyeOff, RefreshCw, Lock, ArrowLeftRight, ArrowRight, X, Undo2, SkipForward, MoveRight, Sparkles, Ban } from 'lucide-react';
import { errMsg, fechaCorta, horaHs, fechaNum, setsTxt } from '../../utils/torneos';
import ResultadoModal from './ResultadoModal';
import { proximosDe } from '../../utils/grillaProximos';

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
export const ESTADO = {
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
export const colorDiv = (p) => {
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
export const EtiquetaDiv = ({ p, className = '' }) => {
  const col = colorDiv(p);
  return <span className={`inline-block max-w-full truncate rounded px-1.5 py-0.5 text-[11px] font-bold text-white ${className}`} style={{ backgroundColor: col.c }}>{p.division}</span>;
};

function VistaProximos({ g, division, onDivision, iniciado }) {
  const todos = proximosDe(g);
  const lista = proximosDe(g, division);
  const divisiones = [...new Map(g.ordenes.flatMap(o => o.celdas.map(c => c.partido)).filter(Boolean).map(p => [p.division_clave, p.division])).entries()];
  return (
    <section className="space-y-2" aria-label="Próximos partidos">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold text-sm flex-1 min-w-0">Próximos partidos ({lista.length})</h3>
        {divisiones.length > 1 && (
          <select className="input min-h-[44px] text-base sm:text-sm w-full sm:w-auto" value={division} onChange={e => onDivision(e.target.value)} aria-label="Filtrar por categoría">
            <option value="">Todas las categorías</option>
            {divisiones.map(([k, n]) => <option key={k} value={k}>{n}</option>)}
          </select>
        )}
      </div>
      {lista.length ? (
        <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 240px), 1fr))' }}>
          {lista.map(p => <Tarjeta key={p.id} p={p} compacta />)}
        </div>
      ) : (
        <div className="card text-sm text-muted-foreground text-center py-8">
          No hay próximos partidos disponibles
          {!iniciado && <div className="text-xs pt-1">Los próximos se calculan cuando el torneo está iniciado.</div>}
          {iniciado && division && todos.length > 0 && <div className="text-xs pt-1">Hay {todos.length} en otras categorías.</div>}
        </div>
      )}
    </section>
  );
}

/**
 * Horario asignado (destacado) + cancha. Datos reales del partido (fecha DATEONLY + hora TIME, hora local):
 * se muestran como texto, sin conversiones de zona horaria. Reprogramado → es el valor vigente de la fila.
 * Sin hora → "Horario sin asignar" (nunca undefined / Invalid Date).
 */
export function HorarioCancha({ p, conFecha = false, className = '' }) {
  const h = horaHs(p.hora);
  return (
    <div className={`mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs min-w-0 ${className}`}>
      <span className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-bold tabular-nums ${h ? 'bg-foreground/10 text-foreground' : 'text-muted-foreground italic font-normal'}`}>
        <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        {h ? <>{conFecha && p.fecha && <span className="font-medium">{fechaNum(p.fecha)} ·</span>} {h}</> : 'Horario sin asignar'}
      </span>
      {p.cancha && <span className="inline-flex items-center gap-1 text-muted-foreground min-w-0"><MapPin className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /><span className="truncate">{p.cancha}</span></span>}
    </div>
  );
}

function Tarjeta({ p, seleccion = 0, puedeMover, onTocar, compacta = false }) {
  const e = ESTADO[p.estado] || ESTADO.pendiente;
  const col = colorDiv(p);
  const cargable = p.estado === 'en_curso' && p.habilitado && Boolean(onTocar);   // EN CURSO → cargar resultado
  const tocable = (puedeMover && p.intercambiable) || cargable;
  // Selección: anillo NEUTRO (negro / blanco en oscuro) + número 1 / 2, distinto de los colores de división
  return (
    <button type="button" onClick={() => onTocar?.(p)} disabled={!onTocar}
      aria-pressed={seleccion > 0} aria-label={`Partido ${p.numero}, ${p.division}, ${horaHs(p.hora) || 'horario sin asignar'}, ${p.cancha || 'sin cancha'}, orden ${p.orden}, ${e.label}${seleccion ? `, seleccionado ${seleccion}º` : ''}${cargable ? ', tocar para cargar el resultado' : ''}`}
      style={{ backgroundColor: col.fondo }}
      className={`relative w-full min-w-0 text-left rounded-xl border-2 pl-4 pr-2.5 py-2.5 overflow-hidden transition-shadow touch-manipulation ${e.card}
        ${seleccion ? 'ring-4 ring-offset-2 ring-offset-background ring-foreground' : ''} ${tocable ? 'hover:shadow-md cursor-pointer' : 'cursor-default'}`}>
      <span className="absolute left-0 inset-y-0 w-2" style={{ background: col.franja }} aria-hidden="true" />
      {seleccion > 0 && <span className="absolute top-1 right-1 z-10 w-6 h-6 rounded-full bg-foreground text-background text-xs font-black flex items-center justify-center" aria-hidden="true">{seleccion}</span>}
      <div className={`flex items-center justify-between gap-2 ${seleccion ? 'pr-6' : ''}`}>
        <span className="font-bold text-sm">Partido {p.numero}</span>
        <span className="flex items-center gap-1 shrink-0">
          {!p.intercambiable && !cargable && <Lock className="w-3 h-3 text-muted-foreground" aria-label="No se puede mover" />}
          <span className={`text-[10px] font-bold rounded px-1.5 py-0.5 ${e.badge}`}>{e.label}</span>
        </span>
      </div>
      <div className="mt-1 flex items-center gap-1.5 min-w-0">
        <EtiquetaDiv p={p} className="shrink min-w-0" />
        <span className="text-[11px] font-semibold text-foreground/80 truncate">{p.instancia}</span>
      </div>
      <div className="mt-1.5 text-[13px] leading-snug space-y-0.5 min-w-0">
        {p.habilitado ? (
          <>
            <div className="break-words">{p.pareja1}</div>
            <div className="text-[10px] uppercase text-muted-foreground">vs</div>
            <div className="break-words">{p.pareja2}</div>
          </>
        ) : <div className="italic text-muted-foreground">Parejas a definir (esperan resultados)</div>}
      </div>
      {p.resultado && (
        <div className="mt-1 text-xs font-bold tabular-nums">{p.resultado.walkover ? 'W.O.' : setsTxt(p.resultado.sets, p.resultado.tie_breaks)}</div>
      )}
      <HorarioCancha p={p} conFecha={compacta} />
      {cargable && <div className="mt-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold text-center py-1.5">Cargar resultado</div>}
    </button>
  );
}

/**
 * Slot SIN partido. libre: disponible (con un partido elegido → "Mover aquí") · bloqueado: agenda del complejo
 * (reserva, clase, otro torneo) · ocupado: lo cubre un partido de otro horario · no_disponible: fuera de la franja.
 */
function SlotVacio({ celda, cancha, moviendo, elegido, onElegir }) {
  const e = celda.slot?.estado || 'no_disponible';
  if (e === 'libre') {
    const activo = Boolean(moviendo);
    return (
      <button type="button" disabled={!activo} onClick={() => onElegir(celda)} aria-pressed={elegido}
        aria-label={`${cancha} · ${celda.hora} hs · libre${activo ? ', mover el partido aquí' : ''}`}
        className={`w-full min-h-[72px] rounded-xl border-2 border-dashed p-2.5 text-xs flex flex-col items-center justify-center gap-0.5 touch-manipulation transition-colors
          ${elegido ? 'border-foreground ring-4 ring-offset-2 ring-offset-background ring-foreground bg-muted font-semibold'
            : activo ? 'border-primary text-primary bg-primary/5 hover:bg-primary/10 cursor-pointer' : 'border-border text-muted-foreground cursor-default'}`}>
        <span className="font-semibold">{cancha}</span>
        <span>{elegido ? 'Destino elegido' : activo ? <span className="inline-flex items-center gap-1"><MoveRight className="w-3.5 h-3.5" /> Mover aquí</span> : 'Libre'}</span>
      </button>
    );
  }
  const txt = e === 'bloqueado' ? 'Bloqueado (agenda del complejo)' : e === 'ocupado' ? `Ocupado${celda.slot.partido_numero ? ` (Partido ${celda.slot.partido_numero})` : ''}` : 'No disponible';
  return (
    <div className={`w-full min-h-[72px] rounded-xl border-2 p-2.5 text-xs flex flex-col items-center justify-center gap-0.5 text-muted-foreground
      ${e === 'bloqueado' ? 'border-border bg-[repeating-linear-gradient(45deg,transparent_0_6px,rgba(127,127,127,0.12)_6px_12px)]' : 'border-border/60 bg-muted/40'}`}
      aria-label={`${cancha} · ${celda.hora} hs · ${txt}`}>
      <span className="font-semibold">{cancha}</span>
      <span className="inline-flex items-center gap-1 text-center">{e === 'bloqueado' && <Ban className="w-3.5 h-3.5 shrink-0" />}{txt}</span>
    </div>
  );
}

/** Texto corto de la posición de un partido: "Partido 3 · 4ta Femenino · Zona A · P2 — C1 · Orden 2 (18:00)". */
const posTxt = (p) => `${p.cancha} · Orden ${p.orden} · ${fechaCorta(p.fecha)} ${p.hora?.slice(0, 5)} hs`;
const slotTxt = (c, canchas) => `${canchas.find(x => x.field_id === c.field_id)?.nombre || 'Cancha'} · ${fechaCorta(c.fecha)} ${c.hora} hs`;

export default function GrillaPartidos({ svc, torneo, permisos = {}, onChange, todas = false, soloLectura = false }) {
  const [g, setG] = useState(null);
  const [sel, setSel] = useState(null);           // partido elegido con el 1º toque
  const [sel2, setSel2] = useState(null);         // 2º toque: queda a confirmar
  const [destino, setDestino] = useState(null);   // slot libre elegido para MOVER el partido (a confirmar)
  const [soloConPartidos, setSoloConPartidos] = useState(false);
  const [optim, setOptim] = useState(null);       // vista previa de "Optimizar"
  const [cargando, setCargando] = useState(null); // partido EN CURSO con el modal de resultado abierto
  const [verProximos, setVerProximos] = useState(false);
  const [divProx, setDivProx] = useState('');      // filtro de división dentro de "Ver próximos"
  const [aviso, setAviso] = useState(null);       // { tipo, texto, deshacer? }
  const [ocupado, setOcupado] = useState(false);
  const timer = useRef(null);
  const puedeMover = permisos['tournament.match.reschedule'] !== false;
  const puedeJugar = permisos['tournament.play.manage'] !== false;

  const cargar = useCallback(() => svc.grilla(torneo.id, { todas }).then(setG).catch(e => setAviso({ tipo: 'error', texto: errMsg(e) })), [svc, torneo.id, todas]);
  useEffect(() => { cargar(); }, [cargar]);
  // Se actualiza sola mientras se juega (resultados cargados desde otro dispositivo)
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden && !sel && !ocupado && !cargando) cargar(); }, 20000);
    return () => clearInterval(t);
  }, [cargar, sel, ocupado, cargando]);
  const cancelar = () => { setSel(null); setSel2(null); setDestino(null); };
  useEffect(() => {
    const esc = (e) => { if (e.key === 'Escape') { setSel(null); setSel2(null); setDestino(null); } };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, []);
  const todos = (gr) => gr.ordenes.flatMap(o => o.celdas.map(c => c.partido).filter(Boolean));
  const avisar = (a) => { clearTimeout(timer.current); setAviso(a); timer.current = setTimeout(() => setAviso(null), a.deshacer ? 8000 : 4500); };

  const intercambiar = async (a, b, { esDeshacer = false } = {}) => {
    setOcupado(true);
    try {
      const posiciones = Object.fromEntries([a, b].map(p => [p.id, { field_id: p.field_id, fecha: p.fecha, hora: p.hora }]));
      const r = await svc.grillaIntercambiar(torneo.id, { a: a.id, b: b.id, posiciones });
      if (todas) cargar(); else setG(r.grilla);
      const na = todos(r.grilla).find(x => x.id === a.id), nb = todos(r.grilla).find(x => x.id === b.id);
      const ren = r.intercambio?.renumerados?.length ? ` Se actualizó la numeración de la zona (${r.intercambio.renumerados.map(x => `P${x.antes}→P${x.despues}`).join(', ')}).` : '';
      avisar(esDeshacer
        ? { tipo: 'ok', texto: `Intercambio deshecho.${ren}` }
        : { tipo: 'ok', texto: `Intercambio realizado: Partido ${a.numero} → ${na?.cancha} · Orden ${na?.orden}; Partido ${b.numero} → ${nb?.cancha} · Orden ${nb?.orden}.${ren}`, deshacer: () => intercambiar(na, nb, { esDeshacer: true }) });
      onChange?.();
    } catch (e) {
      avisar({ tipo: 'error', texto: errMsg(e) });
      cargar();
    } finally { setOcupado(false); setSel(null); setSel2(null); setDestino(null); }
  };
  const mover = async (p, c) => {
    setOcupado(true);
    try {
      const r = await svc.grillaMover(torneo.id, { partido_id: p.id, field_id: c.field_id, fecha: c.fecha, hora: c.hora, posicion: { field_id: p.field_id, fecha: p.fecha, hora: p.hora } });
      if (todas) cargar(); else setG(r.grilla);
      const ren = r.movimiento?.renumerados?.length ? ` Numeración de la zona actualizada (${r.movimiento.renumerados.map(x => `P${x.antes}→P${x.despues}`).join(', ')}).` : '';
      const origen = { field_id: p.field_id, fecha: p.fecha, hora: p.hora?.slice(0, 5) };
      const nuevo = todos(r.grilla).find(x => x.id === p.id);
      avisar({ tipo: 'ok', texto: `Partido ${p.numero} movido a ${slotTxt(c, r.grilla.canchas)}.${r.movimiento?.fuera_preferencia ? ' ⚠️ Queda fuera del horario preferido de una pareja.' : ''}${ren}`,
        deshacer: nuevo ? () => mover(nuevo, origen) : null });
      onChange?.();
    } catch (e) { avisar({ tipo: 'error', texto: errMsg(e) }); cargar(); }
    finally { setOcupado(false); setSel(null); setSel2(null); setDestino(null); }
  };
  const elegirSlot = (c) => { if (!sel || ocupado) return; setSel2(null); setDestino(d => (d && d.field_id === c.field_id && d.hora === c.hora && d.fecha === c.fecha ? null : c)); };
  const verOptimizar = async () => {
    setOcupado(true);
    try { setOptim(await svc.grillaOptimizar(torneo.id, false)); } catch (e) { avisar({ tipo: 'error', texto: errMsg(e) }); } finally { setOcupado(false); }
  };
  const aplicarOptimizar = async () => {
    setOcupado(true);
    try {
      const r = await svc.grillaOptimizar(torneo.id, true);
      setOptim(null);
      if (r.grilla && !todas) setG(r.grilla); else cargar();
      avisar({ tipo: 'ok', texto: r.cambios ? `Grilla optimizada: ${r.cambios} partido(s) reubicados; termina ${r.despues?.termina?.slice(11) || ''} hs.${r.sin_programar ? ` ${r.sin_programar} partido(s) siguen sin lugar.` : ''}` : r.motivo });
      onChange?.();
    } catch (e) { setOptim(null); avisar({ tipo: 'error', texto: errMsg(e) }); cargar(); } finally { setOcupado(false); }
  };
  // EN CURSO → modal de resultado existente (ResultadoModal). Al guardar, el backend finaliza el partido y,
  // en la misma transacción, arranca el PRÓXIMO de esa cancha (avanzar_siguiente).
  const abrirResultado = (p) => { if (!soloLectura && !ocupado && p.estado === 'en_curso' && p.habilitado) { setSel(null); setSel2(null); setDestino(null); setCargando(p); } };
  const guardarResultado = async (d) => {
    const p = cargando;
    const r = await svc.setResultado(torneo.id, p.id, { ...d, avanzar_siguiente: puedeJugar });   // si falla, el modal muestra el error y no cambia nada
    setCargando(null);
    const ng = await svc.grilla(torneo.id, { todas }).catch(() => null);
    if (ng) setG(ng);
    const sig = r.avance?.iniciado && ng ? todos(ng).find(x => x.id === r.avance.iniciado) : null;
    avisar({ tipo: 'ok', texto: `Partido ${p.numero} FINALIZADO.${sig ? ` ${sig.cancha}: arrancó el Partido ${sig.numero} (EN CURSO).` : r.avance ? ` ${p.cancha} queda libre: no hay un próximo partido habilitado en esa cancha.` : ''}${r.llave && !r.llave.error ? ' Zonas terminadas: se armó la llave.' : ''}` });
    onChange?.();
  };
  const tocar = (p) => {
    if (!sel && p.estado === 'en_curso') { abrirResultado(p); return; }
    if (ocupado || !puedeMover) return;
    if (!sel) {
      if (!p.intercambiable) { avisar({ tipo: 'error', texto: p.estado === 'finalizado' ? 'Un partido finalizado no se mueve.' : 'Un partido EN CURSO no se mueve.' }); return; }
      setSel(p); return;
    }
    if (sel.id === p.id) { cancelar(); return; }   // tocar el 1º otra vez = cancelar
    if (sel2?.id === p.id) { setSel2(null); return; }   // tocar el 2º otra vez = elegir otro
    setDestino(null);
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
      {cargando && (
        <ResultadoModal torneo={torneo} categoriaNombre={cargando.division}
          p={{ ...cargando, orden: cargando.orden_zona, pareja1: { nombre: cargando.pareja1 }, pareja2: { nombre: cargando.pareja2 }, resultado: null, estado: 'programado' }}
          onClose={() => setCargando(null)} onSave={guardarResultado} />
      )}
      {/* Barra de acciones */}
      <div className="card flex flex-wrap items-center gap-2">
        <div className="min-w-0 mr-auto">
          <div className="font-semibold">Grilla de partidos</div>
          <div className="text-xs text-muted-foreground">
            {N} cancha(s) · {g.totales.partidos} partidos · {g.totales.finalizados} finalizados · {g.totales.en_curso} en curso
            {g.slots && <> · <strong>{g.slots.libres}</strong> de {g.slots.total} slots libres{g.slots.bloqueados ? ` · ${g.slots.bloqueados} bloqueados` : ''}</>}
            {iniciado && ` · iniciado ${new Date(g.torneo.iniciado_at).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`}
          </div>
        </div>
        {!iniciado && puedeJugar && (
          <button type="button" className="btn-primary min-h-[44px]" disabled={ocupado || !N} onClick={iniciarTorneo}><Play className="w-4 h-4" /> INICIAR TORNEO</button>
        )}
        <button type="button" className={`min-h-[44px] ${verProximos ? 'btn-primary' : 'btn-outline'}`} onClick={() => setVerProximos(v => !v)} aria-pressed={verProximos}>
          {verProximos ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />} {verProximos ? 'Ocultar próximos' : 'VER PRÓXIMOS PARTIDOS'}
        </button>
        {puedeMover && (
          <button type="button" className="btn-outline min-h-[44px]" disabled={ocupado || !g.totales.partidos} onClick={verOptimizar}><Sparkles className="w-4 h-4" /> Optimizar</button>
        )}
        <button type="button" className="btn-ghost min-h-[44px]" onClick={cargar} aria-label="Actualizar"><RefreshCw className="w-4 h-4" /></button>
      </div>
      {optim && (
        <div className="rounded-xl border-2 border-primary bg-background p-3 text-sm space-y-2" role="dialog" aria-label="Optimizar grilla">
          <div className="font-semibold flex items-center gap-2"><Sparkles className="w-4 h-4" /> Optimizar la grilla</div>
          {optim.mejora ? (
            <>
              <p>Se reubican <strong>{optim.cambios}</strong> partido(s) de zona para ocupar los primeros horarios sin huecos (respetando descansos, preferencias, orden de zona y dependencias).</p>
              <ul className="text-xs space-y-0.5">
                <li>Programados: {optim.antes.programados} → <strong>{optim.despues.programados}</strong></li>
                <li>Termina: {optim.antes.termina?.slice(11) || '—'} → <strong>{optim.despues.termina?.slice(11) || '—'}</strong> hs</li>
                {optim.sin_programar > 0 && <li className="text-red-500">Quedan {optim.sin_programar} partido(s) sin lugar.</li>}
              </ul>
              <p className="text-xs text-muted-foreground">No se mueven partidos finalizados, en curso ni de la llave. Se registra en el historial de cada partido.</p>
            </>
          ) : <p>{optim.motivo}</p>}
          <div className="flex flex-wrap gap-2 justify-end">
            <button type="button" className="btn-ghost min-h-[44px] flex-1 sm:flex-none" onClick={() => setOptim(null)} disabled={ocupado}>{optim.mejora ? 'Cancelar' : 'Cerrar'}</button>
            {optim.mejora && <button type="button" className="btn-primary min-h-[44px] flex-1 sm:flex-none" onClick={aplicarOptimizar} disabled={ocupado}><Sparkles className="w-4 h-4" /> {ocupado ? 'Optimizando…' : 'Aplicar optimización'}</button>}
          </div>
        </div>
      )}

      {puedeMover && (
        <p className="text-xs text-muted-foreground flex items-center gap-1.5"><ArrowLeftRight className="w-3.5 h-3.5 shrink-0" /> Tocá un partido y después otro partido para intercambiarlos, o un slot libre para moverlo ahí (se confirma antes de aplicar). Tocá un partido EN CURSO para cargar su resultado: al guardarlo queda FINALIZADO y arranca el próximo de esa cancha.</p>
      )}
      {sel && (
        <div className="sticky top-2 z-20 rounded-xl border-2 border-foreground bg-background/95 backdrop-blur px-3 py-2 text-sm shadow-lg space-y-2" role="status">
          {destino ? (
            <>
              <div className="font-semibold">¿Deseas mover este partido al nuevo horario y cancha?</div>
              <div className="flex flex-wrap items-center gap-1.5 min-w-0"><strong>Partido {sel.numero}</strong><EtiquetaDiv p={sel} /><span className="text-xs text-muted-foreground">{sel.instancia}</span></div>
              <div className="text-xs break-words">{sel.pareja1 && sel.pareja2 ? `${sel.pareja1} vs ${sel.pareja2}` : 'Parejas a definir'}</div>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
                <dt className="text-muted-foreground">Actual</dt><dd>{posTxt(sel)}</dd>
                <dt className="text-muted-foreground">Nuevo</dt><dd className="font-semibold">{slotTxt(destino, g.canchas)}</dd>
              </dl>
              <p className="text-xs text-muted-foreground">El slot anterior queda libre. Parejas, zona y resultados no cambian; la numeración de la zona se actualiza sola.</p>
              <div className="flex flex-wrap gap-2 justify-end">
                <button type="button" className="btn-outline min-h-[44px] flex-1 sm:flex-none" onClick={cancelar} disabled={ocupado}><X className="w-4 h-4" /> Cancelar</button>
                <button type="button" className="btn-primary min-h-[44px] flex-1 sm:flex-none" onClick={() => mover(sel, destino)} disabled={ocupado}><MoveRight className="w-4 h-4" /> {ocupado ? 'Moviendo…' : 'Confirmar movimiento'}</button>
              </div>
            </>
          ) : !sel2 ? (
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1"><strong>1</strong> · Partido {sel.numero} ({posTxt(sel)}). Tocá <strong>otro partido</strong> para intercambiarlos o un <strong>slot libre</strong> para moverlo ahí.</span>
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
      {verProximos && <VistaProximos g={g} division={divProx} onDivision={setDivProx} iniciado={iniciado} />}

      {!verProximos && iniciado && (
        <section className="space-y-2" aria-label="Partidos en curso y próximos">
          <h3 className="font-semibold text-sm">En curso</h3>
          <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 240px), 1fr))' }}>
            {g.canchas.map((c, i) => {
              const ec = g.en_curso[i]?.partido;
              return (
                <div key={c.field_id} className="rounded-xl border border-border p-2 space-y-2 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-sm truncate">{c.nombre}</span>
                    {iniciado && !ec && puedeJugar && (
                      <button type="button" className="btn-outline text-xs min-h-[36px]" disabled={ocupado} onClick={() => siguiente({ field_id: c.field_id, cancha: c.nombre })}><SkipForward className="w-3.5 h-3.5" /> Iniciar siguiente</button>
                    )}
                  </div>
                  {ec ? <Tarjeta p={ec} compacta onTocar={soloLectura ? undefined : abrirResultado} /> : <div className="text-xs text-muted-foreground rounded-lg border border-dashed border-border px-2 py-3 text-center">{iniciado ? 'Cancha libre' : 'Sin iniciar'}</div>}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Referencia de colores por división (el color también va escrito en cada tarjeta) */}
      {!verProximos && (() => {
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
      {!verProximos && <>
      {!g.ordenes.length && <div className="card text-sm text-muted-foreground text-center py-8">Todavía no hay slots: asigná canchas y horarios al torneo.</div>}
      {g.ordenes.some(o => !o.con_partidos) && (
        <label className="flex items-center gap-2 text-xs text-muted-foreground min-h-[44px] w-fit cursor-pointer">
          <input type="checkbox" className="w-4 h-4" checked={soloConPartidos} onChange={e => setSoloConPartidos(e.target.checked)} /> Ocultar horarios sin partidos
        </label>
      )}
      {g.ordenes.filter(o => !soloConPartidos || o.con_partidos || (sel && o.celdas.some(c => c.slot?.estado === 'libre'))).map(o => (
        <section key={o.orden} className="space-y-2" aria-label={`Orden ${o.orden}`}>
          <h3 className="text-sm font-bold flex items-baseline gap-2">
            Orden {o.orden}<span className="text-xs font-normal text-muted-foreground">{fechaCorta(o.fecha)} · {o.hora} hs</span>
          </h3>
          <div className="grid gap-2" style={columnas}>
            {o.celdas.map(c => (c.partido
              ? <Tarjeta key={c.field_id} p={c.partido} seleccion={sel?.id === c.partido.id ? 1 : sel2?.id === c.partido.id ? 2 : 0} puedeMover={puedeMover} onTocar={soloLectura ? undefined : tocar} />
              : <SlotVacio key={c.field_id} celda={c} cancha={g.canchas.find(x => x.field_id === c.field_id)?.nombre} moviendo={puedeMover && sel && !sel2 ? sel : null}
                  elegido={destino?.field_id === c.field_id && destino?.hora === c.hora && destino?.fecha === c.fecha} onElegir={elegirSlot} />))}
          </div>
        </section>
      ))}

      {g.sin_programar.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-sm font-bold">Sin programar ({g.sin_programar.length})</h3>
          <p className="text-xs text-muted-foreground">No tienen cancha ni horario: programalos desde "Partidos" para que entren en la grilla.</p>
          <ul className="text-sm space-y-1">{g.sin_programar.map(p => <li key={p.id} className="break-words">{p.division} · {p.instancia}: {p.habilitado ? `${p.pareja1} vs ${p.pareja2}` : 'parejas a definir'} · <span className="italic text-muted-foreground">Horario sin asignar</span></li>)}</ul>
        </section>
      )}
      </>}
    </div>
  );
}
