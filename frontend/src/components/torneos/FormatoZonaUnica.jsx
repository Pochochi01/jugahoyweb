import { Trophy, ListOrdered } from 'lucide-react';
import * as fmt from '../../utils/formatoPartido';

/**
 * Zona Única - Todos contra Todos: configuración de la fase regular, la final y el método de carga.
 * Se guarda como formato_partidos { zonas, final, carga, zona_unica } con las mismas reglas de partido
 * que los relámpago (utils/formatoPartido): el backend valida y normaliza igual.
 *
 * Fase regular · cantidad de sets → tipo de partido:
 *   1 set → un_set · 2 sets → dos_sets (puede empatar) o, con súper TB en caso de empate, dos_sets_super_tb
 *   3 sets → mejor_de_3 · Súper tie-break → super_tb
 * Final: 1 set → un_set · 2 sets + súper TB → dos_sets_super_tb · 3 sets (o 2 sin súper TB) → mejor_de_3
 */
const CANTIDADES_REGULAR = [['1', '1 Set'], ['2', '2 Sets'], ['3', '3 Sets'], ['stb', 'Súper tie-break']];
const CANTIDADES_FINAL = [['1', '1 Set'], ['2', '2 Sets'], ['3', '3 Sets']];

function cantidadDe(r, final = false) {
  if (r.tipo === 'super_tb') return 'stb';
  if (r.tipo === 'un_set') return '1';
  if (r.tipo === 'dos_sets') return '2';
  if (r.tipo === 'dos_sets_super_tb') return final && r.sets_ui === 3 ? '3' : '2';
  return final && r.sets_ui === 2 ? '2' : '3';   // final "2 sets sin súper TB" = 3º set completo
}
const stbDe = (r) => r.tipo === 'dos_sets_super_tb' || r.tipo === 'super_tb';

/** Regla a partir de lo elegido en pantalla. */
function reglaDe({ cantidad, stb, games, tiebreak, super_tiebreak }, final = false) {
  const base = { games, tiebreak, super_tiebreak: super_tiebreak || 10, ventaja: true };
  if (cantidad === 'stb') return { ...base, tipo: 'super_tb', sets_ui: 1 };
  if (cantidad === '1') return { ...base, tipo: 'un_set', sets_ui: 1 };
  if (cantidad === '2') return { ...base, tipo: stb ? 'dos_sets_super_tb' : (final ? 'mejor_de_3' : 'dos_sets'), sets_ui: 2 };
  return { ...base, tipo: final && stb ? 'dos_sets_super_tb' : 'mejor_de_3', sets_ui: 3 };
}

const Campo = ({ label, children, hint }) => (
  <label className="block min-w-0">
    <span className="text-xs text-muted-foreground mb-1 block">{label}</span>
    {children}
    {hint && <span className="text-[11px] text-muted-foreground mt-1 block">{hint}</span>}
  </label>
);
const num = (v, def) => { const n = Number(v); return Number.isInteger(n) ? n : def; };

function Fase({ titulo, icon: Icon, regla, final = false, onChange }) {
  const cantidad = cantidadDe(regla, final);
  const stb = stbDe(regla);
  const set = (cambios) => onChange(reglaDe({ cantidad, stb, games: regla.games, tiebreak: regla.tiebreak, super_tiebreak: regla.super_tiebreak, ...cambios }, final));
  const conGames = cantidad !== 'stb';
  // Súper TB: en la fase regular solo con 2 sets ("en caso de empate"); en la final con 2 o 3 sets
  const ofreceStb = final ? cantidad !== '1' : cantidad === '2';
  return (
    <div className="rounded-xl border border-border p-3 space-y-3 min-w-0">
      <div className="flex items-start justify-between gap-2">
        <div className="text-sm font-semibold flex items-center gap-1.5"><Icon className="w-4 h-4 text-primary" /> {titulo}</div>
        <div className="text-[11px] text-muted-foreground text-right">{fmt.describirRegla(regla)}</div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Campo label={final ? 'Cantidad de sets de la final' : 'Cantidad de sets'}>
          <select className="input" value={cantidad} onChange={e => set({ cantidad: e.target.value, stb: e.target.value === 'stb' ? true : (e.target.value === '1' ? false : stb) })}>
            {(final ? CANTIDADES_FINAL : CANTIDADES_REGULAR).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </Campo>
        {conGames && (
          <Campo label={final ? 'Games por set (final)' : 'Games por set'}>
            <input type="number" inputMode="numeric" min={fmt.LIMITES.games[0]} max={fmt.LIMITES.games[1]} className="input" value={regla.games}
              onChange={e => set({ games: num(e.target.value, regla.games) })} />
          </Campo>
        )}
        {ofreceStb && (
          final ? (
            <Campo label="Súper tie-break en la final">
              <select className="input" value={stb ? 'si' : 'no'} onChange={e => set({ stb: e.target.value === 'si' })}>
                <option value="si">Sí</option><option value="no">No</option>
              </select>
            </Campo>
          ) : (
            <label className="col-span-2 flex items-center gap-2 text-sm min-h-[44px]">
              <input type="checkbox" checked={stb} onChange={e => set({ stb: e.target.checked })} />
              Jugar súper tie-break en caso de empate
            </label>
          )
        )}
        {stb && (
          <Campo label={final ? 'Puntos del súper tie-break (final)' : 'Puntos del súper tie-break'} hint="Ej.: 10, 15 o 21">
            <input type="number" inputMode="numeric" min={fmt.LIMITES.super_tiebreak[0]} max={fmt.LIMITES.super_tiebreak[1]} className="input" value={regla.super_tiebreak || 10}
              onChange={e => set({ super_tiebreak: num(e.target.value, regla.super_tiebreak || 10) })} />
          </Campo>
        )}
        {conGames && (
          <Campo label="Tie-break del set a">
            <input type="number" inputMode="numeric" min={fmt.LIMITES.tiebreak[0]} max={fmt.LIMITES.tiebreak[1]} className="input" value={regla.tiebreak}
              onChange={e => set({ tiebreak: num(e.target.value, regla.tiebreak) })} />
          </Campo>
        )}
      </div>
      {!final && cantidad === '2' && !stb && <p className="text-[11px] text-amber-400">Con 2 sets sin súper tie-break un partido puede terminar 1-1 (empate: 1 punto para cada pareja).</p>}
    </div>
  );
}

export default function FormatoZonaUnica({ value, onChange }) {
  let cfg;
  try { cfg = fmt.normalizarFormato({ ...(value || {}), zona_unica: true }); } catch { cfg = fmt.normalizarFormato({ zona_unica: true }); }
  const guardar = (cambios) => onChange({ zonas: cfg.zonas, final: cfg.final, carga: cfg.carga, zona_unica: true, ...cambios });
  return (
    <section className="md:col-span-2 space-y-3 rounded-xl border border-primary/30 bg-primary/5 p-3 min-w-0">
      <div className="text-sm font-semibold">Zona Única · Todos contra Todos</div>
      <p className="text-[11px] text-muted-foreground -mt-2">
        Todas las parejas juegan contra todas. Cada set ganado vale <strong>1 punto</strong>. Al terminar la zona, el 1° y el 2° juegan la final automáticamente.
        Desempates: puntos, diferencia de sets, sets ganados, resultado entre sí y, si persiste, sorteo del administrador.
      </p>
      <div className="grid md:grid-cols-2 gap-3">
        <Fase titulo="Fase regular" icon={ListOrdered} regla={cfg.zonas} onChange={r => guardar({ zonas: r })} />
        <Fase titulo="Configuración de la final" icon={Trophy} regla={cfg.final} final onChange={r => guardar({ final: r })} />
      </div>
      <Campo label="Método de carga de resultados" hint={cfg.carga === 'sets' ? 'Se carga cuántos sets ganó cada pareja (ej. 2-1): la tabla suma los sets.' : 'Se cargan los games de cada set (ej. 6-4 / 4-6 / 10-7): el sistema calcula ganador, sets y puntos.'}>
        <select className="input md:max-w-xs" value={cfg.carga} onChange={e => guardar({ carga: e.target.value })}>
          {Object.entries(fmt.CARGAS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      </Campo>
    </section>
  );
}
