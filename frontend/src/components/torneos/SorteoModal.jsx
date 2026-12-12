import { useState } from 'react';
import { Dices, ArrowUp, ArrowDown } from 'lucide-react';
import { ModalTorneo } from './ReprogramarModal';
import { errMsg } from '../../utils/torneos';

/**
 * Zona Única · sorteo manual del administrador: ordena las parejas que quedaron empatadas en todos
 * los criterios (puntos, diferencia de sets, sets ganados y entre sí). Al guardar se recalcula la
 * tabla y, si la zona terminó, se arma la final con los 2 primeros.
 */
export default function SorteoModal({ zona, onGuardar, onClose }) {
  const grupos = [...new Set(zona.tabla.filter(r => r.empate_grupo).map(r => r.empate_grupo))];
  const [orden, setOrden] = useState(() => zona.tabla.filter(r => r.empate_grupo === grupos[0]));
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  const mover = (i, d) => setOrden(o => { const n = [...o]; [n[i], n[i + d]] = [n[i + d], n[i]]; return n; });
  const azar = () => setOrden(o => [...o].map(v => [Math.random(), v]).sort((a, b) => a[0] - b[0]).map(x => x[1]));
  const guardar = async () => {
    setGuardando(true); setError('');
    try { await onGuardar(orden.map(r => r.pareja_id)); } catch (e) { setError(errMsg(e)); } finally { setGuardando(false); }
  };
  const desde = orden[0]?.posicion || 1;
  return (
    <ModalTorneo titulo="Sorteo de desempate" icon={Dices} onClose={onClose}>
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Estas parejas quedaron empatadas en todos los criterios (puntos, diferencia de sets, sets ganados y resultado entre sí).
          Ordenalas según el sorteo realizado{grupos.length > 1 ? ' (hay otro empate más abajo: se define después)' : ''}.
        </p>
        <ol className="space-y-2">
          {orden.map((r, i) => (
            <li key={r.pareja_id} className="flex items-center gap-2 rounded-xl border border-border px-3 py-2 min-w-0">
              <span className="shrink-0 w-8 text-center font-bold">{desde + i}°</span>
              <span className="flex-1 min-w-0 break-words text-sm">{r.pareja}</span>
              <button type="button" className="p-2 rounded hover:bg-muted disabled:opacity-30" disabled={i === 0} onClick={() => mover(i, -1)} aria-label={`Subir ${r.pareja}`}><ArrowUp className="w-4 h-4" /></button>
              <button type="button" className="p-2 rounded hover:bg-muted disabled:opacity-30" disabled={i === orden.length - 1} onClick={() => mover(i, 1)} aria-label={`Bajar ${r.pareja}`}><ArrowDown className="w-4 h-4" /></button>
            </li>
          ))}
        </ol>
        <button type="button" className="btn-ghost text-sm" onClick={azar}><Dices className="w-4 h-4" /> Sortear al azar</button>
        <p className="text-[11px] text-muted-foreground">Queda registrado con tu usuario. Si la zona ya terminó, se arma la final con los 2 primeros.</p>
        {error && <p className="text-sm text-red-400" role="alert">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn-ghost text-sm" onClick={onClose}>Cancelar</button>
          <button type="button" className="btn-primary text-sm" disabled={guardando} onClick={guardar}>{guardando ? 'Guardando…' : 'Confirmar orden'}</button>
        </div>
      </div>
    </ModalTorneo>
  );
}
