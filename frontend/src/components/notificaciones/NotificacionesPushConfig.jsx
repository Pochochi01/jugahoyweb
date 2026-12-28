import { useState, useEffect } from 'react';
import { BellRing, Save, Loader2, CheckCircle } from 'lucide-react';
import { pushService } from '../../services/pushService';

/**
 * Configuración → "Notificaciones push" (independiente por complejo).
 * Anticipación de recordatorios para turnos normales y fijos, avisos de cancelación y de lista de espera.
 * Push es un canal ADICIONAL: WhatsApp sigue funcionando igual.
 */
const etiqueta = (min) => (min < 60 ? `${min} minutos antes` : min === 60 ? '1 hora antes' : `${min / 60} horas antes`);

export default function NotificacionesPushConfig({ complexId }) {
  const [cfg, setCfg] = useState(null);
  const [saving, setSaving] = useState(false);
  const [ok, setOk] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { pushService.getConfigComplejo(complexId).then(setCfg).catch(() => setError('No se pudo cargar la configuración.')); }, [complexId]);
  if (!cfg && !error) return null;

  const set = (k, v) => { setCfg(c => ({ ...c, [k]: v })); setOk(false); };
  const guardar = async () => {
    setSaving(true); setError('');
    try {
      const r = await pushService.setConfigComplejo(complexId, {
        push_recordatorios: cfg.push_recordatorios, push_recordatorio_normal_min: Number(cfg.push_recordatorio_normal_min),
        push_recordatorio_fijo_min: Number(cfg.push_recordatorio_fijo_min), push_cancelacion: cfg.push_cancelacion, push_lista_espera: cfg.push_lista_espera,
      });
      setCfg(c => ({ ...c, ...r })); setOk(true);
    } catch (e) { setError(e?.response?.data?.message || 'No se pudo guardar.'); }
    finally { setSaving(false); }
  };

  const Toggle = ({ k, label, desc }) => (
    <label className="flex items-start gap-3 cursor-pointer">
      <input type="checkbox" className="mt-1 w-4 h-4" checked={!!cfg[k]} onChange={e => set(k, e.target.checked)} />
      <span><span className="font-medium text-foreground">{label}</span>{desc && <span className="block text-xs text-muted-foreground">{desc}</span>}</span>
    </label>
  );
  const Anticipacion = ({ k, label }) => (
    <label className="block">
      <span className="label">{label}</span>
      <select className="input" value={cfg[k]} disabled={!cfg.push_recordatorios} onChange={e => set(k, Number(e.target.value))}>
        {(cfg.anticipaciones || []).map(m => <option key={m} value={m}>{etiqueta(m)}</option>)}
      </select>
    </label>
  );

  return (
    <div className="card space-y-4">
      <div>
        <h3 className="font-semibold flex items-center gap-2"><BellRing className="w-4 h-4 text-primary" /> Notificaciones push</h3>
        <p className="text-xs text-muted-foreground mt-0.5">Avisos en el celular o la computadora de los jugadores con cuenta que activaron las notificaciones. Son un canal adicional: WhatsApp sigue funcionando igual.</p>
        {cfg && cfg.push_disponible === false && <p className="text-xs text-amber-500 mt-1">El servidor todavía no tiene las claves de notificaciones push (VAPID) configuradas: la configuración se guarda, pero no se enviarán avisos hasta cargarlas.</p>}
      </div>
      {cfg && (<>
        <section className="space-y-3">
          {Toggle({ k: 'push_recordatorios', label: 'Recordatorios de turnos', desc: 'Se envían según la fecha y hora real de cada reserva. No se envían si el turno se cancela; si cambia el horario, el aviso se reprograma.' })}
          <div className="grid sm:grid-cols-2 gap-3">
            {Anticipacion({ k: 'push_recordatorio_normal_min', label: 'Turnos normales' })}
            {Anticipacion({ k: 'push_recordatorio_fijo_min', label: 'Turnos fijos (cada fecha)' })}
          </div>
        </section>
        <section className="space-y-3 pt-3 border-t border-border">
          {Toggle({ k: 'push_cancelacion', label: 'Avisar cancelaciones', desc: 'Se envía en el momento en que la cancelación queda confirmada (turnos normales y fijos). No se demora: una cancelación efectiva se comunica enseguida.' })}
          {Toggle({ k: 'push_lista_espera', label: 'Avisos de lista de espera', desc: 'Cuando se libera un turno se avisa a los anotados para ese horario y cancha (o deporte), en orden de inscripción. Se vuelve a verificar que siga libre antes de enviar; el aviso no reserva el turno.' })}
        </section>
      </>)}
      {error && <p className="text-sm text-red-400" role="alert">{error}</p>}
      {cfg && (
        <button onClick={guardar} disabled={saving} className="btn-primary text-sm">
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : ok ? <CheckCircle className="w-4 h-4" /> : <Save className="w-4 h-4" />}
          {saving ? 'Guardando…' : ok ? 'Guardado' : 'Guardar'}
        </button>
      )}
    </div>
  );
}
