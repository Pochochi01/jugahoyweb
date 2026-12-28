import { useState, useEffect, useCallback } from 'react';
import { Bot, Cloud, Smartphone, Save, QrCode, Unlink, CheckCircle2, Loader2, AlertTriangle, RefreshCw, Clock } from 'lucide-react';
import api from '../services/api';

const errMsg = (e) => e?.message || 'Ocurrió un error';
const OPCIONES = [
  { value: 'meta', label: 'Meta API (oficial)', Icon: Cloud, hint: 'WhatsApp Cloud API: botones y listas interactivas, plantillas para avisos fuera de 24 h.' },
  { value: 'baileys', label: 'Baileys (WhatsApp Web)', Icon: Smartphone, hint: 'Vinculás un teléfono escaneando un QR. Los menús se muestran como opciones numeradas.' },
];

// Estados de la sesión de WhatsApp Web (backend: services/baileysService.js)
const ESTADOS_WA = {
  inicializando:        { txt: 'Inicializando conexión…', cls: 'badge-neutral', spin: true },
  esperando_qr:         { txt: 'Esperando escaneo del QR', cls: 'badge-neutral' },
  conectando:           { txt: 'Conectando…', cls: 'badge-neutral', spin: true },
  conectado:            { txt: 'Conectado', cls: 'badge-green' },
  reconectando:         { txt: 'Reconectando…', cls: 'badge-yellow', spin: true },
  desconectado:         { txt: 'Desconectado', cls: 'badge-neutral' },
  requiere_vinculacion: { txt: 'Requiere nueva vinculación', cls: 'badge-yellow' },
  error:                { txt: 'Error de conexión', cls: 'badge-red' },
};
const EN_CURSO = ['inicializando', 'esperando_qr', 'conectando', 'reconectando'];

/**
 * Configuración de Chatbot del complejo: elegir el proveedor (Meta API o Baileys)
 * y completar lo que pide cada uno. Cambiar de proveedor no borra la
 * configuración del otro (volver a Meta deja el número y el token como estaban).
 */
export default function ChatbotConfig({ complexId }) {
  const b = `/settings/${complexId}/chatbot`;
  const [cfg, setCfg] = useState(null);
  const [prov, setProv] = useState('meta');
  const [form, setForm] = useState({ meta_phone_number_id: '', meta_access_token: '' });
  const [msg, setMsg] = useState({});
  const [ocupado, setOcupado] = useState(false);

  const cargar = useCallback(() => api.get(b).then(d => {
    setCfg(d); setProv(p => (cfg ? p : d.chat_provider));
    setForm(f => ({ ...f, meta_phone_number_id: f.meta_phone_number_id || d.meta.phone_number_id || '' }));
  }).catch(e => setMsg({ error: errMsg(e) })), [b]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { cargar(); }, [cargar]);
  // Conexión en curso (QR, conectando, reconectando) → refrescar el estado
  useEffect(() => {
    if (cfg?.chat_provider !== 'baileys' || !EN_CURSO.includes(cfg?.baileys?.estado)) return undefined;
    const t = setInterval(cargar, 3000);
    return () => clearInterval(t);
  }, [cfg, cargar]);
  // Baileys activo sin sesión vinculada → iniciar la vinculación (QR) automáticamente, una vez
  const [autoQr, setAutoQr] = useState(false);
  useEffect(() => {
    if (autoQr || cfg?.chat_provider !== 'baileys' || cfg?.baileys?.disponible === false) return;
    if (cfg?.baileys?.estado === 'desconectado' && !cfg?.baileys?.vinculado && !cfg?.baileys?.error) {
      setAutoQr(true);
      api.post(`${b}/baileys`).then(() => setTimeout(cargar, 1500)).catch(e => setMsg({ error: errMsg(e) }));
    }
  }, [cfg, autoQr, b, cargar]);
  const [intervalo, setIntervalo] = useState(null);
  const guardarIntervalo = async (v) => {
    const previo = intervalo ?? cfg?.chatbot_intervalo ?? 60;
    setIntervalo(v); setMsg({});
    try { const r = await api.put(b, { chatbot_intervalo: v }); setMsg({ ok: r.message }); cargar(); }
    catch (e) { setIntervalo(previo); setMsg({ error: errMsg(e) }); }
  };

  const guardar = async () => {
    setOcupado(true); setMsg({});
    try {
      const r = await api.put(b, { chat_provider: prov, ...(prov === 'meta' ? form : {}) });
      setMsg({ ok: r.message }); setForm(f => ({ ...f, meta_access_token: '' }));
      setTimeout(cargar, 1500); cargar();
    } catch (e) { setMsg({ error: errMsg(e) }); } finally { setOcupado(false); }
  };
  const baileys = async (accion) => {
    setOcupado(true); setMsg({});
    try {
      if (accion === 'desconectar') { if (!confirm('¿Desvincular el teléfono del chatbot?')) return; await api.delete(`${b}/baileys`); }
      else await api.post(`${b}/baileys`);
      setTimeout(cargar, 2000); cargar();
    } catch (e) { setMsg({ error: errMsg(e) }); } finally { setOcupado(false); }
  };

  if (!cfg) return <div className="card text-sm text-muted-foreground">{msg.error || 'Cargando configuración del chatbot…'}</div>;
  const bs = cfg.baileys || {};
  const cambio = prov !== cfg.chat_provider;
  // Baileys deshabilitado en el servidor (modo manual): solo la API oficial de Meta
  const opciones = OPCIONES.filter(o => o.value !== 'baileys' || cfg.baileys_disponible !== false);

  return (
    <div className="card space-y-4">
      <div className="flex items-center gap-2">
        <Bot className="w-5 h-5 text-primary" />
        <h3 className="font-semibold mr-auto">Configuración de Chatbot</h3>
        <span className="badge-neutral">Activo: {cfg.chat_provider === 'baileys' ? 'Baileys' : 'Meta API'}</span>
      </div>

      <div className={`grid gap-2 ${opciones.length > 1 ? 'sm:grid-cols-2' : ''}`} role="radiogroup" aria-label="Proveedor del chatbot">
        {opciones.map(({ value, label, Icon, hint }) => (
          <button key={value} type="button" role="radio" aria-checked={prov === value} onClick={() => setProv(value)}
            className={`text-left rounded-xl border px-3 py-3 transition-[border-color,background-color] duration-160 ease-out
              ${prov === value ? 'border-primary bg-primary/10 ring-1 ring-primary' : 'border-border bg-card hover:border-foreground/25'}`}>
            <span className="flex items-center gap-2 text-sm font-semibold"><Icon className="w-4 h-4 text-primary" /> {label}</span>
            <span className="block mt-1 text-xs text-muted-foreground">{hint}</span>
          </button>
        ))}
      </div>

      {prov === 'meta' && (
        <div className="grid sm:grid-cols-2 gap-3">
          <label className="block">
            <span className="label">Phone Number ID</span>
            <input className="input tabular" inputMode="numeric" placeholder="Ej: 123456789012345" value={form.meta_phone_number_id}
              onChange={e => setForm(f => ({ ...f, meta_phone_number_id: e.target.value }))} />
          </label>
          <label className="block">
            <span className="label">Access Token</span>
            <input className="input" type="password" autoComplete="off"
              placeholder={cfg.meta.access_token ? `Guardado (${cfg.meta.access_token}) — dejalo vacío para mantenerlo` : cfg.meta.token_plataforma ? 'Se usa el token de la plataforma' : 'Pegá el token de Meta'}
              value={form.meta_access_token} onChange={e => setForm(f => ({ ...f, meta_access_token: e.target.value }))} />
          </label>
          {cfg.meta.vencido && <p className="sm:col-span-2 alert-error"><AlertTriangle className="w-4 h-4" /> El token de Meta está vencido: cargá uno nuevo.</p>}
        </div>
      )}

      {prov === 'baileys' && cfg.chat_provider === 'baileys' && (
        <div className="rounded-xl border border-border p-3 space-y-3">
          {bs.disponible === false ? (
            <p className="alert-error">Baileys no está instalado en el servidor.</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="text-muted-foreground">Estado:</span>
                <span className={`${(ESTADOS_WA[bs.estado] || ESTADOS_WA.desconectado).cls} inline-flex items-center gap-1`} role="status">
                  {(ESTADOS_WA[bs.estado] || {}).spin ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : bs.estado === 'conectado' ? <CheckCircle2 className="w-3.5 h-3.5" /> : null}
                  {(ESTADOS_WA[bs.estado] || ESTADOS_WA.desconectado).txt}
                </span>
                {bs.numero && <span className="tabular">· Número vinculado: <b>+{bs.numero}</b></span>}
              </div>
              {bs.estado === 'reconectando' && (
                <p className="text-xs text-muted-foreground">Se cortó la conexión: reintentando con la sesión guardada{bs.reintentos ? ` (intento ${bs.reintentos})` : ''}. No hace falta escanear de nuevo.</p>
              )}
              {bs.error && bs.estado !== 'conectado' && (
                <p className="text-sm text-amber-500 flex items-start gap-1.5"><AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" /> {bs.error}</p>
              )}
              {bs.qr && (
                <div className="flex flex-col sm:flex-row gap-4 items-start">
                  <img src={bs.qr} alt="QR para vincular WhatsApp" className="w-52 h-52 max-w-full rounded-lg bg-white p-2" />
                  <ol className="text-sm text-muted-foreground list-decimal pl-5 space-y-1">
                    <li>Abrí WhatsApp en el teléfono del complejo.</li>
                    <li>Tocá <b className="text-foreground">⋮ → Dispositivos vinculados → Vincular un dispositivo</b>.</li>
                    <li>Escaneá el código. Si vence, se genera uno nuevo y la pantalla se actualiza sola.</li>
                  </ol>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                {['desconectado', 'requiere_vinculacion', 'error'].includes(bs.estado) && (
                  <button className="btn-primary btn-sm" disabled={ocupado} onClick={() => baileys('conectar')}>
                    {bs.vinculado ? <><RefreshCw className="w-4 h-4" /> Reintentar conexión</> : <><QrCode className="w-4 h-4" /> Generar QR</>}
                  </button>
                )}
                {bs.estado === 'reconectando' && (
                  <button className="btn-outline btn-sm" disabled={ocupado} onClick={() => baileys('conectar')}><RefreshCw className="w-4 h-4" /> Reintentar ahora</button>
                )}
                {(bs.vinculado || bs.estado === 'conectado') && (
                  <button className="btn-ghost btn-sm !text-danger" disabled={ocupado} onClick={() => baileys('desconectar')}><Unlink className="w-4 h-4" /> Desvincular</button>
                )}
              </div>
            </>
          )}
          <p className="text-[11px] text-muted-foreground">WhatsApp Web no es la API oficial: usá un número del complejo y evitá envíos masivos no esperados para no arriesgar el bloqueo del número.</p>
        </div>
      )}
      {prov === 'baileys' && cfg.chat_provider !== 'baileys' && (
        <p className="hint">Al activar Baileys se genera el QR para vincular el teléfono del complejo. La configuración de Meta no se borra.</p>
      )}
      {prov === 'meta' && cfg.chat_provider !== 'meta' && (
        <p className="hint">Al guardar, el chatbot vuelve a la API de Meta con estos datos.</p>
      )}

      <fieldset className="rounded-xl border border-border p-3 space-y-2">
        <legend className="px-1 text-sm font-semibold flex items-center gap-1.5"><Clock className="w-4 h-4 text-primary" /> Intervalo de visualización de horarios</legend>
        <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Intervalo de visualización de horarios">
          {[[60, 'Cada 60 minutos', '08:00 · 09:00 · 10:00…'], [30, 'Cada 30 minutos', '08:00 · 08:30 · 09:00…']].map(([v, l, ej]) => {
            const sel = (intervalo ?? cfg.chatbot_intervalo ?? 60) === v;
            return (
              <label key={v} className={`flex items-start gap-2 rounded-lg border px-3 py-2.5 cursor-pointer min-h-[44px] ${sel ? 'border-primary bg-primary/10' : 'border-border hover:border-foreground/25'}`}>
                <input type="radio" name="chatbot_intervalo" className="mt-1" checked={sel} disabled={ocupado} onChange={() => guardarIntervalo(v)} />
                <span><span className="block text-sm font-medium">{l}</span><span className="block text-xs text-muted-foreground tabular">{ej}</span></span>
              </label>
            );
          })}
        </div>
        <p className="hint">Define cada cuánto se ofrecen horarios de inicio. La duración (60, 90 o 120 minutos) se habilita en cada cancha, y el turno completo tiene que estar libre: 09:30 por 90 minutos ocupa hasta las 11:00.</p>
      </fieldset>

      {msg.error && <p className="text-sm text-danger" role="alert">{msg.error}</p>}
      {msg.ok && <p className="text-sm text-success" role="status">{msg.ok}</p>}
      {(cambio || prov === 'meta') && (
        <button className="btn-primary" disabled={ocupado} onClick={guardar}>
          {ocupado ? <Loader2 className="w-4 h-4 animate-spin" /> : prov === 'baileys' ? <QrCode className="w-4 h-4" /> : <Save className="w-4 h-4" />} {prov === 'baileys' ? 'Activar Baileys y generar QR' : 'Guardar configuración'}
        </button>
      )}
    </div>
  );
}
