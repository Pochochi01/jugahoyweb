import { useState, useEffect, useCallback, Fragment, createContext, useContext } from 'react';
import PaginaPublicaMenu, { CompartirInscripcionMenu } from './PaginaPublicaMenu';
import {
  ArrowLeft, Settings, MapPin, Users, CalendarDays, GitBranch, BarChart2, MessageCircle,
  ImagePlus, RefreshCw, Check, X, Pencil, Send, Smartphone, Download, LayoutGrid, ArrowLeftRight, Shuffle,
} from 'lucide-react';
import TorneoForm from './TorneoForm';
import HorariosEditor from './HorariosEditor';
import InscripcionForm from './InscripcionForm';
import { etiquetaDni } from '../../utils/dni';
import EstadoInscripciones from './EstadoInscripciones';
import SorteoModal from './SorteoModal';
import GrillaPartidos from './GrillaPartidos';
import IntercambioParejasModal from './IntercambioParejasModal';
import EnfrentamientosModal from './EnfrentamientosModal';
import TelefonoEntidad from '../TelefonoEntidad';
import CompartirMensaje from '../CompartirMensaje';
import { TablaZona, PartidoRow, ZonaGrilla, Bracket, RankingJugadores, Cronograma, imprimirFixture } from './FixtureViews';
import { CategoriaTabs } from './CategoriasSelect';
import ReprogramarModal, { ModalTorneo } from './ReprogramarModal';
import ResultadoModal from './ResultadoModal';
import { useAuth } from '../../context/AuthContext';
import PlantelModal from './PlantelModal';
import { ResumenRelampago } from './FormatoRelampago';
import * as fmtP from '../../utils/formatoPartido';
import { uploadUrl } from '../../services/torneosService';
import {
  ESTADO_TORNEO, ESTADO_PAGO, GENEROS, TIPO_TORNEO, catLabel, money, fechaCorta, nombrePareja, errMsg, RONDA_LABEL, diasTorneo,
  catNombre, catNombreTorneo, catsTexto, generosTexto, divisionesTexto, claveDivision, divNombre, GENEROS as GEN_LABEL,
} from '../../utils/torneos';

/**
 * Solo lectura: el usuario NO es el creador del torneo (o el torneo está finalizado). Puede navegar y consultar
 * todo, pero no ve acciones de modificación. El backend lo exige igual (torneoPropiedad → 403 / 409).
 */
const SoloLectura = createContext(false);
const SECCIONES_EDICION = ['datos', 'canchas', 'comunicacion', 'whatsapp'];   // solo tienen sentido para editar
const SECCIONES = [
  { key: 'datos',         label: 'Datos',          icon: Settings },
  { key: 'canchas',       label: 'Canchas',        icon: MapPin },
  { key: 'inscripciones', label: 'Inscripciones',  icon: Users },
  { key: 'fixture',       label: 'Partidos',       icon: CalendarDays },
  { key: 'grilla',        label: 'Grilla de partidos', icon: LayoutGrid },
  { key: 'llave',         label: 'Llave',          icon: GitBranch },
  { key: 'posiciones',    label: 'Posiciones',     icon: BarChart2 },
  { key: 'comunicacion',  label: 'Comunicación',   icon: MessageCircle },
  { key: 'whatsapp',      label: 'WhatsApp propio', icon: Smartphone },
];

const Loader = () => <div className="flex justify-center py-10"><div className="animate-spin rounded-full h-7 w-7 border-2 border-primary border-t-transparent" /></div>;
const Aviso = ({ tipo = 'error', children }) => children
  ? <div className={`text-sm rounded-lg px-3 py-2 ${tipo === 'ok' ? 'bg-green-500/10 text-green-400' : 'bg-red-500/10 text-red-400'}`}>{children}</div>
  : null;

/**
 * Panel completo de un torneo: datos, canchas/horarios, inscripciones y pagos,
 * partidos y resultados, llave, posiciones y comunicación.
 * @param {object} svc      torneosStaff(client, complexId)
 * @param {number} torneoId
 */
export default function TorneoManager({ svc, torneoId, onBack, admin = true }) {
  const [completo, setTorneo] = useState(null);
  // Divisiones con < 3 inscripciones y las inscripciones cerradas: ocultas (las calcula el backend, `oculta`).
  // El panel puede verlas con "Mostrar categorías con menos de 3 inscripciones". Datos / canchas usan el torneo completo.
  const [verOcultas, setVerOcultas] = useState(false);
  const ocultas = (completo?.categorias || []).filter(c => c.oculta);
  const torneo = completo && (verOcultas || !ocultas.length ? completo : { ...completo, categorias: completo.categorias.filter(c => !c.oculta) });
  const [seccion, setSeccion] = useState('datos');
  const [error, setError] = useState('');
  // Cuadro (categoría) sobre el que trabajan Inscripciones / Partidos / Llave / Posiciones
  const [categoria, setCategoria] = useState(null);
  // Permisos granulares (reprogramar / editar plantel): se validan también en el backend
  const [permisos, setPermisos] = useState({});
  useEffect(() => { svc.permisos?.().then(r => setPermisos(r.permisos || {})).catch(() => setPermisos({})); }, [svc]);

  const recargar = useCallback(() => svc.get(torneoId).then(setTorneo).catch(e => setError(errMsg(e))), [svc, torneoId]);
  useEffect(() => { recargar(); }, [recargar]);
  useEffect(() => {
    if (!torneo) return;
    if (!torneo.categorias?.length) { if (categoria) setCategoria(null); return; }
    if (!torneo.categorias.some(c => claveDivision(c) === categoria)) {
      setCategoria(claveDivision(torneo.categorias.find(c => c.estado !== 'pendiente' && c.estado !== 'finalizado') || torneo.categorias[0]));
    }
  }, [torneo, categoria]);

  if (!torneo) return error ? <Aviso>{error}</Aviso> : <Loader />;
  const est = ESTADO_TORNEO[torneo.estado];
  const soloLectura = torneo.puede_modificar === false;
  const ajeno = torneo.creador && !torneo.es_mio && torneo.puede_modificar === false;
  const secciones = soloLectura ? SECCIONES.filter(x => !SECCIONES_EDICION.includes(x.key)) : SECCIONES;
  const seccionVista = secciones.some(x => x.key === seccion) ? seccion : 'grilla';
  // Sin permiso de modificación: todos los permisos granulares apagados (reprogramar, plantel, iniciar partidos)
  const permisosEf = soloLectura ? Object.fromEntries(Object.keys(permisos).concat(['tournament.match.reschedule', 'tournament.team.edit_players', 'tournament.play.manage']).map(k => [k, false])) : permisos;
  const reabrir = async () => {
    if (!confirm('¿Reabrir el torneo? Vuelve a quedar editable para corregir resultados. Se finaliza solo de nuevo al cargar la final.')) return;
    try { setTorneo(await svc.reabrir(torneo.id)); } catch (e) { alert(errMsg(e)); }
  };
  const porCategoria = ['inscripciones', 'fixture', 'llave', 'posiciones'].includes(seccionVista);

  const cambiarEstado = async (estado, confirmMsg) => {
    if (confirmMsg && !confirm(confirmMsg)) return;
    try { setTorneo(await svc.setEstado(torneo.id, estado)); } catch (e) { alert(errMsg(e)); }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start gap-3">
        {onBack && (
          <button onClick={onBack} className="p-2 rounded-lg hover:bg-muted" aria-label="Volver"><ArrowLeft className="w-5 h-5" /></button>
        )}
        <div className="flex-1 min-w-0">
          <h2 className="text-xl font-bold truncate">{torneo.nombre}</h2>
          <div className="text-sm text-muted-foreground flex flex-wrap gap-x-3 items-center">
            <span className={est.cls}>{est.label}</span>
            <span className="badge-blue">{TIPO_TORNEO[torneo.tipo]?.label}</span>
            {fmtP.esRelampago(torneo) && <span className="badge-yellow">{fmtP.nombreFormato(torneo.formato)}</span>}
            {torneo.liga && <span className="badge-neutral">{torneo.liga.nombre}</span>}
            <span>{divisionesTexto(torneo)}</span>
            <span>{fechaCorta(torneo.fecha_inicio)} → {fechaCorta(torneo.fecha_fin)}</span>
            <span className="text-xs">Creador: {torneo.creador ? <strong>{torneo.es_mio ? 'vos' : torneo.creador.nombre}</strong> : <em>sin asignar</em>}</span>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <CompartirInscripcionMenu torneo={torneo} />
          <PaginaPublicaMenu torneo={torneo} />
          {torneo.puede_reabrir && <button className="btn-outline text-sm" onClick={reabrir}>Reabrir torneo</button>}
          {torneo.puede_asignar_creador && <AsignarCreador svc={svc} torneo={torneo} onHecho={recargar} />}
          {!soloLectura && torneo.estado === 'borrador' && <button className="btn-primary text-sm" onClick={() => cambiarEstado('inscripcion')}>Abrir inscripción</button>}
          {!soloLectura && torneo.estado === 'inscripcion' && <button className="btn-outline text-sm" onClick={() => cambiarEstado('borrador')}>Cerrar inscripción</button>}
          {!soloLectura && !['finalizado', 'cancelado'].includes(torneo.estado) && (
            <button className="text-sm text-red-400 px-3 hover:underline" onClick={() => cambiarEstado('cancelado', '¿Cancelar el torneo?')}>Cancelar torneo</button>
          )}
        </div>
      </div>

      {soloLectura && (
        <div className="rounded-xl border border-border bg-muted/50 px-3 py-2 text-sm" role="status">
          {torneo.estado === 'finalizado'
            ? <><strong>Torneo FINALIZADO.</strong> Resultados, partidos, cuadros y posiciones quedan para consulta.{torneo.puede_reabrir ? ' Para corregir algo, usá "Reabrir torneo".' : ''}</>
            : ajeno
              ? <><strong>Solo lectura.</strong> Este torneo lo creó {torneo.creador.nombre}: podés consultar todo, pero solo su creador puede modificarlo.</>
              : <><strong>Solo lectura.</strong> Este torneo no tiene creador asignado: solo el administrador del complejo puede modificarlo.</>}
        </div>
      )}

      <div className="flex gap-1 overflow-x-auto border-b border-border">
        {secciones.map(({ key, label, icon: Icon }) => (
          <button key={key} onClick={() => setSeccion(key)}
            className={`flex items-center gap-1.5 px-3 py-2 text-sm whitespace-nowrap border-b-2 -mb-px transition-colors
              ${seccionVista === key ? 'border-primary text-primary font-medium' : 'border-transparent text-muted-foreground hover:text-foreground'}`}>
            <Icon className="w-4 h-4" /> {label}
          </button>
        ))}
      </div>

      {fmtP.esRelampago(torneo) && ['fixture', 'llave', 'posiciones'].includes(seccion) && <ResumenRelampago torneo={torneo} />}
      {ocultas.length > 0 && (porCategoria || seccionVista === 'grilla') && (
        <label className="flex items-start gap-2 text-sm text-muted-foreground cursor-pointer min-h-[40px]">
          <input type="checkbox" className="mt-1 w-4 h-4 shrink-0" checked={verOcultas} onChange={e => setVerOcultas(e.target.checked)} />
          <span>Mostrar categorías con menos de 3 inscripciones <span className="text-xs">({ocultas.length} oculta{ocultas.length > 1 ? 's' : ''} con las inscripciones cerradas: {ocultas.map(c => `${c.nombre} · ${c.inscriptas}`).join(', ')})</span></span>
        </label>
      )}
      {porCategoria && <CategoriaTabs categorias={torneo.categorias} value={categoria} onChange={setCategoria} />}
      {porCategoria && !torneo.categorias.length && <Aviso>Todas las categorías tienen menos de 3 inscripciones: activá "Mostrar categorías con menos de 3 inscripciones" para verlas.</Aviso>}

      <SoloLectura.Provider value={soloLectura}>
      {seccionVista === 'datos'         && <DatosSeccion svc={svc} torneo={completo} onSaved={setTorneo} puedeJugar={permisosEf['tournament.play.manage'] === true} onRecargar={recargar} />}
      {seccionVista === 'canchas'       && <CanchasSeccion svc={svc} torneo={completo} />}
      {seccionVista === 'inscripciones' && <InscripcionesSeccion key={categoria} svc={svc} torneo={torneo} categoria={categoria} permisos={permisosEf} />}
      {seccionVista === 'fixture'       && categoria && <PartidosSeccion key={categoria} svc={svc} torneo={torneo} categoria={categoria} onChange={recargar} permisos={permisosEf} />}
      {seccionVista === 'grilla'        && <GrillaPartidos key={String(verOcultas)} svc={svc} torneo={torneo} permisos={permisosEf} soloLectura={soloLectura} onChange={recargar} todas={verOcultas} />}
      {seccionVista === 'llave'         && categoria && <LlaveSeccion key={categoria} svc={svc} torneo={torneo} categoria={categoria} onChange={recargar} permisos={permisosEf} />}
      {seccionVista === 'posiciones'    && categoria && <PosicionesSeccion key={categoria} svc={svc} torneo={torneo} categoria={categoria} admin={admin} />}
      {seccionVista === 'comunicacion'  && <ComunicacionSeccion svc={svc} torneo={torneo} />}
      {seccionVista === 'whatsapp'      && <TelefonoEntidad svc={svc.telefono(torneo.id)} quienes="inscriptos" />}
      </SoloLectura.Provider>
    </div>
  );
}

// ── Datos + imagen del evento ─────────────────────────────────
/**
 * Torneos SIN creador (anteriores a la regla de propiedad): el dueño del complejo / Admin General elige
 * explícitamente quién es el creador. Nunca se asigna solo.
 */
function AsignarCreador({ svc, torneo, onHecho }) {
  const [abierto, setAbierto] = useState(false);
  const [lista, setLista] = useState(null);
  const [elegido, setElegido] = useState('');
  const [error, setError] = useState('');
  const abrir = async () => {
    setAbierto(true); setError('');
    try { setLista(await svc.candidatosCreador(torneo.id)); } catch (e) { setError(errMsg(e)); }
  };
  const guardar = async () => {
    const [tipo, id] = elegido.split(':');
    try { await svc.asignarCreador(torneo.id, { tipo, id: Number(id) }); setAbierto(false); onHecho?.(); } catch (e) { setError(errMsg(e)); }
  };
  if (!abierto) return <button className="btn-outline text-sm" onClick={abrir}>Asignar creador</button>;
  return (
    <div className="w-full sm:w-auto rounded-xl border border-border p-3 space-y-2 text-sm">
      <div className="font-semibold">¿Quién creó este torneo?</div>
      <p className="text-xs text-muted-foreground">Solo esa persona va a poder modificarlo. No se puede cambiar después (salvo el Administrador General).</p>
      <select className="input w-full min-h-[44px] text-base sm:text-sm" value={elegido} onChange={e => setElegido(e.target.value)} disabled={!lista}>
        <option value="">{lista ? 'Elegí una persona' : 'Cargando…'}</option>
        {(lista || []).map(c => <option key={`${c.tipo}:${c.id}`} value={`${c.tipo}:${c.id}`}>{c.nombre} · {c.rol}</option>)}
      </select>
      {error && <p className="text-xs text-red-500" role="alert">{error}</p>}
      <div className="flex gap-2 justify-end">
        <button className="btn-ghost min-h-[40px]" onClick={() => setAbierto(false)}>Cancelar</button>
        <button className="btn-primary min-h-[40px]" disabled={!elegido} onClick={guardar}>Asignar</button>
      </div>
    </div>
  );
}

function DatosSeccion({ svc, torneo, onSaved, puedeJugar = false, onRecargar }) {
  const [subiendo, setSubiendo] = useState(false);
  const [guardado, setGuardado] = useState('');
  const subir = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSubiendo(true);
    try { onSaved(await svc.subirImagen(torneo.id, file)); } catch (err) { alert(errMsg(err)); } finally { setSubiendo(false); }
  };
  return (
    <div className="grid lg:grid-cols-[1fr_280px] gap-5">
      {guardado && <div role="status" className="lg:col-span-2 rounded-lg border border-primary/40 bg-primary/10 text-primary text-sm px-3 py-2">{guardado}</div>}
      <TorneoForm key={torneo.updatedAt} svc={svc} initial={torneo} bloqueado={!['borrador', 'inscripcion'].includes(torneo.estado)}
        onSave={async (d) => {
          const r = await svc.update(torneo.id, d);
          onSaved(r);
          setGuardado(r?.aviso ? `Cambios guardados. ${r.aviso}` : 'Cambios guardados correctamente.');
          setTimeout(() => setGuardado(''), 6000);
        }} />
      <div className="space-y-5 min-w-0">
      {['zonas', 'llaves'].includes(torneo.estado) && (
        <EstadoJuegoPanel svc={svc} torneo={torneo} puede={puedeJugar && torneo.puede_modificar !== false}
          onCambio={async (m) => { await onRecargar?.(); setGuardado(m); setTimeout(() => setGuardado(''), 8000); }} />
      )}
      {torneo.puede_modificar !== false && ['zonas', 'llaves'].includes(torneo.estado) && !torneo.iniciado_at && (
        <DuracionPanel svc={svc} torneo={torneo} onGuardado={(r) => { onSaved({ ...torneo, duracion_partido: r.duracion_nueva }); setGuardado(`Duración actualizada: ${r.duracion_anterior} → ${r.duracion_nueva} min · ${r.cambios.length} partido(s) reprogramados.`); setTimeout(() => setGuardado(''), 6000); }} />
      )}
      <div className="card space-y-3 h-fit">
        <div className="font-semibold text-sm">Imagen del evento</div>
        <p className="text-xs text-muted-foreground">Se imprime en el ticket QR de cada jugador.</p>
        {torneo.imagen_evento
          ? <img src={uploadUrl(torneo.imagen_evento)} alt="Imagen del torneo" className="w-full rounded-lg aspect-video object-cover" />
          : <div className="aspect-video rounded-lg bg-muted flex items-center justify-center text-muted-foreground text-xs">Sin imagen</div>}
        <label className="btn-outline text-sm flex items-center justify-center gap-2 cursor-pointer">
          <ImagePlus className="w-4 h-4" /> {subiendo ? 'Subiendo…' : 'Subir imagen'}
          <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={subir} />
        </label>
      </div>
      </div>
    </div>
  );
}

// ── Canchas cedidas + horarios ────────────────────────────────
function CanchasSeccion({ svc, torneo }) {
  const [data, setData] = useState(null);
  const [sel, setSel] = useState({});       // field_id → franjas[]
  const [msg, setMsg] = useState({});

  useEffect(() => {
    svc.getCanchas(torneo.id).then(d => {
      setData(d);
      setSel(Object.fromEntries(d.asignadas.map(a => [a.field_id, a.disponibilidad_horaria])));
    }).catch(e => setMsg({ error: errMsg(e) }));
  }, [svc, torneo.id]);

  if (!data) return msg.error ? <Aviso>{msg.error}</Aviso> : <Loader />;
  const toggle = (f) => setSel(s => {
    const n = { ...s };
    if (n[f.id]) delete n[f.id];
    else n[f.id] = [{ fecha: null, desde: f.hora_apertura || '09:00', hasta: f.hora_cierre || '22:00' }];
    return n;
  });
  const guardar = async () => {
    setMsg({});
    try {
      const d = await svc.setCanchas(torneo.id, Object.entries(sel).map(([field_id, disponibilidad_horaria]) => ({ field_id: Number(field_id), disponibilidad_horaria })));
      setData(d);
      setMsg({ ok: `Guardado. ${d.slots_disponibles} turnos de ${torneo.duracion_partido} min disponibles para el torneo.` });
    } catch (e) { setMsg({ error: errMsg(e) }); }
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        El complejo tiene <strong className="text-foreground">{data.canchas_complejo}</strong> canchas de pádel.
        Elegí las que cede al torneo y en qué horarios. Las reservas ya tomadas en esas canchas se respetan.
      </p>
      <div className="space-y-3">
        {data.canchas.map(f => (
          <div key={f.id} className={`card space-y-3 ${sel[f.id] ? 'border-primary/50' : ''}`}>
            <label className="flex items-center gap-3 cursor-pointer">
              <input type="checkbox" checked={Boolean(sel[f.id])} onChange={() => toggle(f)} className="w-4 h-4 accent-primary" />
              <span className="font-medium">{f.nombre}{f.identificador ? ` (${f.identificador})` : ''}</span>
              {!f.activa && <span className="badge-red">Inactiva</span>}
              {f.techada && <span className="badge-blue">Techada</span>}
            </label>
            {sel[f.id] && (
              <HorariosEditor value={sel[f.id]} onChange={v => setSel(s => ({ ...s, [f.id]: v }))}
                fechaInicio={torneo.fecha_inicio} fechaFin={torneo.fecha_fin} />
            )}
          </div>
        ))}
      </div>
      <Aviso>{msg.error}</Aviso><Aviso tipo="ok">{msg.ok}</Aviso>
      <button className="btn-primary" onClick={guardar}>Guardar canchas y horarios</button>
    </div>
  );
}

// ── Inscripciones y pagos ─────────────────────────────────────
function InscripcionesSeccion({ svc, torneo, categoria, permisos = {} }) {
  const soloLectura = useContext(SoloLectura);
  const [data, setData] = useState(null);
  const [plantel, setPlantel] = useState(null);   // pareja en edición
  const [filtro, setFiltro] = useState('');
  const multi = (torneo.categorias || []).length > 1;
  const [alta, setAlta] = useState(false);
  const [pagado, setPagado] = useState(false);
  const [cerrada, setCerrada] = useState(false);   // inscripciones cerradas tras armar zonas
  const [version, setVersion] = useState(0);       // refresca el estado de inscripciones
  // Vista: la división elegida en las pestañas, o todas agrupadas por división (con filtros de categoría y género)
  const [todas, setTodas] = useState(false);
  const [filtroCat, setFiltroCat] = useState('');
  const [filtroGen, setFiltroGen] = useState('');
  const div = (p) => `${p.categoria_id}:${p.genero || torneo.genero}`;

  const cargar = useCallback(() => {
    const params = todas ? { ...(filtroCat && { categoria_id: filtroCat }), ...(filtroGen && { genero: filtroGen }) } : (multi && categoria ? { categoria_id: categoria } : {});
    return svc.listParejas(torneo.id, params).then(setData).catch(() => {});
  }, [svc, torneo.id, categoria, multi, todas, filtroCat, filtroGen]);
  useEffect(() => { cargar(); }, [cargar]);
  if (!data) return <Loader />;

  const setPago = async (p, estado_pago, metodo_pago) => {
    const txt = { pagado: 'marcar como PAGADA', cancelado: 'CANCELAR', reembolsado: 'REEMBOLSAR' }[estado_pago];
    if (!confirm(`¿${txt} la inscripción de ${nombrePareja(p)}?${estado_pago === 'reembolsado' && p.mp_payment_id ? '\nSe devolverá el dinero por MercadoPago.' : ''}`)) return;
    try { await svc.setPago(torneo.id, p.id, { estado_pago, metodo_pago }); cargar(); } catch (e) { alert(errMsg(e)); }
  };
  const anual = data.tipo === 'anual';
  const modalPlantel = plantel && <PlantelModal svc={svc} torneo={torneo} pareja={plantel} permisos={permisos} onClose={() => { setPlantel(null); cargar(); }} onCambio={cargar} />;
  const lista = data.parejas.filter(p => !filtro || p.estado_pago === filtro)
    // Anual: ordenadas por puntos de ranking (así quedan los cabezas de serie)
    .sort((a, b) => (anual ? (b.puntos_ranking || 0) - (a.puntos_ranking || 0) : 0));

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {[['Cupo del torneo', data.cupo], [multi ? `Inscriptas ${todas ? '(filtro)' : divNombre(torneo, categoria)}` : 'Inscriptas', multi ? data.parejas.filter(p => ['pendiente', 'pagado'].includes(p.estado_pago)).length : data.ocupados], ['Libres (torneo)', data.libres], ['Recaudado', money(data.recaudado)]].map(([l, v]) => (
          <div key={l} className="card py-3"><div className="text-xl font-bold">{v}</div><div className="text-xs text-muted-foreground">{l}</div></div>
        ))}
      </div>

      {modalPlantel}
      <EstadoInscripciones key={version} svc={svc} torneo={torneo} categoria={categoria} onEstado={setCerrada} />
      <div className="flex flex-wrap gap-2 items-center">
        <select className="input !w-auto text-sm" value={filtro} onChange={e => setFiltro(e.target.value)}>
          <option value="">Todos los estados</option>
          {Object.entries(ESTADO_PAGO).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
        {!soloLectura && <button className="btn-primary text-sm ml-auto" disabled={cerrada && !alta} title={cerrada ? 'Las zonas ya fueron generadas. Las inscripciones se encuentran cerradas.' : undefined} onClick={() => setAlta(a => !a)}>{alta ? 'Cerrar' : '+ Inscribir pareja'}</button>}
      </div>

      {alta && (
        <InscripcionForm torneo={torneo} svc={svc} categoriaInicial={categoria} divisionFija={Boolean(categoria) && String(categoria).includes(':')}
          extra={Number(torneo.precio_inscripcion) > 0 && (
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={pagado} onChange={e => setPagado(e.target.checked)} /> Ya pagó (efectivo / transferencia)</label>
          )}
          onSubmit={async (d) => {
            const r = await svc.createPareja(torneo.id, { ...d, pagado, metodo_pago: 'efectivo' });
            setAlta(false); cargar(); setVersion(v => v + 1);
            if (r?.autocompletados?.length) alert(`Se completaron datos desde la base: ${r.autocompletados.map(a => `jugador ${a.jugador} (${a.campos.join(', ').replace('whatsapp', 'teléfono')})`).join('; ')}.`);
          }} />
      )}

      {multi && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-border p-0.5" role="tablist" aria-label="Vista de inscripciones">
            {[[false, divNombre(torneo, categoria)], [true, 'Todas las divisiones']].map(([v, l]) => (
              <button key={String(v)} type="button" role="tab" aria-selected={todas === v} onClick={() => setTodas(v)}
                className={`min-h-[36px] px-3 rounded-md text-sm ${todas === v ? 'bg-primary text-primary-foreground' : 'text-muted-foreground'}`}>{l}</button>
            ))}
          </div>
          {todas && (
            <>
              <select className="input !w-auto text-sm" value={filtroCat} onChange={e => setFiltroCat(e.target.value)} aria-label="Filtrar por categoría">
                <option value="">Todas las categorías</option>
                {[...new Set((torneo.categorias || []).map(c => c.categoria_id))].map(c => <option key={c} value={c}>{catNombreTorneo(torneo, c)}</option>)}
              </select>
              <select className="input !w-auto text-sm" value={filtroGen} onChange={e => setFiltroGen(e.target.value)} aria-label="Filtrar por género">
                <option value="">Todos los géneros</option>
                {Object.keys(GEN_LABEL).filter(g => (torneo.categorias || []).some(c => c.genero === g) || (!torneo.categorias?.length && g === torneo.genero)).map(g => <option key={g} value={g}>{GEN_LABEL[g]}</option>)}
              </select>
            </>
          )}
        </div>
      )}

      <div className="space-y-2">
        {lista.length === 0 && <div className="card text-sm text-muted-foreground text-center py-6">Sin inscripciones.</div>}
        {lista.map((p, i) => (
          <Fragment key={p.id}>
          {todas && (i === 0 || div(lista[i - 1]) !== div(p)) && (
            <h3 className="pt-3 text-sm font-bold uppercase tracking-wide text-muted-foreground">{divNombre(torneo, div(p))} · {lista.filter(x => div(x) === div(p)).length}</h3>
          )}
          <div className="card py-3 flex flex-col md:flex-row md:items-center gap-3">
            <div className="flex-1 min-w-0">
              <div className="font-medium">
                {nombrePareja(p)}
                {multi && p.categoria_id && <span className="ml-2 badge-neutral">{divNombre(torneo, div(p))}</span>}
                {anual && <span className="ml-2 text-xs text-primary font-semibold">{p.puntos_ranking || 0} pts ranking</span>}
              </div>
              <div className="text-xs text-muted-foreground">
                {p.jugadores.map(j => `${j.nombre}: ${catLabel(j.categoria)} · ${etiquetaDni(j.dni)} · ${j.whatsapp || 'sin teléfono'}${j.email ? '' : ' · sin email'}`).join('  |  ')}
              </div>
              <div className="text-xs text-muted-foreground mt-0.5">
                Horarios: {(p.horarios_preferidos || []).map(h => `${h.fecha ? fechaCorta(h.fecha) : 'todos'} ${h.desde}-${h.hasta}`).join(', ')}
                {p.zona && <> · <span className="text-primary">{p.zona.nombre}</span></>}
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className={ESTADO_PAGO[p.estado_pago].cls}>{ESTADO_PAGO[p.estado_pago].label}{p.metodo_pago ? ` · ${p.metodo_pago}` : ''}</span>
              {!soloLectura && p.estado_pago === 'pendiente' && <>
                <button className="btn-outline text-xs !px-2 !py-1" onClick={() => setPago(p, 'pagado', 'efectivo')}>Cobrar efectivo</button>
                <button className="btn-outline text-xs !px-2 !py-1" onClick={() => setPago(p, 'pagado', 'transferencia')}>Transferencia</button>
                <button className="text-xs text-red-400 hover:underline" onClick={() => setPago(p, 'cancelado')}>Cancelar</button>
              </>}
              {!soloLectura && p.estado_pago === 'pagado' && !p.zona && (
                <button className="text-xs text-red-400 hover:underline" onClick={() => setPago(p, 'reembolsado')}>Reembolsar</button>
              )}
              {['pendiente', 'pagado'].includes(p.estado_pago) && permisos['tournament.team.edit_players'] !== false && (
                <button className="btn-outline text-xs !px-2 !py-1 flex items-center gap-1" onClick={() => setPlantel(p)}><Users className="w-3.5 h-3.5" /> Editar plantel</button>
              )}
            </div>
          </div>
          </Fragment>
        ))}
      </div>
    </div>
  );
}

// ── Partidos: armado de zonas, programación y resultados ──────
function PartidosSeccion({ svc, torneo, onChange, categoria, permisos = {} }) {
  const soloLectura = useContext(SoloLectura);
  const [fx, setFx] = useState(null);
  const [enfrentando, setEnfrentando] = useState(null);
  const [msg, setMsg] = useState({});
  const [reparto, setReparto] = useState(null);
  const [incluirPend, setIncluirPend] = useState(false);
  const [editando, setEditando] = useState(null);   // { id, modo: 'resultado' | 'horario' }
  const [intercambio, setIntercambio] = useState(false);   // modal "Intercambiar parejas"

  const cargar = useCallback(() => svc.fixture(torneo.id, categoria).then(setFx).catch(e => setMsg({ error: errMsg(e) })), [svc, torneo.id, categoria]);
  useEffect(() => { cargar(); }, [cargar, torneo.estado]);

  const anual = torneo.tipo === 'anual';
  const estadoCat = fx?.categorias?.find(c => claveDivision(c) === fx.division)?.estado;
  // Paso 1: vista previa de la siembra (no guarda). Paso 2: confirmar con la firma de esa vista.
  const [preview, setPreview] = useState(null);
  const [cargandoPrev, setCargandoPrev] = useState(false);
  const [vistaPartidos, setVistaPartidos] = useState('zonas');   // zonas | dias
  const verPreview = async () => {
    setMsg({}); setCargandoPrev(true);
    try { setPreview(await svc.previewZonas(torneo.id, { incluir_pendientes: incluirPend, categoria_id: categoria })); }
    catch (e) { setPreview(null); setMsg({ error: errMsg(e) }); } finally { setCargandoPrev(false); }
  };
  const armarZonas = async () => {
    setMsg({});
    try {
      const r = await svc.generarZonas(torneo.id, { incluir_pendientes: incluirPend, categoria_id: categoria, firma: preview.firma });
      setReparto(r.reparto); setPreview(null);
      setMsg({ ok: `${r.zonas} zonas con ${r.parejas} parejas por siembra en serpiente.${r.sin_programar ? ` ⚠️ ${r.sin_programar} partidos sin lugar: programalos a mano.` : ''}` });
      onChange(); cargar();
    } catch (e) {
      setMsg({ error: errMsg(e) });
      // Si cambiaron las inscripciones, se recalcula la vista previa
      if (/vista previa/i.test(errMsg(e))) verPreview();
    }
  };
  const [reprogramando, setReprogramando] = useState(null);   // partido en el modal
  const abrirHorario = (p) => setReprogramando(p);
  const guardarResultado = async (p, d) => {
    const r = await svc.setResultado(torneo.id, p.id, d);
    setEditando(null);
    if (r.llave && !r.llave.error) setMsg({ ok: fmtP.esZonaUnica(torneo) ? 'Zona terminada: se armó la final entre el 1° y el 2°.' : `Zonas terminadas: se armó la llave de ${r.llave.tam} (${r.llave.byes} byes).` });
    else if (r.llave?.error) setMsg({ error: `${r.llave.error}${/sorteo/.test(r.llave.error) ? ' (Posiciones → Definir sorteo)' : ''}` });
    onChange(); cargar();
  };
  const borrarResultado = async (p) => {
    if (!confirm('¿Borrar este resultado? En zonas de 4 también se vacían los cruces que dependían de él.')) return;
    try { await svc.borrarResultado(torneo.id, p.id); cargar(); } catch (e) { alert(errMsg(e)); }
  };

  if (!fx) return <Loader />;
  const llave = fx.llave.flatMap(r => r.partidos).filter(p => !p.es_bye);
  const todos = [...fx.zonas.flatMap(z => z.partidos), ...llave];
  const sinProgramar = todos.filter(p => !p.fecha).length;
  // ¿Las zonas guardadas responden a la modalidad actual? (p. ej. se cambió de APA a todos contra todos)
  const rrActual = fmtP.esTodosContraTodos(torneo);
  const partidosRR = (n) => (n === 5 ? 8 : (n * (n - 1)) / 2);
  const zonaEsRR = (z) => z.partidos.some(p => p.compensatorio) || z.partidos.length === partidosRR(z.tabla.length);
  const zonasDeOtraModalidad = fx.zonas.length > 0 && (fmtP.esZonaUnica(torneo)
    ? fx.zonas.length !== 1 || fx.zonas[0].partidos.length !== (fx.zonas[0].tabla.length * (fx.zonas[0].tabla.length - 1)) / 2
    : rrActual
    ? fx.zonas.some(z => !zonaEsRR(z))
    // APA: una zona con compensatorio o una de 4 jugada todos contra todos (6 partidos) viene de la otra modalidad
    : fx.zonas.some(z => z.partidos.some(p => p.compensatorio) || (z.tabla.length === 4 && z.partidos.length === 6)));

  // Botones + formularios desplegables de cada partido
  const acciones = (p) => (
    <div className="flex gap-1 shrink-0 items-center">
      {!soloLectura && p.pareja1?.id && p.pareja2?.id && (
        <button className="btn-outline text-xs !px-2 !py-1" onClick={() => setEditando({ id: p.id, modo: 'resultado' })}>
          {p.resultado ? 'Corregir' : 'Resultado'}
        </button>
      )}
      {!soloLectura && p.resultado && p.ronda === 'zona' && estadoCat === 'zonas' && (
        <button className="p-1.5 rounded hover:bg-red-500/10 text-red-400" title="Borrar resultado" onClick={() => borrarResultado(p)}><X className="w-4 h-4" /></button>
      )}
      {!p.resultado && !p.es_bye && permisos['tournament.match.reschedule'] !== false && (
        <button className="btn-ghost text-xs !px-2 !py-1 flex items-center gap-1" title="Reprogramar partido" onClick={() => abrirHorario(p)}><Pencil className="w-4 h-4" /><span className="hidden md:inline">Reprogramar</span></button>
      )}
    </div>
  );
  // La carga de resultado es un modal (ResultadoModal); no hay editores en línea
  const editor = () => null;
  const enCarga = editando?.modo === 'resultado' ? todos.find(x => x.id === editando.id) : null;

  return (
    <div className="space-y-4">
      {enCarga && (
        <ResultadoModal torneo={torneo} p={enCarga} categoriaNombre={(torneo.categorias || []).length > 1 || categoria ? divNombre(torneo, categoria) : null}
          onClose={() => setEditando(null)} onSave={(d) => guardarResultado(enCarga, d)} />
      )}
      {/* Intercambiar parejas entre zonas de esta división (antes de la llave) */}
      {!soloLectura && estadoCat === 'zonas' && fx.zonas.length > 1 && !fx.llave.length && !['finalizado', 'cancelado'].includes(torneo.estado) && (
        <div className="flex justify-end">
          <button type="button" className="btn-outline min-h-[44px]" onClick={() => setIntercambio(true)}><ArrowLeftRight className="w-4 h-4" /> Intercambiar parejas</button>
        </div>
      )}
      {enfrentando && (
        <EnfrentamientosModal svc={svc} torneo={torneo} zona={enfrentando} onClose={() => setEnfrentando(null)}
          onGuardado={(r) => { setEnfrentando(null); setMsg({ ok: `Enfrentamientos guardados: armado ${r.modo === 'personalizado' ? 'personalizado' : 'clásico'} (${r.cambios.length} partido(s) actualizados, mismos horarios y canchas).` }); onChange(); cargar(); }} />
      )}
      {intercambio && (
        <IntercambioParejasModal svc={svc} torneo={torneo} zonas={fx.zonas} division={(torneo.categorias || []).length > 1 || categoria ? divNombre(torneo, categoria) : null}
          onClose={() => setIntercambio(false)}
          onTrasladado={(r) => { setIntercambio(false); setMsg({ ok: `${r.pareja.nombre} fue trasladada correctamente desde la ${r.origen.nombre} hacia la ${r.destino.nombre}. ${r.origen.nombre}: ${r.origen.parejas_despues} parejas · ${r.destino.nombre}: ${r.destino.parejas_despues} parejas · ${r.partidos.length} partidos generados.${r.sin_programar ? ` ⚠️ ${r.sin_programar} partido(s) quedaron sin horario.` : ''}` }); onChange(); cargar(); }}
          onHecho={(r) => { setIntercambio(false); setMsg({ ok: `Intercambio realizado: ${r.a.nombre} pasó a ${r.a.a} y ${r.b.nombre} a ${r.b.a} (${r.partidos_actualizados} partidos actualizados, mismos horarios).${r.fuera_preferencia.length ? ` ⚠️ ${r.fuera_preferencia.length} partido(s) quedaron fuera del horario preferido de alguna pareja: revisalos.` : ''}` }); onChange(); cargar(); }} />
      )}
      {!soloLectura && ['pendiente', 'zonas'].includes(estadoCat) && !['finalizado', 'cancelado'].includes(torneo.estado) && (
        <div className="card space-y-2">
          <div className="font-semibold text-sm flex items-center gap-2">
            {fx.zonas.length ? 'Rearmar zonas' : 'Armar zonas y fixture'}{(torneo.categorias || []).length > 1 && ` de ${divNombre(torneo, categoria)}`}
            <span className="badge-blue">{TIPO_TORNEO[torneo.tipo]?.label}</span>
          </div>
          <p className="text-xs text-muted-foreground">
            <strong>{fmtP.nombreFormato(torneo.formato)}</strong> · {fmtP.esZonaUnica(torneo)
              ? <>una sola zona con todas las parejas: todas contra todas, 1 punto por set ganado; el 1° y el 2° juegan la final</>
              : fmtP.esTodosContraTodos(torneo)
              ? <>zonas de 4 parejas (de 5 cuando sobran) por <strong>siembra en serpiente</strong></>
              : <>zonas de {torneo.parejas_por_zona} por <strong>siembra en serpiente</strong></>}: cada pareja suma los puntos de sus dos jugadores en el ranking de la liga y la categoría.
            Las mejores son cabezas de serie (1→Zona A, 2→Zona B…) y el resto se reparte ida y vuelta (N→1, 1→N…). Empates: más torneos jugados, más partidos ganados, inscripción más antigua.
            {' '}{fmtP.esZonaUnica(torneo) ? 'Al cargar el último partido se arma la final automáticamente.' : fmtP.esTodosContraTodos(torneo)
              ? 'Todos contra todos: cada pareja juega 3 partidos que suman. En las zonas de 5 se sortea una pareja que juega un partido compensatorio que solo suma para su rival.'
              : 'En zonas de 4 se juega 1v3 y 2v4; después ganador P1 vs perdedor P2 y ganador P2 vs perdedor P1.'}
            {' '}Cada partido se programa respetando canchas y horarios preferidos.
          </p>
          {zonasDeOtraModalidad && (
            <p className="text-xs rounded-lg border border-amber-500/40 bg-amber-500/10 text-amber-400 px-3 py-2" role="alert">
              Las zonas actuales se armaron con otra modalidad ({fmtP.esTodosContraTodos(torneo) ? 'cruces APA' : 'todos contra todos'}). Tocá <strong>Ver nueva distribución</strong> y confirmá para rearmarlas como <strong>{fmtP.nombreFormato(torneo.formato)}</strong>.
            </p>
          )}
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={incluirPend} onChange={e => setIncluirPend(e.target.checked)} /> Incluir parejas con pago pendiente</label>
          <button className="btn-primary text-sm" onClick={verPreview} disabled={cargandoPrev}>{cargandoPrev ? 'Calculando…' : fx.zonas.length ? 'Ver nueva distribución' : 'Generar zonas'}</button>
        </div>
      )}
      {preview && (
        <PreviewZonas preview={preview} torneo={torneo} onConfirmar={armarZonas} onRecalcular={verPreview} onCancelar={() => setPreview(null)} rearmar={fx.zonas.length > 0} />
      )}
      <Aviso>{msg.error}</Aviso><Aviso tipo="ok">{msg.ok}</Aviso>
      {reparto && (
        <div className="card text-xs space-y-1">
          <div className="font-semibold text-sm mb-1">Cabezas de serie y reparto (serpiente)</div>
          {reparto.map(z => (
            <div key={z.zona}><span className="font-medium">{z.zona}:</span> {z.parejas.map(p => `${p.cabeza_serie ? '🏆 ' : ''}#${p.siembra ?? p.numero} ${p.nombre || ''} (${p.puntos} pts)`).join(' · ')}</div>
          ))}
        </div>
      )}
      {sinProgramar > 0 && <Aviso>{sinProgramar} partidos sin cancha/horario asignado.</Aviso>}
      {reprogramando && (
        <ReprogramarModal svc={svc} torneo={torneo} partido={reprogramando} partidos={todos} permisos={permisos}
          onClose={() => setReprogramando(null)}
          onGuardado={(nueva) => { setReprogramando(null); setMsg({ ok: `Partido reprogramado: ${nueva}.` }); cargar(); onChange(); }} />
      )}
      {todos.length === 0 && <div className="card text-sm text-muted-foreground text-center py-6">Todavía no hay partidos.</div>}

      {todos.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex gap-1" role="tablist" aria-label="Vista de partidos">
            {[['zonas', 'Por zona'], ['dias', 'Por día y horario']].map(([k, l]) => (
              <button key={k} role="tab" aria-selected={vistaPartidos === k} onClick={() => setVistaPartidos(k)}
                className={`px-3 py-1.5 rounded-lg text-sm ${vistaPartidos === k ? 'bg-primary text-primary-foreground' : 'bg-muted'}`}>{l}</button>
            ))}
          </div>
          <button className="btn-outline text-sm ml-auto flex items-center gap-1.5"
            onClick={() => imprimirFixture({ torneo, fx, categoria: (torneo.categorias || []).length > 1 ? divNombre(torneo, categoria) : null })}>
            <Download className="w-4 h-4" /> Descargar PDF
          </button>
        </div>
      )}

      {vistaPartidos === 'dias' ? (
        <div className="space-y-2">
          <Cronograma partidos={todos} accionesDe={acciones} ordenZona={fmtP.esRelampago(torneo)} />
          {todos.map(p => editando?.id === p.id && <div key={p.id}>{editor(p)}</div>)}
        </div>
      ) : (
        <>
          {/* Zonas: grilla por zona con parejas numeradas y P1…Pn */}
          <div className="grid 2xl:grid-cols-2 gap-4 items-start">
            {fx.zonas.map(z => (
              <div key={z.zona_id} className="space-y-2">
                {z.zona4 && !soloLectura && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-muted-foreground">{z.nombre} · armado {z.zona4.modo === 'personalizado' ? 'personalizado' : 'clásico (1 vs 3 · 2 vs 4)'}</span>
                    <button type="button" className="btn-outline text-xs min-h-[40px]" onClick={() => setEnfrentando(z)}>Editar enfrentamientos</button>
                  </div>
                )}
                <ZonaGrilla zona={z} accionesDe={acciones} />
                {z.partidos.map(p => <div key={p.id}>{editor(p)}</div>)}
              </div>
            ))}
          </div>

          {/* Llave */}
          {llave.length > 0 && <h3 className="font-semibold pt-2">Llave</h3>}
          {llave.map(p => (
            <div key={p.id} className="space-y-2">
              <PartidoRow p={p} etiqueta={RONDA_LABEL[p.ronda]} acciones={acciones(p)} />
              {editor(p)}
            </div>
          ))}
        </>
      )}
    </div>
  );
}

/**
 * Vista previa de la siembra en serpiente: zonas con posición de ranking, pareja y puntos.
 * Confirmar guarda exactamente esta distribución (si cambió algo, el backend pide recalcular).
 */
/** Partidos que se juegan en una zona según la modalidad (lo mismo que arma el backend). */
function fixtureDeZona(torneo, n) {
  if (fmtP.esZonaUnica(torneo)) return { partidos: (n * (n - 1)) / 2, texto: `Zona Única · todas contra todas · ${(n * (n - 1)) / 2} partidos (${n - 1} por pareja) · final 1° vs 2°` };
  if (fmtP.esTodosContraTodos(torneo)) {
    if (n === 5) return { partidos: 8, texto: 'Todos contra todos equilibrado · 8 partidos (1 compensatorio por sorteo) · 3 que suman por pareja' };
    return { partidos: (n * (n - 1)) / 2, texto: `Todos contra todos · ${(n * (n - 1)) / 2} partidos · ${n - 1} por pareja` };
  }
  if (n === 4) return { partidos: 4, texto: 'Cruces APA · 1v3 · 2v4 · G1vP2 · G2vP1' };
  return { partidos: (n * (n - 1)) / 2, texto: `Todos contra todos · ${(n * (n - 1)) / 2} partidos` };
}

function PreviewZonas({ preview, torneo, onConfirmar, onRecalcular, onCancelar, rearmar }) {
  const [enviando, setEnviando] = useState(false);
  const confirmar = async () => {
    if (rearmar && !confirm('Se borran las zonas y partidos actuales de esta categoría y se arman con esta distribución. ¿Continuar?')) return;
    setEnviando(true);
    try { await onConfirmar(); } finally { setEnviando(false); }
  };
  return (
    <div className="card space-y-3 border-primary/40">
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto">
          <div className="font-semibold text-sm">Vista previa · {preview.cantidad_zonas} zonas ({preview.zonas.map(z => z.parejas.length).join('+')}) · {preview.parejas} parejas · Ranking Anual {preview.ranking?.temporada} + serpiente</div>
          <div className="text-xs text-primary font-medium">{preview.modalidad || fmtP.nombreFormato(torneo.formato)}</div>
        </div>
        <button className="btn-ghost text-sm" onClick={onRecalcular} title="Vuelve a leer el ranking anual y rearma la serpiente"><RefreshCw className="w-4 h-4" /> Recalcular siembra</button>
      </div>
      <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-3">
        {preview.zonas.map(z => (
          <div key={z.zona} className="rounded-xl border border-border overflow-hidden">
            <div className="px-3 py-2 bg-muted/50">
              <div className="font-semibold text-sm">{z.zona} · {z.parejas.length} parejas</div>
              <div className="text-[11px] text-muted-foreground">{fixtureDeZona(torneo, z.parejas.length).texto}</div>
            </div>
            <ul className="divide-y divide-border text-sm">
              {z.parejas.map(p => (
                <li key={p.id} className="px-3 py-2 flex items-center gap-2">
                  <span className="text-[11px] font-mono text-muted-foreground w-7 shrink-0" title="Posición en el ranking">#{p.siembra}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{p.nombre}</span>
                    {p.jugadores?.length > 0 && <span className="block text-[11px] text-muted-foreground truncate">{p.jugadores.map(j => `${j.nombre} ${j.puntos}`).join(' + ')}</span>}
                    {p.cabeza_serie && <span className="text-[11px] text-primary font-medium">🏆 Cabeza de serie · Seed #{p.siembra}</span>}
                  </span>
                  <span className="font-semibold shrink-0">{p.puntos_totales} pts</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      {preview.todos_contra_todos?.aviso && <p className="text-xs text-amber-400" role="alert">{preview.todos_contra_todos.aviso}</p>}
      <p className="text-[11px] text-muted-foreground">Al confirmar se guardan las zonas, se programan los partidos ({preview.zonas.reduce((a, z) => a + fixtureDeZona(torneo, z.parejas.length).partidos, 0)} en total) y se avisa a los jugadores. Si alguien se inscribe o se da de baja antes, se recalcula la distribución.</p>
      <div className="flex flex-wrap gap-2">
        <button className="btn-primary text-sm" onClick={confirmar} disabled={enviando}><Check className="w-4 h-4" /> {enviando ? 'Armando…' : 'Confirmar y armar zonas'}</button>
        <button className="btn-outline text-sm" onClick={onCancelar}>Cancelar</button>
      </div>
    </div>
  );
}

// ── Llave ─────────────────────────────────────────────────────
function LlaveSeccion({ svc, torneo, onChange, categoria, permisos = {} }) {
  const soloLectura = useContext(SoloLectura);
  const { isGeneralAdmin } = useAuth();
  const [borrando, setBorrando] = useState(false);
  const [reprogramando, setReprogramando] = useState(null);   // partido de la llave en el modal
  const [fx, setFx] = useState(null);
  const [msg, setMsg] = useState({});
  const [empate, setEmpate] = useState(null);
  const [edit, setEdit] = useState(null);   // "Editar llave": { version, ronda, actual: {id: [pareja1, pareja2]}, sel }
  const [guardandoEdit, setGuardandoEdit] = useState(false);
  const cargar = useCallback(() => svc.fixture(torneo.id, categoria).then(setFx).catch(() => {}), [svc, torneo.id, categoria]);
  useEffect(() => { cargar(); }, [cargar, torneo.estado]);
  // Actualización automática (resultados cargados desde otro dispositivo) mientras se juega
  useEffect(() => {
    if (!['zonas', 'llaves'].includes(torneo.estado)) return undefined;
    const t = setInterval(() => { if (!document.hidden && !reprogramando && !edit) cargar(); }, 30000);
    return () => clearInterval(t);
  }, [cargar, torneo.estado, reprogramando, edit]);
  if (!fx) return <Loader />;

  const generar = async (forzar, ordenTerceros = null) => {
    if (forzar && !ordenTerceros && !confirm('Faltan resultados de zona. ¿Generar la llave con las posiciones actuales?')) return;
    try {
      const r = await svc.generarLlave(torneo.id, { forzar, categoria_id: categoria, ...(ordenTerceros && { orden_terceros: ordenTerceros }) });
      setMsg({ ok: `Llave de ${r.tam} con ${r.clasificados} clasificados (${r.byes} byes a los mejores).` });
      setEmpate(null);
      onChange(); cargar();
    } catch (e) {
      // Empate absoluto entre terceros: lo resuelve el organizador (queda registrado)
      if (e?.codigo === 'EMPATE_TERCEROS' && e.empatados?.length) setEmpate({ forzar, lista: e.empatados });
      setMsg({ error: errMsg(e) });
    }
  };
  // ── Editar llave: intercambio de parejas de la primera ronda (se guarda todo junto) ──
  const ed = fx.llave_edicion;
  const primera = ed ? (fx.llave.find(r => r.ronda === ed.ronda)?.partidos || []) : [];
  const puedeEditarLlave = !soloLectura && ed?.editable && !['finalizado', 'cancelado'].includes(torneo.estado);
  const editarLlave = () => {
    setMsg({});
    setEdit({ version: ed.version, ronda: ed.ronda, sel: null, actual: Object.fromEntries(primera.map(p => [p.id, [p.pareja1 || null, p.pareja2 || null]])) });
  };
  const elegirPareja = (p, l) => setEdit(e => {
    if (!e.sel) return { ...e, sel: { id: p.id, l } };
    if (e.sel.id === p.id && e.sel.l === l) return { ...e, sel: null };
    const actual = Object.fromEntries(Object.entries(e.actual).map(([k, v]) => [k, [...v]]));
    const a = actual[e.sel.id][e.sel.l - 1];
    actual[e.sel.id][e.sel.l - 1] = actual[p.id][l - 1];
    actual[p.id][l - 1] = a;
    return { ...e, actual, sel: null };
  });
  const cambiados = new Set();
  const partidosCambiados = [];
  if (edit) {
    for (const p of primera) {
      const [a, b] = edit.actual[p.id] || [];
      const c1 = (a?.id ?? null) !== (p.pareja1?.id ?? null), c2 = (b?.id ?? null) !== (p.pareja2?.id ?? null);
      if (c1) cambiados.add(`${p.id}:1`);
      if (c2) cambiados.add(`${p.id}:2`);
      if (c1 || c2) partidosCambiados.push({ id: p.id, pareja1_id: a?.id ?? null, pareja2_id: b?.id ?? null });
    }
  }
  // Vista con los cambios pendientes (la pareja de un BYE también se ve en su lugar de la ronda siguiente)
  const llaveVista = !edit ? fx.llave : fx.llave.map(r => ({
    ...r,
    partidos: r.partidos.map(p => {
      if (r.ronda === edit.ronda) { const [a, b] = edit.actual[p.id] || [p.pareja1, p.pareja2]; return { ...p, pareja1: a, pareja2: b }; }
      const bye = primera.find(x => x.es_bye && x.siguiente_partido_id === p.id && cambiados.has(`${x.id}:${x.pareja1 ? 1 : 2}`));
      if (!bye) return p;
      const [a, b] = edit.actual[bye.id];
      return { ...p, [`pareja${bye.siguiente_slot}`]: a || b };
    }),
  }));
  const guardarLlave = async () => {
    if (!partidosCambiados.length) return setMsg({ error: 'No hiciste ningún intercambio.' });
    if (!window.confirm(`¿Guardar la nueva distribución de ${fx.llave.find(r => r.ronda === edit.ronda)?.nombre || edit.ronda}?\n\n${partidosCambiados.length} partido(s) cambian de pareja. Día, hora y cancha se conservan.`)) return;
    setGuardandoEdit(true); setMsg({});
    try {
      const r = await svc.reorganizarLlave(torneo.id, { version: edit.version, partidos: partidosCambiados });
      setEdit(null);
      setMsg({ ok: `Llave actualizada: ${r.reorganizacion.partidos_actualizados} partido(s) con parejas nuevas.` });
      await cargar(); onChange();
    } catch (e) {
      if (e?.codigo === 'CONFLICTO') { setEdit(null); cargar(); }
      setMsg({ error: errMsg(e) });
    } finally { setGuardandoEdit(false); }
  };

  const zonasCompletas = fx.zonas.length > 0 && fx.zonas.every(z => z.completa);
  const tc = fx.categorias?.find(c => claveDivision(c) === fx.division);
  const estadoCat = tc?.estado;

  return (
    <div className="space-y-4">
      {fx.clasificacion && <ResumenClasificacion c={fx.clasificacion} />}
      {empate && !soloLectura && (
        <DesempateTerceros lista={empate.lista} onCancelar={() => setEmpate(null)} onConfirmar={(orden) => generar(empate.forzar, orden)} />
      )}
      {!soloLectura && ['pendiente', 'zonas'].includes(estadoCat) && (
        <InicioLlave svc={svc} torneo={torneo} tc={tc} prevista={fx.llave_prevista} onGuardado={(m) => { setMsg({ ok: m }); cargar(); }} onError={(m) => setMsg({ error: m })} />
      )}
      {!soloLectura && estadoCat === 'zonas' && (
        <div className="card flex flex-wrap items-center gap-3">
          <p className="text-sm flex-1">
            {zonasCompletas ? 'Todas las zonas terminaron.' : 'La llave se arma sola al cargar el último resultado de zona.'} Clasifican {torneo.clasifican_por_zona} por zona;
            los cruces son fijos por zona y posición (ver la llave de referencia); si no se completa el cuadro, los primeros de zona reciben BYE.
          </p>
          <button className="btn-primary text-sm" onClick={() => generar(!zonasCompletas)}>Generar llave{zonasCompletas ? '' : ' (forzar)'}</button>
        </div>
      )}
      {isGeneralAdmin && fx.llave.length > 0 && (
        <div className="card flex flex-wrap items-center gap-3 border-red-500/40">
          <p className="text-sm flex-1">
            <strong>Administrador General:</strong> borrar la llave de {fx.categorias?.length > 1 ? `la ${tc?.nombre || 'categoría'}` : 'este torneo'} elimina sus partidos y resultados de fase final.
            Las zonas y sus resultados se conservan y la llave se puede volver a generar.
            {tc?.puntos_asignados && ' No disponible: la categoría ya asignó puntos al ranking anual.'}
          </p>
          <button className="btn-outline text-sm !text-red-400 !border-red-500/50" disabled={borrando || tc?.puntos_asignados} onClick={async () => {
            const jugados = fx.llave.flatMap(r => r.partidos).filter(p => !p.es_bye && p.resultado).length;
            if (!window.confirm(`¿Borrar la llave${fx.categorias?.length > 1 ? ` de ${tc?.nombre}` : ''}?${jugados ? `\n\nSe perderán ${jugados} resultado(s) ya cargado(s).` : ''}\n\nEsta acción no se puede deshacer.`)) return;
            setBorrando(true); setMsg({});
            try {
              const r = await svc.borrarLlave(torneo.id, fx.division);
              setMsg({ ok: `Llave borrada (${r.partidos_borrados} partido(s)${r.resultados_borrados ? `, ${r.resultados_borrados} resultado(s)` : ''}). Podés volver a generarla.` });
              cargar(); onChange();
            } catch (e) { setMsg({ error: errMsg(e) }); } finally { setBorrando(false); }
          }}>{borrando ? 'Borrando…' : 'Borrar llave'}</button>
        </div>
      )}
      <Aviso>{msg.error}</Aviso><Aviso tipo="ok">{msg.ok}</Aviso>
      {puedeEditarLlave && !edit && (
        <div className="flex justify-end">
          <button type="button" className="btn-outline text-sm flex items-center gap-1.5" onClick={editarLlave}><Shuffle className="w-4 h-4" /> Editar llave</button>
        </div>
      )}
      {edit && (
        <div className="card border-primary/60 bg-primary/5 space-y-3 sticky top-2 z-10">
          <div className="text-sm">
            <strong className="text-primary">Modo edición</strong> · {fx.llave.find(r => r.ronda === edit.ronda)?.nombre || edit.ronda}:
            {edit.sel ? ' tocá otra pareja de esta ronda para intercambiarlas (o la misma para deseleccionar).' : ' tocá una pareja y después otra para intercambiar sus lugares.'}
            <span className="block text-xs text-muted-foreground mt-1">Las rondas siguientes no se editan. Día, hora y cancha de cada partido se conservan.</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className={`text-xs flex-1 ${partidosCambiados.length ? 'text-amber-400 font-medium' : 'text-muted-foreground'}`}>
              {partidosCambiados.length ? `${partidosCambiados.length} partido(s) con cambios sin guardar` : 'Sin cambios'}
            </span>
            <button type="button" className="btn-ghost text-sm" disabled={guardandoEdit} onClick={() => { setEdit(null); setMsg({}); }}>Cancelar edición</button>
            <button type="button" className="btn-primary text-sm" disabled={guardandoEdit || !partidosCambiados.length} onClick={guardarLlave}>{guardandoEdit ? 'Guardando…' : 'Guardar cambios'}</button>
          </div>
        </div>
      )}
      <Bracket llave={llaveVista} campeonId={fx.campeon} prevista={fx.llave_prevista}
        edicion={edit ? { ronda: edit.ronda, seleccion: edit.sel, cambiados, bloqueados: ed?.bloqueados || {}, onElegir: elegirPareja } : undefined}
        onReprogramar={!edit && permisos['tournament.match.reschedule'] !== false && !['finalizado', 'cancelado'].includes(torneo.estado) ? setReprogramando : undefined} />
      {reprogramando && (
        <ReprogramarModal svc={svc} torneo={torneo} partido={reprogramando} permisos={permisos} categoria={fx.division}
          partidos={[...fx.zonas.flatMap(z => z.partidos), ...fx.llave.flatMap(r => r.partidos), ...(fx.llave_prevista?.rondas || []).flatMap(r => r.partidos).filter(p => p.fecha)]}
          onClose={() => setReprogramando(null)}
          onGuardado={(nueva) => { setReprogramando(null); setMsg({ ok: `Partido reprogramado: ${nueva}.` }); cargar(); onChange(); }} />
      )}
    </div>
  );
}

/**
 * Inicio de la llave (por categoría): según la cantidad de parejas se informa en qué ronda
 * empieza (ej. 12 parejas → 4 zonas → cuartos). Se elige día y hora de inicio y, aparte,
 * de semifinales y final (por defecto el ÚLTIMO día del torneo). Al guardar se simulan los
 * horarios de cada partido con la disponibilidad de canchas y las demás categorías.
 */
function InicioLlave({ svc, torneo, tc, prevista, onGuardado, onError }) {
  const [v, setV] = useState({
    fecha: tc?.llave_inicio_fecha || '', hora: tc?.llave_inicio_hora || '',
    semis_fecha: tc?.semis_fecha || '', semis_hora: tc?.semis_hora || '',
    final_fecha: tc?.final_fecha || '', final_hora: tc?.final_hora || '',
  });
  const [guardando, setGuardando] = useState(false);
  const set = (k, x) => setV(o => ({ ...o, [k]: x }));
  const dias = diasTorneo(torneo.fecha_inicio, torneo.fecha_fin);
  const ultimo = dias.at(-1);
  const guardar = async (cambios = v) => {
    for (const [f, h, l] of [['fecha', 'hora', 'inicio'], ['semis_fecha', 'semis_hora', 'semifinales'], ['final_fecha', 'final_hora', 'final']]) {
      if (Boolean(cambios[f]) !== Boolean(cambios[h])) return onError(`Completá día y hora de ${l} (o dejá los dos vacíos).`);
    }
    setGuardando(true);
    try {
      const body = Object.fromEntries(Object.entries(cambios).map(([k, x]) => [k, x || null]));
      await svc.inicioLlave(torneo.id, claveDivision(tc), body);
      onGuardado(cambios.fecha ? `Llave desde el ${fechaCorta(cambios.fecha)} a las ${cambios.hora} hs: se simularon los horarios de cada partido.` : 'Guardado: la llave empieza al terminar la fase de zonas.');
    } catch (e) { onError(errMsg(e)); } finally { setGuardando(false); }
  };
  const fila = (titulo, kf, kh, ayuda) => (
    <div className="grid grid-cols-[7rem_1fr_auto] sm:grid-cols-[9rem_auto_auto_1fr] items-end gap-2">
      <span className="text-sm font-medium pb-2">{titulo}</span>
      <label className="text-xs text-muted-foreground">Día
        <select className="input text-sm !w-auto" value={v[kf]} onChange={e => set(kf, e.target.value)}>
          <option value="">{ayuda}</option>
          {dias.map(d => <option key={d} value={d}>{fechaCorta(d)}</option>)}
        </select></label>
      <label className="text-xs text-muted-foreground">Hora
        <input className="input text-sm !w-auto" type="time" step="900" value={v[kh]} onChange={e => set(kh, e.target.value)} /></label>
    </div>
  );
  return (
    <div className="card space-y-3">
      <div className="font-semibold text-sm">Inicio de la llave</div>
      {prevista && (
        <p className="text-sm text-muted-foreground">
          Con {prevista.zonas} zona(s){prevista.estimada ? ' (estimadas con las parejas inscriptas)' : ''} y {Math.min(torneo.clasifican_por_zona, torneo.parejas_por_zona)} clasificado(s) por zona,
          la llave empieza en <strong className="text-foreground">{RONDA_LABEL[prevista.ronda]}</strong> ({prevista.clasificados} parejas{prevista.byes ? `, ${prevista.byes} BYE` : ''}).
        </p>
      )}
      <div className="space-y-2">
        {fila(`Inicio (${prevista ? RONDA_LABEL[prevista.ronda] : 'llave'})`, 'fecha', 'hora', 'Al terminar las zonas')}
        {(!prevista || prevista.ronda !== 'final') && fila('Semifinales', 'semis_fecha', 'semis_hora', `Último día (${fechaCorta(ultimo)})`)}
        {fila('Final', 'final_fecha', 'final_hora', `Último día (${fechaCorta(ultimo)})`)}
      </div>
      <div className="flex flex-wrap gap-2">
        <button className="btn-primary text-sm" disabled={guardando} onClick={() => guardar()}>{guardando ? 'Simulando…' : 'Guardar y simular horarios'}</button>
        <button className="btn-ghost text-sm" disabled={guardando} onClick={() => { const vacio = { fecha: '', hora: '', semis_fecha: '', semis_hora: '', final_fecha: '', final_hora: '' }; setV(vacio); guardar(vacio); }}>Volver a los valores por defecto</button>
      </div>
      <p className="text-[11px] text-muted-foreground">
        Por defecto las semifinales y la final se juegan el último día del torneo. La simulación usa las canchas cedidas al torneo, sus franjas, las reservas y los partidos de todas las categorías.
        Al generar la llave se respetan estos horarios y después cada partido se puede reprogramar.
      </p>
    </div>
  );
}

// ── Posiciones ────────────────────────────────────────────────
function PosicionesSeccion({ svc, torneo, categoria, admin: adminProp }) {
  const admin = adminProp && !useContext(SoloLectura);   // modificar puntaje: solo con permiso de modificación
  const [fx, setFx] = useState(null);
  const [ranking, setRanking] = useState(null);
  const [vista, setVista] = useState('zonas');
  const [editando, setEditando] = useState(null);   // fila del jugador
  const [toast, setToast] = useState(null);
  const [sorteo, setSorteo] = useState(null);   // zona con empate a definir (Zona Única)
  const avisar = (tipo, msg) => { setToast({ tipo, msg }); setTimeout(() => setToast(null), 3500); };
  const cargarRanking = useCallback(() => svc.ranking(torneo.id, categoria).then(setRanking).catch(() => setRanking([])), [svc, torneo.id, categoria]);
  useEffect(() => {
    svc.fixture(torneo.id, categoria).then(setFx).catch(() => {});
    cargarRanking();
  }, [svc, torneo.id, categoria, cargarRanking]);
  if (!fx) return <Loader />;
  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        {[['zonas', 'Por zona (parejas)'], ['jugadores', 'Por jugador']].map(([k, l]) => (
          <button key={k} onClick={() => setVista(k)} className={`px-3 py-1.5 rounded-lg text-sm ${vista === k ? 'bg-primary text-primary-foreground' : 'bg-muted'}`}>{l}</button>
        ))}
      </div>
      {vista === 'zonas'
        ? (fx.zonas.length ? <div className={`grid gap-4 ${fx.zonas.length > 1 ? 'lg:grid-cols-2' : ''}`}>{fx.zonas.map(z => <TablaZona key={z.zona_id} zona={z} mostrarRanking={torneo.tipo === 'anual'} onDesempate={admin ? setSorteo : undefined} />)}</div>
          : <p className="text-sm text-muted-foreground">Todavía no hay zonas.</p>)
        : <RankingJugadores filas={ranking} onEditar={admin ? setEditando : undefined} />}
      {sorteo && (
        <SorteoModal zona={sorteo} onClose={() => setSorteo(null)}
          onGuardar={async (orden) => {
            const r = await svc.desempate(torneo.id, sorteo.zona_id, orden);
            setSorteo(null);
            setFx(await svc.fixture(torneo.id, categoria));
            avisar(r.llave?.error ? 'error' : 'ok', r.llave?.error ? r.llave.error : r.llave ? 'Sorteo guardado: se armó la final con los 2 primeros.' : 'Sorteo guardado.');
          }} />
      )}
      {editando && (
        <PuntajeModal fila={editando} torneo={torneo} onClose={() => setEditando(null)}
          onGuardar={async (d) => {
            const r = await svc.setPuntaje(torneo.id, editando.jugador_id, d);
            setRanking(r.ranking);   // tabla al día sin recargar la página
            setEditando(null);
            avisar('ok', `Puntaje de ${r.jugador.jugador} actualizado: ${r.jugador.puntos} pts (posición ${r.jugador.posicion}).`);
          }} />
      )}
      {toast && <div className={`fixed bottom-6 right-6 z-[60] px-5 py-3 rounded-xl shadow-xl text-sm font-medium text-white ${toast.tipo === 'ok' ? 'bg-green-600' : 'bg-red-600'}`} role="status">{toast.msg}</div>}
    </div>
  );
}

/**
 * Modal "Modificar puntaje": jugador, categoría, torneo, puntaje actual y nuevo (entero ≥ 0),
 * motivo opcional, confirmación antes de guardar y opción de volver al cálculo automático.
 */
function PuntajeModal({ fila, torneo, onClose, onGuardar }) {
  const [valor, setValor] = useState(String(fila.puntos ?? 0));
  const [motivo, setMotivo] = useState('');
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  useEffect(() => {
    const esc = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  const n = Number(valor);
  const invalido = valor.trim() === '' || !Number.isInteger(n) || n < 0;
  const guardar = async (automatico = false) => {
    setError('');
    if (!automatico && invalido) return setError('Ingresá un número entero mayor o igual a 0.');
    const texto = automatico
      ? `¿Volver al puntaje calculado por los partidos (${fila.puntos_calculados ?? 0} pts) para ${fila.jugador}?`
      : `¿Cambiar el puntaje de ${fila.jugador} de ${fila.puntos ?? 0} a ${n} puntos?`;
    if (!window.confirm(texto)) return;
    setGuardando(true);
    try { await onGuardar({ puntaje: automatico ? null : n, motivo: motivo.trim() || undefined }); }
    catch (e) { setError(errMsg(e)); } finally { setGuardando(false); }
  };
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4" role="dialog" aria-modal="true" aria-labelledby="puntaje-titulo">
      <div className="absolute inset-0 bg-black/60" onClick={onClose} />
      <form onSubmit={e => { e.preventDefault(); guardar(); }} className="relative z-10 w-full sm:max-w-md bg-card text-foreground border border-border rounded-t-2xl sm:rounded-2xl shadow-2xl p-5 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <h3 id="puntaje-titulo" className="font-semibold flex items-center gap-2"><Pencil className="w-4 h-4 text-primary" /> Modificar puntaje</h3>
          <button type="button" className="p-1 rounded hover:bg-muted" onClick={onClose} aria-label="Cerrar"><X className="w-5 h-5" /></button>
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          <dt className="text-muted-foreground">Jugador</dt><dd className="font-medium">{fila.jugador}</dd>
          <dt className="text-muted-foreground">Categoría</dt><dd>{fila.categoria_id ? divNombre(torneo, `${fila.categoria_id}:${fila.genero || torneo.genero}`) : catsTexto(torneo)}{fila.categoria ? ` · juega ${catLabel(fila.categoria)}` : ''}</dd>
          <dt className="text-muted-foreground">Torneo</dt><dd>{torneo.nombre}</dd>
          <dt className="text-muted-foreground">Puntaje actual</dt>
          <dd><strong>{fila.puntos ?? 0}</strong>{fila.manual && <span className="text-xs text-muted-foreground"> (manual · por partidos: {fila.puntos_calculados ?? 0})</span>}</dd>
        </dl>
        <label className="block text-sm">
          <span className="text-xs text-muted-foreground">Nuevo puntaje</span>
          <input className="input text-lg" type="number" inputMode="numeric" min="0" step="1" value={valor} autoFocus
            onChange={e => setValor(e.target.value.replace(/[^\d]/g, ''))} aria-invalid={invalido} />
        </label>
        <label className="block text-sm">
          <span className="text-xs text-muted-foreground">Motivo (opcional)</span>
          <input className="input" maxLength={255} value={motivo} onChange={e => setMotivo(e.target.value)} placeholder="Ej.: corrección de planilla" />
        </label>
        {error && <p className="text-sm text-red-400" role="alert">{error}</p>}
        <div className="flex flex-wrap gap-2 justify-end">
          {fila.manual && <button type="button" className="btn-ghost text-sm mr-auto" disabled={guardando} onClick={() => guardar(true)}>Volver al automático</button>}
          <button type="button" className="btn-outline text-sm" onClick={onClose}>Cancelar</button>
          <button className="btn-primary text-sm" disabled={guardando || invalido}>{guardando ? 'Guardando…' : 'Guardar'}</button>
        </div>
      </form>
    </div>
  );
}

// ── Comunicación ──────────────────────────────────────────────
function ComunicacionSeccion({ svc, torneo }) {
  const [canal, setCanal] = useState(null);
  const [mensaje, setMensaje] = useState('');
  const [dest, setDest] = useState('todos');
  const [msg, setMsg] = useState({});
  const [enviando, setEnviando] = useState(false);
  const [manual, setManual] = useState(null);   // { titulo, texto, destinatarios } — modo WhatsApp del dispositivo
  useEffect(() => { svc.canal(torneo.id).then(setCanal).catch(() => {}); }, [svc, torneo.id]);
  const esManual = canal?.modo === 'manual';

  const correr = async (fn) => {
    setEnviando(true); setMsg({});
    try { setMsg({ ok: await fn() }); } catch (e) { setMsg({ error: errMsg(e) }); } finally { setEnviando(false); }
  };

  if (esManual) return (
    <div className="space-y-4 max-w-2xl">
      <div className="card text-sm flex items-start gap-2">
        <MessageCircle className="w-4 h-4 text-primary shrink-0 mt-0.5" />
        <span>Los torneos se comunican <strong>desde el WhatsApp de este dispositivo</strong>. El sistema arma los mensajes y vos los enviás: no se usa el número del club ni el chatbot, y no hay avisos automáticos.</span>
      </div>

      <div className="card space-y-2">
        <div className="font-semibold text-sm">Próximos partidos</div>
        <p className="text-xs text-muted-foreground">Genera el aviso del próximo partido de cada pareja para enviarlo jugador por jugador.</p>
        <button className="btn-outline text-sm flex items-center gap-2" disabled={enviando}
          onClick={() => correr(async () => {
            const r = await svc.proximos(torneo.id);
            setManual(r.destinatarios?.length ? { titulo: 'Próximos partidos', destinatarios: r.destinatarios } : null);
            return r.destinatarios?.length ? `${r.destinatarios.length} mensaje(s) listos para ${r.parejas} parejas.` : 'No hay partidos programados con jugadores para avisar.';
          })}>
          <RefreshCw className="w-4 h-4" /> Generar avisos de próximos partidos
        </button>
      </div>

      <div className="card space-y-3">
        <div className="font-semibold text-sm">Mensaje a jugadores</div>
        <select className="input text-sm" value={dest} onChange={e => setDest(e.target.value)}>
          <option value="todos">Todas las parejas inscriptas</option>
          <option value="pagados">Solo con pago confirmado</option>
          <option value="pendientes">Solo con pago pendiente</option>
        </select>
        <textarea className="input min-h-[110px]" maxLength={1000} placeholder="Ej: Por lluvia, los partidos de hoy pasan a las canchas techadas." value={mensaje} onChange={e => setMensaje(e.target.value)} />
        <button className="btn-primary text-sm flex items-center gap-2" disabled={enviando || mensaje.trim().length < 3}
          onClick={() => correr(async () => {
            const r = await svc.difundir(torneo.id, { mensaje, destinatarios: dest });
            setManual({ titulo: torneo.nombre, texto: r.texto, destinatarios: r.destinatarios || [] });
            return `Mensaje generado para ${r.parejas} parejas (${(r.destinatarios || []).length} jugadores con WhatsApp).`;
          })}>
          <Send className="w-4 h-4" /> {enviando ? 'Generando…' : 'Generar mensaje'}
        </button>
      </div>
      <Aviso>{msg.error}</Aviso><Aviso tipo="ok">{msg.ok}</Aviso>

      {manual && (
        <div className="card space-y-2">
          <div className="flex items-center justify-between">
            <div className="font-semibold text-sm">{manual.titulo}</div>
            <button className="text-xs text-muted-foreground hover:text-foreground" onClick={() => setManual(null)}>Cerrar</button>
          </div>
          <CompartirMensaje texto={manual.texto || manual.destinatarios[0]?.texto || ''} editable={Boolean(manual.texto)} titulo={manual.titulo}
            destinatarios={manual.destinatarios} ayuda="Tocá cada jugador para abrir su chat en el WhatsApp de este dispositivo." />
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-4 max-w-2xl">
      <div className="card text-sm flex items-center gap-2">
        <MessageCircle className="w-4 h-4 text-primary" />
        Canal: <strong>{canal ? (canal.proveedor === 'baileys' ? 'WhatsApp Web (Baileys)' : 'WhatsApp Business (Meta)') : '…'}</strong>
        {canal && <span className={canal.conectado ? 'badge-green' : 'badge-red'} title={canal.modulo_autorizado === false ? 'Habilitalo en Configuración → WhatsApp → Módulos autorizados' : undefined}>{canal.conectado ? 'Conectado' : canal.modulo_autorizado === false ? 'WhatsApp no habilitado para Torneos' : 'Sin conectar'}</span>}
        <span className="text-xs text-muted-foreground ml-auto">Lo configura el administrador de la plataforma</span>
      </div>

      <div className="card space-y-2">
        <div className="font-semibold text-sm">Avisos automáticos</div>
        <p className="text-xs text-muted-foreground">
          Se envían solos: confirmación de inscripción y de pago (con ticket QR), próximos partidos al armar el fixture o reprogramar,
          resultados, felicitaciones a finalistas y campeones y agradecimiento a los eliminados.
        </p>
        <button className="btn-outline text-sm flex items-center gap-2" disabled={enviando}
          onClick={() => correr(async () => { const r = await svc.proximos(torneo.id); return `Próximo partido enviado a ${r.parejas} parejas (${r.mensajes} mensajes).`; })}>
          <RefreshCw className="w-4 h-4" /> Reenviar próximos partidos
        </button>
      </div>

      <div className="card space-y-3">
        <div className="font-semibold text-sm">Mensaje a jugadores</div>
        <select className="input text-sm" value={dest} onChange={e => setDest(e.target.value)}>
          <option value="todos">Todas las parejas inscriptas</option>
          <option value="pagados">Solo con pago confirmado</option>
          <option value="pendientes">Solo con pago pendiente</option>
        </select>
        <textarea className="input min-h-[110px]" maxLength={1000} placeholder="Ej: Por lluvia, los partidos de hoy pasan a las canchas techadas." value={mensaje} onChange={e => setMensaje(e.target.value)} />
        <button className="btn-primary text-sm flex items-center gap-2" disabled={enviando || mensaje.trim().length < 3}
          onClick={() => correr(async () => {
            const r = await svc.difundir(torneo.id, { mensaje, destinatarios: dest });
            setMensaje('');
            return `Enviado: ${r.enviados} mensajes a ${r.parejas} parejas${r.fallidos ? ` · ${r.fallidos} fallidos (${r.errores.join('; ')})` : ''}.`;
          })}>
          <Send className="w-4 h-4" /> {enviando ? 'Enviando…' : 'Enviar'}
        </button>
      </div>
      <Aviso>{msg.error}</Aviso><Aviso tipo="ok">{msg.ok}</Aviso>
    </div>
  );
}

/** Clasificación a la llave con las posiciones actuales (terceros candidatos y quiénes entran). */
function ResumenClasificacion({ c }) {
  const RONDA = { 2: 'Final', 4: 'Semifinales', 8: 'Cuartos de final', 16: 'Octavos de final', 32: '16avos de final' };
  return (
    <div className="card text-sm space-y-2">
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        <span className="font-semibold">Clasificación a la llave</span>
        <span className="text-muted-foreground">{c.por_posicion} por posición + {c.adicionales} adicionales = <strong className="text-foreground">{c.total}</strong> · {RONDA[c.llave] || '—'}{c.byes ? ` (${c.byes} pase/s directo/s)` : ''}</span>
      </div>
      {c.aviso && <p className="text-[11px] text-amber-500">{c.aviso}</p>}
      {c.terceros?.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-xs min-w-[320px]">
            <thead><tr className="text-muted-foreground text-left"><th className="py-1">Tercero</th><th>Zona</th><th className="text-right">PJ</th><th className="text-right">Pts</th><th className="text-right">DS</th><th className="text-right">DG</th><th className="text-right">Estado</th></tr></thead>
            <tbody>{c.terceros.map(r => (
              <tr key={r.pareja_id} className="border-t border-border">
                <td className="py-1 pr-2">{r.pareja}</td><td>{r.zona}</td><td className="text-right">{r.pj}</td><td className="text-right">{r.puntos}</td><td className="text-right">{r.dif_sets}</td><td className="text-right">{r.dif_games}</td>
                <td className={`text-right ${r.clasifica ? 'text-primary' : 'text-muted-foreground'}`}>{c.empate?.includes(r.pareja_id) ? 'Empate' : r.clasifica ? 'Clasifica' : '—'}</td>
              </tr>))}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** Desempate manual entre terceros empatados en todo: el organizador define el orden (queda registrado). */
function DesempateTerceros({ lista, onConfirmar, onCancelar }) {
  const [orden, setOrden] = useState(lista);
  const mover = (i, d) => setOrden(o => { const x = [...o]; [x[i], x[i + d]] = [x[i + d], x[i]]; return x; });
  return (
    <div className="card border-amber-500/40 space-y-2 text-sm">
      <div className="font-semibold">Empate absoluto entre terceros</div>
      <p className="text-xs text-muted-foreground">Ordená a las parejas empatadas (la primera queda mejor ubicada). La decisión queda registrada con tu usuario.</p>
      <ol className="space-y-1">
        {orden.map((r, i) => (
          <li key={r.pareja_id} className="flex items-center gap-2 min-h-[44px] rounded-lg border border-border px-2">
            <span className="w-5 text-muted-foreground">{i + 1}.</span>
            <span className="flex-1 min-w-0 truncate">{r.pareja} <span className="text-muted-foreground">· {r.zona}</span></span>
            <button type="button" className="btn-outline !px-2 !py-1 text-xs" disabled={i === 0} onClick={() => mover(i, -1)} aria-label="Subir">↑</button>
            <button type="button" className="btn-outline !px-2 !py-1 text-xs" disabled={i === orden.length - 1} onClick={() => mover(i, 1)} aria-label="Bajar">↓</button>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-primary text-sm" onClick={() => onConfirmar(orden.map(r => r.pareja_id))}>Confirmar desempate y generar la llave</button>
        <button type="button" className="btn-outline text-sm" onClick={onCancelar}>Cancelar</button>
      </div>
    </div>
  );
}

/**
 * Duración de los partidos con el fixture armado (hasta que empiece el torneo). "Revisar" pide al backend los nuevos
 * horarios y los conflictos (sin guardar); "Confirmar" reprograma. El backend decide si el torneo ya empezó.
 */
function DuracionPanel({ svc, torneo, onGuardado }) {
  const [dur, setDur] = useState(torneo.duracion_partido);
  const [previa, setPrevia] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const min = fmtP.esRelampago(torneo) ? 10 : 30;
  const revisar = async () => {
    setError(''); setPrevia(null);
    if (!(Number.isInteger(Number(dur)) && Number(dur) >= min && Number(dur) <= 180)) return setError(`Ingresá entre ${min} y 180 minutos.`);
    setBusy(true);
    try { setPrevia(await svc.cambiarDuracion(torneo.id, { duracion_partido: Number(dur) })); } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  };
  const confirmar = async () => {
    setBusy(true); setError('');
    try { const r = await svc.cambiarDuracion(torneo.id, { duracion_partido: Number(dur), aplicar: true }); setPrevia(null); onGuardado(r); } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <div className="card space-y-3 h-fit">
      <div className="font-semibold text-sm">Duración de los partidos</div>
      <p className="text-xs text-muted-foreground">Actual: <strong className="text-foreground">{torneo.duracion_partido} min</strong>. Se puede cambiar hasta que empiece el torneo: se recalculan los horarios manteniendo canchas y orden.</p>
      <div className="flex gap-2 items-end">
        <label className="block flex-1"><span className="text-xs text-muted-foreground mb-1 block">Nueva duración (min)</span>
          <input type="number" min={min} max="180" step="5" className="input" value={dur} onChange={e => { setDur(e.target.value); setPrevia(null); }} /></label>
        <button type="button" className="btn-outline min-h-[44px]" disabled={busy} onClick={revisar}>Revisar</button>
      </div>
      {previa && (
        <div className="text-xs space-y-1.5">
          {previa.conflictos.length ? (
            <>
              <p className="text-red-400 font-semibold">No se puede aplicar: {previa.conflictos.length} conflicto(s).</p>
              <ul className="list-disc pl-4 space-y-0.5 text-red-400 max-h-40 overflow-auto">{previa.conflictos.map((c, i) => <li key={i}>{c}</li>)}</ul>
            </>
          ) : (
            <>
              <p>{previa.duracion_anterior} → {previa.duracion_nueva} min · {previa.cambios.length} de {previa.programados} partido(s) cambian de horario.</p>
              <ul className="max-h-40 overflow-auto space-y-0.5 text-muted-foreground">{previa.cambios.slice(0, 30).map(c => <li key={c.partido_id}>{c.ronda === 'zona' ? 'Zona' : c.ronda} P{c.orden}: {c.antes} → <span className="text-foreground">{c.despues}</span></li>)}</ul>
              <button type="button" className="btn-primary w-full min-h-[44px]" disabled={busy} onClick={confirmar}>{busy ? 'Guardando…' : 'Confirmar nueva duración'}</button>
            </>
          )}
        </div>
      )}
      {error && <p className="text-xs text-red-400">{error}</p>}
    </div>
  );
}

/**
 * ESTADO DEL TORNEO (Datos): Iniciado / Sin iniciar. "Volver a Sin iniciar" revierte solo la marca de inicio y los
 * partidos EN CURSO sin resultado (todo lo demás se conserva). Volver a iniciar = el "INICIAR TORNEO" de siempre.
 */
function EstadoJuegoPanel({ svc, torneo, puede, onCambio }) {
  const [previa, setPrevia] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const iniciado = Boolean(torneo.iniciado_at);
  const pedir = async () => {
    setBusy(true); setError('');
    try { setPrevia(await svc.desiniciarTorneo(torneo.id, {})); } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  };
  const confirmar = async () => {
    setBusy(true); setError('');
    try {
      const r = await svc.desiniciarTorneo(torneo.id, { aplicar: true });
      setPrevia(null);
      onCambio(`El torneo volvió a "Sin iniciar". Se conservaron parejas, zonas, partidos, horarios y resultados${r.en_curso?.length ? ` (${r.en_curso.length} partido(s) en curso volvieron a programados)` : ''}. Ya podés corregir los enfrentamientos no disputados.`);
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  };
  const reiniciar = async () => {
    setBusy(true); setError('');
    try { const r = await svc.iniciarTorneo(torneo.id); onCambio(r.ya_iniciado ? 'El torneo ya estaba iniciado.' : `Torneo iniciado nuevamente: ${r.iniciados.length} partido(s) EN CURSO. No se regeneró nada.`); } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <div className="card space-y-3 h-fit">
      <div className="font-semibold text-sm">Estado del torneo</div>
      <p className="text-sm">Estado actual: <span className={iniciado ? 'badge-green' : 'badge-yellow'}>{iniciado ? 'INICIADO' : 'SIN INICIAR'}</span></p>
      {iniciado && torneo.iniciado_por && <p className="text-[11px] text-muted-foreground">Iniciado por {torneo.iniciado_por} · {new Date(torneo.iniciado_at).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</p>}
      {puede && iniciado && <button type="button" className="btn-outline w-full min-h-[44px]" disabled={busy} onClick={pedir}>Volver a Sin iniciar</button>}
      {puede && !iniciado && <button type="button" className="btn-primary w-full min-h-[44px]" disabled={busy} onClick={reiniciar}>Iniciar torneo</button>}
      {!puede && <p className="text-[11px] text-muted-foreground">No tenés permiso para cambiar el estado de juego.</p>}
      {error && <p className="text-xs text-red-400">{error}</p>}
      {previa && (
        <ModalTorneo titulo="Volver a Sin iniciar" onClose={() => setPrevia(null)}>
          <div className="space-y-3 text-sm">
            <p>¿Deseas volver este torneo al estado <strong>Sin iniciar</strong>?</p>
            <p className="text-muted-foreground">Esta acción conservará las parejas, zonas, partidos, horarios y demás datos existentes. Podrás corregir los enfrentamientos que todavía no hayan sido disputados.</p>
            {previa.advertencias?.map((a, i) => <p key={i} className="text-amber-500 text-xs">⚠️ {a}</p>)}
            <div className="flex flex-wrap gap-2 justify-end">
              <button type="button" className="btn-outline min-h-[44px]" onClick={() => setPrevia(null)}>Cancelar</button>
              <button type="button" className="btn-primary min-h-[44px]" disabled={busy} onClick={confirmar}>{busy ? 'Guardando…' : 'Confirmar cambio'}</button>
            </div>
          </div>
        </ModalTorneo>
      )}
    </div>
  );
}
