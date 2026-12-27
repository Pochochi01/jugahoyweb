import { useState } from 'react';
import { Trophy, AlertTriangle, Pencil, ZoomIn, ZoomOut, Shuffle, Scale, Dices } from 'lucide-react';
import { RONDA_LABEL, fechaCorta, setsTxt } from '../../utils/torneos';
import { UltimaModificacion } from './ReprogramarModal';
import { esRelampago } from '../../utils/formatoPartido';

// ── Relámpago Todos contra Todos: zona de 5 equilibrada ──────────
export const TEXTO_COMPENSATORIO = 'Este encuentro otorga puntos únicamente a la pareja rival debido al sistema de equilibrio de la zona.';
const TEXTO_SORTEADA = 'Pareja sorteada: por el equilibrio de la zona de 5 juega un partido extra (compensatorio) que no le suma: ni puntos, ni partidos, ni sets, ni games.';
/** Etiqueta "Pareja sorteada" (con explicación al pasar el mouse o con foco). */
export function MarcaSorteada({ className = '' }) {
  return (
    <span className={`badge badge-yellow !text-[10px] !px-1.5 !py-0 inline-flex items-center gap-1 cursor-help ${className}`} title={TEXTO_SORTEADA} aria-label={TEXTO_SORTEADA} tabIndex={0}>
      <Shuffle className="w-3 h-3" /> Pareja sorteada
    </span>
  );
}
/** Etiqueta "Partido compensatorio · Puntúa solo para el rival". */
export function MarcaCompensatorio({ p, className = '' }) {
  if (!p?.compensatorio) return null;
  const rival = p.puntua_pareja1 === false ? p.pareja2 : p.pareja1;
  const titulo = `${TEXTO_COMPENSATORIO}${rival?.nombre ? ` Suma solo: ${rival.nombre}.` : ''}`;
  return (
    <span className={`badge badge-blue !text-[10px] !px-1.5 !py-0 inline-flex items-center gap-1 cursor-help ${className}`} title={titulo} aria-label={titulo} tabIndex={0}>
      <Scale className="w-3 h-3" /> Partido compensatorio · Puntúa solo para el rival
    </span>
  );
}
/** Nombre + "(no suma)" para el lado que no puntúa. */
const noSuma = (p, lado) => p?.compensatorio && p[`puntua_pareja${lado}`] === false;

/**
 * Zona Única - Todos contra Todos: tabla general por sets (1 punto por set ganado). En pantallas chicas
 * se muestra en tarjetas (sin scroll horizontal); 1° y 2° destacados como clasificados a la final.
 * Los empates que ningún criterio resolvió se marcan y el administrador puede definir el sorteo.
 */
function TablaSets({ zona, onDesempate }) {
  const clasifican = zona.clasifican || 2;
  const hayEmpate = zona.tabla.some(r => r.empate_grupo);
  const hayEmpates = zona.tabla.some(r => r.pe > 0);
  const dif = (v) => `${v > 0 ? '+' : ''}${v}`;
  const marca = (r) => r.posicion <= clasifican;
  const Empate = ({ r }) => (r.empate_grupo ? <span className="badge badge-yellow !text-[10px] !px-1.5 !py-0 ml-1.5" title="Empatada en todos los criterios: la define el sorteo del administrador">empate</span> : null);
  return (
    <div className="card !p-0 overflow-hidden">
      <div className="px-4 py-2.5 font-semibold border-b border-border flex flex-wrap items-center justify-between gap-2">
        <span>Tabla general</span>
        <span className="flex items-center gap-2">
          {zona.completa && <span className="badge-green">Completa</span>}
          {hayEmpate && onDesempate && (
            <button type="button" className="btn-outline text-xs !px-2 !py-1 !text-amber-400 !border-amber-500/40" onClick={() => onDesempate(zona)}>
              <Dices className="w-3.5 h-3.5" /> Definir sorteo
            </button>
          )}
        </span>
      </div>
      {/* Escritorio / tablet */}
      <div className="hidden sm:block">
        <table className="w-full text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr className="text-left">
              <th className="px-3 py-2">Pos</th><th className="px-3 py-2">Pareja</th>
              <th className="px-2 py-2 text-center" title="Partidos jugados">PJ</th><th className="px-2 py-2 text-center" title="Partidos ganados">PG</th>
              {hayEmpates && <th className="px-2 py-2 text-center" title="Partidos empatados">PE</th>}
              <th className="px-2 py-2 text-center" title="Partidos perdidos">PP</th>
              <th className="px-2 py-2 text-center" title="Sets a favor">SF</th><th className="px-2 py-2 text-center" title="Sets en contra">SC</th>
              <th className="px-2 py-2 text-center" title="Diferencia de sets">DS</th><th className="px-3 py-2 text-center" title="Puntos = sets ganados">Pts</th>
            </tr>
          </thead>
          <tbody>
            {zona.tabla.map(r => (
              <tr key={r.pareja_id} className={`border-t border-border ${marca(r) ? 'bg-primary/5' : ''}`}>
                <td className="px-3 py-2 font-semibold">{r.posicion}°</td>
                <td className="px-3 py-2 min-w-[170px]">
                  {r.pareja}
                  {marca(r) && <span className="ml-1.5 badge-green !text-[10px] !px-1.5 !py-0">Final</span>}
                  <Empate r={r} />
                </td>
                <td className="px-2 py-2 text-center">{r.pj}</td><td className="px-2 py-2 text-center">{r.pg}</td>
                {hayEmpates && <td className="px-2 py-2 text-center">{r.pe}</td>}
                <td className="px-2 py-2 text-center">{r.pp}</td>
                <td className="px-2 py-2 text-center">{r.sf}</td><td className="px-2 py-2 text-center">{r.sc}</td>
                <td className="px-2 py-2 text-center">{dif(r.dif_sets)}</td>
                <td className="px-3 py-2 text-center font-bold text-primary">{r.puntos}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {/* Celular: tarjetas */}
      <ol className="sm:hidden divide-y divide-border">
        {zona.tabla.map(r => (
          <li key={r.pareja_id} className={`px-4 py-3 ${marca(r) ? 'bg-primary/5' : ''}`}>
            <div className="flex items-start gap-3">
              <span className={`shrink-0 w-8 h-8 rounded-full grid place-items-center text-sm font-bold ${marca(r) ? 'bg-primary text-primary-foreground' : 'bg-muted'}`}>{r.posicion}°</span>
              <div className="min-w-0 flex-1">
                <div className="font-medium leading-snug break-words">{r.pareja}{marca(r) && <span className="ml-1.5 badge-green !text-[10px] !px-1.5 !py-0">Final</span>}<Empate r={r} /></div>
                <div className="mt-1 grid grid-cols-4 gap-1 text-[11px] text-muted-foreground tabular-nums">
                  <span>PJ {r.pj}</span><span>PG {r.pg}</span><span>PP {r.pp}</span>{hayEmpates ? <span>PE {r.pe}</span> : <span />}
                  <span>SF {r.sf}</span><span>SC {r.sc}</span><span>DS {dif(r.dif_sets)}</span>
                </div>
              </div>
              <div className="shrink-0 text-right"><div className="text-xl font-bold text-primary leading-none">{r.puntos}</div><div className="text-[10px] text-muted-foreground">pts</div></div>
            </div>
          </li>
        ))}
      </ol>
      <p className="px-4 py-2 border-t border-border text-[11px] text-muted-foreground">
        1 punto por set ganado. Desempates: puntos · diferencia de sets · sets ganados · resultado entre sí · sorteo. Los 2 primeros juegan la final.
      </p>
    </div>
  );
}

/** Tabla de posiciones de una zona (persistida en el backend). */
export function TablaZona({ zona, mostrarRanking = false, onDesempate }) {
  if (zona.tabla_sets) return <TablaSets zona={zona} onDesempate={onDesempate} />;
  return (
    <div className="card !p-0 overflow-hidden">
      <div className="px-4 py-2.5 font-semibold border-b border-border flex items-center justify-between">
        {zona.nombre}
        {zona.completa && <span className="badge-green">Completa</span>}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr className="text-left">
              <th className="px-3 py-2">Pos</th><th className="px-3 py-2">Pareja</th>
              {mostrarRanking && <th className="px-2 py-2 text-center" title="Puntos de ranking anual">Rk</th>}
              <th className="px-2 py-2 text-center">PJ</th><th className="px-2 py-2 text-center">PG</th>
              <th className="px-2 py-2 text-center">PP</th><th className="px-2 py-2 text-center" title="Diferencia de sets">DS</th>
              <th className="px-2 py-2 text-center" title="Diferencia de games">DG</th><th className="px-3 py-2 text-center">Pts</th>
            </tr>
          </thead>
          <tbody>
            {zona.tabla.map(r => (
              <tr key={r.pareja_id} className="border-t border-border">
                <td className="px-3 py-2 font-semibold">{r.posicion}°</td>
                <td className="px-3 py-2 min-w-[170px]">
                  {r.numero_zona && <span className="text-[10px] text-muted-foreground mr-1.5 font-mono" title="Número en la zona">{r.numero_zona}.</span>}
                  {r.numero_zona === 1 && <span className="mr-1" title="Cabeza de serie" aria-label="Cabeza de serie">🏆</span>}
                  {r.pareja}
                  {r.siembra && <span className="ml-1.5 badge-neutral !text-[10px] !px-1.5 !py-0" title="Posición en el ranking general al armar las zonas">#{r.siembra}</span>}
                  {r.pareja_sorteada && <MarcaSorteada className="ml-1.5" />}
                </td>
                {mostrarRanking && <td className="px-2 py-2 text-center text-muted-foreground">{r.puntos_ranking}</td>}
                <td className="px-2 py-2 text-center">{r.pj}</td>
                <td className="px-2 py-2 text-center">{r.pg}</td>
                <td className="px-2 py-2 text-center">{r.pp}</td>
                <td className="px-2 py-2 text-center">{r.dif_sets > 0 ? '+' : ''}{r.dif_sets}</td>
                <td className="px-2 py-2 text-center">{r.dif_games > 0 ? '+' : ''}{r.dif_games}</td>
                <td className="px-3 py-2 text-center font-bold text-primary">{r.puntos}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {zona.pareja_sorteada_id && (
        <p className="px-4 py-2 border-t border-border text-[11px] text-muted-foreground">
          Zona de 5 equilibrada: todas las parejas computan 3 partidos. El partido compensatorio de la pareja sorteada solo suma para su rival.
        </p>
      )}
    </div>
  );
}

/** ¿El partido se definió por W.O.? (marca del resultado o estado del partido) */
export const esWalkover = (p) => !p.es_bye && (Boolean(p.resultado?.is_walkover) || p.estado === 'walkover');
/** Zona Única: resultado cargado solo en sets ("2-1 en sets") y empate de partido (2 sets 1-1). */
const marcadorTxt = (p) => (Array.isArray(p.resultado?.marcador_sets) ? `${p.resultado.marcador_sets.join('-')} en sets` : null);
const esEmpate = (p) => Boolean(p.resultado) && !p.resultado.ganador_id && !esWalkover(p);
/** Texto plano del resultado ("6-4  3-6  6-3", "W.O. 6-0  6-0"): impresión y listados de texto. */
export const resultadoTxt = (p) => {
  const sets = marcadorTxt(p) || setsTxt(p.resultado?.sets, p.resultado?.tie_breaks);
  if (esEmpate(p)) return `${sets} (empate)`;
  return esWalkover(p) ? `W.O.${sets ? ` ${sets}` : ''}` : sets;
};
/** Resultado con insignia "W.O." cuando corresponde. */
export function ResultadoTexto({ p, className = '' }) {
  const sets = marcadorTxt(p) || setsTxt(p.resultado?.sets, p.resultado?.tie_breaks);
  if (!esWalkover(p)) {
    if (!sets) return null;
    return (
      <span className={`inline-flex items-center gap-1.5 ${className}`}>
        <span className="font-mono">{sets}</span>
        {esEmpate(p) && <span className="badge badge-blue !text-[10px] font-semibold" title="Empate: 1 punto por set para cada pareja">Empate</span>}
      </span>
    );
  }
  return (
    <span className={`inline-flex items-center gap-1.5 ${className}`}>
      <span className="badge badge-yellow !text-[10px] font-semibold" title="Victoria por W.O. (no se presentó la otra pareja)">W.O.</span>
      {sets && <span className="font-mono text-muted-foreground">{sets}</span>}
    </span>
  );
}

/** Nombre de una pareja en un partido; los lugares a definir ("Ganador P1") van en cursiva. */
function NombrePareja({ par, gano, fallback = 'A definir', sinPuntos = false }) {
  if (!par) return <span className="text-muted-foreground italic">{fallback}</span>;
  if (par.pendiente) return <span className="text-muted-foreground italic">{par.nombre}</span>;
  return (
    <span className={gano ? 'font-semibold text-primary' : ''}>
      {par.numero_zona && <span className="text-[11px] text-muted-foreground mr-1.5 font-mono">#{par.numero_zona}</span>}
      {par.nombre}
      {sinPuntos && <span className="ml-1.5 text-[11px] font-normal text-muted-foreground" title={TEXTO_COMPENSATORIO}>(no suma en este partido)</span>}
    </span>
  );
}

/** Línea de partido (fixture). `acciones` permite inyectar botones del panel. */
export function PartidoRow({ p, acciones, etiqueta }) {
  const gano = (lado) => p.resultado?.ganador_id && p.resultado.ganador_id === p[`pareja${lado}`]?.id;
  return (
    <div className="card py-3 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
      <div className="text-xs text-muted-foreground sm:w-44 shrink-0">
        {etiqueta && <div className="font-semibold text-foreground">{etiqueta}</div>}
        {p.fecha ? <>{fechaCorta(p.fecha)} · {p.hora} hs<br />{p.cancha}</> : 'Sin programar'}
        <MarcaCompensatorio p={p} className="mt-1" />
        {p.fuera_preferencia && (
          <span className="flex items-center gap-1 text-amber-400 mt-0.5" title="Fuera del horario preferido de alguna pareja">
            <AlertTriangle className="w-3 h-3" /> fuera de preferencia
          </span>
        )}
        <UltimaModificacion p={p} />
      </div>
      <div className="flex-1 min-w-0 text-sm space-y-0.5">
        <div><NombrePareja par={p.pareja1} gano={gano(1)} sinPuntos={noSuma(p, 1)} /></div>
        <div><NombrePareja par={p.pareja2} gano={gano(2)} sinPuntos={noSuma(p, 2)} fallback={p.es_bye ? 'BYE' : 'A definir'} /></div>
      </div>
      <div className="text-sm sm:w-36 sm:text-right"><ResultadoTexto p={p} /></div>
      {acciones}
    </div>
  );
}

/**
 * Grilla de una zona: parejas numeradas + sus partidos (P1…P4 en zonas de 4)
 * con horario, cancha y resultado. Se usa en el panel y en la pantalla pública.
 */
export function ZonaGrilla({ zona, accionesDe }) {
  const parejas = [...zona.tabla].sort((a, b) => (a.numero_zona ?? 99) - (b.numero_zona ?? 99));
  const formato4 = zona.partidos.length === 4 && parejas.length === 4;
  return (
    <div className="card !p-0 overflow-hidden">
      {/* Cabecera: nombre de la zona + parejas, una por renglón (sin cortar nombres) */}
      <div className="px-4 py-3 border-b border-border space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <span className="font-semibold text-base">{zona.nombre}</span>
          {formato4 && <span className="text-[11px] text-muted-foreground">1v3 · 2v4 · G1vP2 · G2vP1</span>}
        </div>
        <ol className="grid sm:grid-cols-2 gap-x-4 gap-y-1">
          {parejas.map(p => (
            <li key={p.pareja_id} className="flex items-start gap-2 text-sm leading-snug min-w-0">
              <span className="shrink-0 grid place-items-center w-5 h-5 mt-px rounded-full bg-muted text-[11px] font-semibold font-mono">{p.numero_zona}</span>
              <span className="break-words min-w-0">{p.numero_zona === 1 && <span className="mr-1" title="Cabeza de serie" aria-label="Cabeza de serie">🏆</span>}{p.pareja}{p.pareja_id === zona.pareja_sorteada_id && <MarcaSorteada className="ml-1.5" />}</span>
            </li>
          ))}
        </ol>
      </div>
      <div className="divide-y divide-border">
        {zona.partidos.map(p => {
          const g = (l) => p.resultado?.ganador_id && p.resultado.ganador_id === p[`pareja${l}`]?.id;
          const res = resultadoTxt(p);
          return (
            <div key={p.id} className={`px-4 py-3 space-y-2 ${p.compensatorio ? 'bg-blue-500/5' : ''}`}>
              {/* Línea superior: número de partido, horario/cancha y resultado */}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span className="font-mono font-semibold text-foreground/80">P{p.orden}</span>
                <span className="min-w-0">{p.fecha ? <>{fechaCorta(p.fecha)} · {p.hora} hs{p.cancha && <> · {p.cancha}</>}</> : 'Sin programar'}</span>
                <MarcaCompensatorio p={p} />
                {res && <span className="ml-auto text-sm text-foreground"><ResultadoTexto p={p} /></span>}
              </div>
              {/* Parejas: renglón completo para cada una, el nombre se acomoda en varias líneas si hace falta */}
              <div className="grid grid-cols-[1fr_auto] gap-x-3 items-center">
                <div className="min-w-0 text-[15px] leading-snug space-y-1">
                  <div className="break-words"><NombrePareja par={p.pareja1} gano={g(1)} sinPuntos={noSuma(p, 1)} /></div>
                  <div className="text-[11px] uppercase tracking-wide text-muted-foreground">vs</div>
                  <div className="break-words"><NombrePareja par={p.pareja2} gano={g(2)} sinPuntos={noSuma(p, 2)} /></div>
                </div>
                {accionesDe && <div className="flex flex-col sm:flex-row items-end sm:items-center gap-1 shrink-0">{accionesDe(p)}</div>}
              </div>
              <UltimaModificacion p={p} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Cronograma: partidos por día, horario y cancha ────────────
const fechaLarga = (f) => new Date(`${f}T12:00:00`).toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });
/** Etiqueta del partido: "Zona A · P2" o la ronda de la llave. */
export const instanciaDe = (p) => (p.ronda === 'zona' ? `${p.zona || 'Zona'} · P${p.orden}` : (RONDA_LABEL[p.ronda] || p.ronda));
const nombreDe = (par, p, fallback = 'A definir') => par?.nombre || (p.es_bye ? 'BYE' : fallback);

/**
 * Agrupa los partidos por día (ascendente) y dentro de cada día los ordena por
 * horario y luego por cancha. Los partidos sin programar van al final.
 */
export function agruparPorDia(partidos, { ordenZona = false } = {}) {
  const lista = partidos.filter(p => !p.es_bye);
  // ordenZona (torneos relámpago): a igual día y horario, primero el orden de generación de la zona (P1, P2…)
  const porZona = (a, b) => (ordenZona && a.zona_id && a.zona_id === b.zona_id ? a.orden - b.orden : 0);
  const programados = lista.filter(p => p.fecha && p.hora)
    .sort((a, b) => a.fecha.localeCompare(b.fecha) || a.hora.localeCompare(b.hora) || porZona(a, b) || String(a.cancha || '').localeCompare(String(b.cancha || ''), 'es', { numeric: true }));
  const dias = [];
  for (const p of programados) {
    const d = dias.at(-1);
    if (d?.fecha === p.fecha) d.partidos.push(p); else dias.push({ fecha: p.fecha, partidos: [p] });
  }
  const sinProgramar = lista.filter(p => !p.fecha || !p.hora);
  return { dias, sinProgramar };
}

/** Listado de partidos por día → horario → cancha (pantalla Partidos y página pública). */
export function Cronograma({ partidos, accionesDe, ordenZona = false }) {
  const { dias, sinProgramar } = agruparPorDia(partidos, { ordenZona });
  if (!dias.length && !sinProgramar.length) return <p className="text-sm text-muted-foreground">Todavía no hay partidos.</p>;
  const fila = (p) => {
    const g = (l) => p.resultado?.ganador_id && p.resultado.ganador_id === p[`pareja${l}`]?.id;
    const res = resultadoTxt(p);
    return (
      <li key={p.id} className="px-4 py-3 grid grid-cols-[4.5rem_1fr] sm:grid-cols-[4.5rem_9rem_1fr_auto] gap-x-3 gap-y-1 items-start">
        <div className="font-mono font-semibold text-base leading-tight">{p.hora || '—'}<span className="block sm:hidden text-[11px] font-sans font-normal text-muted-foreground">{p.cancha || 'Sin cancha'}</span></div>
        <div className="hidden sm:block text-sm text-muted-foreground leading-snug">{p.cancha || 'Sin cancha'}</div>
        <div className="min-w-0 space-y-0.5">
          <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{instanciaDe(p)}</div>
          <div className="text-[15px] leading-snug break-words"><span className={g(1) ? 'font-semibold text-primary' : ''}>{nombreDe(p.pareja1, p)}</span> <span className="text-muted-foreground text-xs">vs</span> <span className={g(2) ? 'font-semibold text-primary' : ''}>{nombreDe(p.pareja2, p)}</span></div>
          {res && <div className="text-sm sm:hidden"><ResultadoTexto p={p} /></div>}
          <UltimaModificacion p={p} />
        </div>
        <div className="col-span-2 sm:col-span-1 flex items-center justify-end gap-2">
          {res && <span className="hidden sm:inline text-sm"><ResultadoTexto p={p} /></span>}
          {accionesDe?.(p)}
        </div>
      </li>
    );
  };
  return (
    <div className="space-y-4">
      {dias.map(d => (
        <section key={d.fecha} className="card !p-0 overflow-hidden">
          <h4 className="px-4 py-2.5 border-b border-border font-semibold capitalize bg-muted/40">{fechaLarga(d.fecha)} <span className="text-xs font-normal text-muted-foreground normal-case">· {d.partidos.length} partido(s)</span></h4>
          <ul className="divide-y divide-border">{d.partidos.map(fila)}</ul>
        </section>
      ))}
      {sinProgramar.length > 0 && (
        <section className="card !p-0 overflow-hidden">
          <h4 className="px-4 py-2.5 border-b border-border font-semibold text-amber-400">Sin programar · {sinProgramar.length}</h4>
          <ul className="divide-y divide-border">{sinProgramar.map(fila)}</ul>
        </section>
      )}
    </div>
  );
}

/**
 * PDF del fixture: abre una página imprimible (Guardar como PDF) con los partidos
 * por zona (parejas + partidos) y por día → horario → cancha, como en la pantalla.
 */
export function imprimirFixture({ torneo, fx, categoria }) {
  const e = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const llave = (fx.llave || []).flatMap(r => r.partidos).filter(p => !p.es_bye);
  const todos = [...fx.zonas.flatMap(z => z.partidos), ...llave];
  const { dias, sinProgramar } = agruparPorDia(todos, { ordenZona: esRelampago(torneo) });
  const vs = (p) => `${e(nombreDe(p.pareja1, p))} <span class="vs">vs</span> ${e(nombreDe(p.pareja2, p))}`;
  const cuando = (p) => (p.fecha ? `${e(fechaCorta(p.fecha))} · ${e(p.hora)} hs${p.cancha ? ` · ${e(p.cancha)}` : ''}` : 'Sin programar');
  const zonasHtml = fx.zonas.map(z => {
    const parejas = [...z.tabla].sort((a, b) => (a.numero_zona ?? 99) - (b.numero_zona ?? 99));
    return `<div class="zona"><h3>${e(z.nombre)}</h3>
      <ol class="parejas">${parejas.map(p => `<li><b>${e(p.numero_zona)}.</b> ${p.numero_zona === 1 ? '🏆 ' : ''}${e(p.pareja)}</li>`).join('')}</ol>
      <table><thead><tr><th>#</th><th>Partido</th><th>Día · hora · cancha</th><th>Resultado</th></tr></thead><tbody>
      ${z.partidos.map(p => `<tr><td>P${e(p.orden)}${p.compensatorio ? ' (compensatorio: suma solo el rival)' : ''}</td><td>${vs(p)}</td><td>${cuando(p)}</td><td class="mono">${e(resultadoTxt(p) || '')}</td></tr>`).join('')}
      </tbody></table></div>`;
  }).join('');
  const tablaDia = (lista) => `<table><thead><tr><th>Hora</th><th>Cancha</th><th>Instancia</th><th>Partido</th><th>Resultado</th></tr></thead><tbody>
    ${lista.map(p => `<tr><td class="mono">${e(p.hora || '—')}</td><td>${e(p.cancha || '—')}</td><td>${e(instanciaDe(p))}</td><td>${vs(p)}</td><td class="mono">${e(resultadoTxt(p) || '')}</td></tr>`).join('')}
    </tbody></table>`;
  const diasHtml = dias.map(d => `<div class="dia"><h3>${e(fechaLarga(d.fecha))}</h3>${tablaDia(d.partidos)}</div>`).join('')
    + (sinProgramar.length ? `<div class="dia"><h3>Sin programar</h3>${tablaDia(sinProgramar)}</div>` : '');
  const titulo = `${torneo.nombre}${categoria ? ` · ${categoria}` : ''}`;
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Fixture · ${e(titulo)}</title>
<style>
  *{box-sizing:border-box} body{font:12px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#111;margin:20px}
  h1{font-size:18px;margin:0} .sub{color:#555;margin:2px 0 16px} h2{font-size:15px;margin:22px 0 8px;border-bottom:2px solid #111;padding-bottom:3px}
  h3{font-size:13px;margin:0 0 6px;text-transform:capitalize} .zona,.dia{break-inside:avoid;margin-bottom:14px}
  table{width:100%;border-collapse:collapse} th,td{border-bottom:1px solid #ddd;padding:4px 6px;text-align:left;vertical-align:top} th{background:#f2f2f2;font-size:11px}
  .parejas{margin:0 0 6px;padding:0;list-style:none;columns:2;column-gap:16px} .parejas li{margin:1px 0}
  .vs{color:#888;font-size:10px} .mono{font-family:ui-monospace,Consolas,monospace;white-space:nowrap}
  .pagina{break-before:page} button{float:right;padding:6px 12px} @media print{button{display:none} body{margin:10mm}}
</style></head><body>
<button onclick="print()">Imprimir / Guardar PDF</button>
<h1>${e(titulo)}</h1>
<p class="sub">${e(fechaCorta(torneo.fecha_inicio))} → ${e(fechaCorta(torneo.fecha_fin))} · ${todos.length} partidos · generado ${e(new Date().toLocaleString('es-AR'))}</p>
<h2>Partidos por zona</h2>${zonasHtml || '<p>Sin zonas.</p>'}
${llave.length ? `<h3>Llave</h3><table><thead><tr><th>Instancia</th><th>Partido</th><th>Día · hora · cancha</th><th>Resultado</th></tr></thead><tbody>${llave.map(p => `<tr><td>${e(instanciaDe(p))}</td><td>${vs(p)}</td><td>${cuando(p)}</td><td class="mono">${e(resultadoTxt(p) || '')}</td></tr>`).join('')}</tbody></table>` : ''}
<h2 class="pagina">Partidos por día y horario</h2>${diasHtml || '<p>Sin partidos programados.</p>'}
<script>setTimeout(function(){print()},300)</script></body></html>`;
  const w = window.open('', '_blank');
  if (!w) { alert('Permití las ventanas emergentes para generar el PDF.'); return; }
  w.document.open(); w.document.write(html); w.document.close();
}

/** Cuadro de referencia: mismos cruces que la llave real; cada lugar se completa con la pareja al terminar su zona. */
function BracketReferencia({ prevista, onReprogramar }) {
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        <strong className="text-foreground">Llave de referencia</strong> · {prevista.clasificados} clasificados de {prevista.zonas} zonas{prevista.estimada ? ' (estimadas con las parejas inscriptas)' : ''}
        {' '}→ empieza en <strong className="text-foreground">{prevista.rondas?.[0]?.nombre || RONDA_LABEL[prevista.ronda]}</strong>{prevista.byes ? ` · ${prevista.byes} BYE para los primeros de zona` : ''}.
        Al terminar cada zona su lugar se reemplaza por la pareja que quedó en esa posición.
        {prevista.simulada ? ' Los horarios son una simulación según la disponibilidad de canchas y las demás categorías (📌 = fijado a mano).' : ' Cargá el inicio de la llave para simular los horarios.'}
        {onReprogramar && ' Tocá el día y la hora de un partido para reprogramarlo.'}
      </p>
      <div className="overflow-x-auto pb-2">
        <div className="flex gap-4 min-w-max">
          {prevista.rondas.map(r => (
            <div key={r.ronda} className="w-60 flex flex-col">
              <div className="text-xs font-semibold text-muted-foreground uppercase mb-2">{r.nombre || RONDA_LABEL[r.ronda]}</div>
              <div className="flex flex-col justify-around flex-1 gap-3">
                {r.partidos.map(p => (
                  <div key={p.id} className="rounded-lg border border-dashed border-border bg-card text-xs overflow-hidden">
                    {[1, 2].map(l => {
                      const par = p[`pareja${l}`];
                      return (
                        <div key={l} className={`px-2.5 py-1.5 ${l === 2 ? 'border-t border-dashed border-border' : ''}`}>
                          {par
                            ? <span className={par.pendiente ? 'italic text-muted-foreground' : 'font-medium'} title={par.referencia && !par.pendiente ? par.referencia : undefined}>{par.nombre}{!par.pendiente && par.referencia && <span className="ml-1 text-[10px] text-muted-foreground not-italic">({par.referencia})</span>}</span>
                            : <span className="italic text-muted-foreground">BYE</span>}
                        </div>
                      );
                    })}
                    {!p.es_bye && (p.fecha || p.sin_lugar || onReprogramar) && (() => {
                      const texto = p.fecha ? <>{p.fijado ? '📌' : '🕒'} {fechaCorta(p.fecha)} · {p.hora} hs · {p.cancha}</> : (p.sin_lugar ? 'Sin cancha libre: elegí día y hora' : 'Sin horario: elegir día y hora');
                      const color = p.conflicto || p.sin_lugar ? 'text-amber-400' : 'text-muted-foreground';
                      const aviso = p.conflicto && <span className="block">⚠️ Empieza antes de que terminen los partidos que lo definen</span>;
                      return onReprogramar ? (
                        <button type="button" onClick={() => onReprogramar(p)} title="Reprogramar día, hora y cancha"
                          className={`w-full text-left px-2.5 py-1 text-[10px] border-t border-dashed border-border ${color} hover:bg-primary/10 hover:text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary transition-colors`}>
                          <span className="flex items-center gap-1"><span className="min-w-0 truncate">{texto}</span><span className="ml-auto shrink-0" aria-hidden="true">✎</span></span>{aviso}
                        </button>
                      ) : (
                        <div className={`px-2.5 py-1 text-[10px] border-t border-dashed border-border ${color}`}>{texto}{aviso}</div>
                      );
                    })()}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Cuadro eliminatorio en columnas (scroll horizontal en mobile). */
/**
 * Llave en columnas. `onReprogramar(partido)` (panel) hace clickeable el día / hora / cancha
 * de cada enfrentamiento no jugado para abrir "Reprogramar partido".
 */
const ESTADO_PARTIDO = { pendiente: 'Pendiente', programado: 'Programado', jugado: 'Finalizado', walkover: 'W.O.' };
const ZOOMS = [0.7, 0.85, 1, 1.15, 1.3];

/** Zoom del cuadro (− / % / +), recordado por dispositivo. */
function useZoomLlave() {
  const [i, setI] = useState(() => { try { const v = Number(localStorage.getItem('llave_zoom')); return ZOOMS.includes(v) ? ZOOMS.indexOf(v) : 2; } catch { return 2; } });
  const set = (n) => { const k = Math.max(0, Math.min(ZOOMS.length - 1, n)); setI(k); try { localStorage.setItem('llave_zoom', String(ZOOMS[k])); } catch { /* sin storage */ } };
  const controles = (
    <div className="flex items-center gap-1 text-xs" role="group" aria-label="Zoom de la llave">
      <button type="button" className="btn-ghost !px-2 !py-1" onClick={() => set(i - 1)} disabled={i === 0} aria-label="Alejar"><ZoomOut className="w-4 h-4" /></button>
      <button type="button" className="btn-ghost !px-2 !py-1 tabular-nums min-w-[3.5rem]" onClick={() => set(2)} title="Tamaño normal">{Math.round(ZOOMS[i] * 100)}%</button>
      <button type="button" className="btn-ghost !px-2 !py-1" onClick={() => set(i + 1)} disabled={i === ZOOMS.length - 1} aria-label="Acercar"><ZoomIn className="w-4 h-4" /></button>
    </div>
  );
  return { zoom: ZOOMS[i], controles };
}

/**
 * `edicion` (panel, "Editar llave"): { ronda, seleccion: {id, l} | null, cambiados: Set('id:l'), bloqueados: {id: motivo}, onElegir(p, l) }.
 * Solo los lugares con pareja de la primera ronda son seleccionables (pulsación / clic, sin arrastrar).
 */
export function Bracket({ llave, campeonId, prevista, onReprogramar, edicion }) {
  const { zoom, controles } = useZoomLlave();
  // Sin llave generada: cuadro de referencia por zonas ("1° Zona A vs 2° Zona C")
  if (!llave?.length && prevista?.rondas?.length) return <BracketReferencia prevista={prevista} onReprogramar={onReprogramar} />;
  if (!llave?.length) return <p className="text-sm text-muted-foreground">La llave se genera al terminar la fase de zonas.</p>;
  const final = llave.at(-1).partidos[0];
  const campeon = campeonId && (final.pareja1?.id === campeonId ? final.pareja1 : final.pareja2);
  return (
    <div className="space-y-3">
      {campeon && (
        <div className="card flex items-center gap-3 border-yellow-500/50 bg-yellow-500/5">
          <Trophy className="w-9 h-9 text-yellow-400 shrink-0" />
          <div className="min-w-0">
            <div className="text-xs text-muted-foreground">Campeones</div>
            <div className="font-bold truncate">{campeon.nombre}</div>
            {campeon.referencia && <div className="text-xs text-muted-foreground">({campeon.referencia})</div>}
          </div>
        </div>
      )}
      <div className="flex justify-end">{controles}</div>
      <div className="overflow-x-auto pb-2 -mx-1 px-1 overscroll-x-contain" style={{ WebkitOverflowScrolling: 'touch' }}>
        <div className="flex gap-4 min-w-max" style={{ zoom }}>
          {llave.map(r => (
            <div key={r.ronda} className={`w-64 flex flex-col ${edicion && r.ronda !== edicion.ronda ? 'opacity-50' : ''}`}>
              <div className="text-xs font-semibold text-muted-foreground uppercase mb-2">{r.nombre || RONDA_LABEL[r.ronda]}</div>
              <div className="flex flex-col justify-around flex-1 gap-3">
                {r.partidos.map(p => {
                  const esFinal = !p.siguiente_partido_id && r.ronda === 'final';
                  const ganadorFinal = esFinal && p.resultado?.ganador_id;
                  return (
                    <div key={p.id} className={`rounded-lg border bg-card text-xs overflow-hidden ${ganadorFinal ? 'border-yellow-500/60 ring-1 ring-yellow-500/30' : 'border-border'}`}>
                      {[1, 2].map(l => {
                        const par = p[`pareja${l}`];
                        const win = p.resultado?.ganador_id && par?.id === p.resultado.ganador_id;
                        const editable = edicion && r.ronda === edicion.ronda && par && !edicion.bloqueados?.[p.id];
                        const elegida = editable && edicion.seleccion?.id === p.id && edicion.seleccion?.l === l;
                        const movida = edicion?.cambiados?.has(`${p.id}:${l}`);
                        const Tag = editable ? 'button' : 'div';
                        return (
                          <Tag key={l} {...(editable && { type: 'button', onClick: () => edicion.onElegir(p, l), 'aria-pressed': elegida, title: elegida ? 'Seleccionada: tocá otra pareja para intercambiar' : 'Tocá para seleccionar' })}
                            className={`w-full text-left px-2.5 py-1.5 flex justify-between gap-2 ${l === 2 ? 'border-t border-border' : ''} ${win ? (ganadorFinal ? 'text-yellow-400 font-semibold' : 'text-primary font-semibold') : ''} ${editable ? 'cursor-pointer min-h-[2.5rem] hover:bg-primary/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary transition-colors' : ''} ${elegida ? '!bg-primary/25 ring-2 ring-inset ring-primary' : movida ? 'bg-amber-500/15' : ''}`}>
                            <span className="min-w-0">
                              <span className="flex items-center gap-1"><span className="truncate">{par?.nombre || (p.es_bye ? 'BYE' : <span className="italic text-muted-foreground">A definir</span>)}</span>{win && ganadorFinal && <Trophy className="w-3 h-3 shrink-0" aria-label="Campeón" />}</span>
                              {par?.referencia && <span className="block text-[10px] font-normal text-muted-foreground">({par.referencia})</span>}
                              {p.es_bye && par && <span className="block text-[10px] font-medium text-primary">Pasa directo</span>}
                              {movida && <span className="block text-[10px] font-medium text-amber-400">Cambio sin guardar</span>}
                            </span>
                            <span className="font-mono shrink-0">
                              {(p.resultado?.sets || []).map((s, i) => {
                                const tb = p.resultado.tie_breaks?.[i];
                                return <span key={i} className="ml-1">{s[l - 1]}{tb && <sup className="text-[8px]">{tb[l - 1]}</sup>}</span>;
                              })}
                            </span>
                          </Tag>
                        );
                      })}
                      {edicion && r.ronda === edicion.ronda && edicion.bloqueados?.[p.id] && (
                        <div className="px-2.5 py-1 text-[10px] text-amber-400 border-t border-border">Bloqueado: {edicion.bloqueados[p.id]}</div>
                      )}
                      {!p.es_bye && (
                        <div className="px-2.5 py-1 text-[10px] text-muted-foreground border-t border-border flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          {esWalkover(p) ? <span className="badge badge-yellow !text-[9px] font-semibold">W.O.</span>
                            : <span className={p.resultado ? 'text-emerald-400' : p.estado === 'programado' ? 'text-sky-400' : ''}>{ESTADO_PARTIDO[p.estado] || p.estado}</span>}
                          {p.siguiente && <span>→ {p.siguiente}</span>}
                        </div>
                      )}
                      {!p.es_bye && !p.resultado && (p.fecha || onReprogramar) && (onReprogramar ? (
                        <button type="button" onClick={() => onReprogramar(p)} title="Reprogramar día, hora y cancha"
                          className="w-full text-left px-2.5 py-1 text-[10px] border-t border-border text-muted-foreground hover:bg-primary/10 hover:text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary transition-colors flex items-center gap-1">
                          <span className="min-w-0 truncate">{p.fecha ? `${fechaCorta(p.fecha)} ${p.hora} · ${p.cancha || 'sin cancha'}` : 'Sin programar: elegir día y hora'}</span>
                          <span className="ml-auto shrink-0" aria-hidden="true">✎</span>
                        </button>
                      ) : (
                        <div className="px-2.5 py-1 text-[10px] text-muted-foreground border-t border-border">
                          {fechaCorta(p.fecha)} {p.hora} · {p.cancha}
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Ranking por jugador. */
/**
 * Posiciones por jugador. Muestra a TODOS los inscriptos (los que no jugaron, con 0).
 * `onEditar(fila)` (solo administradores) agrega la columna Acciones → "Modificar puntaje".
 */
export function RankingJugadores({ filas, onEditar }) {
  if (!filas?.length) return <p className="text-sm text-muted-foreground">Todavía no hay jugadores inscriptos en esta categoría.</p>;
  const z = (v) => Number(v) || 0;   // nunca null / undefined / vacío
  const dif = (v) => (z(v) > 0 ? `+${z(v)}` : z(v));
  return (
    <div className="card !p-0 overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-xs text-muted-foreground text-left">
          <tr><th className="px-3 py-2">#</th><th className="px-3 py-2">Jugador</th><th className="px-3 py-2 hidden md:table-cell">Pareja</th>
            <th className="px-2 py-2 text-center">PJ</th><th className="px-2 py-2 text-center">PG</th><th className="px-2 py-2 text-center">PP</th>
            <th className="px-2 py-2 text-center hidden sm:table-cell" title="Diferencia de sets">DS</th><th className="px-3 py-2 text-center">Pts</th>
            {onEditar && <th className="px-2 py-2 text-right">Acciones</th>}</tr>
        </thead>
        <tbody>
          {filas.map(f => (
            <tr key={f.jugador_id} className="border-t border-border">
              <td className="px-3 py-2">{f.posicion}</td>
              <td className="px-3 py-2 font-medium">{f.jugador}<div className="text-xs text-muted-foreground font-normal md:hidden">{f.pareja}</div></td>
              <td className="px-3 py-2 text-muted-foreground hidden md:table-cell">{f.pareja}</td>
              <td className="px-2 py-2 text-center">{z(f.pj)}</td><td className="px-2 py-2 text-center">{z(f.pg)}</td><td className="px-2 py-2 text-center">{z(f.pp)}</td>
              <td className="px-2 py-2 text-center hidden sm:table-cell">{dif(f.dif_sets)}</td>
              <td className="px-3 py-2 text-center font-bold text-primary whitespace-nowrap">
                {z(f.puntos)}{f.manual && <span className="ml-1 align-middle badge-yellow !text-[10px] !px-1.5 !py-0" title={`Puntaje modificado a mano (por partidos: ${z(f.puntos_calculados)})`}>manual</span>}
              </td>
              {onEditar && (
                <td className="px-2 py-2 text-right">
                  <button className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground"
                    onClick={() => onEditar(f)} aria-label={`Modificar puntaje de ${f.jugador}`} title="Modificar puntaje">
                    <Pencil className="w-4 h-4" /><span className="hidden lg:inline">Modificar puntaje</span>
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
