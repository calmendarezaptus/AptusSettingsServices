import test from 'node:test';
import assert from 'node:assert/strict';
import RazonSocialService, { validateFiltros, validateRazonSocial } from '../services/RazonSocialService.js';
import { validateClienteConfig } from '../services/TarifaClienteService.js';

const alta = { rfc: ' xia190128j61 ', nombre: 'XENON INDUSTRIAL ARTICLES', regimen_fiscal: '601', cp: '62661', uso_cfdi_omision: 'g03', email: '', tipo: 'nacional', otro: 'x' };

test('razón social: alta completa, cambios parciales y formato', () => {
    assert.deepEqual(validateRazonSocial(alta), { rfc: 'XIA190128J61', nombre: 'XENON INDUSTRIAL ARTICLES', regimen_fiscal: '601', cp: '62661', uso_cfdi_omision: 'G03', email: null, tipo: 'nacional' });
    assert.throws(() => validateRazonSocial({ ...alta, cp: undefined }), /código postal/);
    assert.throws(() => validateRazonSocial({ ...alta, rfc: 'ABC' }), /RFC/);
    assert.throws(() => validateRazonSocial({ ...alta, regimen_fiscal: '6011' }), /Régimen/);
    assert.throws(() => validateRazonSocial({ ...alta, tipo: 'otro' }), /tipo/);
    assert.throws(() => validateRazonSocial({ ...alta, email: 'x@' }), /Correo/);
    assert.deepEqual(validateRazonSocial({ activa: false }, { parcial: true }), { activa: false });
    assert.deepEqual(validateRazonSocial({ residencia_fiscal: 'usa', num_reg_id_trib: '12-345' }, { parcial: true }), { residencia_fiscal: 'USA', num_reg_id_trib: '12-345' });
    assert.throws(() => validateRazonSocial({}, { parcial: true }), /No hay cambios/);
    assert.throws(() => validateRazonSocial({ nombre: '' }, { parcial: true }), /razón social/);
    assert.deepEqual(validateFiltros({ cliente_id: '446794000018976759', activa: '1', q: 'xen', token: 'y' }), { cliente_id: '446794000018976759', activa: '1', q: 'xen' });
    assert.throws(() => validateFiltros({ activa: 'si' }), /activa/);
    assert.deepEqual(validateClienteConfig({ razon_social_omision_id: 4 }), { razon_social_omision_id: 4 });
    assert.deepEqual(validateClienteConfig({ razon_social_omision_id: null }), { razon_social_omision_id: null });
    assert.throws(() => validateClienteConfig({ razon_social_omision_id: '4' }), /razon_social_omision_id/);
});

test('razón social: rutas de ReportesSandbox y respuestas revisadas', async () => {
    const calls = [];
    const api = { async request(m, p, o) { calls.push([m, p, o.params ?? null, o.data ?? null]); return m === 'delete' ? { accion: 'desactivada', id: 4 } : m === 'get' ? { razones: [] } : { razon_social: { id: 4 }, avisos: [] }; } };
    const s = new RazonSocialService('636939444', { api });
    await s.delCliente('446794000018976759', { activa: '1' });
    await s.lista({ q: 'xen' });
    await s.crear('446794000018976759', alta);
    await s.actualizar('4', { activa: false });
    await s.borrar('4');
    assert.deepEqual(calls.map(c => [c[0], c[1]]), [['get', '/clientes/446794000018976759/razones-sociales'], ['get', '/razones-sociales'], ['post', '/clientes/446794000018976759/razones-sociales'], ['patch', '/razones-sociales/4'], ['delete', '/razones-sociales/4']]);
    assert.deepEqual(calls[0][2], { activa: '1' });
    await assert.rejects(s.actualizar('x', { activa: true }), /inválido/);
    await assert.rejects(s.crear('abc', alta), /cliente/);
    const raro = new RazonSocialService('636939444', { api: { request: async () => ({ ok: true }) } });
    await assert.rejects(raro.crear('1', alta), e => e.status === 502 && e.outcome_unknown === true);
    await assert.rejects(raro.borrar('1'), e => e.status === 502);
});
