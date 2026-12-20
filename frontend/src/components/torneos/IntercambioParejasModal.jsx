import { useMemo, useState } from 'react';
import { ArrowLeftRight, ArrowRight } from 'lucide-react';
import { ModalTorneo } from './ReprogramarModal';
import { errMsg } from '../../utils/torneos';

/**
 * Intercambiar PAREJAS entre dos zonas de la misma división (la pareja es la unidad que compite: no se separa).
 * Paso 1: zona y pareja de origen, zona y pareja de destino (listas dependientes, sin repetir zona ni pareja).
 * Paso 2: confirmación con el resultado. Recién ahí se llama al backend, que valida todo de nuevo
 * (misma división, zonas distintas, sin resultados cargados, llave sin generar) y lo hace en una transacción.
 * @param zonas  fixture.zonas de la división elegida ({ zona_id, nombre, tabla:[{pareja_id, pareja}], partidos })
 */
export default function IntercambioParejasModal({ svc, torneo, zonas, division, onClose, onHecho }) {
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
  const listo = zo && po && zd && pd && zo !== zd && !trabada;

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
          <p className="text-sm text-muted-foreground">
            {division && <><strong className="text-foreground">{division}</strong> · </>}
            Cada pareja ocupa el lugar de la otra en el fixture de su nueva zona: se conservan los días, horarios y canchas de los partidos.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <fieldset className="space-y-2 rounded-xl border border-border p-3 min-w-0">
              <legend className="px-1 text-xs font-semibold text-muted-foreground">Origen</legend>
              <label className="block text-xs font-medium">Zona de origen
                <select className={select} value={zo} onChange={e => { setZo(e.target.value); setPo(''); if (e.target.value === zd) { setZd(''); setPd(''); } }}>
                  <option value="">Elegí una zona</option>
                  {zonas.map(z => <option key={z.zona_id} value={z.zona_id}>{z.nombre}</option>)}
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
                  {zonas.filter(z => String(z.zona_id) !== String(zo)).map(z => <option key={z.zona_id} value={z.zona_id}>{z.nombre}</option>)}
                </select>
              </label>
              <label className="block text-xs font-medium">Pareja
                <select className={select} value={pd} disabled={!zd} onChange={e => setPd(e.target.value)}>
                  <option value="">{zd ? 'Elegí la pareja' : 'Primero elegí la zona'}</option>
                  {parejas(zd).map(r => <option key={r.pareja_id} value={r.pareja_id}>{r.pareja}</option>)}
                </select>
              </label>
            </fieldset>
          </div>
          {trabada && <p className="text-sm text-red-500" role="alert">{zona(trabada)?.nombre} ya tiene resultados cargados: no se pueden intercambiar sus parejas.</p>}
          {error && <p className="text-sm text-red-500" role="alert">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2 sticky bottom-0 bg-card pt-2">
            <button type="button" className="btn-ghost min-h-[44px] flex-1 sm:flex-none" onClick={onClose}>Cancelar</button>
            <button type="button" className="btn-primary min-h-[44px] flex-1 sm:flex-none" disabled={!listo} onClick={() => setConfirmar(true)}>Continuar</button>
          </div>
        </div>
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
