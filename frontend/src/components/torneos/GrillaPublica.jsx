import { ESTADO, colorDiv, EtiquetaDiv, HorarioCancha } from './GrillaPartidos';
import { fechaCorta, setsTxt } from '../../utils/torneos';

/**
 * Grilla de partidos PÚBLICA (solo lectura): sin botones, sin selección, sin acciones.
 * Datos: GET /torneos/public/:id/grilla (lista blanca de campos en el backend).
 * Responsive: en celular cada horario es una lista vertical de tarjetas (sin scroll horizontal);
 * desde md las canchas se ven en columnas.
 */
function Resultado({ p }) {
  const r = p.resultado;
  if (!r) return null;
  return (
    <div className="text-xs font-semibold tabular-nums">
      {r.walkover ? 'W.O.' : setsTxt(r.sets, r.tie_breaks)}
    </div>
  );
}

function Pareja({ nombre, gano }) {
  return <div className={`text-sm leading-snug break-words ${gano ? 'font-bold' : ''}`}>{nombre || <span className="text-muted-foreground italic">A definir</span>}{gano && ' ✓'}</div>;
}

function TarjetaPublica({ p, conFecha = false }) {
  const e = ESTADO[p.estado] || ESTADO.pendiente;
  const col = colorDiv(p);
  return (
    <div style={{ backgroundColor: col.fondo }} className={`relative min-w-0 rounded-xl border-2 pl-4 pr-3 py-2.5 overflow-hidden ${e.card}`}>
      <span className="absolute left-0 inset-y-0 w-2" style={{ background: col.franja }} aria-hidden="true" />
      <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
        <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${e.badge}`}>{e.label}</span>
        <EtiquetaDiv p={p} />
        <span className="text-[11px] text-muted-foreground ml-auto">Partido {p.numero}</span>
      </div>
      <div className="text-[11px] text-muted-foreground mb-1 truncate">{p.instancia}</div>
      <Pareja nombre={p.pareja1} gano={p.resultado?.ganador === 1} />
      <div className="text-[11px] text-muted-foreground">vs</div>
      <Pareja nombre={p.pareja2} gano={p.resultado?.ganador === 2} />
      <Resultado p={p} />
      <HorarioCancha p={p} conFecha={conFecha} />
    </div>
  );
}

export default function GrillaPublica({ data }) {
  if (!data) return <p className="text-sm text-muted-foreground">Cargando grilla…</p>;
  if (!data.ordenes?.length) return <p className="text-sm text-muted-foreground">La grilla de partidos todavía no está programada.</p>;
  const enJuego = (data.en_curso || []).filter(x => x.partido);
  const cols = Math.min(Math.max(data.canchas.length, 1), 4);
  let fechaPrev = null;
  return (
    <div className="space-y-4 min-w-0">
      <div className="text-sm text-muted-foreground">
        {data.totales.finalizados} de {data.totales.partidos} partidos jugados{data.totales.en_curso ? ` · ${data.totales.en_curso} en curso` : ''}
      </div>
      {enJuego.length > 0 && (
        <section className="space-y-2">
          <h3 className="font-semibold">En juego ahora</h3>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2">{enJuego.map(x => <TarjetaPublica key={x.partido.id} p={x.partido} conFecha />)}</div>
        </section>
      )}
      {data.ordenes.map(o => {
        const titulo = o.fecha !== fechaPrev ? fechaCorta(o.fecha) : null;
        fechaPrev = o.fecha;
        const celdas = o.celdas.filter(c => c.partido);
        return (
          <section key={o.orden} className="space-y-2">
            {titulo && <h3 className="font-semibold pt-2 border-t border-border">{titulo}</h3>}
            <div className="text-xs font-bold text-muted-foreground">{String(o.hora).slice(0, 5)} hs</div>
            <div className={`grid gap-2 grid-cols-1 sm:grid-cols-2 ${cols >= 3 ? 'lg:grid-cols-3' : ''} ${cols >= 4 ? 'xl:grid-cols-4' : ''}`}>
              {celdas.map(c => <TarjetaPublica key={c.partido.id} p={c.partido} />)}
            </div>
          </section>
        );
      })}
    </div>
  );
}
