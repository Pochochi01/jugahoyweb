import { useState, useRef, useEffect } from 'react';
import { ChevronDown, X, Check, Pencil, RotateCcw } from 'lucide-react';
import { CATEGORIAS, catNombre, ESTADO_CATEGORIA, NOMBRE_CAT_MAX, nombreCatValido } from '../../utils/torneos';

/**
 * Multiselección de categorías: dropdown con checkboxes + chips quitables.
 * value: number[] (1 = 1ra … 8 = 8va) · onChange(number[]) · bloqueadas: categorías que no se pueden quitar.
 */
export function CategoriasMultiSelect({ value = [], onChange, disabled = false, bloqueadas = [], id = 'categorias' }) {
  const [abierto, setAbierto] = useState(false);
  const caja = useRef(null);
  useEffect(() => {
    if (!abierto) return undefined;
    const cerrar = (e) => { if (!caja.current?.contains(e.target)) setAbierto(false); };
    const esc = (e) => e.key === 'Escape' && setAbierto(false);
    document.addEventListener('mousedown', cerrar);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', cerrar); document.removeEventListener('keydown', esc); };
  }, [abierto]);

  const orden = [...CATEGORIAS].reverse();   // 8va → 1ra, como se piensan los niveles
  const toggle = (c) => {
    if (value.includes(c)) { if (!bloqueadas.includes(c)) onChange(value.filter(x => x !== c)); }
    else onChange([...value, c].sort((a, b) => b - a));
  };

  return (
    <div ref={caja} className="relative">
      <button type="button" id={id} disabled={disabled} onClick={() => setAbierto(a => !a)} aria-haspopup="listbox" aria-expanded={abierto}
        className="input flex items-center justify-between text-left disabled:opacity-60">
        <span className={value.length ? '' : 'text-muted-foreground'}>{value.length ? `${value.length} categoría(s)` : 'Elegí una o varias categorías'}</span>
        <ChevronDown className={`w-4 h-4 transition-transform ${abierto ? 'rotate-180' : ''}`} />
      </button>
      {abierto && (
        <ul role="listbox" aria-multiselectable="true" className="absolute z-20 mt-1 w-full rounded-lg border border-border bg-card shadow-xl py-1 max-h-64 overflow-y-auto">
          {orden.map(c => {
            const sel = value.includes(c);
            return (
              <li key={c} role="option" aria-selected={sel}>
                <button type="button" onClick={() => toggle(c)} disabled={sel && bloqueadas.includes(c)}
                  className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-muted disabled:opacity-60">
                  <span className={`grid place-items-center w-4 h-4 rounded border ${sel ? 'bg-primary border-primary text-primary-foreground' : 'border-border'}`}>{sel && <Check className="w-3 h-3" />}</span>
                  {catNombre(c)}
                  {sel && bloqueadas.includes(c) && <span className="ml-auto text-[11px] text-muted-foreground">con inscriptos</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mt-2" aria-label="Categorías elegidas">
          {value.map(c => (
            <span key={c} className="inline-flex items-center gap-1 rounded-full bg-primary/15 text-primary text-xs font-medium pl-2.5 pr-1 py-1">
              {catNombre(c)}
              {!disabled && !bloqueadas.includes(c) && (
                <button type="button" onClick={() => toggle(c)} className="rounded-full p-0.5 hover:bg-primary/20" aria-label={`Quitar ${catNombre(c)}`}><X className="w-3 h-3" /></button>
              )}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Selector del cuadro: cada DIVISIÓN (categoría + género, ej. "5ta Femenino") tiene sus parejas, zonas y
 * llave. value / onChange usan la clave de la división ("5:femenino").
 */
export function CategoriaTabs({ categorias = [], value, onChange }) {
  if (categorias.length < 2) return null;
  const clave = (c) => c.clave || String(c.categoria_id);
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="División del cuadro">
      <span className="text-xs text-muted-foreground mr-1">División:</span>
      {categorias.map(c => (
        <button key={clave(c)} role="tab" aria-selected={String(value) === clave(c)} onClick={() => onChange(clave(c))}
          className={`inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1 rounded-full text-sm border ${String(value) === clave(c) ? 'border-primary bg-primary/15 text-primary font-medium' : 'border-border text-muted-foreground hover:text-foreground'}`}>
          {c.nombre || catNombre(c.categoria_id)}
          {c.estado && <span className={`${ESTADO_CATEGORIA[c.estado]?.cls} !text-[10px] !px-1.5 !py-0`}>{ESTADO_CATEGORIA[c.estado]?.label}</span>}
        </button>
      ))}
    </div>
  );
}

/**
 * Nombres de las categorías SOLO para este torneo (modalidades relámpago), ej. 8va → "SUMA 15".
 * Es visual: la categoría sigue siendo la del catálogo. value: { [categoria_id]: nombre } · onChange(obj).
 * El nombre queda en el formulario; se guarda en la base al guardar el torneo.
 */
export function NombresCategorias({ categorias = [], value = {}, onChange, disabled = false }) {
  const [editando, setEditando] = useState(null);
  const [texto, setTexto] = useState('');
  const [error, setError] = useState('');
  if (!categorias.length) return null;

  const abrir = (c) => { setEditando(c); setTexto(value[c] || catNombre(c)); setError(''); };
  const cancelar = () => { setEditando(null); setError(''); };
  const guardar = () => {
    const s = texto.replace(/\s+/g, ' ').trim();
    if (!s) return setError('El nombre no puede quedar vacío (usá "Restaurar nombre original").');
    if (s.length > NOMBRE_CAT_MAX) return setError(`Máximo ${NOMBRE_CAT_MAX} caracteres.`);
    if (!nombreCatValido(s)) return setError('Usá letras, números y signos básicos.');
    onChange({ ...value, [editando]: s.toLowerCase() === catNombre(editando).toLowerCase() ? '' : s });
    cancelar();
  };
  const restaurar = (c) => { onChange({ ...value, [c]: '' }); cancelar(); };

  return (
    <div className="rounded-lg border border-border p-3 space-y-2">
      <div>
        <div className="text-sm font-medium">Nombre de las categorías en este torneo</div>
        <p className="text-xs text-muted-foreground">Opcional. Cambia solo cómo se ve en este torneo (ej. 8va → SUMA 15); no modifica la categoría ni otros torneos.</p>
      </div>
      <ul className="space-y-2">
        {categorias.map(c => {
          const propio = value[c];
          if (editando === c) {
            return (
              <li key={c} className="rounded-lg bg-muted/40 p-2 space-y-2">
                <label className="block text-xs text-muted-foreground" htmlFor={`nombre-cat-${c}`}>Categoría original: <strong className="text-foreground">{catNombre(c)}</strong> · Nombre para este torneo</label>
                <input id={`nombre-cat-${c}`} className="input w-full text-base" value={texto} maxLength={NOMBRE_CAT_MAX} autoFocus enterKeyHint="done"
                  onChange={e => setTexto(e.target.value)}
                  onFocus={e => e.target.scrollIntoView?.({ block: 'center', behavior: 'smooth' })}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); guardar(); } else if (e.key === 'Escape') cancelar(); }} />
                <div className="flex items-center justify-between text-[11px] text-muted-foreground"><span className="text-red-500">{error}</span><span>{texto.trim().length}/{NOMBRE_CAT_MAX}</span></div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="btn-primary min-h-[40px] flex-1 sm:flex-none" onClick={guardar}>Guardar</button>
                  <button type="button" className="btn-outline min-h-[40px] flex-1 sm:flex-none" onClick={cancelar}>Cancelar</button>
                  {propio && <button type="button" className="btn-outline min-h-[40px] w-full sm:w-auto inline-flex items-center justify-center gap-1" onClick={() => restaurar(c)}><RotateCcw className="w-4 h-4" />Restaurar nombre original</button>}
                </div>
              </li>
            );
          }
          return (
            <li key={c} className="flex items-center gap-2 min-w-0">
              <div className="min-w-0 flex-1">
                <div className="font-medium truncate">{propio || catNombre(c)}</div>
                {propio && <div className="text-xs text-muted-foreground">Original: {catNombre(c)}</div>}
              </div>
              {!disabled && (
                <button type="button" onClick={() => abrir(c)} className="shrink-0 grid place-items-center w-10 h-10 rounded-lg hover:bg-muted" aria-label={`Editar nombre de ${catNombre(c)}`} title="Editar nombre">
                  <Pencil className="w-4 h-4" />
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
