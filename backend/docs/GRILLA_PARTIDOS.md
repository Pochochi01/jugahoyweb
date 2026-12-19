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
