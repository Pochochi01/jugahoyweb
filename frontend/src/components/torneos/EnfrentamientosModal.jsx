import { useState } from 'react';
import { Swords, AlertTriangle } from 'lucide-react';
import { ModalTorneo } from './ReprogramarModal';
import { errMsg } from '../../utils/torneos';

/**
 * "Editar enfrentamientos" de una zona de 4 (P1 / P2 iniciales; P3 / P4 = ganadores y perdedores según la segunda
 * ronda del torneo). Clásico 1v3 · 2v4 o personalizado. "Revisar cambios" pide la vista previa al backend
 * (aplicar=false, con advertencias de programación) y "Guardar configuración" aplica. El backend valida todo de nuevo.
 * @param zona  fixture.zonas[i] con zona4 { modo, parejas, partido1, partido2, clasico, segunda_ronda, editable, bloqueo }
 */
const REF_LABEL = { G1: 'Ganador P1', P1: 'Perdedor P1', G2: 'Ganador P2', P2: 'Perdedor P2' };

export default function EnfrentamientosModal({ svc, torneo, zona, onClose, onGuardado }) {
  const z4 = zona.zona4;
  const nombre = (id) => zona.tabla.find(r => r.pareja_id === id)?.pareja || `Pareja ${id}`;
  const num = (id) => z4.parejas.indexOf(id) + 1;
  const [modo, setModo] = useState(z4.modo);
  const [sel, setSel] = useState([...z4.partido1, ...z4.partido2]);   // [A, B, C, D]
  // Cruces de la segunda ronda (referencias a ganadores / perdedores de P1 y P2)
  const [modoCruces, setModoCruces] = useState(z4.cruces?.modo || 'defecto');
  const [refs, setRefs] = useState([...(z4.cruces?.p3 || []), ...(z4.cruces?.p4 || [])]);   // [P3 A, P3 B, P4 A, P4 B]
  const [previa, setPrevia] = useState(null);
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);

  const actual = modo === 'clasico' ? [...z4.clasico.partido1, ...z4.clasico.partido2] : sel;
  const repetidas = actual.filter((id, i) => id && actual.indexOf(id) !== i);
  const completo = actual.every(Boolean) && !repetidas.length;
  const refsActuales = modoCruces === 'defecto' ? [...z4.cruces_defecto.p3, ...z4.cruces_defecto.p4] : refs;
  const refsRepetidas = refsActuales.filter((r, i) => r && refsActuales.indexOf(r) !== i);
  const crucesOk = refsActuales.every(Boolean) && !refsRepetidas.length;
  const puedeGuardar = z4.editable || z4.editable_cruces;
  const elegirRef = (i, v) => { setPrevia(null); setRefs(s => { const x = [...s]; x[i] = v || null; return x; }); };

  const elegir = (i, v) => { setPrevia(null); setSel(s => { const x = [...s]; x[i] = v ? Number(v) : null; return x; }); };
  const body = () => ({
    modo, ...(modo === 'personalizado' && { partido1: sel.slice(0, 2), partido2: sel.slice(2) }),
    cruces: { modo: modoCruces, ...(modoCruces === 'personalizado' && { p3: refs.slice(0, 2), p4: refs.slice(2) }) },
  });
  const revisar = async () => {
    if (!completo) return setError('Las cuatro parejas tienen que quedar asignadas, una sola vez cada una.');
    if (!crucesOk) return setError('Los cruces de la segunda ronda tienen que usar las cuatro referencias, una sola vez cada una.');
    setError('');
    try { setPrevia(await svc.enfrentamientosZona(torneo.id, zona.zona_id, body())); } catch (e) { setError(errMsg(e)); }
  };
  const guardar = async () => {
    setGuardando(true); setError('');
    try { const r = await svc.enfrentamientosZona(torneo.id, zona.zona_id, { ...body(), aplicar: true }); onGuardado(r); } catch (e) { setError(errMsg(e)); setPrevia(null); } finally { setGuardando(false); }
  };

  // Funciones de render (no componentes): no remontan los selects en cada cambio
  const Selector = ({ i, label }) => (
    <label className="block min-w-0">
      <span className="text-xs text-muted-foreground mb-1 block">{label}</span>
      <select className={`input min-h-[44px] ${repetidas.includes(sel[i]) ? 'border-red-500' : ''}`} value={sel[i] || ''} onChange={e => elegir(i, e.target.value)}>
        <option value="">Seleccionar</option>
        {z4.parejas.map(id => <option key={id} value={id} disabled={sel.includes(id) && sel[i] !== id}>{num(id)}. {nombre(id)}</option>)}
      </select>
    </label>
  );
  const SelectorRef = ({ i, label }) => (
    <label className="block min-w-0">
      <span className="text-xs text-muted-foreground mb-1 block">{label}</span>
      <select className={`input min-h-[44px] ${refsRepetidas.includes(refs[i]) ? 'border-red-500' : ''}`} value={refs[i] || ''} onChange={e => elegirRef(i, e.target.value)}>
        <option value="">Seleccionar referencia</option>
        {Object.entries(REF_LABEL).map(([k, l]) => <option key={k} value={k} disabled={refs.includes(k) && refs[i] !== k}>{l}</option>)}
      </select>
    </label>
  );
  const Cruce = ({ n, a, b }) => (
    <div className="flex items-center gap-2 text-sm min-w-0">
      <span className="badge-green shrink-0">P{n}</span>
      <span className="truncate">{a ? `${num(a)}. ${nombre(a)}` : '—'}</span><span className="text-muted-foreground shrink-0">vs</span><span className="truncate">{b ? `${num(b)}. ${nombre(b)}` : '—'}</span>
    </div>
  );

  return (
    <ModalTorneo titulo={`Editar enfrentamientos · ${zona.nombre}`} icon={Swords} onClose={onClose}>
      <div className="space-y-4">
        {!z4.editable && <p className="text-sm text-amber-500 flex gap-2"><AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />Partidos iniciales: {z4.bloqueo}</p>}
        <ol className="grid grid-cols-1 sm:grid-cols-2 gap-1 text-sm">
          {z4.parejas.map(id => <li key={id} className="rounded-lg border border-border px-2 py-1.5 truncate"><strong>{num(id)}.</strong> {nombre(id)}</li>)}
        </ol>
        <fieldset className="space-y-2" disabled={!z4.editable}>
          <legend className="text-xs text-muted-foreground mb-1">Tipo de armado</legend>
          {[['clasico', 'Clásico: 1 vs 3 y 2 vs 4'], ['personalizado', 'Personalizado: elegir enfrentamientos']].map(([k, l]) => (
            <label key={k} className={`flex items-center gap-2 min-h-[44px] px-3 rounded-lg border cursor-pointer ${modo === k ? 'border-primary bg-primary/10' : 'border-border'}`}>
              <input type="radio" name="armado" checked={modo === k} onChange={() => { setModo(k); setPrevia(null); }} /> <span className="text-sm">{l}</span>
            </label>
          ))}
        </fieldset>
        {modo === 'personalizado' && z4.editable && (
          <div className="grid sm:grid-cols-2 gap-3">
            <div className="space-y-2 rounded-lg border border-border p-2"><div className="text-xs font-semibold">PARTIDO 1</div>{Selector({ i: 0, label: 'Pareja A' })}{Selector({ i: 1, label: 'Pareja B' })}</div>
            <div className="space-y-2 rounded-lg border border-border p-2"><div className="text-xs font-semibold">PARTIDO 2</div>{Selector({ i: 2, label: 'Pareja C' })}{Selector({ i: 3, label: 'Pareja D' })}</div>
          </div>
        )}
        <fieldset className="space-y-2 rounded-lg border border-border p-3" disabled={!z4.editable_cruces}>
          <legend className="px-1 text-sm font-semibold">Configuración de cruces</legend>
          {!z4.editable_cruces && <p className="text-xs text-amber-500">{z4.bloqueo_cruces}</p>}
          {[['defecto', `Por defecto (${z4.segunda_ronda === 'ganadores' ? 'ganadores vs ganadores' : 'cruce APA'}, según el torneo)`], ['personalizado', 'Personalizados: elegir quién cruza con quién']].map(([k, l]) => (
            <label key={k} className={`flex items-center gap-2 min-h-[44px] px-3 rounded-lg border cursor-pointer ${modoCruces === k ? 'border-primary bg-primary/10' : 'border-border'}`}>
              <input type="radio" name="cruces" checked={modoCruces === k} onChange={() => { setModoCruces(k); setPrevia(null); }} /> <span className="text-sm">{l}</span>
            </label>
          ))}
          {modoCruces === 'personalizado' && (
            <div className="grid sm:grid-cols-2 gap-3">
              <div className="space-y-2 rounded-lg border border-border p-2"><div className="text-xs font-semibold">PARTIDO 3</div>{SelectorRef({ i: 0, label: 'Participante A' })}{SelectorRef({ i: 1, label: 'Participante B' })}</div>
              <div className="space-y-2 rounded-lg border border-border p-2"><div className="text-xs font-semibold">PARTIDO 4</div>{SelectorRef({ i: 2, label: 'Participante A' })}{SelectorRef({ i: 3, label: 'Participante B' })}</div>
            </div>
          )}
        </fieldset>
        <div className="rounded-lg bg-muted/40 p-3 space-y-1.5">
          <div className="text-xs font-semibold">VISTA PREVIA</div>
          {Cruce({ n: 1, a: actual[0], b: actual[1] })}
          {Cruce({ n: 2, a: actual[2], b: actual[3] })}
          <div className="text-xs font-semibold pt-1">SEGUNDA RONDA</div>
          <p className="text-sm">P3: {refsActuales.slice(0, 2).map(r => REF_LABEL[r] || '—').join(' vs ')}</p>
          <p className="text-sm">P4: {refsActuales.slice(2).map(r => REF_LABEL[r] || '—').join(' vs ')}</p>
        </div>
        {previa && (
          <div className="text-xs space-y-1">
            {!previa.cambios.length && !previa.cruces?.cambian && <p className="text-muted-foreground">No cambian los partidos ni los cruces.</p>}
            {previa.advertencias.map((a, i) => <p key={i} className="text-amber-500 flex gap-1.5"><AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />{a}</p>)}
          </div>
        )}
        {error && <p className="text-sm text-red-400">{error}</p>}
        <div className="flex flex-wrap gap-2">
          {puedeGuardar && (previa
            ? <button type="button" className="btn-primary min-h-[44px]" disabled={guardando || (!previa.cambios.length && !previa.cruces?.cambian && modo === z4.modo && modoCruces === (z4.cruces?.modo || 'defecto'))} onClick={guardar}>{guardando ? 'Guardando…' : 'Guardar cambios'}</button>
            : <button type="button" className="btn-primary min-h-[44px]" disabled={!completo || !crucesOk} onClick={revisar}>Revisar cambios</button>)}
          <button type="button" className="btn-outline min-h-[44px]" onClick={onClose}>Cerrar</button>
        </div>
      </div>
    </ModalTorneo>
  );
}
