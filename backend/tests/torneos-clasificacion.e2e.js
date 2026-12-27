/**
 * tests/torneos-clasificacion.e2e.js — Reglas de clasificación a la llave + edición del torneo.
 *
 *   npm run test:torneos:clasificacion
 *
 * Club TEMPORAL (se borra al final). Escenarios:
 *  A 4+4+3 · terceros de zonas de 4 → 8 clasificados, cuartos completos, sin cruces de la misma zona en 1ª ronda
 *  B 4+3+3 · terceros de zonas de 4 → 6 clasificados (el 3° de la zona de 4 NO entra), llave oficial con pases directos
 *  C 4+4 · clasifican 3 → 1° directo a semis, ronda previa 2°A-3°B / 2°B-3°A, sin partidos BYE
 *  D 4 zonas de 4 · tradicional / terceros / mejores / personalizada (plan) + llave real con personalizada
 *  E 5+4+4 · mejores terceros → los 2 mejores de 3 (comparación por partido jugado), empate → desempate registrado
 *  F modalidad cambiada sin resultados · G modalidad con resultados → 409 y resultados intactos
 *  H resultado de zona modificado con la llave jugada → la llave no se sobrescribe
 *  I colaborador creador edita · J colaborador ajeno / sin permiso → 403
 * Además: unitarios del plan, torneos sin config (NULL) se arman igual que antes.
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
  const clasif = require('../src/services/torneos/clasificacion');
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/torneos`;
  const s = Date.now();
  const mkU = (n, rol) => m.User.create({ nombre: n, apellido: 'Clasif', email: `cl-${n}-${s}@test.local`, password: 'x', rol, activo: true });
  const admin = await mkU('Admin', 'complex_admin');
  const colab = await mkU('Colab', 'collaborator');
  const colab2 = await mkU('Colab2', 'collaborator');
  const sinPerm = await mkU('SinPerm', 'collaborator');
  const usuarios = [admin, colab, colab2, sinPerm];
  const club = await m.Complex.create({ nombre: `CLASIF TEST ${s}`, direccion: 'x', owner_id: admin.id, activo: true });
  const colabs = [
    await m.Collaborator.create({ complex_id: club.id, user_id: colab.id, nombre: 'Colab', activo: true, permisos: { torneos: true } }),
    await m.Collaborator.create({ complex_id: club.id, user_id: colab2.id, nombre: 'Colab2', activo: true, permisos: { torneos: true } }),
    await m.Collaborator.create({ complex_id: club.id, user_id: sinPerm.id, nombre: 'SinPerm', activo: true, permisos: { reservas: true } }),
  ];
  const canchas = [];
  for (let i = 1; i <= 4; i++) canchas.push(await m.Field.create({ complex_id: club.id, nombre: `Pádel ${i}`, deporte: 'padel', activa: true }));
  const tok = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '30m' });
  const call = async (method, path, body, u = admin) => {
    const r = await fetch(`${base}/club/${club.id}${path}`, { method, headers: { Authorization: `Bearer ${tok(u)}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const torneos = [];
  let n = 0;
  const jug = () => { n++; return { nombre: `Jugador${n} Clasif`, dni: String(45000000 + (s % 10000) * 100 + n), whatsapp: `54938190${String(n).padStart(5, '0')}`, categoria: 5, genero: 'masculino' }; };
  const franja = [{ fecha: null, desde: '08:00', hasta: '23:59' }];
  const crear = async (nombre, parejas, extra = {}, u = admin) => {
    const r = await call('POST', '/torneos', { nombre, liga_id: liga.id, categorias: [5], genero: 'masculino', tipo: 'unico', fecha_inicio: '2026-12-10', fecha_fin: '2026-12-13', cupo_parejas: 32, parejas_por_zona: 3, clasifican_por_zona: 2, duracion_partido: 30, descanso_minimo: 0, ...extra }, u);
    if (r.status !== 201) throw new Error(`crear ${nombre}: ${r.status} ${JSON.stringify(r.data)}`);
    const t = r.data; torneos.push(t.id);
    await call('PUT', `/torneos/${t.id}/canchas`, { canchas: canchas.map(c => ({ field_id: c.id, disponibilidad_horaria: franja })) }, u);
    for (let i = 0; i < parejas; i++) await call('POST', `/torneos/${t.id}/parejas`, { jugadores: [jug(), jug()], horarios_preferidos: franja, pagado: true }, u);
    const z = await call('POST', `/torneos/${t.id}/zonas/generar`, { notificar: false }, u);
    if (z.status !== 200) throw new Error(`zonas ${nombre}: ${z.status} ${JSON.stringify(z.data)}`);
    return t;
  };
  const fixture = async (t) => (await call('GET', `/torneos/${t.id}/fixture`)).data;
  // Resultados variados (el games del perdedor depende del partido) para que haya diferencias entre zonas
  const marcador = (p) => [[6, p.id % 5], [6, (p.id * 7) % 5]];
  const jugarZonas = async (t) => {
    for (let v = 0; v < 10; v++) {
      const fx = await fixture(t);
      const pend = fx.zonas.flatMap(z => z.partidos).filter(p => !p.es_bye && !p.resultado && p.pareja1?.id && p.pareja2?.id);
      if (!pend.length) return fx;
      for (const p of pend) await call('PUT', `/torneos/${t.id}/partidos/${p.id}/resultado`, { sets: marcador(p) });
    }
    return fixture(t);
  };
  // Llave armada: clasificados de 1ª entrada (directos), cruces de misma zona en 1ª ronda, BYE
  const analizar = (fx) => {
    const zonaDe = new Map(fx.zonas.flatMap(z => z.tabla.map(r => [r.pareja_id, z.nombre])));
    const posDe = new Map(fx.zonas.flatMap(z => z.tabla.map(r => [r.pareja_id, r.posicion])));
    const partidos = fx.llave.flatMap(r => r.partidos.map(p => ({ ...p, ronda: r.ronda })));
    const previosDe = (p) => partidos.filter(x => x.siguiente_partido_id === p.id);
    const ids = new Set();
    for (const p of partidos) {
      for (const lado of ['pareja1', 'pareja2']) if (p[lado]?.id) ids.add(p[lado].id);
    }
    // clasificado directo = aparece en un partido sin venir de un previo no-bye
    const directos = [...ids];
    const primera = fx.llave[0].partidos;
    const mismaZona = primera.filter(p => p.pareja1?.id && p.pareja2?.id && zonaDe.get(p.pareja1.id) === zonaDe.get(p.pareja2.id)).length;
    return { partidos, ids: directos, primera, mismaZona, byes: partidos.filter(p => p.es_bye).length, zonaDe, posDe, previosDe };
  };
  let liga;
  try {
    liga = (await call('POST', '/ligas', { nombre: 'Liga Clasif' })).data;

    // ── Unitarios del plan ──
    const P = (K, t, c) => clasif.plan(K, t, c);
    ok(P(2, [4, 4, 3], { modo: 'terceros_zonas4' }).total === 8 && P(2, [4, 4, 3], { modo: 'terceros_zonas4' }).ronda === 'cuartos', 'plan A: 4+4+3 terceros → 8, cuartos');
    ok(P(2, [4, 3, 3], { modo: 'terceros_zonas4' }).total === 6 && P(2, [4, 3, 3], { modo: 'terceros_zonas4' }).adicionales === 0, 'plan B: 4+3+3 terceros → 6 (no suma el 3° de la zona de 4)');
    ok(P(2, [4, 3, 3], { modo: 'mejores_terceros' }).total === 6, 'plan B: mejores terceros tampoco (faltan 2, hay 1)');
    ok(P(2, [4, 4, 4, 4], null).total === 8 && P(2, [4, 4, 4, 4], { modo: 'terceros_zonas4' }).total === 8 && P(2, [4, 4, 4, 4], { modo: 'mejores_terceros' }).total === 8, 'plan D: 4×4 tradicional / terceros / mejores → 8 (llave ya completa)');
    ok(P(2, [4, 4, 4, 4], { modo: 'personalizada', extra: 4 }).total === 12 && P(2, [4, 4, 4, 4], { modo: 'personalizada', extra: 4 }).ronda === 'octavos' && P(2, [4, 4, 4, 4], { modo: 'personalizada', extra: 4 }).byes === 4, 'plan D: personalizada +4 → 12, octavos con 4 pases directos');
    ok(P(2, [4, 4, 4], { modo: 'mejores_terceros' }).adicionales === 2 && P(2, [4, 4, 4], { modo: 'mejores_terceros' }).total === 8, 'plan E: 4+4+4 mejores terceros → 2 de 3 → 8');
    ok(P(2, [3, 3, 3], { modo: 'terceros_zonas4' }).candidatos === 0, 'el 3° de una zona de 3 nunca es candidato');
    ok(P(3, [4, 4], null).total === 6 && P(3, [4, 4], null).byes === 2, 'plan C: 4+4 clasifican 3 → 6');
    ok(clasif.normalizar(null) === null && clasif.normalizar('{"modo":"x"}') === null, 'config NULL / inválida = comportamiento anterior');

    // ── A ──
    const tA = await crear('Clasif A', 11, { clasificacion: { modo: 'terceros_zonas4' } });
    ok(tA.clasificacion?.modo === 'terceros_zonas4' && tA.clasifican_por_zona === 2, 'A: config guardada al crear (clasifican 2)');
    let fxA = await fixture(tA);
    ok(fxA.zonas.map(z => z.tabla.length).sort().join('+') === '3+4+4', `A: zonas 4+4+3 (${fxA.zonas.map(z => z.tabla.length)})`);
    ok(fxA.llave_prevista?.ronda === 'cuartos' && fxA.llave_prevista?.clasificados === 8, 'A: llave de referencia → cuartos con 8');
    fxA = await jugarZonas(tA);
    if (!fxA.llave.length) { const g = await call('POST', `/torneos/${tA.id}/llave/generar`, { notificar: false }); ok(g.status === 200, `A: llave generada (${g.status} ${g.data?.message || ''})`); fxA = await fixture(tA); }
    const aA = analizar(fxA);
    const tercerosA = fxA.zonas.filter(z => z.tabla.length === 4).map(z => z.tabla.find(r => r.posicion === 3).pareja_id);
    ok(fxA.llave[0].ronda === 'cuartos' && fxA.llave[0].partidos.length === 4 && aA.byes === 0, 'A: cuartos completos, sin BYE');
    ok(aA.ids.length === 8 && new Set(aA.ids).size === 8, 'A: 8 parejas distintas en la llave');
    ok(tercerosA.every(id => aA.ids.includes(id)) && !aA.ids.includes(fxA.zonas.find(z => z.tabla.length === 3).tabla.find(r => r.posicion === 3).pareja_id), 'A: entran los 3° de las zonas de 4, no el 3° de la zona de 3');
    ok(aA.mismaZona === 0, 'A: sin cruces de la misma zona en cuartos');
    ok(fxA.llave[0].partidos.every(p => p.pareja1?.referencia && p.pareja2?.referencia), 'A: cada cruce muestra la procedencia (incluye "3° Zona X")');

    // ── B ──
    const tB = await crear('Clasif B', 10, { clasificacion: { modo: 'terceros_zonas4' } });
    let fxB = await jugarZonas(tB);
    if (!fxB.llave.length) { await call('POST', `/torneos/${tB.id}/llave/generar`, { notificar: false }); fxB = await fixture(tB); }
    const aB = analizar(fxB);
    const z4B = fxB.zonas.find(z => z.tabla.length === 4);
    ok(fxB.zonas.map(z => z.tabla.length).sort().join('+') === '3+3+4', 'B: zonas 4+3+3');
    ok(aB.ids.length === 6 && !aB.ids.includes(z4B.tabla.find(r => r.posicion === 3).pareja_id), 'B: 6 clasificados, el 3° de la zona de 4 no clasifica');
    ok(fxB.llave[0].ronda === 'cuartos' && aB.byes === 2 && aB.mismaZona === 0, 'B: llave oficial de 3 zonas (cuartos con 2 pases directos, sin cruces de misma zona)');
    ok(fxB.clasificacion?.adicionales === 0 && /no completan/.test(fxB.clasificacion?.aviso || ''), 'B: el fixture informa por qué no se suman terceros');

    // ── C ──
    const tC = await crear('Clasif C', 8, { parejas_por_zona: 4, clasifican_por_zona: 3 });
    let fxC = await jugarZonas(tC);
    if (!fxC.llave.length) { await call('POST', `/torneos/${tC.id}/llave/generar`, { notificar: false }); fxC = await fixture(tC); }
    const aC = analizar(fxC);
    const [zA, zB] = fxC.zonas;
    const pos = (z, p) => z.tabla.find(r => r.posicion === p).pareja_id;
    const previa = fxC.llave.find(r => r.ronda === 'cuartos'), semis = fxC.llave.find(r => r.ronda === 'semifinal');
    const par = (p) => [p.pareja1?.id, p.pareja2?.id].sort().join('-');
    ok(fxC.zonas.length === 2 && zA.tabla.length === 4 && zB.tabla.length === 4, 'C: 2 zonas de 4');
    ok(previa?.nombre === 'Ronda previa' && previa.partidos.length === 2 && aC.byes === 0, 'C: ronda previa de 2 partidos, sin partidos BYE');
    ok(previa.partidos.map(par).sort().join('|') === [[pos(zA, 2), pos(zB, 3)].sort().join('-'), [pos(zB, 2), pos(zA, 3)].sort().join('-')].sort().join('|'), 'C: 2°A vs 3°B y 2°B vs 3°A');
    const semi1 = semis.partidos.find(p => p.pareja1?.id === pos(zA, 1)), semi2 = semis.partidos.find(p => p.pareja1?.id === pos(zB, 1));
    const p2 = previa.partidos.find(p => [p.pareja1?.id, p.pareja2?.id].includes(pos(zB, 2)));
    const p1 = previa.partidos.find(p => [p.pareja1?.id, p.pareja2?.id].includes(pos(zA, 2)));
    ok(semi1 && semi2 && !semi1.pareja2 && !semi2.pareja2, 'C: los 1° están directo en semifinales esperando rival');
    ok(p2.siguiente_partido_id === semi1.id && p1.siguiente_partido_id === semi2.id, 'C: 1°A vs ganador (2°B-3°A) · 1°B vs ganador (2°A-3°B)');
    await call('PUT', `/torneos/${tC.id}/partidos/${p1.id}/resultado`, { sets: [[6, 2], [6, 2]] });
    const fxC2 = await fixture(tC);
    const semi2b = fxC2.llave.find(r => r.ronda === 'semifinal').partidos.find(p => p.id === semi2.id);
    ok(semi2b.pareja2?.id === p1.pareja1.id, 'C: el ganador de la ronda previa avanza solo a su semifinal');

    // ── D ──
    const tD = await crear('Clasif D', 16, { parejas_por_zona: 4, clasificacion: { modo: 'personalizada', extra: 4 } });
    let fxD = await jugarZonas(tD);
    if (!fxD.llave.length) { await call('POST', `/torneos/${tD.id}/llave/generar`, { notificar: false }); fxD = await fixture(tD); }
    const aD = analizar(fxD);
    ok(fxD.zonas.length === 4 && fxD.zonas.every(z => z.tabla.length === 4), 'D: 4 zonas de 4');
    ok(fxD.llave[0].ronda === 'octavos' && aD.ids.length === 12 && aD.byes === 4, `D: personalizada +4 → 12 clasificados, octavos con 4 pases directos (byes ${aD.byes})`);
    ok(aD.ids.filter(id => aD.posDe.get(id) === 3).length === 4 && aD.mismaZona === 0, 'D: entran los 4 terceros, sin cruces de la misma zona');
    const upD = await call('PUT', `/torneos/${tD.id}`, { clasificacion: { modo: 'tradicional' } });
    ok(upD.status === 409 && upD.data.codigo === 'LLAVE_ARMADA', 'D: cambiar la clasificación con la llave armada → 409');

    // ── E ──
    const tE = await crear('Clasif E', 13, { parejas_por_zona: 4, clasificacion: { modo: 'mejores_terceros' } });
    let fxE = await jugarZonas(tE);
    ok(fxE.zonas.map(z => z.tabla.length).sort().join('+') === '4+4+5', `E: zonas 5+4+4 (${fxE.zonas.map(z => z.tabla.length)})`);
    if (!fxE.llave.length) {
      let g = await call('POST', `/torneos/${tE.id}/llave/generar`, { notificar: false });
      if (g.status === 409 && g.data.codigo === 'EMPATE_TERCEROS') {
        ok(true, 'E: empate absoluto de terceros detectado → 409 EMPATE_TERCEROS');
        g = await call('POST', `/torneos/${tE.id}/llave/generar`, { notificar: false, orden_terceros: fxE.clasificacion.terceros.map(r => r.pareja_id).reverse() });
        ok(g.status === 200 && (await m.Torneo.findByPk(tE.id)).clasificacion?.desempates, 'E: desempate manual aplicado y registrado');
      }
      fxE = await fixture(tE);
    }
    const aE = analizar(fxE);
    const tercE = fxE.clasificacion?.terceros || [];
    ok(tercE.length === 3 && tercE.filter(r => r.clasifica).length === 2, 'E: 3 terceros candidatos, clasifican 2');
    const cmp = clasif.comparadorTerceros(tercE);
    ok(cmp(tercE[1], tercE[2]) <= 0 && cmp(tercE[0], tercE[1]) <= 0, 'E: ranking de terceros por puntos, dif. sets y dif. games (por partido jugado)');
    ok(new Set(tercE.map(r => r.pj)).size > 1, `E: la zona de 5 jugó más partidos (pj ${tercE.map(r => r.pj)}) → comparación por partido`);
    ok(aE.ids.length === 8 && tercE.filter(r => r.clasifica).every(r => aE.ids.includes(r.pareja_id)) && !aE.ids.includes(tercE.find(r => !r.clasifica).pareja_id), 'E: en la llave están los 2 mejores terceros y no el tercero');
    // Empate forzado (unitario): mismos números → empate; con orden manual → resuelto
    const zonasEmp = [0, 1, 2].map(i => ({ nombre: `Zona ${'ABC'[i]}`, tabla: [1, 2, 3, 4].map(p => ({ pareja_id: i * 10 + p, posicion: p, puntos: 3, dif_sets: 0, dif_games: 0, pj: 3, pareja: `P${i * 10 + p}` })) }));
    const se = clasif.seleccionar(zonasEmp, 2, { modo: 'mejores_terceros' }, 'k');
    ok(se.empate && se.empate.length === 3, 'E: empate absoluto en el corte detectado');
    const se2 = clasif.seleccionar(zonasEmp, 2, clasif.conDesempate({ modo: 'mejores_terceros' }, 'k', [23, 3, 13], { nombre: 'x' }), 'k');
    ok(!se2.empate && se2.elegidos.map(e => e.pareja_id).join() === '23,3', 'E: el desempate manual define los que entran');

    // ── F / G ──
    const tF = await crear('Clasif F', 6, {});
    const f1 = await call('PUT', `/torneos/${tF.id}`, { formato: 'relampago', clasificacion: { modo: 'mejores_terceros' } });
    ok(f1.status === 200 && f1.data.formato === 'relampago' && f1.data.clasificacion?.modo === 'mejores_terceros', 'F: sin resultados se cambia la modalidad y la clasificación');
    const f2 = await call('PUT', `/torneos/${tF.id}`, { formato: 'tradicional' });
    ok(f2.status === 200 && f2.data.formato === 'tradicional', 'F: vuelve a tradicional');
    const fxF = await fixture(tF);
    const pz = fxF.zonas.flatMap(z => z.partidos).find(p => p.pareja1?.id && p.pareja2?.id);
    await call('PUT', `/torneos/${tF.id}/partidos/${pz.id}/resultado`, { sets: [[6, 1], [6, 1]] });
    const resAntes = await m.TorneoResultado.count({ include: [{ model: m.TorneoPartido, as: 'partido', where: { torneo_id: tF.id } }] }).catch(async () => Number((await m.sequelize.query('SELECT COUNT(*) n FROM torneo_resultados r JOIN torneo_partidos p ON p.id=r.partido_id WHERE p.torneo_id=?', { replacements: [tF.id], type: 'SELECT' }))[0].n));
    const g1 = await call('PUT', `/torneos/${tF.id}`, { formato: 'relampago' });
    ok(g1.status === 409 && /resultados/.test(g1.data.message), 'G: cambiar la modalidad con resultados → 409');
    const resDesp = Number((await m.sequelize.query('SELECT COUNT(*) n FROM torneo_resultados r JOIN torneo_partidos p ON p.id=r.partido_id WHERE p.torneo_id=?', { replacements: [tF.id], type: 'SELECT' }))[0].n);
    ok(resDesp >= 1 && resDesp === Number(resAntes) && (await m.Torneo.findByPk(tF.id)).formato === 'tradicional', 'G: resultados y modalidad intactos');
    const g2 = await call('PUT', `/torneos/${tF.id}`, { nombre: 'Clasif F editado', descripcion: 'Reglamento nuevo', clasificacion: { modo: 'tradicional' } });
    ok(g2.status === 200 && g2.data.nombre === 'Clasif F editado' && g2.data.clasificacion?.modo === 'tradicional', 'G: con resultados de zona se pueden editar los datos no estructurales y la clasificación (sin llave)');

    // ── H ──
    const fxA2 = await fixture(tA);
    const cuarto = fxA2.llave[0].partidos[0];
    await call('PUT', `/torneos/${tA.id}/partidos/${cuarto.id}/resultado`, { sets: [[6, 0], [6, 0]] });
    const llaveAntes = JSON.stringify((await fixture(tA)).llave.map(r => r.partidos.map(p => [p.id, p.pareja1?.id, p.pareja2?.id, p.resultado?.ganador_id])));
    const pzA = fxA2.zonas.flatMap(z => z.partidos).find(p => p.resultado);
    const h1 = await call('PUT', `/torneos/${tA.id}/partidos/${pzA.id}/resultado`, { sets: [[1, 6], [1, 6]] });
    const h2 = await call('POST', `/torneos/${tA.id}/llave/generar`, { notificar: false });
    const llaveDesp = JSON.stringify((await fixture(tA)).llave.map(r => r.partidos.map(p => [p.id, p.pareja1?.id, p.pareja2?.id, p.resultado?.ganador_id])));
    ok(h2.status === 409 && llaveDesp === llaveAntes, `H: con la llave jugada no se regenera ni se sobrescribe (resultado de zona: ${h1.status}, regenerar: ${h2.status})`);
    const tH = await crear('Clasif H', 11, { clasificacion: { modo: 'terceros_zonas4' } });
    const fxH0 = await fixture(tH);
    const pend = fxH0.zonas.flatMap(z => z.partidos).filter(p => p.pareja1?.id && p.pareja2?.id);
    await call('PUT', `/torneos/${tH.id}/partidos/${pend[0].id}/resultado`, { sets: [[6, 0], [6, 0]] });
    const t1 = JSON.stringify((await fixture(tH)).zonas.map(z => z.tabla.map(r => r.pareja_id)));
    await call('PUT', `/torneos/${tH.id}/partidos/${pend[0].id}/resultado`, { sets: [[0, 6], [0, 6]] });
    const fxH1 = await fixture(tH);
    ok(JSON.stringify(fxH1.zonas.map(z => z.tabla.map(r => r.pareja_id))) !== t1 && fxH1.clasificacion?.terceros?.length === 2, 'H: modificar un resultado de zona recalcula posiciones y candidatos');

    // ── I / J ──
    const tI = await crear('Clasif I', 4, {}, colab);
    const i1 = await call('PUT', `/torneos/${tI.id}`, { nombre: 'Clasif I editado', formato: 'relampago', clasificacion: { modo: 'terceros_zonas4' } }, colab);
    ok(i1.status === 200 && i1.data.nombre === 'Clasif I editado' && i1.data.clasificacion?.modo === 'terceros_zonas4', 'I: colaborador autorizado (creador) edita datos, modalidad y clasificación');
    const j1 = await call('PUT', `/torneos/${tI.id}`, { nombre: 'Hackeado' }, colab2);
    ok(j1.status === 403 && j1.data.codigo === 'NO_ES_CREADOR', 'J: colaborador con permiso pero no creador → 403');
    const j2 = await call('PUT', `/torneos/${tI.id}`, { nombre: 'Hackeado' }, sinPerm);
    ok(j2.status === 403, 'J: usuario sin permiso de torneos → 403');
    const j3 = await call('PUT', `/torneos/${tA.id}`, { clasificacion: { modo: 'mejores_terceros' } }, colab);
    ok(j3.status === 403, 'J: colaborador no modifica la clasificación de un torneo ajeno');
    ok((await m.Torneo.findByPk(tI.id)).nombre === 'Clasif I editado', 'J: el torneo no cambió');
    const inval = await call('PUT', `/torneos/${tI.id}`, { clasificacion: { modo: 'cualquiera' } }, colab);
    const inval2 = await call('PUT', `/torneos/${tI.id}`, { clasificacion: { modo: 'personalizada', extra: 99 } }, colab);
    ok(inval.status === 400 && inval2.status === 400, 'validación: modalidad o adicionales inválidos → 400');

    // ── Compatibilidad: torneo sin config (NULL) arma la llave oficial de siempre ──
    const tN = await crear('Clasif N', 11, {});
    ok((await m.Torneo.findByPk(tN.id)).clasificacion === null, 'compatibilidad: torneo sin reglas → clasificacion NULL');
    let fxN = await jugarZonas(tN);
    if (!fxN.llave.length) { await call('POST', `/torneos/${tN.id}/llave/generar`, { notificar: false }); fxN = await fixture(tN); }
    const aN = analizar(fxN);
    ok(aN.ids.length === 6 && aN.byes === 2 && fxN.clasificacion === null, 'compatibilidad: 4+4+3 sin reglas → 6 clasificados con la llave oficial (igual que antes)');
  } catch (e) {
    console.error(e); fallas++;
  } finally {
    const svc = require('../src/services/torneos/torneoService');
    for (const id of torneos) { const t = await m.Torneo.findByPk(id); if (t) await svc.eliminarTorneo(t).catch(e => console.error('limpieza', e.message)); }
    await m.PadelJugador.destroy({ where: { id_tenant: club.id } }).catch(() => {});
    await m.TorneoLiga.destroy({ where: { id_tenant: club.id } }).catch(e => console.error('limpieza liga', e.message));
    await m.TimeSlot.destroy({ where: { field_id: canchas.map(c => c.id) } }).catch(() => {});
    await m.Field.destroy({ where: { id: canchas.map(c => c.id) } });
    for (const c of colabs) await c.destroy().catch(() => {});
    await m.sequelize.query('DELETE FROM complexes WHERE id = ?', { replacements: [club.id] }).catch(e => console.error('limpieza club', e.message));
    for (const u of usuarios) await u.destroy().catch(() => {});
    server.close();
    await m.sequelize.close();
    console.log(`\n${total - fallas}/${total} OK${fallas ? ` · ${fallas} FALLA(S)` : ''}`);
    process.exit(fallas ? 1 : 0);
  }
})();
