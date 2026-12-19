# Categorías con menos de 3 inscripciones (ocultas tras el cierre)

Es solo visual y se calcula en cada consulta: no hay migración ni se guarda ningún estado. No se borra ni modifica nada.

## Regla (`services/torneos/visibilidad.js`)
Se evalúa por torneo y por división (`categoria_id` + `genero`); nunca por el nombre visible.

**Inscripción válida**
- Pareja con `estado_pago` pendiente o pagado (la misma regla que el cupo).
- Se cuentan parejas, no jugadores.
- Las inscripciones canceladas y reembolsadas no cuentan.

**Inscripciones cerradas** (por torneo)
- El torneo está en zonas, llaves o finalizado (pasa a zonas automáticamente al armar las zonas de una división).
- Y ninguna división fue reabierta.
- Al reabrir se vuelve a mostrar todo. Al volver a armar zonas, se recalcula.

**Oculta** = cerradas **y** menos de 3 válidas **y** sin actividad.
- Actividad = algún partido con resultado o en curso.
- Una división con actividad nunca se oculta.

## Dónde se aplica
**Lo público** nunca recibe las divisiones ocultas:
- listado y detalle;
- fixture (el selector, y pedir directamente una categoría oculta devuelve otra visible);
- portal del jugador (salvo su propia categoría).

**El panel** recibe todas, cada una con `inscriptas` y `oculta`.
- `TorneoManager` las filtra en un solo lugar: pestañas de división, inscripciones, partidos, llave, posiciones y grilla.
- La casilla "Mostrar categorías con menos de 3 inscripciones" las vuelve a mostrar e indica cuántas inscriptas tiene cada una.
- Datos del torneo y canchas usan siempre el torneo completo, así que editar no quita categorías.

**Grilla:** `GET /torneos/:id/grilla?todas=1` incluye las ocultas.

## Cambios
**Backend**
- Nuevo: `services/torneos/visibilidad.js`.
- `torneosController`: `conCategorias(…, { publico })`; `cambiarEstado` ahora devuelve las categorías.
- `torneoPublicController`.
- `torneoService.fixture`.
- `grillaService.grilla`.
- `playerPortalService`, que además ahora muestra el nombre personalizado.

**Frontend**
- `TorneoManager.jsx`.
- `GrillaPartidos.jsx`.
- `services/torneosService.js`.

**Test:** `npm run test:torneos:visibilidad`.

## Corrección: categoría × género
El conteo y la regla ya eran por división (torneo + `categoria_id` + `genero`). El problema era que varios lugares rearmaban las divisiones como "todas las categorías × todos los géneros" y anunciaban combinaciones ocultas.

**Errores corregidos**
- **Resumen del torneo** (panel, listado del dashboard y páginas públicas): mostraba "8va · Masculino · Femenino". Ahora `divisionesTexto(t)` arma el texto desde las divisiones reales y visibles, por ejemplo "8va Femenino / Mixto · 7ma Masculino".
- **API pública:** `generos` incluía todos los géneros habilitados. Ahora incluye solo los que tienen alguna división visible.
- **Filtro de género en Inscripciones (panel):** ofrecía todos los géneros del torneo. Ahora ofrece solo los de las divisiones listadas.
- **Portal del jugador:** la excepción "es mi categoría" comparaba solo `categoria_id`. Ahora compara categoría y género de la pareja.

**Test:** `npm run test:torneos:visibilidad:genero` (21/21).
