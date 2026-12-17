# Torneos con varios géneros: divisiones (categoría × género)

## Modelo

| Antes | Ahora |
|---|---|
| `torneos.genero`: un único género | `torneos.generos` (JSON): uno o varios. `genero` se conserva como género principal (compatibilidad) |
| `torneo_categorias` = una fila por categoría (el cuadro) | Una fila por **división**: categoría + `genero`. Único `(torneo_id, categoria_id, genero)` |
| Parejas, zonas, partidos y llave fijada por `categoria_id` | Además `genero`: cada división tiene sus parejas, zonas, partidos, llave, estado, inicio de llave, inscripciones cerradas y puntos anuales |

No se creó una tabla de divisiones nueva: se reutilizó `torneo_categorias`.

**Clave de división** (API y pantallas): `"5:femenino"`. Se sigue aceptando solo `"5"` (o el número 5) cuando la categoría tiene una sola división.

Módulo: `services/torneos/divisiones.js`. Funciones:

- `generosDe`, `normalizarGeneros`;
- `clave`, `claveDe`, `parseClave`, `div`;
- `nombreDivision`;
- `generoParejaOk`, `mensajeGenero`.

## Reglas

- **Alta y edición del torneo:** géneros con checkbox; hay que elegir al menos uno. Las divisiones son las categorías por los géneros elegidos.
- **Deshabilitar una división** (quitar un género o una categoría):
  - si tiene parejas inscriptas (aunque estén canceladas) o fixture, responde **409** con el detalle y no se modifica nada;
  - el administrador resuelve (baja o pase a otra división) o la mantiene habilitada;
  - una división sin parejas se quita sin problema.
- **Inscripción** (panel y web): se elige la categoría y el género **entre los habilitados**. El backend valida:
  - que la combinación esté habilitada (si no: "El torneo no habilita 5ta Mixto…" o "no juega la categoría 6ta");
  - el género de cada jugador según la división: Masculino o Femenino, los dos del mismo género; Mixto, un hombre y una mujer;
  - las reglas que ya existían: cupo, estado, inscripciones cerradas (ahora por división), duplicados, datos obligatorios y categoría del jugador.
- **Un jugador solo puede estar en una pareja por torneo** (regla de duplicados existente). Por eso no puede jugar a la vez 5ta Masculino y 5ta Mixto.
- **Fixture:**
  - siembra, zonas, todos contra todos, programación, resultados, tablas y llave son por división;
  - la agenda compartida (canchas) tiene en cuenta los partidos de las otras divisiones.
- **Ranking anual:** se acredita en la combinación liga + categoría + **género de la división**. Ya existía en el ranking, y antes usaba el género del torneo.
- **Multi-tenant:** sin cambios. Todo cuelga del torneo, que se carga filtrado por complejo (`loadTorneo`).

## Pantallas

- **Formulario del torneo:** checkboxes Masculino / Femenino / Mixto, táctiles (44 px).
- **Pestañas "División"** (5ta Masculino, 5ta Femenino…) en Inscripciones, Partidos, Llave y Posiciones. También en la página pública y en el portal de jugador.
- **Inscripciones:**
  - vista de la división elegida, o **"Todas las divisiones"** agrupada por división, con filtros por categoría y por género;
  - el estado "inscripciones cerradas" es por división.
- **Formulario de inscripción:**
  - categoría (desplegable) y género (opciones) por separado, solo con lo habilitado y abierto;
  - el género de los jugadores sigue a la división; en Mixto se puede invertir quién es quién.
- **Plantel:** el género exigido es el de la división de la pareja.

## Migración 077 (no destructiva)

- Agrega `torneos.generos` y `genero` en:
  - `torneo_categorias`;
  - `torneo_parejas`, `torneo_zonas` y `torneo_partidos`;
  - `torneo_llave_programacion`;
  - `torneo_inscripcion_eventos`.
- **Backfill:** todo lo existente toma el género actual del torneo. Los torneos ya creados quedan con una división por categoría, exactamente como antes.
- **Índices:**
  - el único de `torneo_categorias` pasa a `(torneo_id, categoria_id, genero)`;
  - el de la llave fijada incluye el género;
  - se agregan índices de búsqueda por división.
- No borra ni modifica registros (solo completa las columnas nuevas).

**Rollback:** `db:migrate:undo`. Falla a propósito si algún torneo ya tiene varias divisiones de género en una misma categoría, para no perder datos.

## Pruebas

`npm run test:torneos:divisiones` (32 verificaciones). Cubren:

- casos 1 a 8;
- género de los jugadores según la división;
- filtros del listado;
- zonas, partidos y llave separados por división;
- inscripciones cerradas por división;
- ranking por división;
- multi-tenant.

Las demás suites (torneos, llaves, relámpago, zona única, ranking, portal, inscripciones, chat, pagos y canchas) siguen en verde.

## Despliegue (VPS)

```bash
cd /ruta/a/JugaHoyWeb && git pull
cd backend && npm install && npm run migrate        # aplica la 077 (y las pendientes)
npx sequelize-cli db:migrate:status | tail -3        # debe decir: up 20260101000077-torneos-divisiones-genero.js
pm2 restart <proceso-del-backend>
cd ../frontend && npm install && npm run build
```

Antes de migrar, conviene un respaldo: `mysqldump -u <usuario> -p <base> > backup_antes_077.sql`.
