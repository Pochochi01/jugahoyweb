import { useState, useEffect, useRef, useCallback, useMemo, Fragment } from 'react';
import { useParams, useNavigate, useLocation, useSearchParams, Navigate } from 'react-router-dom';
import { ArrowLeft, Send, Check, CheckCheck, Clock, MoreVertical, RotateCcw, ExternalLink, AlertCircle } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { chatWebService, tokenChat } from '../../services/chatWebService';
import { uploadUrl } from '../../services/torneosService';
import { storeReturnTo } from '../../utils/authRedirect';

/**
 * /chat-turnos/:complexId — "Sacar turnos por WhatsApp Web".
 * Conversación con el MISMO chatbot de WhatsApp del complejo (mismo flujo, reglas y reservas),
 * dibujada como un chat de WhatsApp: listas y botones como opciones táctiles, horarios como chips,
 * "escribiendo…", hora y estado de cada mensaje. La conversación se retoma al volver.
 *
 * Entrada directa desde la opción 5 del chatbot de WhatsApp: el botón "Abrir chat" trae ?t=<token>
 * (número de WhatsApp de la conversación + complejo). Se guarda, se quita de la barra de direcciones
 * y el chat abre identificado con ese número: sin login, sin pedir el teléfono, retomando la
 * conversación si existe. Sin token, se usa el usuario logueado.
 */

// ── Formato de WhatsApp (*negrita*, _cursiva_, links) como nodos de React: nunca HTML ──
const TOKENS = /(https?:\/\/[^\s<>"]+)|\*([^*\n]+)\*|_([^_\n]+)_/g;
function Formato({ texto }) {
  const lineas = String(texto || '').split('\n');
  return lineas.map((linea, i) => {
    const partes = [];
    let ultimo = 0;
    for (const m of linea.matchAll(TOKENS)) {
      if (m.index > ultimo) partes.push(linea.slice(ultimo, m.index));
      if (m[1]) partes.push(<a key={m.index} href={m[1]} target="_blank" rel="noopener noreferrer" className="text-[#027eb5] dark:text-[#53bdeb] underline break-all">{m[1]}</a>);
      else if (m[2]) partes.push(<strong key={m.index}>{m[2]}</strong>);
      else partes.push(<em key={m.index}>{m[3]}</em>);
      ultimo = m.index + m[0].length;
    }
    if (ultimo < linea.length) partes.push(linea.slice(ultimo));
    return <Fragment key={i}>{partes}{i < lineas.length - 1 && <br />}</Fragment>;
  });
}

const hora = (f) => (f ? new Date(f).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' }) : '');
function etiquetaDia(f) {
  const d = new Date(f);
  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
  const dia = new Date(d); dia.setHours(0, 0, 0, 0);
  const diff = Math.round((hoy - dia) / 86400000);
  if (diff === 0) return 'Hoy';
  if (diff === 1) return 'Ayer';
  return d.toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });
}

function Tilde({ estado }) {
  if (estado === 'enviando') return <Clock className="w-3.5 h-3.5" aria-label="Enviando" />;
  if (estado === 'leido') return <CheckCheck className="w-4 h-4 text-[#53bdeb]" aria-label="Leído" />;
  if (estado === 'entregado') return <CheckCheck className="w-4 h-4" aria-label="Entregado" />;
  return <Check className="w-4 h-4" aria-label="Enviado" />;
}

/** Opciones de un mensaje: chips (días, horarios, botones cortos) o tarjetas con descripción. */
function Opciones({ opciones, onElegir, deshabilitado, actual }) {
  const chips = opciones.every(o => !o.descripcion || /^(day_|hr_)/.test(o.id)) && opciones.every(o => o.titulo.length <= 22);
  const cls = actual ? '' : 'opacity-70';
  if (chips) {
    return (
      <div className={`flex flex-wrap gap-2 mt-2 ${cls}`} role="group">
        {opciones.map(o => (
          <button key={o.id} type="button" disabled={deshabilitado} onClick={() => onElegir(o)}
            className="min-h-[44px] px-4 py-2 rounded-full bg-white dark:bg-[#202c33] text-[#008069] dark:text-[#00a884] text-sm font-medium shadow-sm border border-black/5 dark:border-white/10 active:scale-[0.97] transition-transform disabled:opacity-50">
            {o.titulo}
          </button>
        ))}
      </div>
    );
  }
  return (
    <div className={`mt-2 flex flex-col gap-1.5 ${cls}`} role="group">
      {opciones.map(o => (
        <button key={o.id} type="button" disabled={deshabilitado} onClick={() => onElegir(o)}
          className="min-h-[48px] w-full text-left px-4 py-2.5 rounded-xl bg-white dark:bg-[#202c33] shadow-sm border border-black/5 dark:border-white/10 active:scale-[0.99] transition-transform disabled:opacity-50">
          <span className="block text-sm font-medium text-[#008069] dark:text-[#00a884] break-words">{o.titulo}</span>
          {o.descripcion && <span className="block text-xs text-[#667781] dark:text-[#8696a0] break-words">{o.descripcion}</span>}
        </button>
      ))}
    </div>
  );
}

function Burbuja({ m, onElegir, enviando, esUltimaInteractiva }) {
  const mio = m.direccion === 'entrada';
  const c = m.contenido || {};
  const opciones = m.tipo === 'lista' ? (c.secciones || []).flatMap(s => s.opciones) : m.tipo === 'botones' ? (c.opciones || []) : [];
  return (
    <div className={`flex ${mio ? 'justify-end' : 'justify-start'} px-3`}>
      <div className={`max-w-[85%] sm:max-w-[70%] min-w-0 ${mio ? '' : 'w-auto'}`}>
        <div className={`relative rounded-lg px-3 pt-1.5 pb-1 shadow-sm text-[15px] leading-snug text-[#111b21] dark:text-[#e9edef] break-words [overflow-wrap:anywhere]
          ${mio ? 'bg-[#d9fdd3] dark:bg-[#005c4b] rounded-tr-none' : 'bg-white dark:bg-[#202c33] rounded-tl-none'}`}>
          {c.encabezado && <div className="font-semibold mb-0.5"><Formato texto={c.encabezado} /></div>}
          {m.tipo === 'imagen' && c.url && <img src={c.url} alt="" className="rounded-md mb-1 max-h-64 object-cover" />}
          {c.texto && <div><Formato texto={c.texto} /></div>}
          {c.pie && <div className="text-xs text-[#667781] dark:text-[#8696a0] mt-1">{c.pie}</div>}
          {m.tipo === 'link' && c.link?.url && (
            <a href={c.link.url} target="_blank" rel="noopener noreferrer" className="mt-2 -mx-3 px-3 pt-2 border-t border-black/10 dark:border-white/10 flex items-center justify-center gap-1.5 text-[#027eb5] dark:text-[#53bdeb] font-medium min-h-[40px]">
              <ExternalLink className="w-4 h-4" /> {c.link.texto}
            </a>
          )}
          <div className={`flex items-center justify-end gap-1 text-[11px] -mb-0.5 mt-0.5 ${mio ? 'text-[#667781] dark:text-[#ffffff99]' : 'text-[#667781] dark:text-[#8696a0]'}`}>
            {hora(m.fecha)}{mio && <Tilde estado={m.estado} />}
          </div>
        </div>
        {opciones.length > 0 && (
          <>
            {m.tipo === 'lista' && c.boton && <div className="text-[11px] uppercase tracking-wide text-[#667781] dark:text-[#8696a0] mt-2 ml-1">{c.boton}</div>}
            <Opciones opciones={opciones} onElegir={onElegir} deshabilitado={enviando} actual={esUltimaInteractiva} />
          </>
        )}
      </div>
    </div>
  );
}

export default function ChatTurnosPage() {
  const { complexId } = useParams();
  const { user, loading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  // Token del botón de WhatsApp: se guarda (para retomar al volver) y se saca de la URL
  const [token, setToken] = useState(() => {
    const t = params.get('t');
    if (t) tokenChat.set(complexId, t);
    return t || tokenChat.get(complexId);
  });
  useEffect(() => { if (params.get('t')) navigate(location.pathname, { replace: true }); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  const [vista, setVista] = useState(null);           // { sesion, complejo, mensajes }
  const [escribiendo, setEscribiendo] = useState(false);
  const [texto, setTexto] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState('');
  const [menu, setMenu] = useState(false);
  const scrollRef = useRef(null);
  const inputRef = useRef(null);
  const pegadoAbajo = useRef(true);
  const tmpN = useRef(0);

  const abajo = useCallback((suave = true) => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: suave ? 'smooth' : 'auto' });
  }, []);

  /** Acceso de WhatsApp vencido o inválido: se descarta y, si hay sesión iniciada, se sigue con el usuario. */
  const accesoVencido = (e) => {
    if (e?.codigo !== 'CHAT_TOKEN') return false;
    tokenChat.borrar(complexId);
    setToken(null);
    if (!user) setError(e.message);
    return true;
  };
  const iniciar = useCallback(async (nueva = false) => {
    setError('');
    try { setVista(await chatWebService.iniciar(complexId, { nueva, token })); pegadoAbajo.current = true; } catch (e) { if (!accesoVencido(e)) setError(e?.message || 'No se pudo abrir el chat.'); }
  }, [complexId, token]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (token || user) iniciar(); }, [user, token, iniciar]);

  // Eventos en vivo: mensajes del bot, "escribiendo…" y tildes de leído
  const sesionId = vista?.sesion?.id;
  useEffect(() => {
    if (!sesionId) return undefined;
    return chatWebService.escuchar(sesionId, (ev) => {
      if (ev.evento === 'escribiendo') setEscribiendo(Boolean(ev.valor));
      else if (ev.evento === 'mensaje') {
        setVista(v => {
          if (!v || v.mensajes.some(x => x.id === ev.mensaje.id)) return v;
          // El mensaje real del usuario reemplaza al provisorio ("enviando")
          let mensajes = v.mensajes;
          if (ev.mensaje.direccion === 'entrada') {
            const i = mensajes.findIndex(x => String(x.id).startsWith('tmp') && x.contenido.texto === ev.mensaje.contenido.texto);
            if (i >= 0) mensajes = mensajes.filter((_, k) => k !== i);
          }
          return { ...v, mensajes: [...mensajes, ev.mensaje] };
        });
      } else if (ev.evento === 'estado') {
        setVista(v => v && { ...v, mensajes: v.mensajes.map(x => (x.id === ev.id ? { ...x, estado: ev.estado } : x)) });
      } else if (ev.evento === 'cerrada') {
        setVista(v => v && { ...v, sesion: { ...v.sesion, estado: 'cerrada' } });
      }
    }, { token });
  }, [sesionId, token]);

  // Auto-scroll si el usuario estaba al final (no lo arrastra si está leyendo arriba)
  const cantidad = vista?.mensajes?.length || 0;
  useEffect(() => { if (pegadoAbajo.current) abajo(cantidad < 3 ? false : true); }, [cantidad, escribiendo, abajo]);
  // Teclado móvil: al cambiar el alto visible, mantener la conversación al final
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return undefined;
    const onResize = () => { if (pegadoAbajo.current) abajo(false); };
    vv.addEventListener('resize', onResize);
    return () => vv.removeEventListener('resize', onResize);
  }, [abajo]);

  const mandar = async (body, mostrado) => {
    if (!vista || enviando) return;
    setError(''); setEnviando(true); pegadoAbajo.current = true;
    const tmp = { id: `tmp${++tmpN.current}`, direccion: 'entrada', tipo: 'texto', estado: 'enviando', fecha: new Date().toISOString(), contenido: { texto: mostrado } };
    setVista(v => ({ ...v, mensajes: [...v.mensajes, tmp] }));
    try {
      const r = await chatWebService.enviar(vista.sesion.id, body, { token });
      setVista(r);   // estado autoritativo del servidor (historial completo y paso actual)
    } catch (e) {
      setVista(v => ({ ...v, mensajes: v.mensajes.filter(x => x.id !== tmp.id) }));
      if (!accesoVencido(e)) setError(e?.message || 'No se pudo enviar el mensaje.');
      if (body.texto) setTexto(body.texto);
    } finally { setEnviando(false); setEscribiendo(false); }
  };
  const enviarTexto = (e) => {
    e?.preventDefault();
    const t = texto.trim();
    if (!t) return;
    setTexto('');
    mandar({ texto: t }, t);
    inputRef.current?.focus();
  };
  const elegir = (o) => mandar({ opcion_id: o.id }, o.titulo);

  const ultimaInteractiva = useMemo(() => [...(vista?.mensajes || [])].reverse().find(x => x.direccion === 'salida' && ['lista', 'botones'].includes(x.tipo))?.id, [vista]);

  if (loading) return null;
  // Sin acceso de WhatsApp ni sesión iniciada → login y vuelta al chat
  if (!token && !user && !error) { storeReturnTo(location.pathname); return <Navigate to="/login" replace />; }

  const complejo = vista?.complejo;
  const cerrada = vista?.sesion?.estado === 'cerrada';
  const pideTelefono = vista?.sesion?.estado === 'esperando_telefono';
  const inicial = (complejo?.nombre || 'J').trim().charAt(0).toUpperCase();

  return (
    <div className="h-[100dvh] flex flex-col bg-[#efeae2] dark:bg-[#0b141a] overflow-hidden">
      {/* Cabecera */}
      <header className="shrink-0 flex items-center gap-2 px-2 pt-[max(env(safe-area-inset-top),0.5rem)] pb-2 bg-[#008069] dark:bg-[#202c33] text-white shadow">
        <button type="button" onClick={() => (window.history.length > 1 ? navigate(-1) : navigate(user ? `/canchas/${complexId}` : '/'))} className="p-2 rounded-full hover:bg-white/10" aria-label="Volver">
          <ArrowLeft className="w-5 h-5" />
        </button>
        {complejo?.logo_url
          ? <img src={uploadUrl(complejo.logo_url)} alt="" className="w-10 h-10 rounded-full object-cover bg-white" />
          : <div className="w-10 h-10 rounded-full bg-white/20 grid place-items-center font-bold text-lg" aria-hidden>{inicial}</div>}
        <div className="min-w-0 flex-1">
          <div className="font-semibold truncate">{complejo?.nombre || 'Turnos'}</div>
          <div className="text-xs text-white/80 truncate" aria-live="polite">{escribiendo ? 'escribiendo…' : 'en línea'}</div>
        </div>
        <div className="relative">
          <button type="button" onClick={() => setMenu(x => !x)} className="p-2 rounded-full hover:bg-white/10" aria-label="Opciones del chat" aria-expanded={menu}>
            <MoreVertical className="w-5 h-5" />
          </button>
          {menu && (
            <div className="absolute right-0 top-11 z-20 w-56 rounded-lg bg-white dark:bg-[#233138] text-[#111b21] dark:text-[#e9edef] shadow-lg py-1">
              <button type="button" className="w-full text-left px-4 py-3 text-sm hover:bg-black/5 dark:hover:bg-white/5 flex items-center gap-2"
                onClick={() => { setMenu(false); if (window.confirm('¿Empezar una conversación nueva? La actual queda guardada en el historial.')) iniciar(true); }}>
                <RotateCcw className="w-4 h-4" /> Nueva conversación
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Mensajes */}
      <main ref={scrollRef} onScroll={(e) => { const el = e.currentTarget; pegadoAbajo.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120; }}
        className="flex-1 overflow-y-auto overflow-x-hidden overscroll-contain py-3 space-y-1.5" aria-live="polite" aria-label="Conversación">
        {!vista && !error && <div className="text-center text-sm text-[#667781] mt-10">Abriendo el chat…</div>}
        <div className="flex justify-center px-6 pb-2">
          <div className="text-[12px] text-center leading-snug rounded-lg px-3 py-1.5 bg-[#ffeecd] dark:bg-[#182229] text-[#54656f] dark:text-[#ffd279]">
            Reservás con el mismo chatbot de WhatsApp de {complejo?.nombre || 'la cancha'}.{vista?.sesion?.telefono && ` El turno queda con tu número +${vista.sesion.telefono}.`}
          </div>
        </div>
        {(vista?.mensajes || []).map((m, i, arr) => {
          const nuevoDia = i === 0 || etiquetaDia(m.fecha) !== etiquetaDia(arr[i - 1].fecha);
          return (
            <Fragment key={m.id}>
              {nuevoDia && (
                <div className="flex justify-center py-1.5">
                  <span className="text-[12px] px-3 py-1 rounded-lg bg-white/90 dark:bg-[#182229] text-[#54656f] dark:text-[#8696a0] shadow-sm first-letter:uppercase">{etiquetaDia(m.fecha)}</span>
                </div>
              )}
              <Burbuja m={m} onElegir={elegir} enviando={enviando || cerrada} esUltimaInteractiva={m.id === ultimaInteractiva} />
            </Fragment>
          );
        })}
        {escribiendo && (
          <div className="px-3 flex">
            <div className="rounded-lg rounded-tl-none bg-white dark:bg-[#202c33] px-4 py-3 shadow-sm flex gap-1" aria-label="Escribiendo">
              {[0, 1, 2].map(k => <span key={k} className="w-2 h-2 rounded-full bg-[#8696a0] animate-bounce" style={{ animationDelay: `${k * 150}ms` }} />)}
            </div>
          </div>
        )}
      </main>

      {error && (
        <div className="shrink-0 mx-3 mb-1 rounded-lg bg-red-600 text-white text-sm px-3 py-2 flex items-start gap-2" role="alert">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" /><span className="min-w-0 break-words">{error}</span>
        </div>
      )}

      {/* Entrada */}
      <footer className="shrink-0 px-2 pt-1.5 pb-[max(env(safe-area-inset-bottom),0.5rem)] bg-[#f0f2f5] dark:bg-[#202c33]">
        {cerrada ? (
          <button type="button" onClick={() => iniciar(true)} className="w-full min-h-[48px] rounded-full bg-[#008069] text-white font-medium">Iniciar una conversación nueva</button>
        ) : (
          <form onSubmit={enviarTexto} className="flex items-end gap-2">
            <label htmlFor="chat-texto" className="sr-only">{pideTelefono ? 'Tu número de WhatsApp' : 'Mensaje'}</label>
            <textarea id="chat-texto" ref={inputRef} rows={1} value={texto} maxLength={500} disabled={!vista}
              inputMode={pideTelefono ? 'tel' : 'text'} autoComplete={pideTelefono ? 'tel' : 'off'}
              placeholder={pideTelefono ? 'Tu número de WhatsApp (ej. 381 512-3456)' : 'Escribí un mensaje'}
              onChange={e => setTexto(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) { e.preventDefault(); enviarTexto(); } }}
              onFocus={() => setTimeout(() => { pegadoAbajo.current = true; abajo(false); }, 250)}
              className="flex-1 min-w-0 resize-none max-h-32 rounded-3xl px-4 py-3 text-[16px] bg-white dark:bg-[#2a3942] text-[#111b21] dark:text-[#e9edef] placeholder:text-[#667781] dark:placeholder:text-[#8696a0] outline-none focus:ring-2 focus:ring-[#00a884]/40" />
            <button type="submit" disabled={!texto.trim() || enviando || !vista} aria-label="Enviar"
              className="shrink-0 w-12 h-12 rounded-full bg-[#00a884] text-white grid place-items-center disabled:opacity-50 active:scale-95 transition-transform">
              <Send className="w-5 h-5" />
            </button>
          </form>
        )}
      </footer>
    </div>
  );
}
