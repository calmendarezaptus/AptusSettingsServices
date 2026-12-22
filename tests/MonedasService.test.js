import test from 'node:test';
import assert from 'node:assert/strict';
import MonedasService, { limpiarCacheMonedas, normalizarMonedas } from '../services/MonedasService.js';

const silencio = fn => async () => { const w = console.warn; console.warn = () => {}; try { await fn(); } finally { console.warn = w; limpiarCacheMonedas(); } };
const auth = { withToken: call => call('tok') };
const books = (base, lista, llamadas = []) => ({
    get: async (url, opts) => {
        llamadas.push(url);
        assert.equal(opts.params.organization_id, '949475275');
        if (url.endsWith('/organizations/949475275')) return { data: { organization: { currency_code: base } } };
        if (url.endsWith('/settings/currencies')) return { data: { currencies: lista.map(c => ({ currency_code: c })) } };
        throw new Error('url inesperada ' + url);
    },
});

test('normalizarMonedas: base primero, sin repetidos ni códigos inválidos', () => {
    assert.deepEqual(normalizarMonedas('dop', ['USD', 'DOP', 'usd', 'xx', { currency_code: 'EUR' }, null]), { moneda_base: 'DOP', monedas: ['DOP', 'USD', 'EUR'] });
    assert.deepEqual(normalizarMonedas('MXN'), { moneda_base: 'MXN', monedas: ['MXN'] });
    assert.deepEqual(normalizarMonedas('', ['USD']), { moneda_base: null, monedas: [] });
});

test('usa lo que manda el servidor y no consulta Books', silencio(async () => {
    const llamadas = [];
    const api = { request: async (m, path) => { assert.equal(path, '/config-despacho'); return { config: {}, moneda_base: 'DOP', monedas: ['USD', 'DOP'] }; } };
    const s = new MonedasService('949475275', { api, auth, http: books('USD', [], llamadas) });
    assert.deepEqual(await s.obtener(), { moneda_base: 'DOP', monedas: ['DOP', 'USD'], fuente: 'servidor' });
    assert.equal(llamadas.length, 0);
}));

test('sin campos del servidor, toma la moneda y la lista de Books; guarda en caché', silencio(async () => {
    const llamadas = []; let pedidas = 0;
    const api = { request: async () => { pedidas++; return { config: {} }; } };
    const s = new MonedasService('949475275', { api, auth, http: books('DOP', ['AED', 'EUR', 'AUD', 'DOP', 'USD', 'JPY'], llamadas) });
    // De Books: la base y, de USD, EUR y MXN, las activas (no AED, AUD, JPY…).
    assert.deepEqual(await s.obtener(), { moneda_base: 'DOP', monedas: ['DOP', 'USD', 'EUR'], fuente: 'books' });
    await s.obtener();
    assert.equal(pedidas, 1); assert.equal(llamadas.length, 2);
}));

test('servidor caído y Books con error: vacío y sin caché, para que la pantalla siga como hoy', silencio(async () => {
    let pedidas = 0;
    const api = { request: async () => { pedidas++; const e = new Error('x'); e.status = 503; e.stage = 'connection'; throw e; } };
    const http = { get: async () => { const e = new Error('no'); e.response = { status: 500 }; throw e; } };
    const s = new MonedasService('949475275', { api, auth, http });
    assert.deepEqual(await s.obtener(), { moneda_base: null, monedas: [], fuente: null });
    await s.obtener();
    assert.equal(pedidas, 2);
}));

test('si Books no da la lista, queda solo la base', silencio(async () => {
    const api = { request: async () => ({ config: {} }) };
    const http = { get: async url => { if (url.includes('/organizations/')) return { data: { organization: { currency_code: 'USD' } } }; throw Object.assign(new Error('no'), { response: { status: 403 } }); } };
    assert.deepEqual(await new MonedasService('949475275', { api, auth, http }).obtener(), { moneda_base: 'USD', monedas: ['USD'], fuente: 'books' });
}));

test('organización inválida: 400', async () => {
    await assert.rejects(new MonedasService('abc', { api: {}, auth }).obtener(), e => e.status === 400);
});
