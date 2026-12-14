import { useState, useEffect, useCallback } from 'react';
import { useParams, useNavigate, useLocation, useSearchParams, Link, Navigate } from 'react-router-dom';
import { CalendarDays, Clock, MapPin, MessageCircle, RefreshCw, AlertCircle, Inbox } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { chatWebService, tokenChat } from '../../services/chatWebService';
import { uploadUrl } from '../../services/torneosService';
import { storeReturnTo } from '../../utils/authRedirect';

/**
 * /mis-turnos/:complexId — "4. Ver mis turnos" del chatbot de WhatsApp.
 * El botón trae ?t=<token> (número de WhatsApp de la conversación + complejo, firmado y con vencimiento):
 * se guarda (lo comparte con el chat de turnos), se quita de la URL y se muestran SOLO los próximos turnos
 * de ese número en ese complejo. Sin token, usa el teléfono del perfil del usuario logueado.
 */
const ESTADO = {
  confirmado: { label: 'Confirmado', cls: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' },
  pendiente: { label: 'Pendiente', cls: 'bg-amber-500/15 text-amber-600 dark:text-amber-400' },
  pendiente_pago: { label: 'Pendiente de pago', cls: 'bg-amber-500/15 text-amber-600 dark:text-amber-400' },
  no_asistido: { label: 'No asistió', cls: 'bg-red-500/15 text-red-600 dark:text-red-400' },
};
const fechaLarga = (f) => new Date(`${f}T12:00:00`).toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });
const pesos = (n) => `$${Number(n || 0).toLocaleString('es-AR')}`;

export default function MisTurnosWaPage() {
  const { complexId } = useParams();
  const { user, loading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const [token] = useState(() => {
    const t = params.get('t');
    if (t) tokenChat.set(complexId, t);
    return t || tokenChat.get(complexId);
  });
  useEffect(() => { if (params.get('t')) navigate(location.pathname, { replace: true }); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState('');
  const [cargando, setCargando] = useState(false);

  const cargar = useCallback(async () => {
    setCargando(true); setError('');
    try { setDatos(await chatWebService.misTurnos(complexId, { token })); }
    catch (e) {
      if (e?.codigo === 'CHAT_TOKEN') tokenChat.borrar(complexId);
      setError(e?.message || 'No se pudieron cargar tus turnos.');
    } finally { setCargando(false); }
  }, [complexId, token]);
  useEffect(() => { if (token || user) cargar(); }, [token, user, cargar]);

  if (loading) return null;
  if (!token && !user) { storeReturnTo(location.pathname); return <Navigate to="/login" replace />; }

  const c = datos?.complejo;
  return (
    <div className="min-h-[100dvh] bg-background text-foreground overflow-x-hidden">
      <header className="sticky top-0 z-10 bg-[#008069] dark:bg-[#202c33] text-white pt-[max(env(safe-area-inset-top),0.5rem)]">
        <div className="max-w-2xl mx-auto px-4 pb-3 flex items-center gap-3">
          {c?.logo_url
            ? <img src={uploadUrl(c.logo_url)} alt="" className="w-10 h-10 rounded-full object-cover bg-white" />
            : <div className="w-10 h-10 rounded-full bg-white/20 grid place-items-center font-bold" aria-hidden>{(c?.nombre || 'J').charAt(0)}</div>}
          <div className="min-w-0 flex-1">
            <h1 className="font-semibold truncate">Mis turnos</h1>
            <p className="text-xs text-white/80 truncate">{c?.nombre || 'Cargando…'}{datos?.telefono_final && ` · número terminado en ${datos.telefono_final}`}</p>
          </div>
          <button type="button" onClick={cargar} disabled={cargando} className="p-2.5 rounded-full hover:bg-white/10" aria-label="Actualizar">
            <RefreshCw className={`w-5 h-5 ${cargando ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </header>

      <main className="max-w-2xl mx-auto px-4 py-4 pb-[max(env(safe-area-inset-bottom),1.5rem)] space-y-3">
        {error && (
          <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm flex items-start gap-2" role="alert">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-500" /><span className="min-w-0 break-words">{error}</span>
          </div>
        )}
        {!datos && !error && <div className="py-16 text-center text-sm text-muted-foreground">Cargando tus turnos…</div>}

        {datos && datos.turnos.length === 0 && (
          <div className="card text-center py-10 space-y-2">
            <Inbox className="w-10 h-10 mx-auto text-muted-foreground" aria-hidden />
            <p className="font-medium">No tenés turnos próximos en {c?.nombre}.</p>
          </div>
        )}

        {datos?.turnos.map(t => {
          const est = ESTADO[t.estado] || { label: t.estado, cls: 'bg-muted text-muted-foreground' };
          return (
            <article key={t.codigo} className="card space-y-2">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-semibold flex items-center gap-1.5 first-letter:uppercase"><CalendarDays className="w-4 h-4 text-primary shrink-0" /><span className="first-letter:uppercase">{fechaLarga(t.fecha)}</span></div>
                  <div className="text-sm flex items-center gap-1.5 mt-0.5"><Clock className="w-4 h-4 text-muted-foreground shrink-0" />{t.hora_inicio} a {t.hora_fin} hs</div>
                  <div className="text-sm flex items-center gap-1.5 text-muted-foreground mt-0.5 min-w-0"><MapPin className="w-4 h-4 shrink-0" /><span className="truncate">{t.cancha} · {t.deporte}</span></div>
                </div>
                <span className={`shrink-0 text-xs font-semibold rounded-full px-2.5 py-1 ${est.cls}`}>{est.label}</span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground border-t border-border pt-2">
                <span className="min-w-0 truncate">A nombre de <strong className="text-foreground">{t.titular}</strong></span>
                <span>{t.monto > 0 && `${pesos(t.monto)} · `}Reserva #{t.codigo}</span>
              </div>
              <p className="text-[11px] text-muted-foreground">Para cancelar, escribí <strong>cancelar #{t.codigo}</strong> en el WhatsApp del complejo.</p>
            </article>
          );
        })}

        <Link to={`/chat-turnos/${complexId}`} className="w-full min-h-[48px] rounded-full bg-[#00a884] text-white font-semibold flex items-center justify-center gap-2 hover:bg-[#008069]">
          <MessageCircle className="w-5 h-5" aria-hidden /> Sacar un turno
        </Link>
      </main>
    </div>
  );
}
