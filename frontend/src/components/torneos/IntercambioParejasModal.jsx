import { useMemo, useState } from 'react';
import { ArrowLeftRight, ArrowRight, MoveRight } from 'lucide-react';
import { ModalTorneo } from './ReprogramarModal';
import { errMsg } from '../../utils/torneos';

/**
 * Dos operaciones en el mismo modal (botón "Intercambiar parejas"):
 *   - Intercambiar dos parejas (las zonas conservan su tamaño, mismos horarios).
 *   - Trasladar una pareja a otra zona, sin reemplazo (4 → 3 queda 3 / 4): el backend regenera los partidos de
 *     las dos zonas; "Continuar" pide una VISTA PREVIA real (aplicar=false) y recién "Confirmar" guarda.
 *
 * Intercambiar PAREJAS entre dos zonas de la misma división (la pareja es la unidad que compite: no se separa).
 * Paso 1: zona y pareja de origen, zona y pareja de destino (listas dependientes, sin repetir zona ni pareja).
 * Paso 2: confirmación con el resultado. Recién ahí se llama al backend, que valida todo de nuevo
 * (misma división, zonas distintas, sin resultados cargados, llave sin generar) y lo hace en una transacción.
 * @param zonas  fixture.zonas de la división elegida ({ zona_id, nombre, tabla:[{pareja_id, pareja}], partidos })
 */
export default function IntercambioParejasModal({ svc, torneo, zonas, division, onClose, onHecho, onTrasladado }) {
  const [modo, setModo] = useState('intercambio');   // 'intercambio' | 'traslado'
  const [previa, setPrevia] = useState(null);         // vista previa del traslado (respuesta del backend)
  const [zo, setZo] = useState('');
  const [po, setPo] = useState('');
  const [zd, setZd] = useState('');
  const [pd, setPd] = useState('');
  const [confirmar, setConfirmar] = useState(false);
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);

  const zona = (id) => zonas.find(z => String(z.zona_id) === String(id));
  const parejas = (id) => zona(id)?.tabla || [];
  const nombre = (zid, pid) => parejas(zid).find(r => String(r.pareja_id) === String(pid))?.pareja || '';
  // Zonas con partidos jugados: el backend lo bloquea; acá se avisa antes
  const conResultados = useMemo(() => new Set(zonas.filter(z => z.partidos.some(p => p.resultado || ['jugado', 'walkover'].includes(p.estado))).map(z => String(z.zona_id))), [zonas]);
  const trabada = [zo, zd].find(z => z && conResultados.has(String(z)));
  const traslado = modo === 'traslado';
  const listo = zo && po && zd && (traslado || pd) && zo !== zd && !trabada;
  const cambiarModo = (m) => { setModo(m); setPd(''); setError(''); setConfirmar(false); setPrevia(null); };

  const pedirVistaPrevia = async () => {
    setGuardando(true); setError('');
    try {
      const r = await svc.trasladarParejaZona(torneo.id, { pareja_id: Number(po), zona_origen_id: Number(zo), zona_destino_id: Number(zd), aplicar: false });
      setPrevia(r.traslado); setConfirmar(true);
    } catch (e) { setError(errMsg(e)); } finally { setGuardando(false); }
  };
  const ejecutarTraslado = async () => {
    setGuardando(true); setError('');
    try {
      const r = await svc.trasladarParejaZona(torneo.id, { pareja_id: Number(po), zona_origen_id: Number(zo), zona_destino_id: Number(zd), aplicar: true });
      onTrasladado?.(r.traslado);
    } catch (e) { setError(errMsg(e)); setConfirmar(false); setPrevia(null); } finally { setGuardando(false); }
  };

  const ejecutar = async () => {
    setGuardando(true); setError('');
    try {
      const r = await svc.intercambiarParejasZona(torneo.id, { pareja_a: Number(po), pareja_b: Number(pd) });
      onHecho?.(r.intercambio);
    } catch (e) { setError(errMsg(e)); setConfirmar(false); } finally { setGuardando(false); }
  };

  const select = 'input w-full min-h-[44px] text-base sm:text-sm';   // 16px en celular: evita el zoom del teclado
  return (
    <ModalTorneo titulo="Intercambiar parejas entre zonas" icon={ArrowLeftRight} onClose={onClose}>
      {!confirmar ? (
        <div className="space-y-3">
          <div role="radiogroup" aria-label="Tipo de operación" className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1">
            {[['intercambio', 'Intercambiar dos parejas', ArrowLeftRight], ['traslado', 'Trasladar una pareja', MoveRight]].map(([k, l, Icon]) => (
              <button key={k} type="button" role="radio" aria-checked={modo === k} onClick={() => cambiarModo(k)}
                className={`min-h-[44px] rounded-lg px-2 text-sm font-medium flex items-center justify-center gap-1.5 text-center ${modo === k ? 'bg-card shadow text-foreground' : 'text-muted-foreground'}`}>
                <Icon className="w-4 h-4 shrink-0" /> {l}
              </button>
            ))}
          </div>
          <p className="text-sm text-muted-foreground">
            {division && <><strong className="text-foreground">{division}</strong> · </>}
            {traslado
              ? 'La pareja pasa a la otra zona sin reemplazo (las zonas cambian de tamaño). Los partidos de las dos zonas se vuelven a generar y programar; antes de confirmar vas a ver el resultado.'
              : 'Cada pareja ocupa el lugar de la otra en el fixture de su nueva zona: se conservan los días, horarios y canchas de los partidos.'}
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <fieldset className="space-y-2 rounded-xl border border-border p-3 min-w-0">
              <legend className="px-1 text-xs font-semibold text-muted-foreground">Origen</legend>
              <label className="block text-xs font-medium">Zona de origen
                <select className={select} value={zo} onChange={e => { setZo(e.target.value); setPo(''); if (e.target.value === zd) { setZd(''); setPd(''); } }}>
                  <option value="">Elegí una zona</option>
                  {zonas.map(z => <option key={z.zona_id} value={z.zona_id}>{z.nombre} ({parejas(z.zona_id).length} parejas)</option>)}
                </select>
              </label>
              <label className="block text-xs font-medium">Pareja
                <select className={select} value={po} disabled={!zo} onChange={e => setPo(e.target.value)}>
                  <option value="">{zo ? 'Elegí la pareja' : 'Primero elegí la zona'}</option>
                  {parejas(zo).map(r => <option key={r.pareja_id} value={r.pareja_id}>{r.pareja}</option>)}
                </select>
              </label>
            </fieldset>
            <fieldset className="space-y-2 rounded-xl border border-border p-3 min-w-0">
              <legend className="px-1 text-xs font-semibold text-muted-foreground">Destino</legend>
              <label className="block text-xs font-medium">Zona de destino
                <select className={select} value={zd} disabled={!zo} onChange={e => { setZd(e.target.value); setPd(''); }}>
                  <option value="">{zo ? 'Elegí otra zona' : 'Primero elegí el origen'}</option>
                  {zonas.filter(z => String(z.zona_id) !== String(zo)).map(z => <option key={z.zona_id} value={z.zona_id}>{z.nombre} ({parejas(z.zona_id).length} parejas)</option>)}
                </select>
              </label>
              {!traslado && <label className="block text-xs font-medium">Pareja
                <select className={select} value={pd} disabled={!zd} onChange={e => setPd(e.target.value)}>
                  <option value="">{zd ? 'Elegí la pareja' : 'Primero elegí la zona'}</option>
                  {parejas(zd).map(r => <option key={r.pareja_id} value={r.pareja_id}>{r.pareja}</option>)}
                </select>
              </label>}
            </fieldset>
          </div>
          {trabada && <p className="text-sm text-red-500" role="alert">{zona(trabada)?.nombre} ya tiene resultados cargados: no se pueden intercambiar ni trasladar sus parejas.</p>}
          {error && <p className="text-sm text-red-500" role="alert">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2 sticky bottom-0 bg-card pt-2">
            <button type="button" className="btn-ghost min-h-[44px] flex-1 sm:flex-none" onClick={onClose}>Cancelar</button>
            <button type="button" className="btn-primary min-h-[44px] flex-1 sm:flex-none" disabled={!listo || guardando} onClick={() => (traslado ? pedirVistaPrevia() : setConfirmar(true))}>{guardando ? 'Calculando…' : traslado ? 'Ver vista previa' : 'Continuar'}</button>
          </div>
        </div>
      ) : traslado && previa ? (
        <ConfirmarTraslado previa={previa} error={error} guardando={guardando} onCancelar={() => { setConfirmar(false); setPrevia(null); }} onConfirmar={ejecutarTraslado} />
      ) : (
        <div className="space-y-3">
          <h3 className="font-bold">CONFIRMAR INTERCAMBIO</h3>
          <div className="rounded-xl border border-border p-3 text-sm space-y-1">
            <div className="text-xs text-muted-foreground">Pareja seleccionada</div>
            <div className="font-semibold break-words">{nombre(zo, po)}</div>
            <div className="text-xs">Zona actual: <strong>{zona(zo)?.nombre}</strong></div>
          </div>
          <div className="text-center text-sm text-muted-foreground">será intercambiada por</div>
          <div className="rounded-xl border border-border p-3 text-sm space-y-1">
            <div className="text-xs text-muted-foreground">Pareja seleccionada</div>
            <div className="font-semibold break-words">{nombre(zd, pd)}</div>
            <div className="text-xs">Zona actual: <strong>{zona(zd)?.nombre}</strong></div>
          </div>
          <div className="rounded-xl bg-muted/50 p-3 text-sm space-y-1">
            <div className="font-semibold text-xs uppercase text-muted-foreground">Después del intercambio</div>
            <div className="break-words">{nombre(zo, po)} <ArrowRight className="inline w-3.5 h-3.5" /> <strong>{zona(zd)?.nombre}</strong></div>
            <div className="break-words">{nombre(zd, pd)} <ArrowRight className="inline w-3.5 h-3.5" /> <strong>{zona(zo)?.nombre}</strong></div>
            <p className="text-xs text-muted-foreground pt-1">Los partidos de cada pareja pasan a la otra, en los mismos días, horarios y canchas. Las tablas se recalculan.</p>
          </div>
          {error && <p className="text-sm text-red-500" role="alert">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="btn-ghost min-h-[44px] flex-1 sm:flex-none" disabled={guardando} onClick={() => setConfirmar(false)}>CANCELAR</button>
            <button type="button" className="btn-primary min-h-[44px] flex-1 sm:flex-none" disabled={guardando} onClick={ejecutar}><ArrowLeftRight className="w-4 h-4" /> {guardando ? 'Intercambiando…' : 'CONFIRMAR INTERCAMBIO'}</button>
          </div>
        </div>
      )}
    </ModalTorneo>
  );
}

/** Confirmación del traslado con la vista previa calculada por el backend (lo mismo que se va a guardar). */
function ConfirmarTraslado({ previa: v, error, guardando, onCancelar, onConfirmar }) {
  const [verPartidos, setVerPartidos] = useState(false);
  const Zona = ({ z, titulo }) => (
    <div className="rounded-xl border border-border p-3 text-sm space-y-1 min-w-0">
      <div className="text-xs text-muted-foreground">{titulo}</div>
      <div className="font-semibold">{z.nombre}: {z.parejas_antes} → <strong>{z.parejas_despues}</strong> parejas</div>
      <div className="text-xs text-muted-foreground">Partidos: {z.partidos_antes} → {z.partidos_despues}</div>
      <ul className="text-xs list-disc pl-4 space-y-0.5">{z.parejas.map(n => <li key={n} className={`break-words ${n === v.pareja.nombre ? 'font-bold' : ''}`}>{n}</li>)}</ul>
    </div>
  );
  return (
    <div className="space-y-3">
      <h3 className="font-bold">CONFIRMAR TRASLADO</h3>
      <p className="text-sm break-words">
        ¿Deseas trasladar <strong>{v.pareja.nombre}</strong> desde la <strong>{v.origen.nombre}</strong> hacia la <strong>{v.destino.nombre}</strong>?
      </p>
      <p className="text-sm">La {v.origen.nombre} quedará con {v.origen.parejas_despues} parejas. La {v.destino.nombre} quedará con {v.destino.parejas_despues} parejas.</p>
      <div className="grid gap-2 sm:grid-cols-2"><Zona z={v.origen} titulo="Zona de origen" /><Zona z={v.destino} titulo="Zona de destino" /></div>
      <div className="rounded-xl bg-amber-500/10 border border-amber-500/40 p-3 text-sm space-y-1" role="note">
        <div className="font-semibold">Consecuencias en los partidos</div>
        <ul className="list-disc pl-4 space-y-0.5 text-xs">
          <li>Se reemplazan los {v.partidos_reemplazados} partidos de las dos zonas (ninguno tiene resultado) por {v.partidos.length} nuevos.</li>
          {v.horarios_liberados > 0 && <li>{v.horarios_liberados} partido(s) tenían día, horario y cancha: se vuelven a programar en los turnos libres.</li>}
          {v.sin_programar > 0 && <li className="text-red-500">{v.sin_programar} partido(s) quedarán sin horario (no hay turnos libres): vas a tener que programarlos a mano.</li>}
          {v.sorteo_nuevo && <li>Una zona queda de 5: se hace un nuevo sorteo (partido compensatorio) al confirmar.</li>}
          {v.desempate_borrado && <li>Se borra el desempate manual que tenían estas zonas.</li>}
          <li>Las demás zonas y categorías no cambian. Queda registrado en el historial de zonas.</li>
        </ul>
        <button type="button" className="text-xs underline" onClick={() => setVerPartidos(x => !x)} aria-expanded={verPartidos}>{verPartidos ? 'Ocultar' : 'Ver'} los partidos nuevos</button>
        {verPartidos && (
          <ul className="text-xs space-y-1 pt-1 max-h-48 overflow-y-auto">
            {v.partidos.map((p, i) => (
              <li key={i} className="break-words"><strong>{p.zona} · P{p.orden}</strong> {p.pareja1 || 'A definir'} vs {p.pareja2 || 'A definir'}{p.compensatorio ? ' (compensatorio)' : ''} — {p.fecha ? `${p.fecha} ${p.hora} hs · ${p.cancha}` : 'sin horario'}</li>
            ))}
          </ul>
        )}
      </div>
      {error && <p className="text-sm text-red-500" role="alert">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="btn-ghost min-h-[44px] flex-1 sm:flex-none" disabled={guardando} onClick={onCancelar}>Cancelar</button>
        <button type="button" className="btn-primary min-h-[44px] flex-1 sm:flex-none" disabled={guardando} onClick={onConfirmar}><MoveRight className="w-4 h-4" /> {guardando ? 'Trasladando…' : 'Confirmar'}</button>
      </div>
    </div>
  );
}
