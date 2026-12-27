import { useState, useEffect, useMemo, useCallback } from 'react';
import { Trophy, Plus, UserCog, QrCode, Pencil, Trash2, X, ListOrdered, Bell, GitBranch } from 'lucide-react';
import NotificacionesPanel from '../../components/torneos/NotificacionesPanel';
import PlantillasLlaves from '../../components/torneos/PlantillasLlaves';
import RankingAnual from '../../components/torneos/RankingAnual';
import api from '../../services/api';
import { torneosStaff } from '../../services/torneosService';
import TorneoManager from '../../components/torneos/TorneoManager';
import TorneoForm from '../../components/torneos/TorneoForm';
import { useAuth } from '../../context/AuthContext';
import { ESTADO_TORNEO, GENEROS, catsTexto, generosTexto, divisionesTexto, fechaCorta, errMsg } from '../../utils/torneos';

/**
 * Tab "Torneos Pádel" del panel del club. Exclusivo de pádel: solo aparece en
 * complejos con canchas de pádel (utils/modoComplejo) y usa esas canchas.
 * Los admins además gestionan organizadores (login propio en /organizador/login).
 */
export default function TorneosTab({ complexId }) {
  const svc = useMemo(() => torneosStaff(api, complexId), [complexId]);
  const [vista, setVista] = useState('torneos');   // torneos | organizadores | tickets
  const [abierto, setAbierto] = useState(null);
  const { isGeneralAdmin } = useAuth();

  if (abierto) return <TorneoManager svc={svc} torneoId={abierto} onBack={() => setAbierto(null)} />;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-xl font-bold flex items-center gap-2 mr-auto"><Trophy className="w-5 h-5 text-primary" /> Torneos Pádel</h2>
        {[['torneos', 'Torneos', Trophy], ['ranking', 'Ligas anuales', ListOrdered], ['organizadores', 'Organizadores', UserCog], ['notificaciones', 'Notificaciones', Bell], ['tickets', 'Validar ticket', QrCode], ...(isGeneralAdmin ? [['plantillas', 'Plantillas de llaves', GitBranch]] : [])].map(([k, l, Icon]) => (
          <button key={k} onClick={() => setVista(k)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm ${vista === k ? 'bg-primary text-primary-foreground' : 'bg-muted'}`}>
            <Icon className="w-4 h-4" /> {l}
          </button>
        ))}
      </div>
      {vista === 'torneos' && <ListaTorneos svc={svc} onOpen={setAbierto} />}
      {vista === 'ranking' && <RankingAnual svc={svc} adminGeneral={isGeneralAdmin} />}
      {vista === 'organizadores' && <Organizadores svc={svc} complexId={complexId} />}
      {vista === 'tickets' && <ValidarTicket svc={svc} />}
      {vista === 'notificaciones' && <NotificacionesPanel svc={svc} />}
      {vista === 'plantillas' && isGeneralAdmin && <PlantillasLlaves svc={svc} />}
    </div>
  );
}

export function ListaTorneos({ svc, onOpen }) {
  const [data, setData] = useState(null);
  const [creando, setCreando] = useState(false);
  const [filtro, setFiltro] = useState('todos');   // todos | mios | otros (todos ven todos; solo el creador modifica)
  const cargar = useCallback(() => svc.list().then(setData).catch(() => setData({ torneos: [], habilitado: false })), [svc]);
  useEffect(() => { cargar(); }, [cargar]);
  if (!data) return <div className="text-sm text-muted-foreground">Cargando…</div>;

  return (
    <div className="space-y-4">
      {!data.habilitado && (
        <div className="alert-error" role="alert">Este complejo no tiene canchas de pádel habilitadas: habilitá una en Configuración para organizar torneos.</div>
      )}
      {data.habilitado && !creando && (
        <button className="btn-primary text-sm flex items-center gap-1" onClick={() => setCreando(true)}><Plus className="w-4 h-4" /> Nuevo torneo</button>
      )}
      {creando && (
        <TorneoForm svc={svc} onCancel={() => setCreando(false)} onSave={async (d) => {
          const t = await svc.create(d); setCreando(false); onOpen(t.id);
        }} />
      )}
      {data.torneos.length === 0 && !creando && <div className="card text-sm text-muted-foreground text-center py-8">Todavía no hay torneos.</div>}
      {data.torneos.length > 0 && (
        <div role="tablist" aria-label="Filtrar torneos" className="grid grid-cols-3 gap-1 rounded-xl bg-muted p-1 w-full sm:w-fit">
          {[['todos', 'Todos', data.torneos.length], ['mios', 'Mis torneos', data.torneos.filter(t => t.es_mio).length], ['otros', 'Otros torneos', data.torneos.filter(t => !t.es_mio).length]].map(([k, l, n]) => (
            <button key={k} type="button" role="tab" aria-selected={filtro === k} onClick={() => setFiltro(k)}
              className={`min-h-[40px] rounded-lg px-3 text-sm font-medium whitespace-nowrap ${filtro === k ? 'bg-card shadow text-foreground' : 'text-muted-foreground'}`}>
              {l} <span className="text-xs opacity-70">({n})</span>
            </button>
          ))}
        </div>
      )}
      {data.torneos.length > 0 && !data.torneos.some(t => filtro === 'todos' || (filtro === 'mios' ? t.es_mio : !t.es_mio)) && (
        <div className="card text-sm text-muted-foreground text-center py-8">{filtro === 'mios' ? 'Todavía no creaste torneos.' : 'No hay torneos de otros usuarios.'}</div>
      )}
      <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-3">
        {data.torneos.filter(t => filtro === 'todos' || (filtro === 'mios' ? t.es_mio : !t.es_mio)).map(t => (
          <button key={t.id} onClick={() => onOpen(t.id)} className="card text-left hover:border-primary/50 transition-colors space-y-1">
            <div className="flex items-start justify-between gap-2">
              <span className="font-semibold">{t.nombre}</span>
              <span className={ESTADO_TORNEO[t.estado].cls}>{ESTADO_TORNEO[t.estado].label}</span>
            </div>
            <div className="text-xs text-muted-foreground">{t.liga?.nombre && <span className="font-medium text-foreground">{t.liga.nombre} · </span>}{t.tipo === 'anual' ? 'Anual · ' : ''}{divisionesTexto(t)} · {fechaCorta(t.fecha_inicio)} → {fechaCorta(t.fecha_fin)}</div>
            <div className="text-xs">{t.inscriptas}/{t.cupo_parejas} parejas · {t.pagadas} pagadas</div>
            <div className="text-xs flex flex-wrap items-center gap-x-2 gap-y-1 pt-0.5">
              <span className="text-muted-foreground">Creador: {t.creador ? <strong className="text-foreground">{t.es_mio ? 'vos' : t.creador.nombre}</strong> : <em>sin asignar</em>}</span>
              {t.puede_modificar ? <span className="badge-blue">Podés editar</span> : <span className="badge-neutral">Solo lectura</span>}
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}

const ORG_VACIO = { nombre: '', usuario: '', password: '', whatsapp: '' };

/**
 * Usuarios del módulo Torneos (organizadores). Cada uno pertenece a un complejo (id_tenant): se elige al crearlo
 * entre los complejos que el administrador puede asignar (lista del backend, que vuelve a validar todo).
 */
function Organizadores({ svc, complexId }) {
  const [rows, setRows] = useState(null);
  const [complejos, setComplejos] = useState([]);
  const [filtro, setFiltro] = useState('');
  const [form, setForm] = useState(null);   // null | { ...campos, id? }
  const [error, setError] = useState('');
  const cargar = useCallback(() => svc.listOrganizadores(filtro ? { complejo_id: filtro } : { todos: '1' }).then(setRows).catch(e => setError(errMsg(e))), [svc, filtro]);
  useEffect(() => { cargar(); }, [cargar]);
  useEffect(() => { svc.complejosOrganizador().then(r => setComplejos(r.complejos)).catch(() => setComplejos([])); }, [svc]);
  const varios = complejos.length > 1;

  const guardar = async (e) => {
    e.preventDefault(); setError('');
    const { id, complejo, id_tenant, ...d } = form;   // eslint-disable-line no-unused-vars
    if (!d.complejo_id || !complejos.some(c => c.id === Number(d.complejo_id))) return setError('Elegí un complejo deportivo válido.');
    try {
      const body = { ...d, complejo_id: Number(d.complejo_id) };
      if (id) await svc.updateOrganizador(id, body); else await svc.createOrganizador(body);
      setForm(null); cargar();
    } catch (err) { setError(errMsg(err)); }
  };
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  return (
    <div className="space-y-4 max-w-3xl">
      <p className="text-sm text-muted-foreground">
        Los organizadores ingresan en <a href="/organizador/login" className="text-primary hover:underline">/organizador/login</a> y
        gestionan los torneos del complejo asignado: administran los que crean y ven, sin modificar, los de otros usuarios.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {!form && <button className="btn-primary text-sm flex items-center gap-1" onClick={() => setForm({ ...ORG_VACIO, complejo_id: complejos.some(c => c.id === Number(complexId)) ? Number(complexId) : (complejos[0]?.id || '') })}><Plus className="w-4 h-4" /> Nuevo organizador</button>}
        {varios && (
          <select className="input !w-auto max-w-full ml-auto text-sm" value={filtro} onChange={e => setFiltro(e.target.value)} aria-label="Filtrar por complejo">
            <option value="">Todos los complejos</option>
            {complejos.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}
          </select>
        )}
      </div>
      {form && (
        <form onSubmit={guardar} className="card grid sm:grid-cols-2 gap-3">
          <input className="input" placeholder="Nombre" value={form.nombre || ''} onChange={e => set('nombre', e.target.value)} />
          <input className="input" placeholder="Usuario" value={form.usuario} onChange={e => set('usuario', e.target.value)} required />
          <input className="input" type="password" autoComplete="new-password" placeholder={form.id ? 'Nueva contraseña (opcional)' : 'Contraseña'} value={form.password || ''} onChange={e => set('password', e.target.value)} />
          <input className="input" placeholder="WhatsApp" value={form.whatsapp || ''} onChange={e => set('whatsapp', e.target.value)} />
          <label className="sm:col-span-2 text-xs text-muted-foreground">Complejo deportivo *
            <select className="input mt-1 text-sm" value={form.complejo_id || ''} onChange={e => set('complejo_id', e.target.value)} disabled={!varios} required>
              {!form.complejo_id && <option value="">Elegí el complejo</option>}
              {complejos.map(c => <option key={c.id} value={c.id}>{c.nombre}{c.ciudad ? ` · ${c.ciudad}` : ''}</option>)}
            </select>
            {form.id && varios && <span className="block mt-1">Si lo cambiás de complejo, los torneos que ya creó conservan su creador y quedan en su complejo original.</span>}
          </label>
          <div className="sm:col-span-2 flex gap-2">
            <button className="btn-primary text-sm">Guardar</button>
            <button type="button" className="btn-outline text-sm" onClick={() => setForm(null)}>Cancelar</button>
          </div>
        </form>
      )}
      {error && <p className="text-sm text-red-400">{error}</p>}
      <div className="space-y-2">
        {rows?.map(o => (
          <div key={o.id} className="card py-3 flex flex-wrap items-center gap-3">
            <div className="flex-1 min-w-0">
              <div className="font-medium break-words">{o.nombre || o.usuario}</div>
              <div className="text-xs text-muted-foreground break-words">@{o.usuario}{o.whatsapp ? ` · ${o.whatsapp}` : ''}</div>
              <div className="text-xs mt-0.5">Complejo: <strong>{o.complejo?.nombre || '—'}</strong></div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button className={o.activo ? 'badge-green' : 'badge-red'} onClick={async () => { await svc.updateOrganizador(o.id, { activo: !o.activo }); cargar(); }}>
                {o.activo ? 'Activo' : 'Inactivo'}
              </button>
              <button className="p-2 rounded hover:bg-muted" aria-label="Editar" onClick={() => setForm({ ...o, password: '', complejo_id: o.id_tenant })}><Pencil className="w-4 h-4" /></button>
              <button className="p-2 rounded hover:bg-red-500/10 text-red-400" aria-label="Eliminar"
                onClick={async () => { if (confirm(`¿Eliminar a ${o.usuario}?`)) { await svc.deleteOrganizador(o.id); cargar(); } }}>
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          </div>
        ))}
        {rows?.length === 0 && <div className="card text-sm text-muted-foreground text-center py-6">Sin organizadores.</div>}
      </div>
    </div>
  );
}

export function ValidarTicket({ svc }) {
  const [codigo, setCodigo] = useState('');
  const [res, setRes] = useState(null);
  const validar = async (e) => {
    e.preventDefault();
    // Acepta el código solo o la URL completa que codifica el QR
    const c = codigo.trim().split('/').pop();
    try { setRes(await svc.validarTicket(c)); } catch (err) { setRes({ error: errMsg(err) }); }
  };
  return (
    <form onSubmit={validar} className="card space-y-3 max-w-lg">
      <p className="text-sm text-muted-foreground">Escaneá el QR con un lector (o pegá el link / código) para registrar el ingreso del jugador.</p>
      <div className="flex gap-2">
        <input className="input" autoFocus placeholder="Código o link del ticket" value={codigo} onChange={e => setCodigo(e.target.value)} />
        <button className="btn-primary">Validar</button>
      </div>
      {res?.error && <p className="text-sm text-red-400 flex items-center gap-1"><X className="w-4 h-4" /> {res.error}</p>}
      {res?.ok && (
        <p className={`text-sm ${res.ya_usado ? 'text-amber-400' : 'text-green-400'}`}>
          {res.ya_usado ? '⚠️ Ticket ya utilizado' : '✅ Ingreso registrado'} — {res.jugador} · {res.torneo}
        </p>
      )}
    </form>
  );
}
