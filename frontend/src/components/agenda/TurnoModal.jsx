import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  X, DollarSign, ShoppingCart, User, CalendarDays, Clock, Plus, Minus,
  Trash2, Search, Users, CheckCircle, ArrowLeft, Loader2, Beer, QrCode,
  Banknote, ArrowRightLeft, History, Ban, UserPlus, Share2,
} from 'lucide-react';
import { agendaService } from '../../services/agendaService';
import { useAuth } from '../../context/AuthContext';
import LiquidacionReserva from '../pay/LiquidacionReserva';
import QrOrden from '../pay/QrOrden';

/*
 * Turno: acciones, consumos (compartidos / individuales) y cobro por partes o por jugador.
 * Todos los importes vienen calculados por el backend (services/cobros/cobroTurno): la UI no recalcula.
 */

const DARK = {
  surface: { background: 'rgb(var(--card))', border: '1px solid rgb(var(--border))' },
  row:     { background: 'rgb(var(--foreground) / 0.03)', border: '1px solid rgb(var(--foreground) / 0.07)' },
};

const MEDIOS = {
  efectivo:      { l: 'Efectivo',      Icon: Banknote },
  transferencia: { l: 'Transferencia', Icon: ArrowRightLeft },
  qr:            { l: 'QR',            Icon: QrCode },
};
const ESTADO = {
  pendiente: { l: 'Pendiente', cls: 'text-amber-400', style: { background: 'rgb(var(--warning, 245 158 11) / 0.12)', border: '1px solid rgb(var(--warning, 245 158 11) / 0.3)' } },
  parcial:   { l: 'Pago parcial', cls: 'text-sky-400', style: { background: 'rgb(var(--info) / 0.12)', border: '1px solid rgb(var(--info) / 0.3)' } },
  pagado:    { l: 'PAGADO', cls: 'text-green-400', style: { background: 'rgb(var(--success) / 0.12)', border: '1px solid rgb(var(--success) / 0.3)' } },
};

const money = n => `$${(Math.round((Number(n) || 0) * 100) / 100).toLocaleString('es-AR')}`;
const nuevaClave = () => (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const errMsg = (e, def) => e?.response?.data?.message || def;
const mediosLabel = (medios = []) => medios.map(m => MEDIOS[m.metodo]?.l || m.metodo).join(' + ');

export default function TurnoModal({ complexId, slot, onClose, onChanged, showToast }) {
  const bookingId = slot?.booking_id;
  const [view,     setView]     = useState('acciones');   // acciones | consumos | cobrar | qr_anterior
  const [loading,  setLoading]  = useState(true);
  const [saving,   setSaving]   = useState(false);
  const [detalle,  setDetalle]  = useState(null);         // { booking, consumos, totales, cobro }

  const cargar = useCallback((silencioso = false) => {
    if (!bookingId) return Promise.resolve();
    if (!silencioso) setLoading(true);
    return agendaService.getTurno(complexId, bookingId)
      .then(setDetalle).catch(() => { if (!silencioso) setDetalle(null); })
      .finally(() => setLoading(false));
  }, [complexId, bookingId]);
  useEffect(() => { cargar(); }, [cargar]);

  const b      = detalle?.booking;
  const cobro  = detalle?.cobro;
  const legacy = !!cobro?.legacy;
  const cambio = () => { cargar(true); onChanged?.(); };

  const titulo = { consumos: 'Consumos del turno', cobrar: 'Cobrar turno', qr_anterior: 'Cobro QR anterior' }[view] || b?.nombre_cliente || 'Turno';

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4">
      <div className="absolute inset-0" style={{ background: 'rgba(0,0,0,0.7)' }} onClick={onClose} />
      <div className="relative z-10 rounded-t-2xl sm:rounded-2xl w-full sm:max-w-lg shadow-2xl max-h-[94vh] sm:max-h-[90vh] flex flex-col" style={DARK.surface}>
        <div className="flex items-start justify-between gap-3 p-4 sm:p-5 pb-3 border-b border-border">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-foreground font-bold">
              {view === 'consumos' ? <ShoppingCart className="w-4 h-4 text-primary" /> : view === 'cobrar' ? <DollarSign className="w-4 h-4 text-primary" /> : <User className="w-4 h-4 text-primary" />}
              <span className="truncate">{titulo}</span>
            </div>
            {b && (
              <div className="flex items-center gap-3 mt-1 text-xs text-muted-foreground flex-wrap">
                <span className="flex items-center gap-1"><CalendarDays className="w-3 h-3" />
                  {new Date(b.fecha + 'T12:00:00').toLocaleDateString('es-AR', { weekday: 'short', day: 'numeric', month: 'short' })}</span>
                <span className="flex items-center gap-1"><Clock className="w-3 h-3" /> {b.hora_inicio}–{b.hora_fin}</span>
                {b.field?.nombre && <span className="text-primary/70">{b.field.nombre}</span>}
              </div>
            )}
          </div>
          <button onClick={onClose} aria-label="Cerrar" className="p-2 -m-1 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors shrink-0">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-5 pb-[max(1rem,env(safe-area-inset-bottom))]">
          {loading ? (
            <div className="flex items-center justify-center py-12 text-muted-foreground gap-2"><Loader2 className="w-5 h-5 animate-spin" /> Cargando…</div>
          ) : !b ? (
            <p className="text-center text-sm text-muted-foreground py-10">No se pudo cargar el turno.</p>
          ) : view === 'acciones' ? (
            <AccionesView b={b} totales={detalle.totales} cobro={cobro} legacy={legacy}
              onConsumos={() => setView('consumos')} onCobrar={() => setView('cobrar')} onQrAnterior={() => setView('qr_anterior')} />
          ) : view === 'qr_anterior' ? (
            <LiquidacionReserva complexId={complexId} bookingId={bookingId} b={b}
              onBack={() => setView('acciones')} onCobrado={() => { showToast?.('success', 'Turno cobrado por Jugahoy Pay'); cambio(); setView('acciones'); }} />
          ) : view === 'consumos' ? (
            <ConsumosView complexId={complexId} bookingId={bookingId} cobro={cobro} legacy={legacy} consumosLegacy={detalle.consumos}
              saving={saving} setSaving={setSaving} onBack={() => setView('acciones')} onChangedLocal={cambio} showToast={showToast} />
          ) : (
            <CobrarView complexId={complexId} bookingId={bookingId} b={b} cobro={cobro} legacy={legacy}
              saving={saving} setSaving={setSaving} onBack={() => setView('acciones')} onChangedLocal={cambio} recargar={() => cargar(true)} showToast={showToast} />
          )}
        </div>
      </div>
    </div>
  );
}

// ── Resumen de importes ───────────────────────────────────────────────────────
function Resumen({ cobro, b, grande = false }) {
  if (!cobro) return null;
  const e = ESTADO[cobro.estado] || ESTADO.pendiente;
  return (
    <div className="rounded-xl p-4 space-y-1" style={DARK.row}>
      {cobro.pagado_online > 0 ? (<>
        <Linea l="Costo de cancha" v={money(cobro.cancha_total)} tenue />
        <Linea l={`${b?.tipo_pago === 'seña' ? 'Seña' : 'Pagado'} online (MercadoPago)`} v={`− ${money(cobro.pagado_online)}`} cls="text-sky-300" />
        <Linea l="Saldo de cancha" v={money(cobro.cancha)} />
      </>) : <Linea l="Cancha" v={money(cobro.cancha)} />}
      <Linea l="Consumos" v={money(cobro.consumos)} />
      <div className={`flex justify-between ${grande ? 'text-lg' : 'text-base'} pt-2 mt-1 border-t border-border`}>
        <span className="text-foreground font-bold">Total a cobrar</span><span className="text-foreground font-black tabular-nums">{money(cobro.total)}</span>
      </div>
      <Linea l="Pagado" v={money(cobro.pagado)} cls="text-green-400 font-bold" />
      <div className="flex justify-between items-center">
        <span className="text-sm text-muted-foreground">Pendiente</span>
        <span className={`tabular-nums font-black ${grande ? 'text-xl' : 'text-lg'} ${cobro.saldo > 0 ? 'text-amber-400' : 'text-green-400'}`}>{money(cobro.saldo)}</span>
      </div>
      {cobro.excedente > 0 && <Linea l="Excedente recibido" v={money(cobro.excedente)} cls="text-sky-300" />}
      <div className="pt-1"><span className={`inline-flex text-xs font-bold px-2 py-0.5 rounded-full ${e.cls}`} style={e.style}>{e.l}</span></div>
    </div>
  );
}
const Linea = ({ l, v, cls = 'text-foreground font-semibold', tenue }) => (
  <div className="flex justify-between text-sm gap-3"><span className="text-muted-foreground">{l}</span><span className={`tabular-nums ${tenue ? 'text-foreground/70' : cls}`}>{v}</span></div>
);

// ── Vista: acciones ───────────────────────────────────────────────────────────
function AccionesView({ b, totales, cobro, legacy, onConsumos, onCobrar, onQrAnterior }) {
  return (
    <div className="space-y-4">
      {legacy ? (
        <>
          <div className="rounded-xl p-4" style={DARK.row}>
            <Linea l="Total" v={money(b.cobro_detalle?.total ?? totales?.total)} />
          </div>
          <div className="rounded-lg px-4 py-3 text-sm flex items-center gap-2" style={{ ...ESTADO.pagado.style, color: 'rgb(var(--success))' }}>
            <CheckCircle className="w-4 h-4 shrink-0" /> Turno cobrado{b.cobro_detalle?.jugadores ? ` — ${b.cobro_detalle.jugadores} jugador${b.cobro_detalle.jugadores !== 1 ? 'es' : ''}` : ''}.
          </div>
        </>
      ) : <Resumen cobro={cobro} b={b} />}

      {cobro?.cobro_qr_anterior_activo && (
        <button onClick={onQrAnterior} className="w-full text-left rounded-lg px-4 py-3 text-sm border border-primary/40 text-primary hover:bg-primary/10">
          <QrCode className="w-4 h-4 inline mr-1.5" /> Este turno tiene un cobro QR generado con la versión anterior. Tocá para completarlo o anularlo.
        </button>
      )}

      <div className="grid grid-cols-1 gap-3">
        <button onClick={onCobrar} disabled={legacy}
          className="btn-primary btn-lg w-full font-bold disabled:!bg-muted disabled:!text-muted-foreground">
          <DollarSign className="w-5 h-5" /> {cobro?.estado === 'pagado' ? 'Ver cobro' : 'Cobrar turno'}
        </button>
        <button onClick={onConsumos} disabled={legacy}
          className="flex items-center justify-center gap-2 py-3.5 rounded-xl font-bold transition-all disabled:opacity-40 disabled:cursor-not-allowed"
          style={{ background: 'rgb(var(--info) / 0.15)', color: 'rgb(var(--info))', border: '1px solid rgb(var(--info) / 0.35)' }}>
          <ShoppingCart className="w-5 h-5" /> Consumos
        </button>
      </div>
    </div>
  );
}

// ── Vista: consumos compartidos / individuales ────────────────────────────────
function ConsumosView({ complexId, bookingId, cobro, legacy, consumosLegacy, saving, setSaving, onBack, onChangedLocal, showToast }) {
  const [productos, setProductos] = useState([]);
  const [q,         setQ]         = useState('');
  const [cants,     setCants]     = useState({});
  const [modo,      setModo]      = useState('compartido');
  const [jugadorId, setJugadorId] = useState('');
  const [nombreNuevo, setNombreNuevo] = useState('');

  const jugadores = cobro?.jugadores || [];
  const consumos  = cobro?.consumos_detalle || consumosLegacy || [];
  const compartidos  = consumos.filter(c => c.modo !== 'individual');
  const individuales = consumos.filter(c => c.modo === 'individual');
  const nombreDe = id => jugadores.find(j => j.id === id)?.nombre || '—';

  const refrescarProductos = useCallback(() => agendaService.productosTurno(complexId).then(setProductos).catch(() => {}), [complexId]);
  useEffect(() => { refrescarProductos(); }, [refrescarProductos]);

  const filtrados = useMemo(() => {
    const t = q.trim().toLowerCase();
    return productos.filter(p => !t || p.nombre.toLowerCase().includes(t));
  }, [productos, q]);

  const getCant = id => cants[id] ?? 1;
  const setCant = (id, v) => setCants(c => ({ ...c, [id]: Math.max(1, v) }));

  const agregar = async (producto) => {
    const item = { producto_id: producto.id, cantidad: getCant(producto.id), modo };
    if (modo === 'individual') {
      if (jugadorId === 'nuevo') {
        if (!nombreNuevo.trim()) return showToast?.('error', 'Escribí el nombre del jugador.');
        item.jugador_nombre = nombreNuevo.trim();
      } else if (jugadorId) item.jugador_id = Number(jugadorId);
      else return showToast?.('error', 'Elegí a qué jugador se asigna el consumo.');
    }
    setSaving(true);
    try {
      await agendaService.agregarConsumos(complexId, bookingId, [item]);
      setCants(c => ({ ...c, [producto.id]: 1 }));
      if (jugadorId === 'nuevo') { setNombreNuevo(''); setJugadorId(''); }
      onChangedLocal(); refrescarProductos();
    } catch (err) { showToast?.('error', errMsg(err, 'No se pudo agregar el consumo.')); }
    finally { setSaving(false); }
  };
  const quitar = async (consumoId) => {
    if (!window.confirm('¿Quitar este consumo? Se repone el stock.')) return;
    setSaving(true);
    try { await agendaService.quitarConsumo(complexId, bookingId, consumoId); onChangedLocal(); refrescarProductos(); }
    catch (err) { showToast?.('error', errMsg(err, 'No se pudo quitar el consumo.')); }
    finally { setSaving(false); }
  };
  const reasignar = async (consumo, valor) => {
    setSaving(true);
    try {
      await agendaService.asignarConsumo(complexId, bookingId, consumo.id, valor === 'compartido' ? { modo: 'compartido' } : { modo: 'individual', jugador_id: Number(valor) });
      onChangedLocal();
    } catch (err) { showToast?.('error', errMsg(err, 'No se pudo cambiar la asignación.')); }
    finally { setSaving(false); }
  };

  const asignacion = (c) => !c.cantina_venta_id && jugadores.length > 0 && (
    <select value={c.modo === 'individual' ? String(c.jugador_id) : 'compartido'} disabled={saving} onChange={e => reasignar(c, e.target.value)}
      className="text-xs rounded-lg px-2 py-1.5 bg-muted text-foreground border border-border max-w-[9rem]" aria-label="Asignación del consumo">
      <option value="compartido">Compartido</option>
      {jugadores.map(j => <option key={j.id} value={String(j.id)}>{j.nombre}</option>)}
    </select>
  );

  return (
    <div className="space-y-4">
      <button onClick={onBack} className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><ArrowLeft className="w-3.5 h-3.5" /> Volver</button>

      {/* Consumos compartidos */}
      <section>
        <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-2">Consumos compartidos</h4>
        {compartidos.length === 0 ? <p className="text-sm text-muted-foreground italic">Sin consumos compartidos.</p> : (
          <div className="space-y-1.5">
            {compartidos.map(c => (
              <div key={c.id} className="rounded-lg px-3 py-2 text-sm flex items-center gap-2 flex-wrap" style={DARK.row}>
                <div className="flex-1 min-w-[8rem]">
                  <div className="text-foreground">{Number(c.cantidad)} × {c.nombre_producto}</div>
                  <div className="text-xs text-muted-foreground">
                    {c.participantes ? `${c.participantes} jugadores · ${money(c.por_jugador)} c/u` : 'Se divide al cargar jugadores'}
                  </div>
                </div>
                <span className="tabular-nums text-green-400 font-semibold">{money(c.subtotal)}</span>
                {asignacion(c)}
                {!c.cantina_venta_id && <button onClick={() => quitar(c.id)} disabled={saving} className="p-1.5 text-red-400/70 hover:text-red-400" aria-label="Quitar"><Trash2 className="w-4 h-4" /></button>}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Consumos individuales */}
      <section>
        <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-2">Consumos individuales</h4>
        {individuales.length === 0 ? <p className="text-sm text-muted-foreground italic">Sin consumos individuales.</p> : (
          <div className="space-y-1.5">
            {individuales.map(c => (
              <div key={c.id} className="rounded-lg px-3 py-2 text-sm flex items-center gap-2 flex-wrap" style={DARK.row}>
                <div className="flex-1 min-w-[8rem]">
                  <div className="text-foreground font-semibold">{nombreDe(c.jugador_id)}</div>
                  <div className="text-xs text-muted-foreground">{Number(c.cantidad)} × {c.nombre_producto}</div>
                </div>
                <span className="tabular-nums text-green-400 font-semibold">{money(c.subtotal)}</span>
                {asignacion(c)}
                {!c.cantina_venta_id && <button onClick={() => quitar(c.id)} disabled={saving} className="p-1.5 text-red-400/70 hover:text-red-400" aria-label="Quitar"><Trash2 className="w-4 h-4" /></button>}
              </div>
            ))}
          </div>
        )}
      </section>

      {cobro && (
        <div className="rounded-lg px-3 py-2 text-sm" style={DARK.row}>
          <Linea l="Cancha" v={money(cobro.cancha)} />
          <Linea l="Consumos compartidos" v={money(cobro.consumos_compartidos)} />
          <Linea l="Consumos individuales" v={money(cobro.consumos_individuales)} />
          <Linea l="Total" v={money(cobro.total)} cls="text-foreground font-black" />
          <Linea l="Abonado" v={money(cobro.pagado)} cls="text-green-400 font-bold" />
          <Linea l="Pendiente" v={money(cobro.saldo)} cls={cobro.saldo > 0 ? 'text-amber-400 font-bold' : 'text-green-400 font-bold'} />
        </div>
      )}

      {/* Agregar producto */}
      {!legacy && (
        <section>
          <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-2">Agregar producto</h4>
          <div className="grid grid-cols-2 gap-2 mb-2" role="radiogroup" aria-label="Modalidad del consumo">
            {[['compartido', 'Dividir entre todos', Users], ['individual', 'Asignar a un jugador', User]].map(([v, l, Icon]) => (
              <button key={v} role="radio" aria-checked={modo === v} onClick={() => setModo(v)}
                className={`flex items-center justify-center gap-1.5 text-xs sm:text-sm font-semibold py-2.5 rounded-lg border transition-colors ${modo === v ? 'border-primary bg-primary/15 text-primary' : 'border-border text-muted-foreground hover:text-foreground'}`}>
                <Icon className="w-4 h-4" /> {l}
              </button>
            ))}
          </div>
          {modo === 'compartido' && (
            <p className="text-xs text-muted-foreground mb-2">
              {jugadores.length ? `Se divide entre los ${jugadores.length} jugadores del turno.` : 'Todavía no hay jugadores cargados: el consumo queda en el total del turno y se divide cuando los cargues en "Cobrar turno".'}
            </p>
          )}
          {modo === 'individual' && (
            <div className="space-y-2 mb-2">
              <select className="input" value={jugadorId} onChange={e => setJugadorId(e.target.value)}>
                <option value="">Elegí un jugador…</option>
                {jugadores.map(j => <option key={j.id} value={String(j.id)}>{j.nombre}</option>)}
                <option value="nuevo">+ Otro jugador (escribir nombre)</option>
              </select>
              {jugadorId === 'nuevo' && <input className="input" placeholder="Nombre del jugador" value={nombreNuevo} onChange={e => setNombreNuevo(e.target.value)} maxLength={120} />}
            </div>
          )}
          <div className="relative mb-2">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <input className="input pl-9" placeholder="Buscar producto…" value={q} onChange={e => setQ(e.target.value)} />
          </div>
          <div className="space-y-1.5 max-h-64 overflow-y-auto">
            {filtrados.length === 0 && <p className="text-sm text-muted-foreground italic py-2">Sin productos.</p>}
            {filtrados.map(p => (
              <div key={p.id} className="flex items-center gap-2 rounded-lg px-3 py-2 flex-wrap" style={DARK.row}>
                <Beer className="w-4 h-4 text-amber-400/70 shrink-0" />
                <div className="flex-1 min-w-[7rem]">
                  <div className="text-sm text-foreground truncate">{p.nombre}</div>
                  <div className="text-xs text-muted-foreground">{money(p.precio_venta)} · stock {Number(p.stock)}</div>
                </div>
                {!p.disponible ? <span className="text-xs text-red-400/80 px-2">Sin stock</span> : (
                  <div className="flex items-center gap-2">
                    <div className="flex items-center gap-1">
                      <button onClick={() => setCant(p.id, getCant(p.id) - 1)} className="p-1.5 rounded bg-muted text-foreground/70" aria-label="Menos"><Minus className="w-3.5 h-3.5" /></button>
                      <span className="w-6 text-center text-sm tabular-nums text-foreground">{getCant(p.id)}</span>
                      <button onClick={() => setCant(p.id, getCant(p.id) + 1)} className="p-1.5 rounded bg-muted text-foreground/70" aria-label="Más"><Plus className="w-3.5 h-3.5" /></button>
                    </div>
                    <button onClick={() => agregar(p)} disabled={saving}
                      className="flex items-center gap-1 text-xs font-semibold px-2.5 py-2 rounded-lg disabled:opacity-50"
                      style={{ background: 'rgb(var(--success) / 0.15)', color: 'rgb(var(--success))', border: '1px solid rgb(var(--success) / 0.3)' }}>
                      <Plus className="w-3.5 h-3.5" /> Agregar
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

// ── Formulario de pago (efectivo / transferencia) o QR ────────────────────────
function FormPago({ complexId, bookingId, jugador, maximo, medio, jugadores, onListo, onCancelar, showToast }) {
  const [monto, setMonto] = useState(String(maximo || ''));
  const [referencia, setReferencia] = useState('');
  const [pagadoPor, setPagadoPor] = useState('');
  const [enviando, setEnviando] = useState(false);
  const clave = useRef(nuevaClave());   // misma clave ante doble clic / reintento → un solo pago

  const enviar = async () => {
    const n = Number(String(monto).replace(',', '.'));
    if (!(n > 0)) return showToast?.('error', 'Ingresá un importe válido.');
    if (n > maximo + 0.001) return showToast?.('error', `El importe supera el pendiente (${money(maximo)}).`);
    setEnviando(true);
    try {
      const r = await agendaService.registrarPago(complexId, bookingId, {
        monto: n, metodo: medio, jugador_id: jugador?.id || null, referencia: referencia || null,
        pagado_por: pagadoPor || null, idempotency_key: clave.current,
      });
      clave.current = nuevaClave();
      showToast?.('success', r.duplicado ? 'Ese pago ya estaba registrado.' : `Pago de ${money(n)} registrado.`);
      onListo();
    } catch (err) { showToast?.('error', errMsg(err, 'No se pudo registrar el pago.')); }
    finally { setEnviando(false); }
  };

  return (
    <div className="mt-2 rounded-lg p-3 space-y-2" style={DARK.row}>
      <div className="text-xs font-bold text-muted-foreground uppercase tracking-wider">{MEDIOS[medio].l}{jugador ? ` · ${jugador.nombre}` : ''}</div>
      <div className="flex gap-2">
        <div className="relative flex-1">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">$</span>
          <input className="input pl-7 tabular-nums text-base" inputMode="decimal" value={monto} onChange={e => setMonto(e.target.value)} aria-label="Importe" />
        </div>
        <button type="button" onClick={() => setMonto(String(maximo))} className="text-xs px-3 rounded-lg border border-border text-muted-foreground hover:text-foreground whitespace-nowrap">Todo</button>
      </div>
      {medio === 'transferencia' && <input className="input" placeholder="Referencia de la operación (opcional)" value={referencia} onChange={e => setReferencia(e.target.value)} maxLength={120} />}
      {jugador && jugadores.length > 1 && (
        <select className="input text-sm" value={pagadoPor} onChange={e => setPagadoPor(e.target.value)} aria-label="Quién entrega el dinero">
          <option value="">Paga {jugador.nombre}</option>
          {jugadores.filter(j => j.id !== jugador.id).map(j => <option key={j.id} value={j.nombre}>Paga {j.nombre} por {jugador.nombre}</option>)}
        </select>
      )}
      <div className="flex gap-2">
        <button onClick={onCancelar} className="flex-1 py-2.5 rounded-lg border border-border text-sm text-muted-foreground">Cancelar</button>
        <button onClick={enviar} disabled={enviando} className="btn-primary flex-[2] py-2.5 font-bold flex items-center justify-center gap-2">
          {enviando ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle className="w-4 h-4" />} Registrar
        </button>
      </div>
    </div>
  );
}

function PanelQR({ complexId, bookingId, jugador, onAprobado, onCerrar, showToast }) {
  const [orden, setOrden] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let vivo = true;
    agendaService.generarQR(complexId, bookingId, jugador?.id)
      .then(o => vivo && setOrden({ ...o, estado: 'pendiente', concepto: `turno${jugador ? ` (${jugador.nombre})` : ''}`, cliente_nombre: jugador?.nombre }))
      .catch(err => vivo && setError(errMsg(err, 'No se pudo generar el QR.')));
    return () => { vivo = false; };
  }, [complexId, bookingId, jugador?.id]);   // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="mt-2 rounded-lg p-3" style={DARK.row}>
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs font-bold text-muted-foreground uppercase tracking-wider">QR MercadoPago{jugador ? ` · ${jugador.nombre}` : ''}</span>
        <button onClick={onCerrar} className="text-xs text-muted-foreground hover:text-foreground">Cerrar</button>
      </div>
      {error ? <p className="text-sm text-red-400">{error}</p>
        : !orden ? <div className="flex items-center gap-2 text-sm text-muted-foreground py-6 justify-center"><Loader2 className="w-4 h-4 animate-spin" /> Generando QR…</div>
        : (<>
          <QrOrden orden={orden} tamano="md" compacto onEstado={(ev) => { if (ev.estado === 'aprobado') { showToast?.('success', 'Pago QR aprobado por MercadoPago.'); onAprobado(); } }} />
          <p className="text-xs text-muted-foreground mt-2 text-center">El pago se registra solo cuando MercadoPago lo aprueba.</p>
        </>)}
    </div>
  );
}

// ── Vista: cobrar ─────────────────────────────────────────────────────────────
function CobrarView({ complexId, bookingId, b, cobro, legacy, setSaving, saving, onBack, onChangedLocal, recargar, showToast }) {
  const { hasPermission } = useAuth();
  const puedeAnular = hasPermission?.(complexId, 'caja');
  const [modo, setModo] = useState(cobro?.jugadores?.length ? 'jugador' : 'general');
  const [accion, setAccion] = useState(null);   // { jugadorId|null, medio }
  const [nombres, setNombres] = useState('');
  const [verHistorial, setVerHistorial] = useState(false);

  // Respaldo del aviso en vivo: si hay QR pendientes, refrescar cada 6 s.
  const hayQr = (cobro?.qr_pendientes?.length || 0) > 0 || accion?.medio === 'qr';
  useEffect(() => {
    if (!hayQr) return undefined;
    const t = setInterval(recargar, 6000);
    return () => clearInterval(t);
  }, [hayQr, recargar]);

  if (legacy) {
    const cd = cobro?.legacy_detalle || b.cobro_detalle || {};
    return (
      <div className="space-y-4">
        <button onClick={onBack} className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><ArrowLeft className="w-3.5 h-3.5" /> Volver</button>
        <div className="rounded-xl p-4 text-center" style={ESTADO.pagado.style}>
          <CheckCircle className="w-8 h-8 text-green-400 mx-auto mb-2" />
          <p className="text-foreground font-bold">Este turno ya fue cobrado</p>
          <p className="text-sm text-muted-foreground mt-1">Total {money(cd.total)}{cd.pagado != null && <> · Pagado {money(cd.pagado)}</>}</p>
        </div>
      </div>
    );
  }
  if (!cobro) return <p className="text-sm text-muted-foreground">No se pudo cargar el cobro.</p>;

  const listo = () => { setAccion(null); onChangedLocal(); };
  const agregarJugadores = async () => {
    const lista = nombres.split(/[,\n]/).map(s => s.trim()).filter(Boolean);
    if (!lista.length) return;
    setSaving(true);
    try { await agendaService.agregarJugadores(complexId, bookingId, lista); setNombres(''); onChangedLocal(); }
    catch (err) { showToast?.('error', errMsg(err, 'No se pudieron agregar los jugadores.')); }
    finally { setSaving(false); }
  };
  const agregarGenericos = async (n) => {
    const base = cobro.jugadores.length;
    setSaving(true);
    try { await agendaService.agregarJugadores(complexId, bookingId, Array.from({ length: n }, (_, i) => `Jugador ${base + i + 1}`)); onChangedLocal(); }
    catch (err) { showToast?.('error', errMsg(err, 'No se pudieron agregar los jugadores.')); }
    finally { setSaving(false); }
  };
  const quitarJugador = async (j) => {
    if (!window.confirm(`¿Quitar a ${j.nombre} del turno?`)) return;
    setSaving(true);
    try { await agendaService.quitarJugador(complexId, bookingId, j.id); onChangedLocal(); }
    catch (err) { showToast?.('error', errMsg(err, 'No se pudo quitar al jugador.')); }
    finally { setSaving(false); }
  };
  const anular = async (p) => {
    const motivo = window.prompt(`Anular el pago de ${money(p.monto)} (${MEDIOS[p.metodo]?.l}). Motivo:`);
    if (motivo === null) return;
    setSaving(true);
    try { await agendaService.anularPago(complexId, bookingId, p.id, motivo); showToast?.('success', 'Pago anulado.'); onChangedLocal(); }
    catch (err) { showToast?.('error', errMsg(err, 'No se pudo anular el pago.')); }
    finally { setSaving(false); }
  };

  const botonesMedio = (jugador, maximo) => (
    <div className="grid grid-cols-3 gap-2 mt-2">
      {Object.entries(MEDIOS).map(([k, { l, Icon }]) => (
        <button key={k} disabled={maximo <= 0} onClick={() => setAccion({ jugadorId: jugador?.id || null, medio: k })}
          className={`flex flex-col sm:flex-row items-center justify-center gap-1 py-2.5 rounded-lg text-xs sm:text-sm font-semibold border transition-colors disabled:opacity-40 ${accion && accion.medio === k && accion.jugadorId === (jugador?.id || null) ? 'border-primary bg-primary/15 text-primary' : 'border-border text-foreground hover:border-primary/50'}`}>
          <Icon className="w-4 h-4" /> {k === 'qr' ? 'QR' : l}
        </button>
      ))}
    </div>
  );
  const accionDe = (jugador, maximo) => {
    if (!accion || accion.jugadorId !== (jugador?.id || null)) return null;
    if (accion.medio === 'qr') return <PanelQR key={`qr-${jugador?.id || 'g'}`} complexId={complexId} bookingId={bookingId} jugador={jugador} onAprobado={listo} onCerrar={() => setAccion(null)} showToast={showToast} />;
    return <FormPago key={`${jugador?.id || 'g'}-${accion.medio}`} complexId={complexId} bookingId={bookingId} jugador={jugador} maximo={maximo} medio={accion.medio}
      jugadores={cobro.jugadores} onListo={listo} onCancelar={() => setAccion(null)} showToast={showToast} />;
  };

  return (
    <div className="space-y-4">
      <button onClick={onBack} className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><ArrowLeft className="w-3.5 h-3.5" /> Volver</button>
      <Resumen cobro={cobro} b={b} grande />

      <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-muted/50" role="tablist">
        {[['general', 'Pago general', DollarSign], ['jugador', 'Pago por jugador', Users]].map(([v, l, Icon]) => (
          <button key={v} role="tab" aria-selected={modo === v} onClick={() => { setModo(v); setAccion(null); }}
            className={`flex items-center justify-center gap-1.5 py-2.5 rounded-lg text-sm font-bold transition-colors ${modo === v ? 'bg-card text-foreground shadow' : 'text-muted-foreground'}`}>
            <Icon className="w-4 h-4" /> {l}
          </button>
        ))}
      </div>

      {modo === 'general' ? (
        <div>
          {cobro.saldo > 0 ? (<>
            <p className="text-sm text-muted-foreground">Registrá pagos parciales con cualquier medio: el pendiente se descuenta en cada pago.</p>
            {botonesMedio(null, cobro.saldo)}
            {accionDe(null, cobro.saldo)}
          </>) : (
            <div className="rounded-lg px-4 py-3 text-sm flex items-center gap-2" style={{ ...ESTADO.pagado.style, color: 'rgb(var(--success))' }}>
              <CheckCircle className="w-4 h-4" /> Turno PAGADO.
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          {cobro.jugadores.length === 0 && (
            <div className="rounded-lg p-3 text-sm" style={DARK.row}>
              <p className="text-muted-foreground mb-2">Cargá los jugadores del turno para dividir la cancha y los consumos compartidos.</p>
              <div className="flex gap-2 flex-wrap">
                {[2, 4, 6].map(n => <button key={n} disabled={saving} onClick={() => agregarGenericos(n)} className="px-3 py-2 rounded-lg border border-border text-sm hover:border-primary/50">{n} jugadores</button>)}
              </div>
            </div>
          )}
          {cobro.pagos_generales > 0 && cobro.jugadores.length > 0 && (
            <p className="text-xs text-muted-foreground">Incluye {money(cobro.pagos_generales)} de pagos generales (no asignados a un jugador).</p>
          )}
          {cobro.jugadores.map(j => {
            const e = ESTADO[j.estado] || ESTADO.pendiente;
            const maximo = Math.min(j.saldo, cobro.saldo);
            return (
              <div key={j.id} className="rounded-xl p-3" style={j.estado === 'pagado' ? ESTADO.pagado.style : DARK.row}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-bold text-foreground uppercase truncate">{j.nombre}</div>
                    <div className="text-xs text-muted-foreground mt-0.5 space-x-2">
                      <span>Cancha {money(j.cancha)}</span>
                      {j.consumos_compartidos > 0 && <span>· Compartidos {money(j.consumos_compartidos)}</span>}
                      {j.consumos_individuales > 0 && <span>· Propios {money(j.consumos_individuales)}</span>}
                    </div>
                  </div>
                  <span className={`text-xs font-black px-2 py-0.5 rounded-full shrink-0 ${e.cls}`} style={e.style}>{e.l}</span>
                </div>
                <div className="grid grid-cols-3 gap-2 mt-2 text-center">
                  <div><div className="text-[11px] text-muted-foreground">Total</div><div className="font-bold tabular-nums text-foreground">{money(j.total)}</div></div>
                  <div><div className="text-[11px] text-muted-foreground">Pagado</div><div className="font-bold tabular-nums text-green-400">{money(j.pagado)}</div></div>
                  <div><div className="text-[11px] text-muted-foreground">Pendiente</div><div className={`font-bold tabular-nums ${j.saldo > 0 ? 'text-amber-400' : 'text-green-400'}`}>{money(j.saldo)}</div></div>
                </div>
                {j.medios.length > 0 && <div className="text-xs text-muted-foreground mt-1.5">Medios: <span className="text-foreground">{mediosLabel(j.medios)}</span>{j.medios.length > 1 && <> ({j.medios.map(m => `${MEDIOS[m.metodo]?.l} ${money(m.monto)}`).join(' · ')})</>}</div>}
                {j.cubierto_por_pago_general && <div className="text-xs text-sky-300 mt-1">Cubierto por pagos generales del turno.</div>}
                {j.consumos.filter(c => c.modo === 'individual').length > 0 && (
                  <div className="text-xs text-muted-foreground mt-1">Consumos propios: {j.consumos.filter(c => c.modo === 'individual').map(c => `${c.cantidad}× ${c.producto}`).join(', ')}</div>
                )}
                {maximo > 0 && botonesMedio(j, maximo)}
                {accionDe(j, maximo)}
                {j.pagado === 0 && j.consumos_individuales === 0 && (
                  <button onClick={() => quitarJugador(j)} disabled={saving} className="mt-2 text-[11px] text-muted-foreground hover:text-red-400">Quitar jugador</button>
                )}
              </div>
            );
          })}
          <div className="flex gap-2">
            <input className="input flex-1" placeholder="Agregar jugadores (separá con comas)" value={nombres} onChange={e => setNombres(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') agregarJugadores(); }} maxLength={600} />
            <button onClick={agregarJugadores} disabled={saving || !nombres.trim()} className="px-3 rounded-lg border border-primary/40 text-primary disabled:opacity-40" aria-label="Agregar jugadores"><UserPlus className="w-4 h-4" /></button>
          </div>
        </div>
      )}

      {/* Historial */}
      <section>
        <button onClick={() => setVerHistorial(v => !v)} className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground hover:text-foreground">
          <History className="w-3.5 h-3.5" /> Historial de pagos ({cobro.historial.length})
        </button>
        {verHistorial && (
          <div className="mt-2 rounded-lg overflow-hidden text-sm" style={DARK.row}>
            {cobro.historial.length === 0 && <p className="px-3 py-2 text-muted-foreground italic">Sin pagos registrados.</p>}
            {cobro.historial.map(p => (
              <div key={p.id} className={`px-3 py-2 border-b border-border/40 last:border-0 flex items-center gap-2 ${p.estado === 'anulado' ? 'opacity-50' : ''}`}>
                <div className="flex-1 min-w-0">
                  <div className="text-foreground">
                    <span className={`font-semibold tabular-nums ${p.estado === 'anulado' ? 'line-through' : ''}`}>{money(p.monto)}</span> · {MEDIOS[p.metodo]?.l || p.metodo}
                    {p.jugador && <> · {p.jugador}</>}{p.pagado_por && <span className="text-muted-foreground"> (pagó {p.pagado_por})</span>}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {new Date(p.fecha).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
                    {p.usuario && <> · {p.usuario}</>}{p.referencia && <> · Ref. {p.referencia}</>}
                    {p.estado === 'anulado' && <> · ANULADO{p.motivo_anulacion ? `: ${p.motivo_anulacion}` : ''}</>}
                  </div>
                </div>
                {puedeAnular && p.estado === 'confirmado' && p.metodo !== 'qr' && (
                  <button onClick={() => anular(p)} disabled={saving} className="p-1.5 text-red-400/70 hover:text-red-400" title="Anular pago" aria-label="Anular pago"><Ban className="w-4 h-4" /></button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
      {cobro.qr_pendientes?.length > 0 && (
        <p className="text-xs text-muted-foreground flex items-center gap-1"><Share2 className="w-3 h-3" /> Hay {cobro.qr_pendientes.length} QR esperando el pago en MercadoPago.</p>
      )}
    </div>
  );
}
