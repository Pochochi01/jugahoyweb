# Grilla de partidos (orden de juego general)

Pestaña **Torneos → Grilla de partidos**. Muestra todos los partidos del torneo, de todas las divisiones (categoría × género), en un único orden de juego por cancha.

## Modelo: sin sistema paralelo

| Concepto | De dónde sale |
|---|---|
| Orden de juego | Cada horario (`fecha` + `hora`) programado de `torneo_partidos`, en orden cronológico |
| Cancha | Cada cancha cedida al torneo (`torneo_canchas`). La cantidad sale del torneo (2, 4, 6, 10…) |
| Número de partido | Correlativo: orden por orden, cancha por cancha |
| FINALIZADO | `estado` jugado / walkover (existente) |
| EN CURSO | `torneo_partidos.iniciado_at` y sin resultado (**nuevo**) |
| PRÓXIMO | **Calculado**: por cancha, el primer partido sin terminar ni iniciar. No se guarda |
| PENDIENTE | El resto. Sin las dos parejas se muestra "a definir" y no se inicia |

## Acciones (backend: `services/torneos/grillaService.js`)

| Endpoint | Permiso | Qué hace |
|---|---|---|
| `GET /torneos/:id/grilla` | staff del torneo | Canchas, órdenes con una celda por cancha, en curso y próximos por cancha, partidos sin programar |
| `POST /torneos/:id/grilla/intercambiar { a, b, posiciones }` | `tournament.match.reschedule` | Intercambia cancha + día + hora entre dos partidos |
| `POST /torneos/:id/iniciar` | `tournament.play.manage` (**nuevo**) | Inicia el torneo |
| `POST /torneos/:id/grilla/canchas/:fieldId/siguiente` | `tournament.play.manage` | Cancha libre → inicia su siguiente partido habilitado |

**Intercambio** (en una transacción, con lock de los dos partidos en orden de id):

- Solo entre partidos pendientes o próximos. Los EN CURSO y FINALIZADOS responden 409.
- Las dos canchas tienen que estar cedidas al torneo.
- **Dependencias:**
  - un partido no puede quedar antes de que terminen los que definen a sus parejas (G1vP2 / G2vP1 y rondas de llave);
  - tampoco después del partido de la ronda siguiente que depende de él.
- Una pareja no puede quedar jugando dos partidos a la vez.
- En los relámpago se mantiene el orden P1, P2, P3… de cada zona.
- **Concurrencia:** el cliente manda las `posiciones` que veía. Si otro administrador movió algo mientras tanto, responde 409 (`CONFLICTO`) y la pantalla se actualiza.
- Queda auditado como reprogramación (`torneo_reprogramaciones`, con usuario y motivo) y la agenda del club se sincroniza.
- No toca parejas, división, zona, ronda, estado ni resultados.

**Iniciar torneo:**

- Es idempotente: queda bloqueado el torneo mientras se procesa, y si ya estaba iniciado responde `ya_iniciado` sin cambiar nada.
- Valida que haya canchas cedidas y orden de juego.
- Pone EN CURSO, en cada cancha, el primer partido **habilitado**: con las dos parejas definidas y sin una pareja jugando en otra cancha.

**Avance:**

- Al cargar el resultado (pantalla de siempre) el partido queda FINALIZADO y su cancha libre. **No arranca solo** el siguiente.
- "Iniciar siguiente" en esa cancha arranca el siguiente partido habilitado. Las demás canchas siguen igual.
- No se permiten dos partidos en curso en una misma cancha.

## Pantalla (`components/torneos/GrillaPartidos.jsx`)

- Barra con **INICIAR TORNEO**, **VER PRÓXIMOS PARTIDOS** y actualizar. Se actualiza sola cada 20 s.
- Órdenes en filas y una tarjeta por cancha. Cada tarjeta muestra:
  - número de partido, cancha y orden;
  - las dos parejas (o "a definir");
  - división e instancia;
  - el estado con color **y texto**: EN CURSO verde, PRÓXIMO amarillo, PENDIENTE neutro, FINALIZADO gris.
- **Dos toques:**
  - el primero selecciona (borde azul) y aparece una barra con "Cancelar"; tocar el mismo partido o Esc también cancela;
  - el segundo intercambia;
  - el aviso trae **Deshacer** para corregir un toque accidental sin pedir una confirmación extra.
- Panel por cancha: EN CURSO / PRÓXIMO y "Iniciar siguiente" cuando la cancha está libre.
- **Responsive:** las tarjetas se acomodan solas (`auto-fill` / `minmax`), sin tablas rígidas ni scroll horizontal. Los botones miden 40-44 px.

## Migración 078

- `torneos.iniciado_at` e `iniciado_por`.
- `torneo_partidos.iniciado_at`.
- Índice `(torneo_id, field_id, fecha, hora)`.

No modifica datos existentes. **Rollback:** `db:migrate:undo`, que quita esas columnas.

## Pruebas

`npm run test:torneos:grilla` (32 verificaciones). Cubren:

- 2, 4, 6 y 10 canchas;
- intercambio entre divisiones, órdenes y canchas: persistido, auditado y reflejado en la agenda;
- dependencias;
- dos administradores a la vez;
- permisos;
- iniciar dos veces (también en paralelo);
- en curso y próximos;
- en curso y finalizados no se mueven;
- avance independiente por cancha;
- resultados intactos.

Las demás suites de torneos siguen en verde.

## Colores por división
Cada partido trae `division_color`: un índice estable dentro del torneo, calculado sobre todas sus divisiones (`torneo_categorias`, ordenadas 8va → 1ra y Masculino, Femenino, Mixto).
- Depende solo de la división (categoría + género), no de la cancha ni del orden.
- No cambia al intercambiar partidos, al recargar ni con el filtro de categorías ocultas.
- No se guarda nada en la base.

**En el frontend** (`GrillaPartidos.jsx`):
- `PALETA` tiene 12 fondos semitransparentes al 10%, que se leen bien en modo claro y oscuro.
- La paleta no usa verde ni amarillo, porque son los colores de EN CURSO y PRÓXIMO.
- El estado se muestra con el borde y la etiqueta; el color de fondo es la división.
- Cada tarjeta muestra además un punto de color y el nombre de la división, y hay una referencia arriba de la grilla.
- Con más de 12 divisiones, los colores se repiten (el nombre escrito las sigue distinguiendo).

## Reapertura por división
- `POST /inscripciones/reabrir` requiere identificar una sola división (`"8:femenino"`).
- Solo la categoría, o ninguna división, se acepta únicamente si eso corresponde a una sola división; si no, responde 400.
- No cambia el estado general del torneo.

**En el panel:**
- El modal muestra "División: …" (con el nombre personalizado si lo tiene) y no pide categoría ni género.
- El alta de parejas desde una pestaña de división usa esa división fija (`InscripcionForm divisionFija`).

**Test:** `npm run test:torneos:reabrir-colores`.

## Intercambio con renumeración automática de zonas

**Antes:** en torneos relámpago, `intercambiar` rechazaba con `409 ORDEN_ZONA` cualquier intercambio que dejara
los partidos de una zona fuera de su orden de generación (P1 ≤ P2 ≤ …). Era una restricción de *numeración*,
no deportiva: las dependencias reales (ganador/perdedor de un partido que define a las parejas de otro) se validan
aparte con `siguiente_partido_id` / `perdedor_partido_id` (`409 DEPENDENCIA`).

**Ahora:** el intercambio se permite y, en la misma transacción, `renumerarZona()` recalcula la columna existente
`torneo_partidos.orden` de cada zona afectada (una o dos):

1. Partidos de la zona (`ronda = 'zona'`) ordenados por fecha + hora, luego cancha (orden de la grilla), luego orden previo e id.
2. Los no programados quedan al final, en su orden previo.
3. Se escribe `orden = 1..n` solo donde cambió. No se tocan ids, parejas, zona, categoría, resultados ni vínculos.

La respuesta incluye `intercambio.renumerados: [{ id, antes, despues }]` y la grilla muestra el nuevo `Zona X · Pn`.
Las etiquetas "Ganador P1 / Perdedor P2" del fixture se calculan con `orden`, así que siguen siendo coherentes.
Las tablas de posiciones no usan `orden`.

**Siguen bloqueando (restricciones reales):** partido finalizado (`FINALIZADO`) o en curso (`EN_CURSO`), sin programar,
cancha no cedida, dependencias entre partidos (`DEPENDENCIA`), una pareja en dos partidos a la vez (`PAREJA_OCUPADA`)
y la posición desactualizada por otro administrador (`CONFLICTO`, con lock `FOR UPDATE` de las filas).
Cualquier error revierte toda la transacción; los errores no previstos (5xx) se registran con `console.error`.

La reprogramación manual de un partido (`PUT /partidos/:id`) mantiene su validación de orden en relámpago: no se modificó.

**Frontend:** el 1º toque marca el partido con "1", el 2º con "2" (anillo neutro, distinto de los colores de división),
y un panel pide confirmación mostrando origen → destino de ambos. Tras confirmar, el aviso informa los P renumerados
y ofrece "Deshacer".

**Colores (v2):** paleta de 12 tonos de alto contraste (azul, naranja, violeta, rojo, cian, rosa, índigo, marrón,
turquesa, fucsia, pizarra, bordó), franja izquierda sólida + fondo al ~12% + etiqueta sólida con el nombre en blanco.
Índice `division_color` del backend (sin cambios). Desde la división 13, el color se repite con franja rayada.

Test: `npm run test:torneos:grilla:orden`.

## Slots, mover a slot vacío, optimizar e intercambio de parejas entre zonas

### Slots en la grilla (`GET /grilla`)
Se muestran TODOS los turnos posibles: `fx.generarSlots` (canchas cedidas × franjas de `torneo_canchas.disponibilidad_horaria`
× `duracion_partido`, la misma función que arma el fixture). Cada celda trae `slot.estado`:
`libre` · `ocupado` (partido del torneo, también de divisiones ocultas o de otro horario que lo cubre) ·
`bloqueado` (agenda del complejo: reservas, clases, otros torneos — `ocupacionExterna()`, extraída de `slotsDisponibles()`) ·
`no_disponible` (fuera de la franja de esa cancha). Nuevos campos: `ordenes[].con_partidos`, `celdas[].fecha/hora/slot`,
`slots {total, libres, ocupados, bloqueados}`. `orden` pasa a ser el número de horario de la grilla completa.

### Mover (`POST /grilla/mover { partido_id, field_id, fecha, hora, posicion }`)
Permiso `tournament.match.reschedule` + granulares `change_date/time/court` (los de la reprogramación manual).
Transacción con lock del torneo (serializa mover / intercambiar / optimizar) y del partido. Valida: partido del torneo,
no finalizado ni en curso (`FINALIZADO` / `EN_CURSO`), posición vista (`CONFLICTO`), cancha cedida, slot dentro de la
franja y sin ocupación ajena (`SLOT_NO_DISPONIBLE`), sin otro partido del torneo (`SLOT_OCUPADO`), dependencias
(`DEPENDENCIA`) y parejas sin superposición con descanso mínimo (`PAREJA_OCUPADA`). Renumera la zona y re-escribe la
agenda general (libera el turno viejo). Auditoría en `torneo_reprogramaciones`.

### Optimizar (`POST /grilla/optimizar { aplicar }`)
`aplicar:false` = vista previa. Re-distribuye los partidos de ZONA movibles (no finalizados ni en curso, programados o no)
con `fx.programar` sobre todos los slots libres; fijos: finalizados, en curso y llave. Si el torneo arrancó, nada antes
del último partido iniciado. Solo aplica si mejora (más programados, o termina antes / más compacto) y nunca deja sin
horario a un partido que lo tenía.

### Algoritmo de distribución (`fx.programar`)
Antes: cada partido tomaba su primer slot posible. Ahora: se recorren los slots en orden cronológico y por cancha, y
cada slot libre toma el primer partido compatible de la lista de prioridad (más restringido primero / orden de zona en
relámpago / dependencias). Pasada 1 dentro de preferencias horarias; pasada 2 el resto (fuera_preferencia). Respeta
descanso, dependencias, `minDe`/`minAbs`, `usados` y la agenda. Los huecos quedan solo cuando ningún partido pendiente
puede jugarse ahí.

### Intercambio de parejas entre zonas (`POST /zonas/intercambiar-parejas { pareja_a, pareja_b }`)
`services/torneos/zonasIntercambio.js`. La unidad es la PAREJA. Misma división, zonas distintas, llave sin generar y sin
partidos jugados / en curso / con resultado en esas dos zonas (`OTRA_DIVISION`, `MISMA_ZONA`, `LLAVE_GENERADA`,
`CON_RESULTADOS`). Cada pareja toma el lugar de la otra: `zona_id` y `numero_zona` intercambiados, en los partidos de la
Zona A X→Y y en los de la Zona B Y→X (fecha, hora y cancha se conservan), sorteo/desempate de la zona remapeados, tablas
recalculadas, `fuera_preferencia` recalculado e informado. Auditoría en `torneo_zonas_historial` (`metodo = intercambio_parejas`).
Mismo permiso que armar zonas (acceso al módulo del club).

Test: `npm run test:torneos:grilla:slots`.

## Cargar resultado desde la grilla (EN CURSO → FINALIZADO → arranca el PRÓXIMO)

Tocar una tarjeta EN CURSO (en la grilla o en "En curso y próximos") abre el `ResultadoModal` existente (mismas
reglas de validación por fase). Al guardar, el frontend llama al endpoint de siempre
`PUT /partidos/:id/resultado` con `avanzar_siguiente: true`.

`torneoService.registrarResultado(..., { avanzarSiguiente })`, en UNA transacción:
1. lock del torneo (serializa con "Iniciar torneo" / "Iniciar siguiente") y del partido;
2. guarda el resultado y lo finaliza (`jugado` / `walkover`), avance en la llave, tablas — todo como antes;
3. si el partido estaba EN CURSO (`iniciado_at` y sin resultado previo) y el torneo está iniciado, `grillaService.arrancarCancha`
   inicia el PRÓXIMO de esa misma cancha: el primero de su columna (orden de la grilla) sin terminar ni iniciar,
   con las dos parejas definidas y que no estén jugando en otra cancha (mismo criterio que "Iniciar siguiente").
Si el resultado es inválido o algo falla, no se guarda nada ni se activa otro partido. Una corrección de un partido ya
finalizado no avanza. Dos guardados simultáneos: el lock serializa; el segundo es una corrección (un solo resultado,
un solo avance). Sin `avanzar_siguiente` (sección Partidos, otras pantallas) el comportamiento no cambia. El avance
requiere el permiso `tournament.play.manage` (si no, solo se guarda el resultado). Respuesta: `avance: { field_id, iniciado }`
(`iniciado: null` si no hay próximo habilitado).

Test: `npm run test:torneos:grilla:resultado`.

## Página pública y compartir por WhatsApp

- **Botón "Página pública"** (encabezado del torneo, visible también en la Grilla): menú con
  *Ver página pública*, *Compartir por WhatsApp* (`https://wa.me/?text=…`, abre la app en el celular
  y WhatsApp Web en escritorio) y *Copiar enlace*. Componente `frontend/src/components/torneos/PaginaPublicaMenu.jsx`.
- **Enlace**: `https://<dominio>/torneos/:id` — la página pública que ya existía. Se arma con
  `window.location.origin` (o `VITE_PUBLIC_URL` si se define). Sin tokens ni datos de sesión.
- **Pestaña "Grilla"** en la página pública (`GrillaPublica.jsx`): solo lectura, refresco cada 30 s mientras se juega.
- **Endpoint** `GET /api/torneos/public/:torneoId/grilla` (sin login) → `grillaService.grillaPublica`:
  misma fuente que la administración, con **lista blanca** de campos (sin DNI, WhatsApp, e-mail,
  usuarios, estados de turnos del complejo ni flags administrativos; solo horarios con partidos).
- **Disponibilidad**: igual que el resto de la página pública — torneos de pádel que no están en
  `borrador` (incluye finalizados y cancelados). Borrador / inexistente / id no numérico → 404.
- **Escritura**: no hay ningún endpoint público de escritura nuevo; todas las rutas administrativas
  siguen bajo `/club/:id/...` con autenticación y permisos (401 sin sesión).
- Test: `npm run test:torneos:publico:grilla`.

## Trasladar una pareja a otra zona (sin reemplazo)

- Mismo modal que "Intercambiar parejas" (Torneos → Partidos), con selector **Intercambiar dos parejas / Trasladar una pareja**.
- `POST /api/torneos/club/:id/torneos/:tid/zonas/trasladar-pareja { pareja_id, zona_origen_id?, zona_destino_id, aplicar }`
  (mismo permiso que el intercambio y el armado de zonas). `aplicar=false` = **vista previa**: ejecuta todo
  en una transacción y la revierte, así que muestra exactamente lo que va a pasar.
- Servicio `zonasIntercambio.trasladarPareja`: borra los partidos de las DOS zonas (solo si ninguno tiene
  resultado, está en curso o jugado, y la llave no existe) y los regenera con los mismos helpers de
  "Generar zonas" (`torneoService.crucesDeZona` + `crearPartidosZona`), programándolos en los turnos libres.
  Todos contra todos: 3 parejas = 3 partidos, 4 = 6, 5 = 8 (sorteo + compensatorio). Tradicional: 4 = formato APA.
- Límites: la zona de origen no puede quedar con menos de 3 parejas (ni menos que las que clasifican);
  relámpago todos contra todos admite zonas de hasta 5.
- Auditoría: `torneo_zona_historial` con `metodo='traslado_pareja'` y los partidos reemplazados (con horarios).
- Test: `npm run test:torneos:traslado`.

## Ver próximos partidos

- Muestra SOLO los partidos con estado de grilla `'proximo'` (lo calcula `grillaService`: el primero sin
  terminar ni iniciar de cada cancha, con el torneo iniciado). En la base no existe un estado "próximo"
  (`torneo_partidos.estado` = pendiente / programado / jugado / walkover), así que nunca se usa la fecha
  ni la falta de resultado. Filtro: `frontend/src/utils/grillaProximos.js` (`proximosDe`).
- Mientras está activa, se ocultan la grilla completa, el panel "En curso" y "Sin programar".
  Filtro opcional por categoría. Vacío → "No hay próximos partidos disponibles".
- Se actualiza con la recarga automática de la grilla (cada 20 s) y al guardar resultados / iniciar partidos.
- Test: `npm run test:torneos:grilla:proximos`.
