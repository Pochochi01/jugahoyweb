'use strict';
/**
 * Zona Única - Todos contra Todos — reglas puras (formatoPartido + fixtureService.tablaZona).
 *   npm run test:zona-unica
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fmt = require('../src/services/torneos/formatoPartido');
const fx = require('../src/services/torneos/fixtureService');

const torneo = (cfg) => ({ formato: 'zona_unica', formato_partidos: cfg });
const OPC = fmt.opcionesTabla(torneo({}));
const P = (a, b, ganador, extra = {}) => ({ pareja1_id: a, pareja2_id: b, estado: 'jugado', resultado: { ganador_id: ganador, ...extra } });

test('catálogo y configuración', () => {
  assert.equal(fmt.nombreFormato('zona_unica'), 'Zona Única - Todos contra Todos');
  assert.ok(fmt.esZonaUnica({ formato: 'zona_unica' }) && fmt.esRelampago({ formato: 'zona_unica' }));
  const t = torneo({ zonas: { tipo: 'un_set', games: 4 }, final: { tipo: 'mejor_de_3', games: 6 }, carga: 'sets' });
  assert.equal(fmt.reglaPartido(t, 'zona').games, 4);
  assert.equal(fmt.reglaPartido(t, 'final').tipo, 'mejor_de_3');
  assert.equal(fmt.modoCarga(t), 'sets');
  assert.equal(fmt.modoCarga(torneo({})), 'detalle');
  assert.equal(fmt.modoCarga({ formato: 'relampago', formato_partidos: { carga: 'sets' } }), 'detalle', 'las demás modalidades siempre detallado');
  assert.deepEqual(fmt.resumenFormato(t).map(r => r.label), ['Fase regular', 'Final (1° vs 2°)', 'Carga']);
  assert.deepEqual(OPC, { puntosPorSet: true, criterios: ['puntos', 'dif_sets', 'sets_favor', 'h2h', 'manual'] });
  assert.deepEqual(fmt.opcionesTabla({ formato: 'relampago' }), {}, 'otras modalidades: tabla sin cambios');
});

test('caso 3: carga en sets (marcadores válidos según la cantidad de sets)', () => {
  const uno = fmt.normalizarRegla({ tipo: 'un_set', games: 6, tiebreak: 7 });
  const dos = fmt.normalizarRegla({ tipo: 'dos_sets', games: 6, tiebreak: 7 });
  const tres = fmt.normalizarRegla({ tipo: 'mejor_de_3', games: 6, tiebreak: 7 });
  assert.equal(fmt.validarMarcador([1, 0], uno).lado, 1);
  assert.throws(() => fmt.validarMarcador([2, 0], uno), /no es un resultado posible/);
  assert.equal(fmt.validarMarcador([1, 1], dos).lado, 0, '2 sets: 1-1 es empate');
  assert.throws(() => fmt.validarMarcador([2, 1], dos));
  assert.equal(fmt.validarMarcador([2, 1], tres).lado, 1);
  assert.equal(fmt.validarMarcador([0, 2], tres).lado, 2);
  assert.throws(() => fmt.validarMarcador([1, 1], tres), /Válidos: 2-0, 2-1, 1-2, 0-2/);
  assert.throws(() => fmt.validarMarcador(['x', 1], tres), /enteros/);
  assert.deepEqual(fmt.validarMarcador([2, 1], tres).marcador_sets, [2, 1]);
});

test('caso 4: carga detallada (2 sets fijos con empate; súper tie-break)', () => {
  const dos = fmt.normalizarRegla({ tipo: 'dos_sets', games: 6, tiebreak: 7 });
  assert.equal(fmt.validarResultado([[6, 4], [4, 6]], [], dos).lado, 0);
  assert.equal(fmt.validarResultado([[6, 4], [6, 2]], [], dos).lado, 1);
  assert.throws(() => fmt.validarResultado([[6, 4]], [], dos), /cargá los dos/);
  // caso 5: súper tie-break
  const stbEmpate = fmt.normalizarRegla({ tipo: 'dos_sets_super_tb', games: 6, tiebreak: 7, super_tiebreak: 10 });
  assert.equal(fmt.validarResultado([[6, 4], [4, 6], [10, 7]], [], stbEmpate).lado, 1);
  const soloStb = fmt.normalizarRegla({ tipo: 'super_tb', super_tiebreak: 15 });
  assert.equal(fmt.validarResultado([[13, 15]], [], soloStb).lado, 2);
  assert.throws(() => fmt.validarResultado([[10, 8]], [], soloStb), /llegar a 15/);
  assert.equal(fmt.indiceSuperTb(soloStb), 0);
  assert.deepEqual(fmt.setsWalkover(1, soloStb), [[15, 0]]);
  assert.equal(fmt.describirRegla(soloStb), 'Súper tie-break a 15');
});

test('caso 1: 4 parejas — fixture todos contra todos y tabla con 1 punto por set', () => {
  const cruces = fx.roundRobin([1, 2, 3, 4]);
  assert.equal(cruces.length, 6);
  assert.equal(new Set(cruces.map(c => c.slice().sort().join('-'))).size, 6);
  // Mejor de 3 cargado en sets: 1 gana todo 2-0; 2 le gana a 3 y 4 por 2-1; 3 le gana a 4 2-1
  const partidos = [
    P(1, 2, 1, { marcador_sets: [2, 0] }), P(1, 3, 1, { marcador_sets: [2, 0] }), P(1, 4, 1, { marcador_sets: [2, 0] }),
    P(2, 3, 2, { marcador_sets: [2, 1] }), P(2, 4, 2, { marcador_sets: [2, 1] }), P(3, 4, 3, { marcador_sets: [2, 1] }),
  ];
  const t = fx.tablaZona([1, 2, 3, 4].map(id => ({ id })), partidos, OPC);
  const f = (id) => t.find(r => r.pareja_id === id);
  assert.deepEqual(t.map(r => r.pareja_id), [1, 2, 3, 4]);
  assert.deepEqual([f(1).pj, f(1).pg, f(1).pp, f(1).sf, f(1).sc, f(1).dif_sets, f(1).puntos], [3, 3, 0, 6, 0, 6, 6]);
  assert.deepEqual([f(2).sf, f(2).sc, f(2).puntos], [4, 4, 4]);
  assert.deepEqual([f(3).sf, f(3).sc, f(3).puntos], [3, 5, 3]);
  assert.deepEqual([f(4).sf, f(4).sc, f(4).puntos], [2, 6, 2]);
  assert.ok(t.every(r => r.empate_grupo == null));
});

test('caso 2: desempates — puntos, dif. sets, sets ganados, entre sí y sorteo manual', () => {
  const p3 = [{ id: 1 }, { id: 2 }, { id: 3 }];
  // Empate en puntos (2 c/u) y diferencia → define "entre sí"
  const circular = [P(1, 2, 1, { marcador_sets: [1, 0] }), P(2, 3, 2, { marcador_sets: [1, 0] }), P(1, 3, 3, { marcador_sets: [0, 1] })];
  const t1 = fx.tablaZona(p3, circular, OPC);
  assert.ok(t1.every(r => r.puntos === 1 && r.dif_sets === 0), 'triple empate total');
  assert.ok(t1.every(r => r.empate_grupo === 1), 'empate circular: requiere sorteo');
  const t2 = fx.tablaZona(p3, circular, { ...OPC, desempate: { 3: 1, 1: 2, 2: 3 } });
  assert.deepEqual(t2.map(r => r.pareja_id), [3, 1, 2], 'sorteo manual del administrador');
  assert.ok(t2.every(r => r.empate_grupo == null));
  // Más sets ganados con igual diferencia: 1 = 3-1 (dif 2), 2 = 2-0 (dif 2) → gana 1
  const sf = [P(1, 3, 1, { marcador_sets: [2, 1] }), P(1, 4, 0, { marcador_sets: [1, 0] }), P(2, 3, 2, { marcador_sets: [2, 0] })];
  const t3 = fx.tablaZona([1, 2, 3, 4].map(id => ({ id })), sf.map((p, i) => (i === 1 ? { ...p, resultado: { ...p.resultado, ganador_id: 1 } } : p)), { ...OPC, criterios: ['dif_sets', 'sets_favor'] });
  assert.equal(t3[0].pareja_id, 1);
  // Entre sí: 1 y 2 empatados en puntos, dif. y sets; 2 le ganó a 1
  const h = [P(1, 2, 2, { marcador_sets: [0, 1] }), P(1, 3, 1, { marcador_sets: [1, 0] }), P(2, 3, 3, { marcador_sets: [0, 1] }), P(1, 4, 1, { marcador_sets: [1, 0] }), P(2, 4, 2, { marcador_sets: [1, 0] }), P(3, 4, 4, { marcador_sets: [0, 1] })];
  const t4 = fx.tablaZona([1, 2, 3, 4].map(id => ({ id })), h, OPC);
  const i1 = t4.findIndex(r => r.pareja_id === 1), i2 = t4.findIndex(r => r.pareja_id === 2);
  assert.ok(i2 < i1, 'entre sí: 2 por delante de 1');
});

test('empates en partidos (2 sets 1-1) y detalle con súper tie-break en la tabla', () => {
  const partidos = [
    P(1, 2, null, { sets: [[6, 4], [3, 6]] }),                     // empate 1-1
    P(1, 3, 1, { sets: [[6, 4], [4, 6], [10, 8]] }),               // 2-1 con súper TB
  ];
  const t = fx.tablaZona([1, 2, 3].map(id => ({ id })), partidos, { ...OPC, superTb: 2 });
  const f = (id) => t.find(r => r.pareja_id === id);
  assert.deepEqual([f(1).pj, f(1).pg, f(1).pe, f(1).sf, f(1).sc, f(1).puntos, f(1).gf], [2, 1, 1, 3, 2, 3, 19]);
  assert.deepEqual([f(2).pj, f(2).pe, f(2).puntos], [1, 1, 1]);
  // En las otras modalidades un partido sin ganador no cuenta (como siempre)
  assert.equal(fx.tablaZona([1, 2].map(id => ({ id })), [P(1, 2, null, { sets: [[6, 4], [3, 6]] })]).find(r => r.pareja_id === 1).pj, 0);
});
