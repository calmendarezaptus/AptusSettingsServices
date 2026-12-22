import test from 'node:test';
import assert from 'node:assert/strict';
import PerfilService from '../services/PerfilService.js';

const perfilRios = { pais: 'DO', impuesto: 'ITBIS', moneda_base: 'DOP', monedas: ['DOP', 'USD'], entrar_con_zoho: null, modulos_books: { plantillas: false } };
const vacio = { pais: null, impuesto: null, moneda_base: null, monedas: [], entrar_con_zoho: null, modulos_books: {} };

test('perfil: lo que manda la instancia, con el modo efectivo de Entrar con Zoho', async () => {
    let monedasBooks = 0;
    const s = new PerfilService('949475275', { perfil: async () => perfilRios, modo: async () => 'apagado', monedas: async () => { monedasBooks++; return {}; } });
    assert.deepEqual(await s.obtener(), {
        organization_id: '949475275', pais: 'DO', impuesto: 'ITBIS', moneda_base: 'DOP', monedas: ['DOP', 'USD'],
        entrar_con_zoho: 'apagado', modulos_books: { plantillas: false }, fuente: { perfil: 'servidor', monedas: 'servidor' },
    });
    assert.equal(monedasBooks, 0, 'con moneda en el perfil no se consulta Books');
});

test('perfil: sin perfil en la instancia, moneda de Books y lo demás vacío', async () => {
    const s = new PerfilService('636939444', { perfil: async () => vacio, modo: async () => 'observar', monedas: async () => ({ moneda_base: 'MXN', monedas: ['MXN', 'USD', 'EUR'], fuente: 'books' }) });
    const p = await s.obtener();
    assert.equal(p.moneda_base, 'MXN'); assert.deepEqual(p.monedas, ['MXN', 'USD', 'EUR']);
    assert.equal(p.entrar_con_zoho, 'observar'); assert.equal(p.pais, null);
    assert.deepEqual(p.fuente, { perfil: null, monedas: 'books' });
    const caido = new PerfilService('636939444', { perfil: async () => { throw new Error('x') }, modo: async () => 'apagado', monedas: async () => ({ moneda_base: null, monedas: [], fuente: null }) });
    assert.equal((await caido.obtener()).moneda_base, null);
    await assert.rejects(new PerfilService('abc').obtener(), e => e.status === 400);
});

test('perfil: pasa la petición a la lectura del perfil y al modo', async () => {
    const req = { id: 'peticion' }, vistos = [];
    const s = new PerfilService('636939444', { req, perfil: async (o, r) => { vistos.push(r); return perfilRios; }, modo: async (o, op) => { vistos.push(op.req); return 'observar'; } });
    await s.obtener();
    assert.deepEqual(vistos, [req, req]);
});
