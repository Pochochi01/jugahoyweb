import { useState, useEffect } from 'react';
import { BellRing, BellOff, Bell, Loader2, Smartphone } from 'lucide-react';
import { pushService } from '../../services/pushService';
import { pushSupported, getExistingSubscription, subscribeToPush, unsubscribeFromPush } from '../../utils/push';
import { detectarPlataforma, estaInstalada } from '../pwa/InstallPWA';
import InstallPWA from '../pwa/InstallPWA';

/**
 * Preferencias de notificaciones del usuario: activar/desactivar push en este dispositivo y elegir qué
 * avisos recibir. El permiso del navegador se pide SOLO al tocar "Activar" (nunca automáticamente) y si
 * está bloqueado se explican los pasos para habilitarlo, sin volver a pedirlo.
 */
const TIPOS = [
  ['recordatorios', 'Recordatorios de turnos', 'Antes de cada reserva (normal o fija).'],
  ['cancelaciones', 'Cancelaciones', 'Cuando el complejo cancela una reserva tuya.'],
  ['lista_espera', 'Lista de espera', 'Cuando se libera un turno que estabas esperando.'],
];

function instruccionesBloqueo() {
  const p = detectarPlataforma();
  if (p.ios) return estaInstalada()
    ? 'Ajustes del iPhone/iPad → Notificaciones → JugaHoy → Permitir notificaciones.'
    : 'En iPhone/iPad las notificaciones web funcionan con la app instalada (iOS 16.4 o superior): agregala a la pantalla de inicio y activalas desde ahí.';
  if (p.android) return 'Tocá el candado junto a la dirección → Permisos → Notificaciones → Permitir. Si instalaste la app: Ajustes → Apps → JugaHoy → Notificaciones.';
  return 'Hacé clic en el candado junto a la dirección del sitio → Notificaciones → Permitir, y recargá la página.';
}

export default function PreferenciasNotificaciones() {
  const [estado, setEstado] = useState('cargando');   // cargando | sin_soporte | bloqueado | activo | inactivo
  const [prefs, setPrefs] = useState(null);
  const [disponible, setDisponible] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let vivo = true;
    pushService.getPreferencias().then(r => { if (!vivo) return; setPrefs(r.preferencias); setDisponible(r.push_disponible !== false); }).catch(() => {});
    if (!pushSupported()) { setEstado('sin_soporte'); return () => { vivo = false; }; }
    if (Notification.permission === 'denied') { setEstado('bloqueado'); return () => { vivo = false; }; }
    getExistingSubscription().then(sub => vivo && setEstado(sub && Notification.permission === 'granted' ? 'activo' : 'inactivo')).catch(() => vivo && setEstado('inactivo'));
    return () => { vivo = false; };
  }, []);

  const activar = async () => {
    setBusy(true); setError('');
    try {
      await subscribeToPush();
      setEstado('activo');
      if (prefs && !prefs.push) { const r = await pushService.setPreferencias({ push: true }); setPrefs(r.preferencias); }
    } catch (e) {
      if (Notification.permission === 'denied') setEstado('bloqueado');
      else setError(e.message || 'No se pudieron activar las notificaciones.');
    } finally { setBusy(false); }
  };
  const desactivar = async () => {
    setBusy(true); setError('');
    try { await unsubscribeFromPush(); setEstado('inactivo'); }
    catch { setError('No se pudo desactivar en este dispositivo.'); }
    finally { setBusy(false); }
  };
  const cambiar = async (k, v) => {
    const previo = prefs;
    setPrefs({ ...prefs, [k]: v });
    try { const r = await pushService.setPreferencias({ [k]: v }); setPrefs(r.preferencias); }
    catch { setPrefs(previo); setError('No se pudo guardar la preferencia.'); }
  };

  return (
    <div className="space-y-3 text-sm">
      <div className="flex items-start gap-3">
        {estado === 'activo' ? <BellRing className="w-5 h-5 text-green-500 shrink-0" /> : estado === 'bloqueado' ? <BellOff className="w-5 h-5 text-red-400 shrink-0" /> : <Bell className="w-5 h-5 text-muted-foreground shrink-0" />}
        <div className="flex-1 min-w-0">
          <div className="font-semibold text-foreground">
            {{ cargando: 'Verificando…', sin_soporte: 'Este navegador no admite notificaciones push', bloqueado: 'Notificaciones bloqueadas en el navegador', activo: 'Notificaciones activadas en este dispositivo', inactivo: 'Notificaciones desactivadas en este dispositivo' }[estado]}
          </div>
          {estado === 'bloqueado' && <p className="text-xs text-muted-foreground mt-1">{instruccionesBloqueo()}</p>}
          {estado === 'sin_soporte' && <p className="text-xs text-muted-foreground mt-1">{detectarPlataforma().ios ? 'En iPhone/iPad instalá la app (Compartir → Agregar a pantalla de inicio) para poder recibirlas.' : 'Probá con Chrome, Edge, Firefox o Safari actualizados.'}</p>}
          {!disponible && <p className="text-xs text-amber-500 mt-1">El servidor todavía no tiene las notificaciones push configuradas.</p>}
        </div>
      </div>

      {(estado === 'inactivo' || estado === 'activo') && disponible && (
        estado === 'activo'
          ? <button onClick={desactivar} disabled={busy} className="btn-outline w-full text-sm">{busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <BellOff className="w-4 h-4" />} Desactivar en este dispositivo</button>
          : <button onClick={activar} disabled={busy} className="btn-primary w-full text-sm">{busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <BellRing className="w-4 h-4" />} Activar notificaciones</button>
      )}
      {error && <p className="text-xs text-red-400" role="alert">{error}</p>}

      {prefs && (
        <fieldset className="space-y-2">
          <legend className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-1">Quiero recibir</legend>
          {TIPOS.map(([k, l, d]) => (
            <label key={k} className="flex items-start gap-3 cursor-pointer">
              <input type="checkbox" className="mt-1 w-4 h-4 accent-[rgb(var(--primary))]" checked={!!prefs[k] && prefs.push !== false} disabled={prefs.push === false}
                onChange={e => cambiar(k, e.target.checked)} />
              <span><span className="text-foreground">{l}</span><span className="block text-xs text-muted-foreground">{d}</span></span>
            </label>
          ))}
          <label className="flex items-start gap-3 cursor-pointer pt-1 border-t border-border">
            <input type="checkbox" className="mt-1 w-4 h-4" checked={prefs.push === false} onChange={e => cambiar('push', !e.target.checked)} />
            <span><span className="text-foreground">Pausar todas las notificaciones push</span><span className="block text-xs text-muted-foreground">En todos tus dispositivos. WhatsApp sigue funcionando como siempre.</span></span>
          </label>
        </fieldset>
      )}

      {!estaInstalada() && (
        <div className="pt-2 border-t border-border">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-1.5"><Smartphone className="w-3.5 h-3.5" /> Instalá la app para recibir los avisos más fácil</div>
          <InstallPWA variante="boton" />
        </div>
      )}
    </div>
  );
}
