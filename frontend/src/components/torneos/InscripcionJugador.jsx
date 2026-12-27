import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { UserPlus, LogIn, Search, AlertTriangle, CheckCircle2, KeyRound, Users } from 'lucide-react';
import HorariosEditor from './HorariosEditor';
import { jugadorAuth, jugador } from '../../services/playerPortalService';
import { torneosPublic } from '../../services/torneosService';
import { authService } from '../../services/authService';
import { storeReturnTo } from '../../utils/authRedirect';
import { CATEGORIAS, GENEROS, catLabel, money, errMsg } from '../../utils/torneos';

/**
 * Inscripción desde el enlace compartido (/torneos/:id?tab=inscripcion).
 *
 *  - Sin sesión de jugador: ingresar con DNI, crear cuenta o continuar con Google; al terminar se
 *    vuelve a esta misma pestaña (parámetro "volver", solo rutas internas).
 *  - Con sesión: el jugador autenticado es el Jugador 1 (no se elige); el compañero se busca por DNI
 *    exacto. Si no está registrado se cargan sus datos y se le crea una cuenta con credencial temporal.
 *  - La pareja (exactamente 2 jugadores distintos), la división abierta, el cupo y los duplicados se
 *    vuelven a validar en el backend dentro de una transacción.
 */
export const volverInscripcion = (id) => `/torneos/${id}?tab=inscripcion`;
const K_GOOGLE = 'jug_google_inscripcion';
const dniOk = (v) => /^\d{7,9}$/.test(v);

export default function InscripcionJugador({ torneo, onPagar }) {
  const [estado, setEstado] = useState(null);
  const [logueado, setLogueado] = useState(jugadorAuth.logueado());
  useEffect(() => { torneosPublic.estadoInscripcion(torneo.id).then(setEstado).catch(e => setEstado({ abierta: false, motivo: errMsg(e) })); }, [torneo.id]);

  if (!estado) return <div className="card text-sm text-muted-foreground">Cargando inscripción…</div>;
  if (!estado.abierta) {
    return (
      <div className="card text-center py-8 space-y-2">
        <AlertTriangle className="w-8 h-8 text-amber-500 mx-auto" />
        <div className="font-semibold">Inscripción no disponible</div>
        <p className="text-sm text-muted-foreground">{estado.motivo}</p>
      </div>
    );
  }
  if (!logueado) {
    return sessionStorage.getItem(K_GOOGLE) && localStorage.getItem('token')
      ? <VincularGoogle onListo={() => setLogueado(true)} />
      : <Ingreso torneo={torneo} />;
  }
  return <FormPareja torneo={torneo} estado={estado} onPagar={onPagar} onSalir={() => { jugadorAuth.salir(); setLogueado(false); }} />;
}

function Ingreso({ torneo }) {
  const volver = encodeURIComponent(volverInscripcion(torneo.id));
  const google = () => {
    sessionStorage.setItem(K_GOOGLE, '1');
    storeReturnTo(volverInscripcion(torneo.id));
    window.location.href = authService.googleLoginUrl();
  };
  return (
    <div className="card max-w-lg mx-auto space-y-4 text-center py-6">
      <UserPlus className="w-10 h-10 text-primary mx-auto" />
      <div className="text-lg font-bold">INSCRIBIRME AL TORNEO</div>
      <p className="text-sm text-muted-foreground">La inscripción es por pareja. Ingresá con tu cuenta de jugador y después elegí la categoría y a tu compañero.</p>
      <div className="grid gap-2">
        <Link className="btn-primary min-h-[44px] flex items-center justify-center gap-2" to={`/jugador/login?volver=${volver}`}><LogIn className="w-4 h-4" /> Ingresar con mi DNI</Link>
        <Link className="btn-outline min-h-[44px] flex items-center justify-center gap-2" to={`/jugador/registro?volver=${volver}`}><UserPlus className="w-4 h-4" /> Crear mi cuenta</Link>
        <button type="button" className="btn-outline min-h-[44px] flex items-center justify-center gap-2" onClick={google}>
          <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true"><path fill="#EA4335" d="M12 10.2v3.9h5.5c-.2 1.3-1.6 3.9-5.5 3.9-3.3 0-6-2.7-6-6.1s2.7-6.1 6-6.1c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.8 3.3 14.6 2.3 12 2.3 6.6 2.3 2.3 6.6 2.3 12s4.3 9.7 9.7 9.7c5.6 0 9.3-3.9 9.3-9.5 0-.6-.1-1.1-.2-1.6H12z" /></svg>
          Continuar con Google
        </button>
      </div>
    </div>
  );
}

/** Vuelta de Google: vincula la cuenta de la app con un DNI (una sola vez) y abre la sesión de jugador. */
function VincularGoogle({ onListo }) {
  const [pide, setPide] = useState(null);   // null | REQUIERE_DNI | REQUIERE_CLAVE | REQUIERE_PERFIL
  const [f, setF] = useState({ dni: '', password: '', genero: '', categoria: '', telefono: '' });
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const intentar = async (datos = {}) => {
    setError(''); setEnviando(true);
    try {
      const r = await jugadorAuth.google(datos);
      localStorage.setItem('jug_token', r.token);
      sessionStorage.removeItem(K_GOOGLE);
      onListo();
    } catch (e) {
      if (e.status === 428) setPide(e.codigo); else setError(errMsg(e));
      if (e.status === 401) sessionStorage.removeItem(K_GOOGLE);
    } finally { setEnviando(false); }
  };
  useEffect(() => { intentar(); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k, v) => setF(x => ({ ...x, [k]: v }));
  const enviar = (e) => {
    e.preventDefault();
    if (!dniOk(f.dni)) return setError('Ingresá tu DNI (7 a 9 dígitos, sin puntos).');
    intentar(Object.fromEntries(Object.entries(f).filter(([, v]) => v !== '')));
  };
  if (!pide) return <div className="card text-sm text-muted-foreground">{error || (enviando ? 'Conectando tu cuenta de Google…' : '')}</div>;
  return (
    <form onSubmit={enviar} className="card max-w-lg mx-auto space-y-3">
      <div className="font-semibold">Vinculá tu cuenta de Google con tu DNI</div>
      <p className="text-xs text-muted-foreground">Se hace una sola vez: tu DNI es tu identificación como jugador en todos los complejos.</p>
      <input className="input" inputMode="numeric" placeholder="DNI *" value={f.dni} onChange={e => set('dni', e.target.value.replace(/\D/g, ''))} />
      {pide === 'REQUIERE_CLAVE' && <input className="input" type="password" autoComplete="current-password" placeholder="Contraseña de tu cuenta de jugador *" value={f.password} onChange={e => set('password', e.target.value)} />}
      {pide === 'REQUIERE_PERFIL' && (
        <div className="grid grid-cols-2 gap-2">
          <select className="input" value={f.genero} onChange={e => set('genero', e.target.value)} aria-label="Género"><option value="">Género *</option><option value="masculino">Masculino</option><option value="femenino">Femenino</option></select>
          <select className="input" value={f.categoria} onChange={e => set('categoria', e.target.value)} aria-label="Categoría"><option value="">Categoría *</option>{CATEGORIAS.map(c => <option key={c} value={c}>{catLabel(c)}</option>)}</select>
          <input className="input col-span-2" inputMode="tel" placeholder="WhatsApp (ej. 5493811234567)" value={f.telefono} onChange={e => set('telefono', e.target.value.replace(/\D/g, ''))} />
        </div>
      )}
      {error && <p className="text-sm text-red-400" role="alert">{error}</p>}
      <button className="btn-primary w-full min-h-[44px]" disabled={enviando}>{enviando ? 'Vinculando…' : 'Continuar'}</button>
    </form>
  );
}

const VACIO = { nombre: '', email: '', telefono: '', categoria: '', genero: '' };

function FormPareja({ torneo, estado, onPagar, onSalir }) {
  const [perfil, setPerfil] = useState(null);
  const [error, setError] = useState('');
  const [conflictos, setConflictos] = useState([]);
  const [division, setDivision] = useState(estado.divisiones.length === 1 ? estado.divisiones[0].clave : '');
  const [yo, setYo] = useState(VACIO);
  const [dniComp, setDniComp] = useState('');
  const [comp, setComp] = useState(null);         // resultado de la búsqueda
  const [compDatos, setCompDatos] = useState(VACIO);
  const [buscando, setBuscando] = useState(false);
  const [horarios, setHorarios] = useState([{ fecha: null, desde: '18:00', hasta: '23:00' }]);
  const [enviando, setEnviando] = useState(false);
  const [hecho, setHecho] = useState(null);

  useEffect(() => { jugador.perfil().then(setPerfil).catch(e => setError(errMsg(e))); }, []);
  if (!perfil) return <div className="card text-sm text-muted-foreground">{error || 'Cargando tu perfil…'}</div>;
  if (perfil.must_change_password) {
    return (
      <div className="card max-w-lg mx-auto text-center space-y-3 py-6">
        <KeyRound className="w-8 h-8 text-primary mx-auto" />
        <p className="text-sm">Antes de inscribirte tenés que reemplazar tu contraseña inicial (tu DNI) por una personal.</p>
        <Link className="btn-primary inline-flex min-h-[44px] items-center" to={`/jugador/cambiar-clave?volver=${encodeURIComponent(volverInscripcion(torneo.id))}`}>Cambiar contraseña</Link>
      </div>
    );
  }
  if (hecho) {
    return (
      <div className="card space-y-3 text-center py-8">
        <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
        <div className="text-lg font-semibold">¡Inscripción confirmada!</div>
        <p className="text-sm text-muted-foreground">{hecho.division} · con {hecho.companero.nombre}.{hecho.companero.cuenta_creada ? ' Le creamos una cuenta a tu compañero: ingresa con su DNI y debe cambiar la contraseña la primera vez.' : ''}</p>
        <p className="text-xs text-muted-foreground">La pareja quedó confirmada: si necesitás cambiar de compañero, pedíselo al organizador.</p>
        {hecho.requiere_pago
          ? <button className="btn-primary" onClick={() => onPagar(hecho.pareja_id)}>Pagar {money(hecho.monto)} con MercadoPago</button>
          : <p className="text-emerald-500 text-sm">Tu lugar está confirmado.</p>}
        <div><Link className="btn-ghost text-sm" to="/jugador/torneos">Ir a MIS TORNEOS</Link></div>
      </div>
    );
  }

  const faltaYo = ['email', 'telefono', 'categoria', 'genero'].filter(k => !perfil[k]);
  const div = estado.divisiones.find(d => d.clave === division);
  const setY = (k, v) => setYo(x => ({ ...x, [k]: v }));
  const setC = (k, v) => setCompDatos(x => ({ ...x, [k]: v }));

  const buscar = async () => {
    setError(''); setComp(null); setConflictos([]);
    if (!dniOk(dniComp)) return setError('DNI del compañero inválido (7 a 9 dígitos, sin puntos).');
    if (dniComp === perfil.dni) return setError('Tu compañero tiene que ser otro jugador.');
    setBuscando(true);
    try { setComp(await jugador.companero(dniComp)); setCompDatos(VACIO); } catch (e) { setError(errMsg(e)); } finally { setBuscando(false); }
  };

  const enviar = async (e) => {
    e.preventDefault();
    setError(''); setConflictos([]);
    if (!div) return setError('Elegí la categoría en la que se inscriben.');
    for (const k of faltaYo) if (!yo[k]) return setError('Completá tus datos faltantes (email, teléfono, categoría y género).');
    if (!comp || comp.dni !== dniComp) return setError('Buscá a tu compañero por DNI.');
    for (const k of comp.faltan) if (!compDatos[k] && !(k === 'genero' && div.genero !== 'mixto')) return setError('Completá los datos de tu compañero.');
    if (!horarios.length) return setError('Indicá al menos un horario en el que puedan jugar.');
    setEnviando(true);
    try {
      const limpio = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== ''));
      setHecho(await jugador.inscribirme(torneo.id, {
        categoria_id: div.categoria_id, genero: div.genero, horarios_preferidos: horarios,
        yo: limpio(yo), companero: { dni: dniComp, ...limpio(compDatos) },
      }));
    } catch (err) {
      setError(errMsg(err));
      if (Array.isArray(err?.conflictos) && err.conflictos.length > 1) setConflictos(err.conflictos.map(c => c.mensaje));
    } finally { setEnviando(false); }
  };

  const campo = (vals, set, k, quien) => {
    if (k === 'categoria') return <select key={k} className="input" value={vals[k]} onChange={e => set(k, e.target.value)} aria-label={`Categoría ${quien}`}><option value="">Categoría *</option>{CATEGORIAS.filter(c => !div || c >= div.categoria_id).map(c => <option key={c} value={c}>{catLabel(c)}</option>)}</select>;
    if (k === 'genero') return <select key={k} className="input" value={vals[k]} onChange={e => set(k, e.target.value)} aria-label={`Género ${quien}`}><option value="">Género *</option><option value="masculino">Masculino</option><option value="femenino">Femenino</option></select>;
    const ph = { nombre: 'Nombre y apellido *', email: 'Email *', telefono: 'WhatsApp (ej. 5493811234567) *' }[k];
    return <input key={k} className={`input ${k === 'nombre' ? 'col-span-2' : ''}`} type={k === 'email' ? 'email' : 'text'} inputMode={k === 'telefono' ? 'tel' : undefined} placeholder={ph} value={vals[k]} onChange={e => set(k, k === 'telefono' ? e.target.value.replace(/\D/g, '') : e.target.value)} />;
  };

  return (
    <form onSubmit={enviar} className="space-y-4">
      <div className="card space-y-2">
        <div className="font-semibold text-sm">Categoría *</div>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="División">
          {estado.divisiones.map(d => (
            <label key={d.clave} className={`inline-flex items-center gap-2 min-h-[44px] px-3 rounded-lg border cursor-pointer ${division === d.clave ? 'border-primary bg-primary/10 text-primary' : 'border-border'}`}>
              <input type="radio" name="division" className="w-4 h-4" checked={division === d.clave} onChange={() => setDivision(d.clave)} /> {d.nombre}
            </label>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">{estado.cupos_libres} cupo(s) libre(s){Number(torneo.precio_inscripcion) > 0 ? ` · inscripción ${money(torneo.precio_inscripcion)} por pareja` : ' · sin cargo'}</p>
      </div>

      <div className="grid md:grid-cols-2 gap-4">
        <fieldset className="card space-y-3">
          <legend className="font-semibold text-sm px-1">Jugador 1 (vos)</legend>
          <div className="text-sm"><strong>{perfil.nombre}</strong> · DNI {perfil.dni}{perfil.categoria && ` · ${catLabel(perfil.categoria)}`}{perfil.genero && ` · ${GENEROS[perfil.genero]}`}</div>
          {faltaYo.length > 0 && <div className="grid grid-cols-2 gap-2">{faltaYo.map(k => campo(yo, setY, k, 'propia'))}</div>}
          <button type="button" className="btn-ghost text-xs" onClick={onSalir}>No soy yo · cerrar sesión</button>
        </fieldset>

        <fieldset className="card space-y-3">
          <legend className="font-semibold text-sm px-1 flex items-center gap-1"><Users className="w-4 h-4" /> Jugador 2 (tu compañero)</legend>
          <div className="flex gap-2">
            <input className="input flex-1 min-w-0" inputMode="numeric" placeholder="DNI del compañero *" value={dniComp} onChange={e => { setDniComp(e.target.value.replace(/\D/g, '')); setComp(null); }} />
            <button type="button" className="btn-outline min-h-[44px] shrink-0" onClick={buscar} disabled={buscando}><Search className="w-4 h-4" /> {buscando ? '…' : 'Buscar'}</button>
          </div>
          {comp && (comp.encontrado
            ? <p className="text-sm text-emerald-500 flex items-center gap-1"><CheckCircle2 className="w-4 h-4 shrink-0" /> {comp.nombre}{comp.categoria ? ` · ${catLabel(comp.categoria)}` : ''}{comp.tiene_cuenta ? ' · jugador registrado' : ''}</p>
            : <p className="text-xs text-muted-foreground">No está registrado: cargá sus datos. Le crearemos una cuenta cuyo usuario y credencial inicial serán su DNI; deberá cambiarla por una contraseña personal al ingresar por primera vez.</p>)}
          {comp && comp.faltan.length > 0 && <div className="grid grid-cols-2 gap-2">{comp.faltan.filter(k => k !== 'genero' || div?.genero === 'mixto' || !div).map(k => campo(compDatos, setC, k, 'del compañero'))}</div>}
        </fieldset>
      </div>

      <div className="card space-y-2">
        <div className="font-semibold text-sm">¿Cuándo pueden jugar?</div>
        <HorariosEditor value={horarios} onChange={setHorarios} fechaInicio={torneo.fecha_inicio} fechaFin={torneo.fecha_fin} compact />
      </div>

      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-400" role="alert">
          <div className="flex items-start gap-2"><AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />{error}</div>
          {conflictos.length > 1 && <ul className="mt-1 ml-6 list-disc text-xs space-y-0.5">{conflictos.slice(1).map((c, k) => <li key={k}>{c}</li>)}</ul>}
        </div>
      )}
      <p className="text-xs text-muted-foreground">Al confirmar, la pareja queda registrada y no se puede cambiar de compañero desde el portal (solo el organizador).</p>
      <button type="submit" disabled={enviando} className="btn-primary w-full md:w-auto min-h-[44px]">{enviando ? 'Inscribiendo…' : 'Confirmar inscripción de la pareja'}</button>
    </form>
  );
}
