import { useState, useEffect } from 'react';
import { GENEROS, TIPO_TORNEO, errMsg, categoriasDe, generosDe } from '../../utils/torneos';
import { CategoriasMultiSelect, NombresCategorias } from './CategoriasSelect';
import FormatoRelampago from './FormatoRelampago';
import FormatoZonaUnica from './FormatoZonaUnica';
import ClasificacionConfig from './ClasificacionConfig';
import * as fmt from '../../utils/formatoPartido';

const INICIAL = {
  deporte: 'padel', tipo: 'unico', tercer_set: 'set', formato: 'tradicional', formato_partidos: null,
  nombre: '', descripcion: '', liga_id: '', categorias: [], genero: 'masculino', fecha_inicio: '', fecha_fin: '',
  cupo_parejas: 16, precio_inscripcion: 0, parejas_por_zona: 3, clasifican_por_zona: 2, clasificacion: null, zona4_segunda_ronda: 'cruzada',
  duracion_partido: 90, descanso_minimo: 60,
};

// Fuera del componente: si se define adentro, React remonta los inputs en cada tecla.
const Campo = ({ label, children }) => (
  <label className="block">
    <span className="text-xs text-muted-foreground mb-1 block">{label}</span>
    {children}
  </label>
);

/**
 * Alta / edición de los datos de un torneo. `bloqueado` = fixture armado.
 * Los torneos son exclusivos de pádel: no hay selector de deporte, se envía
 * siempre deporte='padel' (el backend lo exige igual).
 * Liga obligatoria (una por torneo) y una o varias categorías (cada una arma su cuadro).
 * `svc` (torneosStaff) se usa para cargar las ligas del club.
 */
export default function TorneoForm({ initial, onSave, onCancel, bloqueado = false, svc }) {
  const [f, setF] = useState(() => ({ ...INICIAL, ...initial, deporte: 'padel', liga_id: initial?.liga_id || '', categorias: categoriasDe(initial), generos: initial ? generosDe(initial) : ['masculino'],
    // Nombres personalizados (solo relámpago): { 8: 'SUMA 15' }. Torneo nuevo = nombres del catálogo.
    nombres: Object.fromEntries((initial?.categorias || []).filter(c => c.nombre_personalizado).map(c => [c.categoria_id, c.nombre_personalizado])) }));
  // Géneros con inscriptos: no se pueden destildar sin resolver esas inscripciones (el backend lo valida igual)
  const generosConFixture = (initial?.categorias || []).filter(c => c.estado && c.estado !== 'pendiente').map(c => c.genero);
  const toggleGenero = (g) => setF(x => ({ ...x, generos: x.generos.includes(g) ? x.generos.filter(y => y !== g) : [...x.generos, g] }));
  const [ligas, setLigas] = useState(null);
  useEffect(() => { svc?.ligas().then(setLigas).catch(() => setLigas([])); }, [svc]);
  // Categorías que ya tienen fixture no se pueden quitar
  const bloqueadas = (initial?.categorias || []).filter(c => c.estado && c.estado !== 'pendiente').map(c => c.categoria_id);
  const llaveArmada = (initial?.categorias || []).some(c => ['llaves', 'finalizado'].includes(c.estado));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const set = (k, v) => setF(x => ({ ...x, [k]: v }));
  const num = (k) => (e) => set(k, e.target.value === '' ? '' : Number(e.target.value));

  const submit = async (e) => {
    e.preventDefault();
    if (!f.liga_id) return setError('Elegí la liga del torneo.');
    if (!f.categorias.length) return setError('Elegí al menos una categoría.');
    if (!f.generos?.length) return setError('Seleccioná al menos un género (Masculino, Femenino o Mixto).');
    setSaving(true); setError('');
    const { liga, nombres, ...datos } = f;   // liga (objeto) viene del backend; se envía liga_id
    if (!fmt.esRelampago(datos)) delete datos.formato_partidos;
    if (fmt.esZonaUnica(datos) || llaveArmada) delete datos.clasificacion;
    else if (datos.clasificacion) datos.clasificacion = { modo: datos.clasificacion.modo, ...(datos.clasificacion.modo === 'personalizada' && { extra: Number(datos.clasificacion.extra) || 0 }) };
    else datos.nombres_categorias = Object.fromEntries(f.categorias.map(c => [c, nombres[c] || '']));
    try { await onSave({ ...datos, liga_id: Number(f.liga_id), categorias: f.categorias, deporte: 'padel' }); } catch (err) { setError(errMsg(err)); } finally { setSaving(false); }
  };

  return (
    <form onSubmit={submit} className="card space-y-4">
      <div className="grid md:grid-cols-2 gap-4">
        <Campo label="Liga *">
          <select className="input" value={f.liga_id} disabled={bloqueado || initial?.puntos_asignados} onChange={e => set('liga_id', e.target.value)} required>
            <option value="">{ligas === null ? 'Cargando ligas…' : ligas.length ? 'Elegí la liga' : 'No hay ligas: creá una en "Ligas"'}</option>
            {(ligas || []).filter(l => l.estado === 'activa' || l.id === Number(f.liga_id)).map(l => <option key={l.id} value={l.id}>{l.nombre}{l.estado === 'inactiva' ? ' (inactiva)' : ''}</option>)}
          </select>
        </Campo>
        <Campo label="Categorías *">
          <CategoriasMultiSelect value={f.categorias} onChange={v => set('categorias', v)} bloqueadas={bloqueadas} />
        </Campo>
        {fmt.esRelampago(f) && f.categorias.length > 0 && (
          <div className="md:col-span-2"><NombresCategorias categorias={f.categorias} value={f.nombres} onChange={v => set('nombres', v)} /></div>
        )}
        <div className="grid grid-cols-[1fr_auto] gap-2 items-end">
          <Campo label="Nombre del torneo"><input className="input" value={f.nombre} onChange={e => set('nombre', e.target.value)} required /></Campo>
          <span className="badge-green mb-2.5" title="Los torneos son exclusivos de pádel">Pádel</span>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Campo label="Tipo de torneo">
            <select className="input" value={f.tipo} onChange={e => set('tipo', e.target.value)}>
              {Object.entries(TIPO_TORNEO).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>
          </Campo>
          <Campo label="Modalidad">
            <select className="input" value={f.formato} onChange={e => set('formato', e.target.value)}>
              {Object.entries(fmt.FORMATOS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>
          </Campo>
        </div>
        {/* Tradicional: 3er set. Relámpago: el formato de cada fase lo define el organizador (sin 3er set ni súper TB preconfigurados) */}
        {!fmt.esRelampago(f) && (
          <Campo label="3er set">
            <select className="input" value={f.tercer_set} onChange={e => set('tercer_set', e.target.value)}>
              <option value="set">Set completo</option>
              <option value="super_tiebreak">Súper tie-break (a 10)</option>
            </select>
          </Campo>
        )}
        {fmt.esTodosContraTodos(f) && (
          <p className="md:col-span-2 -mt-2 text-[11px] text-muted-foreground">
            Zonas de 4 parejas (de 5 cuando sobran) armadas por el sistema; todos contra todos. En cada zona de 5 se sortea una pareja que juega un
            partido compensatorio que solo suma para su rival: todas las parejas computan 3 partidos.
          </p>
        )}
        {fmt.esZonaUnica(f)
          ? <FormatoZonaUnica value={f.formato_partidos} onChange={v => set('formato_partidos', v)} />
          : fmt.esRelampago(f) && <FormatoRelampago value={f.formato_partidos} onChange={v => set('formato_partidos', v)} />}
        <p className="md:col-span-2 -mt-2 text-[11px] text-muted-foreground">
          {TIPO_TORNEO[f.tipo]?.hint}. {f.tipo === 'anual' && 'Los puntos de cada pareja salen del ranking anual de la liga y la categoría en la que juega (suma de ambos jugadores); al finalizar cada categoría se suman en esa misma liga y categoría.'}
        </p>
        <div className="grid grid-cols-2 gap-2">
          <fieldset className="col-span-2 min-w-0">
            <legend className="text-xs text-muted-foreground mb-1">Géneros habilitados *</legend>
            <div className="flex flex-wrap gap-2">
              {Object.entries(GENEROS).map(([k, l]) => {
                const sel = f.generos?.includes(k);
                return (
                  <label key={k} className={`inline-flex items-center gap-2 min-h-[44px] px-3 rounded-lg border cursor-pointer select-none ${sel ? 'border-primary bg-primary/10 text-primary' : 'border-border'}`}>
                    <input type="checkbox" className="w-4 h-4" checked={sel} onChange={() => toggleGenero(k)} />
                    {l}{generosConFixture.includes(k) && <span className="text-[10px] text-muted-foreground">(con fixture)</span>}
                  </label>
                );
              })}
            </div>
            <p className="text-[11px] text-muted-foreground mt-1">Cada categoría se juega en cada género elegido (ej. 5ta Masculino, 5ta Femenino, 5ta Mixto): son divisiones separadas.</p>
          </fieldset>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Campo label="Desde"><input type="date" className="input" value={f.fecha_inicio} disabled={bloqueado} onChange={e => set('fecha_inicio', e.target.value)} required /></Campo>
          <Campo label="Hasta"><input type="date" className="input" value={f.fecha_fin} disabled={bloqueado} onChange={e => set('fecha_fin', e.target.value)} required /></Campo>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Campo label="Cupo (parejas)"><input type="number" min="2" className="input" value={f.cupo_parejas} onChange={num('cupo_parejas')} /></Campo>
          <Campo label="Inscripción ($ por pareja)"><input type="number" min="0" className="input" value={f.precio_inscripcion} onChange={num('precio_inscripcion')} /></Campo>
        </div>
        {fmt.esZonaUnica(f) ? (
          <p className="text-xs text-muted-foreground self-center">Zona única con todas las parejas inscriptas · clasifican el 1° y el 2° a la final.</p>
        ) : (
        <div className="grid grid-cols-2 gap-2">
          <Campo label="Parejas por zona"><input type="number" min="2" max="6" className="input" value={fmt.esTodosContraTodos(f) ? 4 : f.parejas_por_zona} disabled={fmt.esTodosContraTodos(f)} title={fmt.esTodosContraTodos(f) ? 'Todos contra todos: 4 (o 5) por zona, automático' : undefined} onChange={num('parejas_por_zona')} /></Campo>
          <Campo label="Clasifican por zona"><input type="number" min="1" max="4" className="input" value={f.clasifican_por_zona} disabled={Boolean(f.clasificacion?.modo && f.clasificacion.modo !== 'personalizada')} title={f.clasificacion?.modo && f.clasificacion.modo !== 'personalizada' ? 'La regla de clasificación elegida usa los dos primeros de cada zona' : undefined} onChange={num('clasifican_por_zona')} /></Campo>
        </div>
        )}
        {!fmt.esZonaUnica(f) && !fmt.esTodosContraTodos(f) && (
          <Campo label="Zonas de 4 · segunda ronda">
            <select className="input" value={f.zona4_segunda_ronda || 'cruzada'} onChange={e => set('zona4_segunda_ronda', e.target.value)}>
              <option value="cruzada">Cruzada (APA): Ganador P1 vs Perdedor P2 · Ganador P2 vs Perdedor P1</option>
              <option value="ganadores">Ganador P1 vs Ganador P2 · Perdedor P1 vs Perdedor P2</option>
            </select>
            <span className="text-[11px] text-muted-foreground mt-1 block">Los partidos iniciales de cada zona se eligen en Partidos → "Editar enfrentamientos". Si cambiás esta opción con zonas armadas, se aplica a las zonas que todavía no tienen resultados.</span>
          </Campo>
        )}
        {!fmt.esZonaUnica(f) && (
          <ClasificacionConfig value={f.clasificacion} onChange={v => set('clasificacion', v)}
            clasifican={f.clasifican_por_zona} onClasifican={v => set('clasifican_por_zona', v)}
            parejasPorZona={f.parejas_por_zona} todosContraTodos={fmt.esTodosContraTodos(f)} parejasDefault={f.cupo_parejas}
            disabled={llaveArmada} />
        )}
        {llaveArmada && !fmt.esZonaUnica(f) && <p className="md:col-span-2 -mt-2 text-[11px] text-muted-foreground">Hay una llave armada: las reglas de clasificación quedan fijas (las llaves existentes no se modifican).</p>}
        <div className="grid grid-cols-2 gap-2">
          <Campo label="Duración partido (min)"><input type="number" min={fmt.esRelampago(f) ? 10 : 30} max="180" step="5" className="input" value={f.duracion_partido} disabled={bloqueado} title={bloqueado ? 'Con el fixture armado se cambia desde "Duración de los partidos"' : undefined} onChange={num('duracion_partido')} /></Campo>
          <Campo label="Descanso mínimo (min)"><input type="number" min="0" step="15" className="input" value={f.descanso_minimo} onChange={num('descanso_minimo')} /></Campo>
        </div>
      </div>
      {bloqueado && (
        <p className="text-[11px] text-muted-foreground">
          Con el fixture armado se pueden cambiar el <strong>tipo de torneo</strong> (hasta que se asignen los puntos del ranking) y la
          <strong> modalidad</strong>, el 3er set, las parejas por zona y los clasificados (mientras no haya resultados cargados ni llave armada).
          Liga, género y fechas quedan fijos; la duración se cambia desde "Duración de los partidos" (hasta que empiece el torneo). Si cambiás la modalidad o las zonas, después rearmá las zonas.
        </p>
      )}
      <Campo label="Descripción / reglamento"><textarea className="input min-h-[80px]" value={f.descripcion || ''} onChange={e => set('descripcion', e.target.value)} /></Campo>
      {error && <p className="text-sm text-red-400">{error}</p>}
      <div className="flex gap-2">
        <button className="btn-primary" disabled={saving}>{saving ? 'Guardando…' : 'Guardar'}</button>
        {onCancel && <button type="button" className="btn-outline" onClick={onCancel}>Cancelar</button>}
      </div>
    </form>
  );
}
