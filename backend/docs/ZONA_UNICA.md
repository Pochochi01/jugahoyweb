# Zona Única - Todos contra Todos

Modalidad de torneo con una sola zona. Todas las parejas juegan contra todas y **cada set ganado vale 1 punto**. Al terminar la zona, el **1° y el 2° juegan la final** automáticamente, con su propia configuración.

## Qué se reutiliza (sin duplicar)

| Pieza existente | Uso en Zona Única |
|---|---|
| `torneos.formato` y `formato_partidos` (motor de formatos relámpago) | `formato = 'zona_unica'`. La configuración guarda la regla de la fase regular (`zonas`), la de la final (`final`) y el método de carga (`carga`) |
| `fx.roundRobin` | Fixture todos contra todos (una zona, sin partido compensatorio) |
| `generarZonas` y siembra en serpiente | Con 1 zona (`cantidadZonasDe` = 1) |
| Programación secuencial de los relámpago | Los horarios siguen el orden P1…Pn |
| `registrarResultado`, `resultValidation` y `ResultadoModal` | Validan con la regla de la fase. Se agregaron la carga "en sets" y los empates |
| `tablaZona` y `recalcularTablaZona` | Opciones `puntosPorSet`, `criterios` y `desempate`. Las demás modalidades usan el ordenamiento de siempre |
| Llave automática al terminar las zonas (`generarLlave`) | Con 1 zona y 2 clasificados (`clasifican_por_zona = 2`), el armador produce la final 1° vs 2° |
| `Bracket`, campeón y finalización | Vista de la final, campeón, categoría finalizada y puntos anuales si corresponde |

## Configuración (`formato_partidos`)

**Fase regular**, según la cantidad de sets:

| Cantidad de sets | Tipo de partido |
|---|---|
| 1 set | `un_set` |
| 2 sets | `dos_sets`: se juegan los 2 y **1-1 es empate**. Con "súper tie-break en caso de empate" pasa a `dos_sets_super_tb` |
| 3 sets | `mejor_de_3` |
| Súper tie-break | `super_tb`: el partido es un súper tie-break a N puntos (vale 1 set) |

En todos los casos se configuran los games por set, el tie-break del set y los puntos del súper tie-break.

**Final**, según la cantidad de sets:

| Cantidad de sets | Tipo de partido |
|---|---|
| 1 set | `un_set` |
| 2 sets + súper tie-break | `dos_sets_super_tb` |
| 3 sets, o 2 sin súper tie-break | `mejor_de_3` (3er set completo) |

La final no admite empate.

**Método de carga:**

- `detalle`: los games de cada set (6-4 / 4-6 / 10-7). El sistema calcula el ganador, los sets y los puntos.
- `sets`: solo los sets ganados por cada pareja (2-1). Se valida contra los marcadores posibles de la regla (`marcadoresValidos`) y se guarda en `torneo_resultados.marcador_sets`, sin games.

## Tabla general

| Columna | Qué cuenta |
|---|---|
| PJ | Partidos jugados |
| PG | Partidos ganados |
| PE | Partidos empatados (2 sets 1-1); solo aparece si hubo empates |
| PP | Partidos perdidos |
| SF / SC | Sets a favor / sets en contra |
| DS | Diferencia de sets |
| Pts | Sets ganados (1 punto por set) |

Notas sobre la tabla:

- Un W.O. suma los sets mínimos para ganar al ganador.
- El súper tie-break cuenta como 1 set y sus puntos no suman como games.

**Desempates** (`fx.CRITERIOS`, ampliable agregando una entrada):

1. Puntos.
2. Diferencia de sets.
3. Sets ganados.
4. **Resultado entre sí**: mini tabla de victorias entre las parejas empatadas. Con 3 o más empatadas, un empate circular sigue empatado.
5. **Sorteo manual** del administrador (`torneo_zonas.desempate`).

Los empates que ningún criterio resuelve se marcan con `torneo_tabla_posiciones.empate_grupo`.

## Final automática

- Al cargarse el último partido de la zona, se arma la final 1° vs 2° con la regla de final.
- Si el 2° y el 3° quedaron empatados en todos los criterios, la final no se arma: responde 409 con `codigo: 'EMPATE_SORTEO'`.
- El administrador define el sorteo en **Posiciones → Definir sorteo** (`PUT /torneos/:id/zonas/:zonaId/desempate { orden }`, solo administrador del club). La tabla se recalcula y la final se arma sola.

## Base de datos (migración 076)

| Tabla.columna | Tipo | Default | Uso |
|---|---|---|---|
| `torneos.formato` | ENUM + `zona_unica` | — | Nueva modalidad |
| `torneo_resultados.marcador_sets` | JSON | NULL | Resultado cargado en sets ([2, 1]) |
| `torneo_zonas.desempate` | JSON | NULL | Sorteo manual `{ pareja_id: orden }` |
| `torneo_tabla_posiciones.empate_grupo` | TINYINT | NULL | Empate pendiente de sorteo |

Todos los valores por defecto son neutros: los torneos y resultados existentes no cambian.

**Rollback:**

1. `db:migrate:undo`: pasa los `zona_unica` a `relampago` y quita las columnas.
2. Revertir:
   - en el backend: `formatoPartido` (las dos copias), `tablaZona`, `registrarResultado`, `definirDesempate` y la ruta del sorteo;
   - en el frontend: `FormatoZonaUnica`, `SorteoModal`, `TablaSets` y el modo "en sets" de `ResultadoModal`.

## Pruebas

- `npm run test:zona-unica` (6 tests unitarios). Cubren:
  - catálogo;
  - marcadores válidos por cantidad de sets;
  - 2 sets con empate;
  - súper tie-break;
  - tabla de 4 parejas;
  - desempates: circular, sorteo, sets ganados y entre sí;
  - empates de partido;
  - que las otras modalidades no cambien.
- `npm run test:zona-unica:e2e` (26 verificaciones por la API real). Cubren:
  - 4 parejas con carga en sets: fixture, tabla, final automática y campeón;
  - empate circular de 3 parejas: la final espera el sorteo, el sorteo la arma;
  - carga detallada;
  - empate 1-1;
  - súper tie-break;
  - que un torneo tradicional no cambie.
- Regresión completa de torneos, llaves, relámpago, ranking, portal, notificaciones, inscripciones y chat: en verde.
