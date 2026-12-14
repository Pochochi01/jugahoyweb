# Sacar turnos por WhatsApp Web (chat de turnos en la aplicación)

Es un chat tipo WhatsApp dentro de la web, conectado al **mismo chatbot** de WhatsApp del complejo: mismo motor, mismo flujo, mismas reglas y la misma reserva.

## Arquitectura

```
                   procesarMensaje(ctx, msg)   ← motor único (controllers/chatbotController.js)
                            │  wa.sendMessage(payload, ctx.creds)
          ┌─────────────────┼──────────────────────────┐
     Meta Cloud API     Baileys (WA del club)     Web (este canal)
     metaChatAdapter    baileysChatAdapter        webChatAdapter → chat_web_mensajes + SSE
```

- **`services/chat/webChatAdapter.js`:** convierte el mensaje del bot (formato Meta) en contenido estructurado (texto, lista, botones, link, imagen), lo guarda y lo emite.
- **`services/chat/webChatService.js`:** es el canal. Maneja la sesión, el historial y el teléfono. Convierte cada acción del usuario al mensaje que espera el motor y lo procesa con `procesarMensaje`.
- **Cambios en el motor:**
  - `ctx.canal === 'web'` no exige el permiso de módulos del número de WhatsApp y no abre la ventana de 24 h de ese número;
  - nueva opción **"5. Turnos WhatsApp Web"** en el menú. En WhatsApp manda el link al chat; dentro del chat web arranca el flujo de turnos;
  - escuelas y torneos, si están activos, pasan a ser la 6 y la 7.
- No se duplicó lógica de reservas. Disponibilidad, franjas, duración, precios, bloqueo por inasistencias, lista de espera, pagos con Mercado Pago, avisos al dueño y cancelación con "cancelar #ID" son los del chatbot.

## Teléfono (FASE 7.1)

- Se usa el teléfono del perfil del usuario autenticado, normalizado al mismo formato que el `from` de WhatsApp:
  - solo dígitos: `549` + área sin 0 + número sin 15;
  - validado con la misma regla que el WhatsApp de contacto de las canchas (`utils/waPhone`).
- Si el usuario no tiene teléfono, el bot lo pide al inicio, lo valida y lo guarda en el perfil (solo si estaba vacío, igual que el vínculo de cuenta del chatbot).
- El navegador nunca envía el teléfono en cada mensaje: sale de la sesión del servidor.
- La reserva queda igual que una de WhatsApp:
  - `bookings.telefono_cliente` = teléfono;
  - `nombre_cliente` = titular escrito;
  - `notas = 'Reserva por WhatsApp'`;
  - `user_id` vinculado por los últimos 10 dígitos;
  - operación con `origen = 'chatbot'`;
  - notificación y push al dueño;
  - `time_slots` ocupados.

## Datos (migración 074)

| Tabla | Campos |
|---|---|
| `chat_web_sesiones` | `user_id`, `complex_id`, `telefono`, `estado` (esperando_telefono / activa / cerrada), `paso` (dia, deporte, franja, duracion, hora, cancha, nombre, confirmar…), `pendiente` (titular en curso), `ultima_interaccion` |
| `chat_web_mensajes` | `sesion_id`, `direccion` (entrada / salida), `tipo`, `contenido` (JSON), `estado` (enviado / entregado / leído), `created_at` |

Al volver se retoma la misma conversación, con su historial y su paso. El estado "esperando el nombre del titular" sobrevive a un reinicio del servidor.

## API (`/api/chat-web`, con login)

| Método | Ruta | Para qué |
|---|---|---|
| POST | `/sesiones` `{ complex_id, nueva? }` | Abre o retoma la conversación; arranca en "¿Qué día querés jugar?" |
| GET | `/sesiones` | Mis conversaciones |
| GET | `/sesiones/:id` | Historial |
| POST | `/sesiones/:id/mensajes` `{ texto }` o `{ opcion_id }` | Enviar un mensaje o elegir una opción |
| POST | `/sesiones/:id/cerrar` | Cerrar la conversación |
| GET | `/sesiones/:id/eventos?access_token=` | SSE: mensajes, "escribiendo…" y tildes de leído |

Pantalla: `/chat-turnos/:complexId`. Se entra desde la página del complejo ("Sacar turno por WhatsApp Web") o desde el link de la opción 5 del chatbot. Si no hay sesión iniciada, pide login y vuelve al chat.

## Seguridad

- **Login:** JWT obligatorio en todas las rutas.
- **Conversaciones ajenas:** cada llamada verifica que la sesión sea del usuario; si no, responde 404, también en el SSE.
- **Opciones manipuladas:** una opción tocada solo se acepta si el bot la ofreció en esa conversación; si no, responde 400.
- **Textos y XSS:** el texto se limpia de caracteres de control y se limita a 500 caracteres. El frontend lo muestra como texto de React, nunca como HTML, y solo convierte en link las direcciones `http(s)`.
- **Abuso:** máximo 40 mensajes por minuto por usuario, y una cola por sesión que procesa un mensaje a la vez (doble toque, varias pestañas).
- **CSRF:** no aplica, porque la API usa la cabecera `Authorization`, no cookies.
- **Retorno después del login:** solo acepta rutas internas, así que no hay redirección abierta a otros sitios.

## Corrección en el motor (afectaba también a WhatsApp)

Dos confirmaciones simultáneas del mismo turno creaban **dos reservas**:

- si el horario todavía no tenía fila en `time_slots`, el bloqueo no protegía;
- el `upsert` de la segunda reserva pisaba el `booking_id` de la primera.

Ahora `_handleConfirm` bloquea la fila de la cancha al empezar. Las confirmaciones de una misma cancha se procesan de a una, y la segunda recibe "Ese horario acaba de ser reservado".

## Pruebas

`npm run test:chat-web`: 35 verificaciones por la API real, con el motor real. Cubren:

- reserva completa, idéntica a WhatsApp;
- teléfono pedido, validado y guardado;
- sin disponibilidad;
- cambio de horario;
- interrupción y recuperación tras un reinicio;
- usuarios simultáneos y concurrencia sobre el mismo turno (1 sola reserva);
- complejos distintos y deportes distintos;
- seguridad: sin login, conversación ajena, opción manipulada, texto saneado, conversación cerrada;
- SSE en vivo;
- en WhatsApp real: menú 1-5, "5" y tocar la opción mandan el link, y "3" sigue igual.

## Rollback

1. `npx sequelize-cli db:migrate:undo` (074). No toca reservas.
2. Quitar `app.use('/api/chat-web', …)` de `app.js` y la rama `provider === 'web'` en `chatService` y `whatsappService`.
3. En `chatbotController`, quitar la fila `menu_waweb`, el caso `'5'` y `_sendChatWeb`. Escuelas y torneos vuelven a ser la 5 y la 6.
4. En el frontend, quitar la ruta `/chat-turnos/:complexId`, `ChatTurnosPage`, `chatWebService` y el botón de `ComplexSlotsPage`.

Conviene conservar el bloqueo de la cancha en `_handleConfirm`, porque corrige la doble reserva también en WhatsApp.

## Acceso directo desde la opción 5 (migración 075)

Antes, la opción 5 de WhatsApp respondía con un texto y una URL, y el chat pedía login y, a veces, el teléfono. Ahora:

1. **En WhatsApp, "5" o tocar la opción** responde con un **botón nativo "Abrir chat"** (`cta_url`), sin URL en el texto (`_sendChatWeb`).
   - El botón lleva `?t=<token>`: un JWT firmado (`typ: 'chatweb'`, complejo, número `from` de la conversación) que vence a las 12 h (`webChatService.tokenAcceso`).
   - WhatsApp no permite abrir una pantalla sin un toque de la persona; un toque es el mínimo posible.
2. **La pantalla `/chat-turnos/:complexId?t=…`:**
   - guarda el token (para retomar al volver a abrir) y lo quita de la barra de direcciones;
   - usa la cabecera `X-Chat-Token`, o `?chat_token=` en el SSE.
3. **Identidad = el número de WhatsApp de esa conversación,** igual que en el chatbot:
   - sin login y sin pedir el teléfono;
   - la cuenta se vincula con el mismo criterio del chatbot (`cuentaPorTelefono`, últimos 10 dígitos). Si no hay cuenta, la sesión queda con `user_id = NULL` (por eso la 075 hace opcional `user_id`).
4. **Retoma la conversación abierta** de ese número en ese complejo, con historial y paso.
   - Si la misma persona entra después logueada en la web, la encuentra por su teléfono.

**Seguridad del token:**

- solo sirve para su complejo (otro complejo → 403) y su número (conversación de otro → 404);
- si está alterado o vencido → 401, y el chat avisa que hay que volver a elegir la opción 5;
- no sirve como login de la web.

**Límite con Baileys (WhatsApp Web personal del club):** ese canal no muestra botones, así que el adaptador lo convierte en texto "Abrir chat: <link>". Con Meta Cloud API se ve el botón.

**Pruebas:** `npm run test:chat-web` pasa a 48 verificaciones. Se agregan:

- opción 5 directo al chat;
- con y sin conversación previa;
- número con y sin cuenta;
- reserva completa con el número de WhatsApp;
- recuperación;
- seguridad del token: otro complejo, otro número, alterado, vencido y no usable como login;
- SSE con token.

## Menú simplificado y "Ver mis turnos" en la web

**Menú del chatbot:**

| Opción | Qué hace |
|---|---|
| 1. Comunicarse con la cancha | Sin cambios |
| 2. Turnos por la Web | Sin cambios |
| **3. Turnos por WhatsApp** | Abre el chat de turnos (antes era la opción 5). Responde con el botón "Abrir chat" (`menu_waweb`) |
| **4. Ver mis turnos** | Botón "Ver mis turnos" hacia la web |
| 5 / 6 | Escuelas, profesores y torneos, si están activos |

- Se eliminó el flujo de turnos dentro de WhatsApp. El chat web usa el mismo motor y el mismo flujo.
- El botón `menu_turnos` de menús viejos que la gente todavía tiene en su chat también abre el chat.

**Web de turnos `/mis-turnos/:complexId?t=<token>`:**

- Usa el **mismo token** del chat: número de WhatsApp de la conversación + complejo, firmado, con vencimiento de 12 h.
- El token se guarda y se quita de la barra de direcciones.
- `GET /api/chat-web/turnos?complex_id=` usa la **misma consulta** que el chatbot (`turnosProximos`): `bookings.telefono_cliente` por los últimos 10 dígitos, o la cuenta vinculada a ese número. Ahora está **aislada por complejo** (`fields.complex_id`).

**Seguridad:**

- La URL no lleva teléfono ni IDs.
- Si se cambia el `complex_id` de la URL → 403.
- Token alterado o vencido → 401; sin token ni login → 401.
- La respuesta no incluye teléfonos ni IDs de usuario. Solo muestra los últimos 4 dígitos del número y el número de reserva, que la persona necesita para "cancelar #ID".

**Correcciones de aislamiento, también válidas para WhatsApp:**

- "Ver mis turnos" mostraba turnos del mismo número en otros complejos.
- "cancelar #ID" permitía cancelar un turno propio de otro complejo.
