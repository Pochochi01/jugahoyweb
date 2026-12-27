# Inscripción por enlace, cuentas de jugador y "MIS TORNEOS"

## Identidad del jugador
Única: `player_access` (Portal de Jugador, por DNI). No se creó otro sistema de usuarios.

- **Registro** (`POST /api/player/auth/register`): usuario = DNI. La credencial inicial = DNI es **temporal**:
  - se guarda con bcrypt;
  - `must_change_password = true`, y `claveAlDia` bloquea todo salvo el cambio de contraseña;
  - la nueva contraseña no puede ser el DNI.
- **Compañero invitado**: si el compañero no tiene cuenta, al confirmar la pareja se le crea una con `origen = 'invitado'` y la misma credencial temporal.
- **Google**: usa el OAuth existente (`/api/auth/google`, tabla `users`). `POST /api/player/auth/google { app_token }` vincula esa cuenta a un DNI una sola vez (`player_access.user_id`, único):
  - si el DNI ya tiene cuenta, se exige su contraseña;
  - si el DNI es nuevo, se crea la cuenta sin credencial DNI.
- **Límites de intentos** (en memoria, por IP): registro 10/h, login 30/15 min, búsqueda de compañero 30/10 min, inscripción 20/10 min. Se suman al bloqueo existente por cuenta (5 intentos → 15 min).
- **Datos sensibles**: no se devuelven contraseñas ni hashes. Ni el DNI ni ningún token van en URLs públicas; el token de Google viaja en el hash, como ya era.

## Enlace "Compartir inscripción"
- `{origen}/torneos/:id?tab=inscripcion`. Es estable porque solo usa el id del torneo.
- Menú en el panel del torneo: copiar, WhatsApp y estado.
- `GET /api/torneos/public/:id/inscripcion` devuelve `{ abierta, motivo, cupos_libres, divisiones }`.
- Con la división cerrada se rechaza la inscripción (409). Después de "Reabrir inscripciones" el mismo enlace vuelve a funcionar.
- El POST anónimo `POST /api/torneos/public/:id/inscripciones` quedó **retirado** y responde `401 { codigo: 'REQUIERE_CUENTA_JUGADOR' }`. La carga desde el panel (`POST /torneos/:id/parejas`) no cambia.

## Inscripción por pareja
`POST /api/player/torneos/:id/inscripcion { categoria_id, genero, horarios_preferidos, yo?, companero: { dni, ... } }`
- **Jugador 1** es el de la sesión; nunca se toma del body.
- **Jugador 2** se identifica por DNI exacto, que tiene que ser distinto del jugador 1.
  - Si el compañero ya existe, mandan sus datos registrados; el body solo completa lo que falta.
- Reutiliza `torneoService.inscribirPareja`, que ya resolvía:
  - transacción con lock del torneo (cupo y concurrencia);
  - división abierta y sin fixture;
  - duplicados por DNI, email y teléfono en el torneo;
  - categoría y género;
  - auditoría `inscripcion_creada` con el usuario "Jugador … (portal)".
- Después de confirmar, el portal no permite modificar la pareja:
  - el portal es de solo lectura y cualquier otro método responde 405;
  - el token de jugador no sirve en las rutas del panel.

## Cambiar jugador (solo administrador)
Panel → Inscripciones → **Editar plantel** → **Cambiar jugador**. Usa `PUT /torneos/:tid/parejas/:pid/jugadores/:jid` (plantelService):
- permiso `tournament.team.update_player` y además la regla de propiedad del torneo;
- auditoría en `torneo_jugador_cambios` (admin, fecha, torneo, pareja, datos anteriores y nuevos) y en `torneo_inscripcion_eventos` (con categoría);
- se bloquea con 409 si la división ya tiene zonas armadas (inscripciones cerradas) o si la pareja tiene partidos jugados.

## MIS TORNEOS
`GET /api/player/explorar?participacion=mios|&club_id&estado(activos|inscripcion|zonas|llaves|finalizado)&categoria&q&page&limit`
- Lista torneos públicos (no borrador) de **todos los complejos**, con:
  - `participa` y `inscripcion_abierta`;
  - `clubes` para el filtro.
- La búsqueda por nombre escapa los comodines de LIKE.
- Desde un slot:
  - torneos en los que participa → detalle del portal (`/jugador/torneo/:id`: info, zonas, llaves, resultados, posiciones);
  - el resto → la página pública de solo lectura (`/torneos/:id`: grilla, fixture, llave, posiciones).

## Base de datos
Migración `20260101000081-player-access-perfil`:
- agrega columnas nullables a `player_access`: `nombre`, `email`, `telefono`, `genero`, `categoria`, `user_id`, `origen`;
- agrega el índice único `player_access_user_uq`;
- no modifica filas existentes;
- `down()` las quita.

Prueba: `npm run test:torneos:inscripcion-jugador`.
