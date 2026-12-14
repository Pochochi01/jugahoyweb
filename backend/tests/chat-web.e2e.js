/**
 * tests/chat-web.e2e.js — "Sacar turnos por WhatsApp Web" por la API real (clubes TEMPORALES).
 *   npm run test:chat-web
 *
 * Recorre el flujo REAL del chatbot (mismo motor que WhatsApp) desde el chat web:
 *  1 reserva completa (booking idéntico a WhatsApp: teléfono, nombre, notas, cuenta vinculada, operación)
 *  2 sin disponibilidad · 3 cambio de horario · 4/5 interrupción y recuperación (reinicio del servidor)
 *  6 usuarios simultáneos · 8 complejos distintos · 9 deportes distintos · 10 concurrencia sobre el mismo turno
 *  + teléfono: del perfil / pedido y validado / guardado en el perfil · seguridad: conversación ajena,
 *    opción manipulada, sin login · menú: opción 5 en el chatbot de WhatsApp.
 */
process.chdir(require('path').join(__dirname, '..'));
require('dotenv').config();

let fallas = 0, total = 0;
const ok = (c, msg) => { total++; console.log(`${c ? '✔' : '✘'} ${msg}`); if (!c) fallas++; };

(async () => {
  const jwt = require('jsonwebtoken');
  const app = require('../src/app');
  const m = require('../src/models');
  const motor = require('../src/controllers/chatbotController');
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/chat-web`;
  const s = Date.now();
  const sfx = String(s % 1000000).padStart(6, '0');
  const owner = await m.User.create({ nombre: 'Dueño', apellido: 'Chat', email: `cw-o-${s}@test.local`, password: 'x', rol: 'complex_admin', activo: true });
  const club = await m.Complex.create({ nombre: `Club Chat ${s}`, direccion: 'x', owner_id: owner.id, activo: true });
  const club2 = await m.Complex.create({ nombre: `Club Multi ${s}`, direccion: 'x', owner_id: owner.id, activo: true });
  const cancha = { deporte: 'padel', superficie: 'cesped', precio_base: 12000, activa: true, hora_apertura: '08:00', hora_cierre: '23:00' };
  const f1 = await m.Field.create({ complex_id: club.id, nombre: 'C1', identificador: 'C1', ...cancha });
  const f2a = await m.Field.create({ complex_id: club2.id, nombre: 'C1', identificador: 'C1', ...cancha });
  const f2b = await m.Field.create({ complex_id: club2.id, nombre: 'C2', identificador: 'C2', ...cancha, deporte: 'futbol', superficie: 'sintetico' });
  const usuarios = [];
  const crearUser = async (n, telefono) => { const u = await m.User.create({ nombre: `Jugador${n}`, apellido: 'Web', email: `cw-${n}-${s}@test.local`, password: 'x', rol: 'player', activo: true, telefono }); usuarios.push(u); return u; };
  const ana = await crearUser(1, `381${sfx}1`.slice(0, 10));         // teléfono local (sin 549)
  const beto = await crearUser(2, `+54 9 381 ${sfx.slice(0, 3)}-${sfx.slice(3)}2`);
  const caro = await crearUser(3, null);                              // sin teléfono
  const tk = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const call = async (u, method, path, body) => {
    const r = await fetch(`${base}${path}`, { method, headers: { ...(u && { Authorization: `Bearer ${tk(u)}` }), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const opciones = (v) => {
    const ult = [...v.mensajes].reverse().find(x => x.direccion === 'salida' && ['lista', 'botones'].includes(x.tipo));
    if (!ult) return [];
    return ult.tipo === 'lista' ? ult.contenido.secciones.flatMap(x => x.opciones) : ult.contenido.opciones;
  };
  const elegir = async (u, v, pref, idx = 0) => {
    const o = opciones(v).filter(x => x.id.startsWith(pref))[idx];
    if (!o) throw new Error(`no hay opción ${pref} (últimas: ${opciones(v).map(x => x.id).join(', ')})`);
    const r = await call(u, 'POST', `/sesiones/${v.sesion.id}/mensajes`, { opcion_id: o.id });
    if (r.status !== 200) throw new Error(`${pref} (${o.id}): ${r.status} ${r.data?.message}`);
    return r.data;
  };
  const textos = (v) => v.mensajes.filter(x => x.direccion === 'salida').map(x => x.contenido.texto || '').join('\n');
  /** Lleva la conversación hasta elegir cancha: mañana (2º día), franja `franja`, 60', hora idx. */
  const hastaCancha = async (u, v, { franja = 'noche', hora = 0, deporte } = {}) => {
    v = await elegir(u, v, 'day_', 1);
    if (opciones(v).some(o => o.id.startsWith('dep_'))) v = await elegir(u, v, `dep_`, deporte ? opciones(v).filter(o => o.id.startsWith('dep_')).findIndex(o => o.id.endsWith(`_${deporte}`)) : 0);
    v = await elegir(u, v, 'grp_', opciones(v).filter(o => o.id.startsWith('grp_')).findIndex(o => o.id.includes(`_${franja}_`)));
    v = await elegir(u, v, 'dur_', 0);
    v = await elegir(u, v, 'hr_', hora);
    return elegir(u, v, 'slot_', 0);
  };
  const confirmar = async (u, v, nombre) => {
    const r = await call(u, 'POST', `/sesiones/${v.sesion.id}/mensajes`, { texto: nombre });
    return elegir(u, r.data, 'confirm_');
  };
  try {
    // ── Seguridad básica ──
    ok((await call(null, 'POST', '/sesiones', { complex_id: club.id })).status === 401, 'sin login → 401');

    // ── CASO 1: reserva completa ──
    let v = (await call(ana, 'POST', '/sesiones', { complex_id: club.id })).data;
    const telAna = '549' + ana.telefono;
    ok(v.sesion.estado === 'activa' && v.sesion.telefono === telAna && v.complejo.nombre === club.nombre, `sesión con el teléfono del perfil en formato WhatsApp (${v.sesion.telefono})`);
    ok(opciones(v).length === 8 && opciones(v).every(o => o.id.startsWith('day_')) && v.sesion.paso === 'dia', 'arranca en "¿Qué día querés jugar?" (8 días, igual que WhatsApp)');
    v = await hastaCancha(ana, v);
    ok(v.sesion.paso === 'nombre' && /nombre y apellido/i.test(textos(v)), 'eligió cancha → pide el titular (paso "nombre")');
    v = await confirmar(ana, v, 'Ana Web');
    const bkAna = await m.Booking.findOne({ where: { field_id: f1.id, nombre_cliente: 'Ana Web' } });
    ok(bkAna && bkAna.telefono_cliente === telAna && bkAna.notas === 'Reserva por WhatsApp' && bkAna.user_id === ana.id && bkAna.estado === 'confirmado' && Number(bkAna.monto) === 12000,
      `reserva idéntica a WhatsApp: teléfono ${bkAna?.telefono_cliente}, notas, cuenta vinculada, $${bkAna?.monto}`);
    ok(/Turno confirmado/.test(textos(v)) && new RegExp(`#${bkAna.id}`).test(textos(v)), 'confirmación con ID de reserva en el chat');
    ok(await m.Operation.count({ where: { agenda_id: bkAna.id, origen: 'chatbot' } }) === 1 && await m.TimeSlot.count({ where: { booking_id: bkAna.id, estado: 'ocupado' } }) === 1, 'operación (origen chatbot) y horario ocupado, como en WhatsApp');
    ok(await m.Notification.count({ where: { booking_id: bkAna.id, user_id: owner.id } }) === 1, 'aviso al dueño del complejo');
    ok(v.mensajes.filter(x => x.direccion === 'entrada').every(x => x.estado === 'leido'), 'mensajes del usuario marcados como leídos');

    // ── Teléfono: pedido, validado y guardado ──
    let vc = (await call(caro, 'POST', '/sesiones', { complex_id: club.id })).data;
    ok(vc.sesion.estado === 'esperando_telefono' && /número de WhatsApp/.test(textos(vc)), 'sin teléfono en el perfil → lo pide al inicio');
    vc = (await call(caro, 'POST', `/sesiones/${vc.sesion.id}/mensajes`, { texto: '12345' })).data;
    ok(vc.sesion.estado === 'esperando_telefono' && /no es válido/.test(textos(vc)), 'teléfono inválido → lo vuelve a pedir');
    vc = (await call(caro, 'POST', `/sesiones/${vc.sesion.id}/mensajes`, { texto: `0381 15 ${sfx}3` })).data;
    const caroDb = await m.User.findByPk(caro.id);
    ok(vc.sesion.estado === 'activa' && vc.sesion.telefono === `549381${sfx}3` && caroDb.telefono === `549381${sfx}3` && opciones(vc).every(o => o.id.startsWith('day_')), `teléfono válido (0381 15 …) → 549381…, guardado en el perfil y sigue el flujo`);

    // ── CASO 2: sin disponibilidad ──
    const manana = opciones((await call(beto, 'POST', '/sesiones', { complex_id: club.id })).data)[1].id.replace('day_', '');
    const vb0 = (await call(beto, 'POST', '/sesiones', { complex_id: club.id })).data;
    for (const h of ['19:00', '20:00', '21:00', '22:00']) await m.TimeSlot.upsert({ field_id: f1.id, fecha: manana, hora: h, estado: 'ocupado' });
    let vb = await elegir(beto, vb0, 'day_', 1);
    const grpNoche = opciones(vb).filter(o => o.id.startsWith('grp_')).findIndex(o => o.id.includes('_noche_'));
    vb = await elegir(beto, vb, 'grp_', grpNoche);
    vb = await elegir(beto, vb, 'dur_', 0);
    ok(!opciones(vb).some(o => o.id.startsWith('hr_')), `sin disponibilidad en la franja → no ofrece horarios ("${textos(vb).split('\n').filter(Boolean).slice(-2).join(' / ').slice(0, 90)}…")`);
    await m.TimeSlot.destroy({ where: { field_id: f1.id, fecha: manana, booking_id: null } });

    // ── CASO 3: cambio de horario (vuelve a tocar otra hora del menú anterior) ──
    vb = (await call(beto, 'POST', '/sesiones', { complex_id: club.id, nueva: true })).data;
    vb = await elegir(beto, vb, 'day_', 1);
    vb = await elegir(beto, vb, 'grp_', opciones(vb).filter(o => o.id.startsWith('grp_')).findIndex(o => o.id.includes('_tarde_')));
    vb = await elegir(beto, vb, 'dur_', 0);
    const horas = opciones(vb).filter(o => o.id.startsWith('hr_'));
    vb = await elegir(beto, vb, 'hr_', 0);                  // elige la primera…
    const r3 = await call(beto, 'POST', `/sesiones/${vb.sesion.id}/mensajes`, { opcion_id: horas[1].id });   // …y cambia a la segunda
    vb = await elegir(beto, r3.data, 'slot_', 0);
    vb = await confirmar(beto, vb, 'Beto Web');
    const bkBeto = await m.Booking.findOne({ where: { nombre_cliente: 'Beto Web' } });
    ok(bkBeto && bkBeto.hora_inicio.slice(0, 5) === horas[1].id.slice(-4).replace(/(\d\d)(\d\d)/, '$1:$2'), `cambio de horario: reservó el segundo horario elegido (${bkBeto?.hora_inicio})`);

    // ── CASO 4/5: interrupción (cierra el navegador + reinicio del servidor) y recuperación ──
    let va = (await call(ana, 'POST', '/sesiones', { complex_id: club.id, nueva: true })).data;
    va = await hastaCancha(ana, va, { franja: 'tarde', hora: 2 });
    motor._pendiente.set(telAna, null);                       // se pierde la memoria del servidor
    const retomada = (await call(ana, 'POST', '/sesiones', { complex_id: club.id })).data;
    ok(retomada.sesion.id === va.sesion.id && retomada.sesion.paso === 'nombre' && retomada.mensajes.length === va.mensajes.length, `al volver: misma conversación, historial (${retomada.mensajes.length} mensajes) y paso "nombre"`);
    va = await confirmar(ana, retomada, 'Ana Retomada');
    ok(await m.Booking.count({ where: { nombre_cliente: 'Ana Retomada', telefono_cliente: telAna } }) === 1, 'continúa exactamente desde donde quedó y reserva');
    ok((await call(ana, 'GET', '/sesiones')).data.some(x => x.id === va.sesion.id), 'listado de conversaciones del usuario');

    // ── CASO 6 y 10: usuarios simultáneos y mismo turno a la vez ──
    let [x1, x2] = (await Promise.all([ana, beto].map(u => call(u, 'POST', '/sesiones', { complex_id: club.id, nueva: true })))).map(r => r.data);
    [x1, x2] = await Promise.all([hastaCancha(ana, x1, { franja: 'manana', hora: 0 }), hastaCancha(beto, x2, { franja: 'manana', hora: 0 })]);
    const [c1, c2] = await Promise.all([confirmar(ana, x1, 'Ana Simultanea'), confirmar(beto, x2, 'Beto Simultaneo')]);
    const dobles = await m.Booking.count({ where: { field_id: f1.id, nombre_cliente: ['Ana Simultanea', 'Beto Simultaneo'] } });
    const avisoOcupado = [c1, c2].some(cv => /acaba de ser reservado/.test(textos(cv)));
    ok(dobles === 1 && avisoOcupado, `mismo turno a la vez: 1 sola reserva y el otro recibe "acaba de ser reservado" (${dobles})`);

    // ── CASO 8 y 9: otro complejo, con dos deportes ──
    let vm = (await call(ana, 'POST', '/sesiones', { complex_id: club2.id })).data;
    ok(vm.complejo.id === club2.id && vm.sesion.id !== va.sesion.id, 'complejo distinto → conversación propia');
    vm = await elegir(ana, vm, 'day_', 1);
    const deps = opciones(vm).filter(o => o.id.startsWith('dep_')).map(o => o.id.split('_').pop()).sort();
    ok(deps.join() === 'futbol,padel', `deportes del complejo: ${deps.join(', ')}`);
    vm = (await call(ana, 'POST', '/sesiones', { complex_id: club2.id, nueva: true })).data;
    vm = await hastaCancha(ana, vm, { franja: 'noche', deporte: 'futbol' });
    vm = await confirmar(ana, vm, 'Ana Futbol');
    const bkF = await m.Booking.findOne({ where: { field_id: [f2a.id, f2b.id], nombre_cliente: 'Ana Futbol' } });
    ok(bkF?.field_id === f2b.id, `reserva en la cancha de fútbol del otro complejo (cancha ${bkF?.field_id}, fútbol=${f2b.id}; ${textos(vm).split('\n').filter(Boolean).slice(-3).join(' / ').slice(0, 160)})`);

    // ── Seguridad ──
    ok((await call(beto, 'GET', `/sesiones/${va.sesion.id}`)).status === 404, 'conversación ajena → 404');
    ok((await call(beto, 'POST', `/sesiones/${va.sesion.id}/mensajes`, { texto: 'hola' })).status === 404, 'escribir en conversación ajena → 404');
    const vx = (await call(beto, 'POST', '/sesiones', { complex_id: club.id, nueva: true })).data;
    ok((await call(beto, 'POST', `/sesiones/${vx.sesion.id}/mensajes`, { opcion_id: `slot_${manana.replace(/-/g, '')}_${f1.id}_0800_60` })).status === 400, 'opción no ofrecida (manipulada) → 400');
    const xss = (await call(beto, 'POST', `/sesiones/${vx.sesion.id}/mensajes`, { texto: '<img src=x onerror=alert(1)>\u0007hola' })).data;
    const ent = xss.mensajes.filter(x => x.direccion === 'entrada').at(-1);
    ok(!/\u0007/.test(ent.contenido.texto), 'texto saneado (sin caracteres de control; el frontend lo muestra como texto)');
    ok(/Menú principal|opción/i.test(JSON.stringify(xss.mensajes.at(-1))), 'texto libre → el mismo menú de bienvenida del chatbot');
    const menu = xss.mensajes.filter(x => x.tipo === 'lista').at(-1);
    ok(menu.contenido.secciones[0].opciones.some(o => o.id === 'menu_waweb' && o.titulo === '3. Turnos por WhatsApp'), 'el menú principal incluye "3. Turnos por WhatsApp"');
    const tras5 = (await call(beto, 'POST', `/sesiones/${vx.sesion.id}/mensajes`, { opcion_id: 'menu_waweb' })).data;
    ok(opciones(tras5).every(o => o.id.startsWith('day_')), 'opción 3 dentro del chat web → arranca "¿Qué día querés jugar?"');
    ok((await call(beto, 'POST', `/sesiones/${vx.sesion.id}/cerrar`)).status === 200 && (await call(beto, 'POST', `/sesiones/${vx.sesion.id}/mensajes`, { texto: 'hola' })).status === 409, 'conversación cerrada → no admite mensajes');

    // ── Tiempo real (SSE): mensaje del usuario, "escribiendo…", respuesta del bot y leído ──
    const vs = (await call(ana, 'POST', '/sesiones', { complex_id: club.id, nueva: true })).data;
    const ctrl = new AbortController();
    const eventos = [];
    const sse = await fetch(`${base}/sesiones/${vs.sesion.id}/eventos?access_token=${tk(ana)}`, { signal: ctrl.signal });
    const lector = (async () => {
      const dec = new TextDecoder();
      try { for await (const chunk of sse.body) for (const l of dec.decode(chunk).split('\n')) if (l.startsWith('data: ')) eventos.push(JSON.parse(l.slice(6))); } catch { /* abortado */ }
    })();
    await elegir(ana, vs, 'day_', 1);
    await new Promise(r => setTimeout(r, 300));
    ctrl.abort(); await lector;
    const tipos = eventos.map(e => e.evento);
    ok(sse.status === 200 && tipos.includes('escribiendo') && eventos.some(e => e.evento === 'mensaje' && e.mensaje.direccion === 'entrada') && eventos.some(e => e.evento === 'mensaje' && e.mensaje.direccion === 'salida') && eventos.some(e => e.evento === 'estado' && e.estado === 'leido'),
      `SSE en vivo: ${[...new Set(tipos)].join(', ')}`);
    ok((await fetch(`${base}/sesiones/${vs.sesion.id}/eventos?access_token=${tk(beto)}`)).status === 404, 'SSE de una conversación ajena → 404');

    // ── WhatsApp real (Meta): menú con la opción 5 y link al chat web; el resto del motor igual ──
    const enviados = [];
    const wa = require('../src/services/whatsappService');
    const waModulos = require('../src/services/whatsappModulos.service');
    const [origSend, origPermisos] = [wa.sendMessage, waModulos.permisosDe];
    wa.sendMessage = async (p) => { enviados.push(p); return { ok: true }; };
    waModulos.permisosDe = async () => ({ reservas: true });
    const telWa = `549381${sfx}9`;
    let tokenWa = '';
    let urlTurnos = '';
    const ctxWa = { clubId: club.id, creds: { provider: 'meta' }, origen: 'test' };
    try {
      await motor.procesarMensaje(ctxWa, { from: telWa, type: 'text', text: { body: 'hola' } });
      const filas = enviados.find(p => p.type === 'interactive')?.interactive?.action?.sections?.[0]?.rows || [];
      ok(filas.map(f => f.id).join() === 'menu_contacto,menu_web,menu_waweb,menu_misturnos' && filas.map(f => f.title.slice(0, 2)).join('') === '1.2.3.4.'
        && filas[2].title === '3. Turnos por WhatsApp' && !filas.some(f => /WhatsApp Web/.test(f.title)) && filas.every(f => f.title.length <= 24),
        `WhatsApp: menú 1–4 sin saltos (${filas.map(f => f.title).join(' | ')})`);
      enviados.length = 0;
      await motor.procesarMensaje(ctxWa, { from: telWa, type: 'text', text: { body: '3' } });
      const boton = enviados[0]?.interactive;
      const urlBoton = boton?.action?.parameters?.url || '';
      ok(enviados.length === 1 && boton?.type === 'cta_url' && boton.action.parameters.display_text === 'Abrir chat' && new RegExp(`chat-turnos/${club.id}\\?t=`).test(urlBoton)
        && !/https?:\/\//.test(JSON.stringify({ h: boton.header, b: boton.body })), 'WhatsApp: "3" → botón nativo "Abrir chat" del chat de turnos (sin URL en el texto)');
      tokenWa = decodeURIComponent(urlBoton.split('?t=')[1] || '');
      enviados.length = 0;
      await motor.procesarMensaje(ctxWa, { from: telWa, type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: 'menu_waweb' } } });
      ok(enviados.length === 1 && enviados[0].interactive?.type === 'cta_url', 'WhatsApp: tocar la opción 3 → el mismo botón');
      enviados.length = 0;
      await motor.procesarMensaje(ctxWa, { from: telWa, type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: 'menu_turnos' } } });
      ok(enviados.length === 1 && enviados[0].interactive?.type === 'cta_url', 'botón "Turnos por WhatsApp" de menús viejos ya enviados → también abre el chat');
      enviados.length = 0;
      await motor.procesarMensaje(ctxWa, { from: telWa, type: 'text', text: { body: '5' } });
      ok(!enviados.some(p => p.interactive?.type === 'cta_url' || p.interactive?.action?.sections?.[0]?.rows?.[0]?.id?.startsWith('day_')), '"5" ya no es una opción (vuelve el menú)');
      // ── "4. Ver mis turnos" → botón a la web de turnos, firmado con este número ──
      enviados.length = 0;
      await motor.procesarMensaje(ctxWa, { from: telWa, type: 'text', text: { body: '4' } });
      const btnT = enviados[0]?.interactive;
      urlTurnos = btnT?.action?.parameters?.url || '';
      ok(enviados.length === 1 && btnT?.type === 'cta_url' && btnT.action.parameters.display_text === 'Ver mis turnos' && new RegExp(`mis-turnos/${club.id}\\?t=`).test(urlTurnos)
        && !/\d{7,}/.test(urlTurnos.split('?')[0]), 'WhatsApp: "4" → botón "Ver mis turnos" a la web (sin teléfono ni ids en la ruta)');
    } finally { wa.sendMessage = origSend; waModulos.permisosDe = origPermisos; }

    // ── Acceso directo desde la opción 5: identificado por el número de WhatsApp, sin login ──
    const conToken = async (tok, method, path, body) => {
      const rr = await fetch(`${base}${path}`, { method, headers: { 'X-Chat-Token': tok, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      return { status: rr.status, data: await rr.json().catch(() => null) };
    };
    // Caso 1 y 3: abre directo, sin conversación previa, con el número de WhatsApp de la conversación
    let vw = (await conToken(tokenWa, 'POST', '/sesiones', { complex_id: club.id })).data;
    ok(vw?.sesion?.telefono === telWa && vw.sesion.estado === 'activa' && opciones(vw).every(o => o.id.startsWith('day_')),
      `caso 1/3: abre directo en "¿Qué día querés jugar?" con el número de WhatsApp (${vw?.sesion?.telefono}), sin login`);
    ok(!/número de WhatsApp|Escribilo con código de área/.test(textos(vw)) && !vw.mensajes.some(x => /https?:\/\//.test(JSON.stringify(x.contenido))), 'no pide el teléfono (lo trae la conversación de WhatsApp) ni muestra links');
    ok((await m.ChatWebSesion.findByPk(vw.sesion.id)).user_id === null, 'número sin cuenta: la conversación funciona igual (sin usuario vinculado)');
    // Caso 6: reserva completa con ese número
    const elegirT = async (vv, pref, idx = 0) => {
      const o = opciones(vv).filter(x => x.id.startsWith(pref))[idx];
      const rr = await conToken(tokenWa, 'POST', `/sesiones/${vv.sesion.id}/mensajes`, { opcion_id: o.id });
      if (rr.status !== 200) throw new Error(`${pref}: ${rr.status} ${rr.data?.message}`);
      return rr.data;
    };
    vw = await elegirT(vw, 'day_', 1);
    vw = await elegirT(vw, 'grp_', opciones(vw).filter(o => o.id.startsWith('grp_')).findIndex(o => o.id.includes('_noche_')));
    vw = await elegirT(vw, 'dur_');
    vw = await elegirT(vw, 'hr_', 2);
    vw = await elegirT(vw, 'slot_');
    // Caso 2 y 7: volver a abrir (cerró la pestaña) → misma conversación, historial y paso
    const vw2 = (await conToken(tokenWa, 'POST', '/sesiones', { complex_id: club.id })).data;
    ok(vw2.sesion.id === vw.sesion.id && vw2.sesion.paso === 'nombre' && vw2.mensajes.length === vw.mensajes.length, `caso 2/7: con conversación existente la retoma (${vw2.mensajes.length} mensajes, paso "${vw2.sesion.paso}")`);
    vw = (await conToken(tokenWa, 'POST', `/sesiones/${vw.sesion.id}/mensajes`, { texto: 'Desde WhatsApp' })).data;
    vw = await elegirT(vw, 'confirm_');
    const bkWa = await m.Booking.findOne({ where: { field_id: f1.id, nombre_cliente: 'Desde WhatsApp' } });
    ok(bkWa?.telefono_cliente === telWa && bkWa.notas === 'Reserva por WhatsApp' && bkWa.user_id === null, `caso 6: reserva con el número de la conversación (${bkWa?.telefono_cliente}), igual que por WhatsApp`);
    // Caso 4: número con cuenta → se vincula con el mismo criterio del chatbot (últimos 10 dígitos)
    const tokAna = require('../src/services/chat/webChatService').tokenAcceso(club2.id, telAna);
    const va4 = (await conToken(tokAna, 'POST', '/sesiones', { complex_id: club2.id, nueva: true })).data;
    ok((await m.ChatWebSesion.findByPk(va4.sesion.id)).user_id === ana.id && va4.sesion.telefono === telAna, 'caso 4: número con cuenta → conversación vinculada a esa cuenta');
    ok((await call(ana, 'POST', '/sesiones', { complex_id: club2.id })).data.sesion.id === va4.sesion.id, 'la misma persona logueada en la web encuentra esa conversación');
    // Seguridad del acceso por número
    ok((await conToken(tokenWa, 'POST', '/sesiones', { complex_id: club2.id })).status === 403, 'token de un complejo no abre el chat de otro → 403');
    ok((await conToken(tokenWa, 'GET', `/sesiones/${va4.sesion.id}`)).status === 404, 'token de un número no ve conversaciones de otro → 404');
    ok((await conToken(tokenWa.slice(0, -3) + 'abc', 'GET', '/sesiones')).status === 401, 'token alterado → 401');
    const vencido = require('jsonwebtoken').sign({ typ: 'chatweb', club: club.id, tel: telWa }, process.env.JWT_SECRET, { expiresIn: -10 });
    ok((await conToken(vencido, 'GET', '/sesiones')).status === 401, 'token vencido → 401');
    ok((await call(null, 'GET', '/sesiones', null)).status === 401 && (await fetch(`${base}/sesiones`, { headers: { Authorization: `Bearer ${tokenWa}` } })).status === 401, 'el token del chat no sirve como login de la web');
    // ── Web de turnos ("4. Ver mis turnos") ──
    const tokTurnos = decodeURIComponent(urlTurnos.split('?t=')[1] || '');
    const vt = await conToken(tokTurnos, 'GET', `/turnos?complex_id=${club.id}`);
    ok(vt.status === 200 && vt.data.turnos.some(t => t.titular === 'Desde WhatsApp') && vt.data.turnos.every(t => t.titular === 'Desde WhatsApp'), `muestra solo los turnos del número (${vt.data?.turnos?.length} turno/s)`);
    ok(!/telefono_cliente|user_id|5493/.test(JSON.stringify(vt.data.turnos)) && vt.data.telefono_final === telWa.slice(-4), 'sin teléfonos ni ids de usuario (solo los últimos 4 dígitos del número)');
    // Mismo número, turno en OTRO complejo → no aparece; turno de otra persona del mismo club → no aparece
    const otroClub = await m.Booking.create({ field_id: f2a.id, fecha: vt.data.turnos[0].fecha, hora_inicio: '08:00', hora_fin: '09:00', duracion: 60, nombre_cliente: 'Mismo numero otro club', telefono_cliente: telWa, metodo_pago: 'efectivo', tipo_pago: 'complejo', monto: 0, estado: 'confirmado' });
    const vt2 = (await conToken(tokTurnos, 'GET', `/turnos?complex_id=${club.id}`)).data;
    ok(!vt2.turnos.some(t => t.titular === 'Mismo numero otro club'), 'aislamiento por complejo: un turno del mismo número en otro club no aparece');
    ok(!vt2.turnos.some(t => ['Ana Web', 'Beto Web'].includes(t.titular)), 'aislamiento por teléfono: no aparecen turnos de otros clientes del club');
    ok((await conToken(tokTurnos, 'GET', `/turnos?complex_id=${club2.id}`)).status === 403, 'cambiar el complex_id de la URL → 403');
    ok((await conToken(tokTurnos.slice(0, -2) + 'xx', 'GET', `/turnos?complex_id=${club.id}`)).status === 401, 'token alterado → 401');
    ok((await call(null, 'GET', `/turnos?complex_id=${club.id}`)).status === 401, 'sin token ni login → 401');
    const delUsuario = (await call(ana, 'GET', `/turnos?complex_id=${club.id}`)).data;
    ok(delUsuario.turnos.length > 0 && delUsuario.turnos.every(t => /Ana/.test(t.titular)), 'usuario logueado: sus turnos por el teléfono del perfil');
    // "cancelar #ID" desde el chatbot de OTRO club no cancela
    const enviadosC = [];
    const wa2 = require('../src/services/whatsappService');
    const os = wa2.sendMessage; wa2.sendMessage = async (p) => { enviadosC.push(p); return { ok: true }; };
    const wm = require('../src/services/whatsappModulos.service'); const op = wm.permisosDe; wm.permisosDe = async () => ({ reservas: true });
    try { await motor.procesarMensaje({ clubId: club.id, creds: { provider: 'meta' }, origen: 'test' }, { from: telWa, type: 'text', text: { body: `cancelar #${otroClub.id}` } }); }
    finally { wa2.sendMessage = os; wm.permisosDe = op; }
    ok((await m.Booking.findByPk(otroClub.id)).estado === 'confirmado' && /No encontramos la reserva/.test(JSON.stringify(enviadosC)), '"cancelar #ID" de un turno de otro club → no se cancela');
    const sseT = await fetch(`${base}/sesiones/${vw.sesion.id}/eventos?chat_token=${encodeURIComponent(tokenWa)}`);
    ok(sseT.status === 200, 'SSE con el token del chat'); sseT.body?.cancel?.();
  } catch (e) {
    console.error(e); fallas++;
  } finally {
    const fields = [f1.id, f2a.id, f2b.id];
    const bks = (await m.Booking.findAll({ where: { field_id: fields }, attributes: ['id'], raw: true })).map(b => b.id);
    await m.TimeSlot.destroy({ where: { field_id: fields } }).catch(() => {});
    if (bks.length) { await m.Notification.destroy({ where: { booking_id: bks } }).catch(() => {}); await m.Operation.destroy({ where: { agenda_id: bks } }).catch(() => {}); }
    await m.Booking.destroy({ where: { field_id: fields } }).catch(() => {});
    await m.ChatWebSesion.destroy({ where: { complex_id: [club.id, club2.id] } }).catch(() => {});
    await m.Field.destroy({ where: { id: fields } }).catch(() => {});
    await m.sequelize.query('DELETE FROM complexes WHERE id IN (?, ?)', { replacements: [club.id, club2.id] }).catch(() => {});
    for (const u of [...usuarios, owner]) await u.destroy().catch(() => {});
    server.close();
    await m.sequelize.close();
    console.log(`\n${total - fallas}/${total} OK${fallas ? ` · ${fallas} FALLA(S)` : ''}`);
    process.exit(fallas ? 1 : 0);
  }
})();
