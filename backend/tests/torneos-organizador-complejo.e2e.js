/**
 * tests/torneos-organizador-complejo.e2e.js — Asignación de complejo al crear usuarios del módulo Torneos (organizadores).
 *   npm run test:torneos:organizador-complejo
 * Crea complejos, usuarios y torneos temporales y los borra al final.
 */
process.chdir(require('path').join(__dirname, '..'));
require('dotenv').config();
process.env.TORNEO_PUSH_JOBS = '0';

let fallas = 0, total = 0;
const ok = (c, msg) => { total++; console.log(`${c ? '✔' : '✘'} ${msg}`); if (!c) fallas++; };

(async () => {
  const jwt = require('jsonwebtoken');
  const app = require('../src/app');
  const m = require('../src/models');
  const server = app.listen(0);
  const root = `http://127.0.0.1:${server.address().port}/api/torneos`;
  const s = Date.now();
  const mkU = (nombre, rol) => m.User.create({ nombre, apellido: 'Org', email: `orgc-${nombre}-${s}@test.local`, password: 'x', rol, activo: true });
  const duenio = await mkU('Duenio', 'complex_admin');
  const otroDuenio = await mkU('Otro', 'complex_admin');
  const general = await mkU('General', 'general_admin');
  const colab = await mkU('Colab', 'collaborator');
  const mkC = (nombre, owner, activo = true) => m.Complex.create({ nombre: `${nombre} ${s}`, direccion: 'x', owner_id: owner.id, activo });
  const padel = await mkC('Torneos Padel', duenio);
  const segundo = await mkC('Segundo Club', duenio);
  const ajeno = await mkC('Club Ajeno', otroDuenio);
  const inactivo = await mkC('Club Inactivo', duenio, false);
  const canchas = [];
  for (const c of [padel, segundo, ajeno, inactivo]) canchas.push(await m.Field.create({ complex_id: c.id, nombre: 'Cancha 1', deporte: 'padel', activa: true }));
  await m.Collaborator.create({ complex_id: padel.id, user_id: colab.id, nombre: 'Colab', activo: true, permisos: { torneos: true } });
  const tk = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const req = async (method, url, body, token) => {
    const r = await fetch(`${root}${url}`, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const adm = (u, club, method, p, body) => req(method, `/club/${club.id}${p}`, body, tk(u));
  const nuevo = (k, extra = {}) => ({ nombre: `Juan Pérez ${k}`, usuario: `juan${k}${s}`, password: 'secreto1', ...extra });
  const ids = [];
  const crearTorneo = async (token, club, nombre) => {
    const liga = (await req('POST', `/club/${club.id}/ligas`, { nombre: `Liga ${nombre}` }, tk(duenio))).data;   // las ligas las crea el admin del club
    const r = await req('POST', `/club/${club.id}/torneos`, { nombre, liga_id: liga?.id, categorias: [7], generos: ['masculino'], tipo: 'unico', formato: 'relampago_rr', fecha_inicio: '2027-12-22', fecha_fin: '2027-12-22', cupo_parejas: 20, parejas_por_zona: 4, clasifican_por_zona: 2, duracion_partido: 30, descanso_minimo: 0 }, token);
    if (r.status === 201) ids.push(r.data.id);
    return r;
  };

  try {
    // ── Selector: complejos asignables desde la BD ──
    const cs = await adm(duenio, padel, 'GET', '/organizadores/complejos');
    const idsCs = cs.data.complejos.map(c => c.id);
    ok(cs.status === 200 && idsCs.includes(padel.id) && idsCs.includes(segundo.id), 'el dueño ve sus complejos activos en el selector');
    ok(!idsCs.includes(ajeno.id) && !idsCs.includes(inactivo.id), 'no ve complejos ajenos ni inactivos');
    const csCol = await adm(colab, padel, 'GET', '/organizadores/complejos');
    ok(csCol.data.complejos.length === 1 && csCol.data.complejos[0].id === padel.id, 'colaborador de un solo complejo → solo su complejo (preseleccionado)');
    const csGen = (await adm(general, padel, 'GET', '/organizadores/complejos')).data.complejos.map(c => c.id);
    ok(csGen.includes(ajeno.id) && csGen.includes(padel.id), 'el Admin General ve todos los complejos activos');

    // ── P1 / P2 / P3: crear y asignar ──
    const u1 = await adm(duenio, padel, 'POST', '/organizadores', nuevo(1, { complejo_id: padel.id }));
    ok(u1.status === 201 && u1.data.id_tenant === padel.id && u1.data.complejo?.nombre === padel.nombre && !('password' in u1.data), 'P1: usuario creado y asignado a Torneos Padel (sin devolver la contraseña)');
    const u2 = await adm(duenio, padel, 'POST', '/organizadores', nuevo(2, { complejo_id: segundo.id }));
    ok(u2.status === 201 && u2.data.id_tenant === segundo.id, 'P2: usuario asignado a otro complejo autorizado');
    ok((await m.TorneoOrganizador.findByPk(u1.data.id)).id_tenant === padel.id, 'P3: la asociación quedó guardada en la BD');
    const sinComplejo = await adm(duenio, padel, 'POST', '/organizadores', nuevo(3));
    ok(sinComplejo.status === 201 && sinComplejo.data.id_tenant === padel.id, 'sin complejo_id → el complejo actual (compatibilidad)');

    // ── Validaciones del backend ──
    const antes = await m.TorneoOrganizador.count();
    const r404 = await adm(duenio, padel, 'POST', '/organizadores', nuevo(4, { complejo_id: 999999999 }));
    ok(r404.status === 404, 'complejo inexistente → 404');
    const r403 = await adm(duenio, padel, 'POST', '/organizadores', nuevo(5, { complejo_id: ajeno.id }));
    ok(r403.status === 403, 'complejo de otro dueño (complejo_id manipulado) → 403');
    ok((await adm(duenio, padel, 'POST', '/organizadores', nuevo(6, { complejo_id: inactivo.id }))).status === 403, 'complejo inactivo → 403');
    ok((await adm(duenio, padel, 'POST', '/organizadores', nuevo(7, { complejo_id: 'abc' }))).status === 400, 'complejo_id inválido → 400');
    ok((await adm(colab, padel, 'POST', '/organizadores', nuevo(8, { complejo_id: segundo.id }))).status === 403, 'el colaborador no asigna fuera de su complejo');
    ok((await adm(duenio, padel, 'POST', '/organizadores', nuevo(1, { complejo_id: segundo.id }))).status === 409, 'usuario repetido → 409 (sin duplicados)');
    ok(await m.TorneoOrganizador.count() === antes, 'ninguna falla dejó usuarios creados a medias');

    // ── P4 / P5: login del usuario creado ──
    const login = await req('POST', '/organizador/login', { usuario: `juan1${s}`, password: 'secreto1' });
    ok(login.status === 200 && login.data.club?.id === padel.id, 'P4/P5: inicia sesión y entra a su complejo asignado');
    const tOrg = login.data.token;
    ok((await req('GET', `/club/${padel.id}/torneos`, null, tOrg)).status === 200, 'P5: accede al módulo Torneos de su complejo');

    // ── P6 / P7: crea y administra su torneo ──
    const t1 = await crearTorneo(tOrg, padel, `Torneo de Juan ${s}`);
    ok(t1.status === 201 && t1.data.creador?.tipo === 'organizador' && t1.data.creador.id === u1.data.id, 'P6: crea un torneo en su complejo (queda como creador)');
    ok((await req('PUT', `/club/${padel.id}/torneos/${t1.data.id}`, { nombre: `Torneo de Juan ${s} (ed)` }, tOrg)).status === 200, 'P7: administra su torneo');

    // ── P8 / P9: torneos ajenos del mismo complejo ──
    const tA = await crearTorneo(tk(duenio), padel, `Torneo del Dueño ${s}`);
    const ver = await req('GET', `/club/${padel.id}/torneos/${tA.data.id}`, null, tOrg);
    ok(ver.status === 200 && ver.data.puede_modificar === false, 'P8: ve el torneo de otro usuario del complejo (solo lectura)');
    const escr = [
      await req('PUT', `/club/${padel.id}/torneos/${tA.data.id}`, { nombre: 'x' }, tOrg),
      await req('PUT', `/club/${padel.id}/torneos/${tA.data.id}/estado`, { estado: 'inscripcion' }, tOrg),
      await req('DELETE', `/club/${padel.id}/torneos/${tA.data.id}`, null, tOrg),
    ];
    ok(escr.every(r => r.status === 403), 'P9: no edita, ni cambia el estado, ni elimina torneos ajenos (403)');

    // ── P10: entre complejos ──
    const tOrg2 = (await req('POST', '/organizador/login', { usuario: `juan2${s}`, password: 'secreto1' })).data.token;
    ok((await req('GET', `/club/${padel.id}/torneos`, null, tOrg2)).status === 403, 'P10: el usuario de otro complejo no accede a Torneos Padel');
    ok((await req('GET', `/club/${ajeno.id}/torneos`, null, tOrg)).status === 403, 'P10: tampoco a un complejo ajeno');
    ok((await adm(otroDuenio, ajeno, 'GET', '/organizadores?todos=1')).data.every(o => o.id_tenant === ajeno.id), 'P10: otro dueño no lista usuarios de complejos que no gestiona');
    ok((await adm(otroDuenio, ajeno, 'PUT', `/organizadores/${u1.data.id}`, { nombre: 'Hack' })).status === 404, 'P10: ni los modifica');
    ok((await adm(otroDuenio, ajeno, 'DELETE', `/organizadores/${u1.data.id}`)).status === 404, 'P10: ni los elimina');
    ok((await req('GET', `/club/${padel.id}/organizadores`, null, tOrg)).status === 403, 'P10: un organizador no gestiona usuarios');

    // ── Listado y filtro ──
    const lista = await adm(duenio, padel, 'GET', '/organizadores?todos=1');
    ok(lista.data.some(o => o.id === u1.data.id && o.complejo?.nombre === padel.nombre) && lista.data.some(o => o.id === u2.data.id && o.complejo?.nombre === segundo.nombre), 'listado con el complejo de cada usuario');
    const filtrado = await adm(duenio, padel, 'GET', `/organizadores?complejo_id=${segundo.id}`);
    ok(filtrado.data.length >= 1 && filtrado.data.every(o => o.id_tenant === segundo.id), 'filtro por complejo');
    ok((await adm(duenio, padel, 'GET', `/organizadores?complejo_id=${ajeno.id}`)).data.length === 0, 'filtrar por un complejo no autorizado no devuelve nada');
    const clasico = await adm(duenio, padel, 'GET', '/organizadores');
    ok(clasico.data.every(o => o.id_tenant === padel.id), 'sin parámetros: solo los del complejo actual (comportamiento previo)');

    // ── Edición: cambio de complejo autorizado, sin tocar la propiedad de torneos ──
    ok((await adm(duenio, padel, 'PUT', `/organizadores/${u1.data.id}`, { complejo_id: ajeno.id })).status === 403, 'no se puede mover a un complejo no autorizado');
    const mov = await adm(duenio, padel, 'PUT', `/organizadores/${u1.data.id}`, { complejo_id: segundo.id });
    ok(mov.status === 200 && mov.data.id_tenant === segundo.id, 'el administrador cambia el complejo del usuario');
    const tMov = await m.Torneo.findByPk(t1.data.id);
    ok(tMov.id_tenant === padel.id && tMov.creado_por_tipo === 'organizador' && tMov.creado_por_id === u1.data.id, 'sus torneos históricos conservan complejo y creador');
    await adm(duenio, padel, 'PUT', `/organizadores/${u1.data.id}`, { complejo_id: padel.id });

    // ── P11 / P12: permisos de administradores y usuarios existentes ──
    ok((await adm(duenio, padel, 'PUT', `/torneos/${tA.data.id}`, { nombre: `Torneo del Dueño ${s}` })).status === 200, 'P11: el administrador conserva sus permisos sobre sus torneos');
    ok((await adm(general, padel, 'PUT', `/torneos/${t1.data.id}`, { nombre: `Torneo de Juan ${s}` })).status === 200, 'P11: el Admin General conserva su acceso de soporte');
    const viejo = await m.TorneoOrganizador.create({ id_tenant: padel.id, usuario: `viejo${s}`, nombre: 'Viejo', password: await require('bcryptjs').hash('secreto1', 10) });
    const lv = await req('POST', '/organizador/login', { usuario: `viejo${s}`, password: 'secreto1' });
    ok(lv.status === 200 && lv.data.club.id === padel.id, 'P12: los usuarios existentes siguen funcionando igual');

    // ── P14: integridad ──
    const huerfanos = await m.sequelize.query('SELECT COUNT(*) n FROM torneo_organizadores o LEFT JOIN complexes c ON c.id = o.id_tenant WHERE c.id IS NULL AND o.usuario LIKE ?', { replacements: [`%${s}`], type: "SELECT" });
    ok(Number(huerfanos[0].n) === 0, 'P14: ningún usuario apunta a un complejo inexistente');
    const dups = await m.sequelize.query('SELECT usuario, COUNT(*) n FROM torneo_organizadores WHERE usuario LIKE ? GROUP BY usuario HAVING n > 1', { replacements: [`%${s}`], type: 'SELECT' });
    ok(dups.length === 0, 'P14: sin usuarios ni asociaciones duplicadas');
    void viejo;
  } catch (e) {
    console.error(e); fallas++;
  } finally {
    const svc = require('../src/services/torneos/torneoService');
    for (const id of ids) { const t = await m.Torneo.findByPk(id); if (t) await svc.eliminarTorneo(t).catch(e => console.error('limpieza', e.message)); }
    const clubs = [padel.id, segundo.id, ajeno.id, inactivo.id];
    await m.TorneoOrganizador.destroy({ where: { id_tenant: clubs } });
    await m.TimeSlot.destroy({ where: { field_id: canchas.map(c => c.id) } }).catch(() => {});
    await m.Field.destroy({ where: { id: canchas.map(c => c.id) } });
    await m.TorneoLiga.destroy({ where: { id_tenant: clubs } }).catch(() => {});
    await m.Collaborator.destroy({ where: { complex_id: clubs } });
    await m.sequelize.query('DELETE FROM complexes WHERE id IN (?)', { replacements: [clubs] }).catch(() => {});
    for (const u of [duenio, otroDuenio, general, colab]) await u.destroy().catch(() => {});
    server.close();
    await m.sequelize.close();
    console.log(`\n${total - fallas}/${total} OK${fallas ? ` · ${fallas} FALLA(S)` : ''}`);
    process.exit(fallas ? 1 : 0);
  }
})();
