import { useState, useEffect, useRef } from 'react';
import { UserCheck, AlertTriangle, Sparkles } from 'lucide-react';
import HorariosEditor from './HorariosEditor';
import { CATEGORIAS, GENEROS, catLabel, catNombre, catNombreTorneo, categoriasDe, generosDe, errMsg } from '../../utils/torneos';

const JUGADOR = { nombre: '', dni: '', whatsapp: '', email: '', categoria: '', genero: '' };
const CAMPOS_BUSCABLES = ['nombre', 'dni', 'whatsapp', 'email'];

/**
 * Formulario de inscripción de una pareja (categoría del torneo en la que juega,
 * datos personales, categoría y género de cada jugador y horarios preferidos).
 * `onSubmit(data)` debe devolver una promesa.
 * `extra` permite agregar campos del organizador (p. ej. "ya pagó").
 *
 * Inscripciones inteligentes:
 *  - Con `svc` (panel del club): al escribir nombre, DNI, email o teléfono se sugieren jugadores
 *    existentes (registro del club y usuarios); al elegir uno se completan todos sus datos, con su
 *    ranking y categoría habitual. El panel puede inscribir sin email / teléfono (administrativo).
 *  - Público: email y teléfono obligatorios.
 *  - El backend autocompleta lo que falte y rechaza duplicados (DNI, email, teléfono): los conflictos
 *    se muestran uno por uno.
 *
 * División = categoría + género: se eligen por separado y SOLO se ofrecen las combinaciones habilitadas
 * (y abiertas) del torneo. El género de cada jugador sigue a la división (Mixto: un hombre y una mujer).
 * El backend vuelve a validar la combinación y los géneros.
 */
/** Géneros de los jugadores para una división. */
const generosJugadores = (g) => (g === 'mixto' ? ['masculino', 'femenino'] : [g || 'masculino', g || 'masculino']);
export default function InscripcionForm({ torneo, onSubmit, submitLabel = 'Inscribir pareja', extra, svc, categoriaInicial, divisionFija = false }) {
  const cats = categoriasDe(torneo);
  // Divisiones donde se puede inscribir: público → sin fixture; panel → todas las que no estén cerradas
  const divisiones = (torneo.categorias?.length ? torneo.categorias : cats.flatMap(c => generosDe(torneo).map(g => ({ categoria_id: c, genero: g }))))
    .map(d => ({ ...d, genero: d.genero || torneo.genero }))
    .filter(d => (!d.estado || d.estado === 'pendiente' || svc) && !d.inscripciones_cerradas);
  const opciones = [...new Set(divisiones.map(d => d.categoria_id))];
  const [catIni, genIni] = String(categoriaInicial ?? '').split(':');
  const admin = Boolean(svc);
  const [categoria, setCategoria] = useState(() => (opciones.includes(Number(catIni)) ? Number(catIni) : (opciones.length === 1 ? opciones[0] : '')));
  const generosCat = divisiones.filter(d => d.categoria_id === Number(categoria)).map(d => d.genero);
  const [genero, setGenero] = useState(() => {
    const deCat = divisiones.filter(d => d.categoria_id === Number(catIni || categoria)).map(d => d.genero);
    return deCat.includes(genIni) ? genIni : (deCat.length === 1 ? deCat[0] : '');
  });
  const [jugadores, setJugadores] = useState(() => generosJugadores(genero || torneo.genero).map(g => ({ ...JUGADOR, genero: g })));
  // Al cambiar de categoría, el género debe seguir habilitado; si hay uno solo, se elige solo
  useEffect(() => {
    if (generosCat.includes(genero)) return;
    setGenero(generosCat.length === 1 ? generosCat[0] : '');
  }, [categoria]);   // eslint-disable-line react-hooks/exhaustive-deps
  // El género de cada jugador sigue a la división
  useEffect(() => {
    if (!genero) return;
    const gs = generosJugadores(genero);
    setJugadores(js => js.map((j, i) => (j.genero === gs[i] ? j : { ...j, genero: gs[i] })));
  }, [genero]);
  // Panel desde una división (ej. tras reabrir 8va Femenino): la división queda fija, sin selectores
  const fija = divisionFija && Boolean(genIni) && divisiones.some(d => d.categoria_id === Number(catIni) && d.genero === genIni);
  const [horarios, setHorarios] = useState([{ fecha: null, desde: '18:00', hasta: '23:00' }]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [conflictos, setConflictos] = useState([]);
  const [elegidos, setElegidos] = useState({});   // índice → info del jugador elegido (ranking, categoría habitual)

  const setJ = (i, k, v) => { setConflictos([]); setJugadores(js => js.map((j, x) => (x === i ? { ...j, [k]: v } : j))); };
  // Se juega la categoría propia o una superior (número menor), nunca una inferior
  const categoriasValidas = CATEGORIAS.filter(c => c >= (Number(categoria) || Math.min(...cats)));

  const elegir = (i, r) => {
    const catOk = r.categoria && r.categoria >= (Number(categoria) || 1) ? r.categoria : '';
    setJugadores(js => js.map((x, k) => (k === i ? {
      ...x, nombre: r.nombre, dni: r.dni || x.dni, whatsapp: r.whatsapp || x.whatsapp, email: r.email || x.email,
      categoria: catOk || x.categoria, genero: x.genero,   // el género lo define la división
    } : x)));
    setElegidos(e => ({ ...e, [i]: r }));
    setConflictos([]);
  };

  const submit = async (e) => {
    e.preventDefault();
    setError(''); setConflictos([]);
    if (!categoria) return setError('Elegí la categoría en la que juega la pareja.');
    if (!genero || !generosCat.includes(genero)) return setError('Elegí el género (Masculino, Femenino o Mixto) habilitado para esa categoría.');
    for (const [i, j] of jugadores.entries()) {
      if (!j.nombre.trim() || !j.categoria) return setError(`Completá nombre y categoría del jugador ${i + 1}.`);
      if (!admin && (!j.whatsapp || !j.email)) return setError(`Jugador ${i + 1}: completá ${[!j.email && 'email', !j.whatsapp && 'teléfono'].filter(Boolean).join(' y ')} para finalizar la inscripción.`);
    }
    if (!horarios.length) return setError('Indicá al menos un horario en el que puedan jugar.');
    setSaving(true);
    try {
      await onSubmit({ categoria_id: Number(categoria), genero, jugadores: jugadores.map(j => ({ ...j, categoria: Number(j.categoria) })), horarios_preferidos: horarios });
    } catch (err) {
      setError(errMsg(err));
      if (Array.isArray(err?.conflictos) && err.conflictos.length > 1) setConflictos(err.conflictos.map(c => c.mensaje));
    } finally { setSaving(false); }
  };

  return (
    <form onSubmit={submit} className="space-y-5">
      <div className="card space-y-2">
        {!opciones.length && <p className="text-sm text-amber-500">No hay divisiones con la inscripción abierta.</p>}
        {fija ? (
          <p className="text-sm">División: <strong>{catNombreTorneo(torneo, categoria)} {GENEROS[genero]}</strong>{genero === 'mixto' ? <span className="text-xs text-muted-foreground"> · la pareja es un hombre y una mujer.</span> : ''}</p>
        ) : (<>
        <div className="grid sm:grid-cols-2 gap-3">
          <label className="block min-w-0">
            <span className="font-semibold text-sm">Categoría *</span>
            <select className="input mt-1" value={categoria} onChange={e => setCategoria(Number(e.target.value) || '')} disabled={opciones.length === 1}>
              {opciones.length > 1 && <option value="">Elegí la categoría</option>}
              {opciones.map(c => <option key={c} value={c}>{catNombreTorneo(torneo, c)}</option>)}
            </select>
          </label>
          <fieldset className="min-w-0">
            <legend className="font-semibold text-sm">Género *</legend>
            <div className="mt-1 flex flex-wrap gap-2" role="radiogroup" aria-label="Género de la división">
              {(categoria ? generosCat : []).map(g => (
                <label key={g} className={`inline-flex items-center gap-2 min-h-[44px] px-3 rounded-lg border cursor-pointer ${genero === g ? 'border-primary bg-primary/10 text-primary' : 'border-border'}`}>
                  <input type="radio" name="genero-division" className="w-4 h-4" checked={genero === g} onChange={() => setGenero(g)} /> {GENEROS[g]}
                </label>
              ))}
              {!categoria && <span className="text-xs text-muted-foreground self-center">Elegí primero la categoría.</span>}
            </div>
          </fieldset>
        </div>
        {categoria && genero && <p className="text-xs text-muted-foreground">División: <strong className="text-foreground">{catNombreTorneo(torneo, categoria)} {GENEROS[genero]}</strong>{genero === 'mixto' ? ' · la pareja es un hombre y una mujer.' : ''}</p>}
        </>)}
        {torneo.liga?.nombre && <p className="text-xs text-muted-foreground">Liga: {torneo.liga.nombre}. Los puntos se suman en esta liga y categoría.</p>}
      </div>
      <div className="grid md:grid-cols-2 gap-4">
        {jugadores.map((j, i) => (
          <fieldset key={i} className="card space-y-3">
            <legend className="font-semibold text-sm px-1">Jugador {i + 1}</legend>
            {admin && <p className="text-[11px] text-muted-foreground -mt-1">Escribí nombre, DNI, email o teléfono: te sugerimos jugadores ya cargados.</p>}
            <CampoSugerido svc={svc} torneo={torneo} genero={j.genero} campo="nombre" onElegir={r => elegir(i, r)}
              input={(p) => <input className="input" placeholder="Nombre y apellido *" value={j.nombre} onChange={e => setJ(i, 'nombre', e.target.value)} {...p} />} valor={j.nombre} />
            <div className="grid grid-cols-2 gap-2">
              <CampoSugerido svc={svc} torneo={torneo} genero={j.genero} campo="dni" onElegir={r => elegir(i, r)} valor={j.dni}
                input={(p) => <input className="input" inputMode="numeric" placeholder="DNI (opcional)" value={j.dni} onChange={e => setJ(i, 'dni', e.target.value)} {...p} />} />
              <select className="input" value={j.categoria} onChange={e => setJ(i, 'categoria', e.target.value)} aria-label="Categoría del jugador">
                <option value="">Categoría *</option>
                {categoriasValidas.map(c => <option key={c} value={c}>{catLabel(c)}</option>)}
              </select>
            </div>
            <CampoSugerido svc={svc} torneo={torneo} genero={j.genero} campo="whatsapp" onElegir={r => elegir(i, r)} valor={j.whatsapp}
              input={(p) => <input className="input" inputMode="tel" placeholder={`WhatsApp (ej. 5493811234567)${admin ? '' : ' *'}`} value={j.whatsapp} onChange={e => setJ(i, 'whatsapp', e.target.value)} {...p} />} />
            <CampoSugerido svc={svc} torneo={torneo} genero={j.genero} campo="email" onElegir={r => elegir(i, r)} valor={j.email}
              input={(p) => <input className="input" type="email" placeholder={admin ? 'Email' : 'Email *'} value={j.email} onChange={e => setJ(i, 'email', e.target.value)} {...p} />} />
            <select className="input" value={j.genero} disabled={genero !== 'mixto'} aria-label={`Género del jugador ${i + 1}`}
              onChange={e => { const g = e.target.value; setJugadores(js => js.map((x, k) => ({ ...x, genero: k === i ? g : (g === 'masculino' ? 'femenino' : 'masculino') }))); }}>
              <option value="masculino">Masculino</option>
              <option value="femenino">Femenino</option>
            </select>
            {elegidos[i] && (
              <p className="text-[11px] text-emerald-400 flex items-center gap-1">
                <Sparkles className="w-3 h-3" /> Datos completados de {elegidos[i].origen === 'usuario' ? 'un usuario registrado' : 'la base del club'}
                {elegidos[i].ranking != null && ` · ${elegidos[i].ranking} pts ranking`}{elegidos[i].categoria && ` · habitual ${catLabel(elegidos[i].categoria)}`}
              </p>
            )}
            {!j.dni && j.nombre.trim() && (
              <p className="text-[11px] text-muted-foreground">Sin DNI: si no está en la base del club, se le asigna un ID provisional al guardar (se puede reemplazar después por el DNI real).</p>
            )}
            {admin && (!j.email || !j.whatsapp) && j.nombre && j.dni && (
              <p className="text-[11px] text-amber-400">Sin {[!j.email && 'email', !j.whatsapp && 'teléfono'].filter(Boolean).join(' ni ')}: si existe en la base se completa al guardar.</p>
            )}
          </fieldset>
        ))}
      </div>

      <div className="card space-y-2">
        <div className="font-semibold text-sm">¿Cuándo pueden jugar?</div>
        <p className="text-xs text-muted-foreground">
          Armamos los partidos dentro de estas franjas siempre que haya cancha libre. Cuanto más amplias, más fácil programar.
        </p>
        <HorariosEditor value={horarios} onChange={setHorarios} fechaInicio={torneo.fecha_inicio} fechaFin={torneo.fecha_fin} compact />
      </div>

      {extra}
      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-400" role="alert">
          <div className="flex items-start gap-2"><AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />{error}</div>
          {conflictos.length > 1 && <ul className="mt-1 ml-6 list-disc text-xs space-y-0.5">{conflictos.slice(1).map((c, k) => <li key={k}>{c}</li>)}</ul>}
        </div>
      )}
      <button type="submit" disabled={saving} className="btn-primary w-full md:w-auto">
        {saving ? 'Enviando…' : submitLabel}
      </button>
    </form>
  );
}

/**
 * Campo con sugerencias (solo panel): consulta /jugadores/buscar mientras se escribe y muestra
 * jugadores existentes con DNI, contacto, ranking y categoría habitual.
 */
function CampoSugerido({ svc, torneo, genero, campo, valor, onElegir, input }) {
  const [lista, setLista] = useState(null);
  const [foco, setFoco] = useState(false);
  const editado = useRef(false);
  useEffect(() => {
    if (!svc || !editado.current) return undefined;
    const q = String(valor || '').trim();
    const minimo = campo === 'nombre' || campo === 'email' ? 2 : 3;
    if (q.length < minimo) { setLista(null); return undefined; }
    const t = setTimeout(() => svc.buscarJugadores(torneo.id, q).then(setLista).catch(() => setLista([])), 250);
    return () => clearTimeout(t);
  }, [svc, torneo.id, valor, campo]);
  if (!svc) return input({});
  const visibles = (lista || []).filter(r => !r.genero || !genero || r.genero === genero);
  return (
    <div className="relative">
      {input({
        onFocus: () => setFoco(true),
        onBlur: () => setTimeout(() => setFoco(false), 150),
        onInput: () => { editado.current = true; },
        autoComplete: 'off',
        'aria-autocomplete': 'list',
      })}
      {foco && visibles.length > 0 && CAMPOS_BUSCABLES.includes(campo) && (
        <ul className="absolute z-20 left-0 right-0 mt-1 border border-border rounded-lg bg-background shadow-lg divide-y divide-border max-h-56 overflow-y-auto text-sm" role="listbox">
          {visibles.map(r => (
            <li key={`${r.origen}-${r.jugador_id || r.user_id}`}>
              <button type="button" className="w-full text-left px-3 py-2 hover:bg-muted flex items-start gap-2"
                onMouseDown={(e) => e.preventDefault()} onClick={() => { onElegir(r); setLista(null); editado.current = false; }}>
                <UserCheck className="w-4 h-4 text-primary shrink-0 mt-0.5" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{r.nombre}{r.origen === 'usuario' && <span className="ml-1 badge-neutral !text-[10px]">usuario</span>}</span>
                  <span className="block text-xs text-muted-foreground truncate">
                    {[r.dni && `DNI ${r.dni}`, r.whatsapp, r.email].filter(Boolean).join(' · ') || 'sin datos de contacto'}
                  </span>
                </span>
                <span className="text-xs text-muted-foreground shrink-0 text-right">
                  {r.categoria ? catLabel(r.categoria) : 's/cat.'}{r.ranking != null && <><br /><strong className="text-foreground">{r.ranking} pts</strong></>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
