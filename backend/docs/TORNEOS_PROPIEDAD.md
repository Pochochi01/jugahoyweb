# Torneos: propiedad, independencia y finalización automática

## Propiedad (solo el creador modifica)
- `torneos.creado_por_tipo` ('usuario' | 'organizador'), `creado_por_id`, `creado_por_nombre` (migración 080).
- Se completan al crear. **Torneos anteriores quedan en NULL** (no se adivina el dueño).
- Servicio: `src/services/torneos/torneoPropiedad.js`. Guard único en `loadTorneo`
  (`src/middlewares/torneoAuth.js`): toda escritura (POST/PUT/PATCH/DELETE) sobre un torneo exige
  ser el creador. Excepción: Administrador General (soporte). Sin creador: solo el dueño del complejo,
  que puede asignarlo de forma explícita (`PUT /torneos/:id/creador { tipo, id }`, candidatos en
  `GET /torneos/:id/creador/candidatos`). Un torneo con creador no se reasigna (salvo Admin General).
- Los permisos granulares y guards existentes se mantienen (se suman a la propiedad).
- Respuestas de listado/detalle: `creador`, `es_mio`, `puede_modificar`, `puede_reabrir`, `puede_asignar_creador`.
- Frontend: filtros Todos / Mis torneos / Otros torneos; torneos ajenos en solo lectura (contexto `SoloLectura`).

## Finalizado
- Automático (backend, `sincronizarEstado` → `torneoCompleto`): todas las divisiones con final jugada,
  ninguna división con parejas sin terminar (las que nunca pueden jugar —inscripción cerrada y 0 parejas— no
  bloquean) y ningún partido jugable sin resultado.
- Finalizado = solo lectura para todos (409 `TORNEO_FINALIZADO`), salvo comunicación/WhatsApp.
- `POST /torneos/:id/reabrir` (creador): vuelve a `llaves` sin tocar datos; se finaliza solo otra vez al cargar la final.

## Torneos independientes
- `ocupacionExterna` ya no cuenta partidos de otros torneos ni turnos de agenda de torneos: solo reservas y clases.
- `sincronizarAgenda` ya no escribe `time_slots` para partidos de torneo (no crea reservas globales);
  libera los que un torneo hubiera dejado antes de este cambio.
- Dentro de un mismo torneo se siguen impidiendo dos partidos en la misma cancha y horario.

Test: `npm run test:torneos:propiedad`.
