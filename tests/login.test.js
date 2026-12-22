import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { LLAVES_PUBLICAS, leerPase } from '../core/pase.js';
import { urlLogin, completarLogin, paginaResultado, firmarState, origenPermitido, configuracion, LoginError } from '../services/LoginZohoService.js';

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
LLAVES_PUBLICAS.test = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
const privada = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
const c = configuracion({ ZOHO_OAUTH_CLIENT_ID: 'cid', ZOHO_OAUTH_CLIENT_SECRET: 'sec', APTUS_PASE_PRIVADA: privada, APTUS_PASE_KID: 'test', APTUS_AUTH_CALLBACK_URL: 'https://x/auth/callback' });
const ORIGEN = 'https://universal-aptus-cfdi-emitidos.onslate.com';
const NONCE = 'abcdefghijklmnop1234';

test('orígenes permitidos', () => {
    assert.ok(origenPermitido(ORIGEN));
    assert.ok(origenPermitido('https://aptuslegal.app'));
    for (const o of ['https://evil.com', 'http://aptuslegal.app', 'https://aptuslegal.app.evil.com', 'https://x.onslate.com.evil.com', 'https://otro.onslate.com', undefined]) assert.ok(!origenPermitido(o), o);
});

test('login: arma la URL de Zoho; valida org, origen, modo del perfil, nonce y configuración', async () => {
    const modo = async org => (org === '897463505' ? 'apagado' : 'observar'); // perfil simulado
    const url = (q, conf = c) => urlLogin(q, conf, Date.now(), { modo });
    const u = new URL(await url({ organization_id: '636939444', origen: ORIGEN, nonce: NONCE }));
    assert.equal(u.origin + u.pathname, 'https://accounts.zoho.com/oauth/v2/auth');
    assert.equal(u.searchParams.get('scope'), 'ZohoBooks.settings.READ');
    assert.equal(u.searchParams.get('access_type'), 'online');
    assert.equal(u.searchParams.get('redirect_uri'), 'https://x/auth/callback');
    assert.ok(!u.toString().includes('sec'), 'el secreto no va en la URL');
    await assert.rejects(url({ organization_id: 'x', origen: ORIGEN, nonce: NONCE }), LoginError);
    await assert.rejects(url({ organization_id: '897463505', origen: ORIGEN, nonce: NONCE }), e => e.status === 403);
    await assert.rejects(url({ organization_id: '1', origen: 'https://evil.com', nonce: NONCE }), /no puede iniciar/);
    await assert.rejects(url({ organization_id: '636939444', origen: ORIGEN, nonce: 'corto' }), LoginError);
    await assert.rejects(url({ organization_id: '636939444', origen: ORIGEN, nonce: NONCE }, configuracion({})), e => e.status === 503);
});

// Zoho simulado: token, /users/me y lista de usuarios (paginada).
//   me: objeto usuario | 'rechazo' (401, código 57) | '404' | undefined (sin usuario)
//   users401: la lista rechaza (como a quien no es administrador). paginas: lista de páginas de usuarios.
const falla = (status, code) => Object.assign(new Error('x'), { response: { status, data: { code } } });
const zoho = ({ me, usuarios, paginas, users401 = false, tokenFalla = false, llamadas = [] } = {}) => ({
    async post(url, _b, { params }) { assert.match(url, /^https:\/\/accounts\.zoho\.com\/oauth\/v2\/token$/); assert.equal(params.client_secret, 'sec'); if (tokenFalla) throw new Error('x'); return { data: { access_token: 'tku', api_domain: 'https://www.zohoapis.com' } }; },
    async get(url, { params, headers }) {
        assert.equal(headers.Authorization, 'Zoho-oauthtoken tku'); assert.equal(params.organization_id, '636939444');
        llamadas.push(url.replace('https://www.zohoapis.com/books/v3/', '') + (params.page ? `#${params.page}` : ''));
        if (url === 'https://www.zohoapis.com/books/v3/users/me') {
            if (me === 'rechazo') throw falla(401, 57);
            if (me === '404') throw falla(404, 5);
            return { data: me ? { user: me } : {} };
        }
        assert.equal(url, 'https://www.zohoapis.com/books/v3/users');
        if (users401) throw falla(401, 57);
        if (paginas) return { data: { users: paginas[params.page - 1], page_context: { has_more_page: params.page < paginas.length } } };
        return { data: { users: usuarios } };
    },
});
const state = (ahora = Date.now()) => firmarState({ org: '636939444', origen: ORIGEN, nonce: NONCE }, privada, ahora);

test('callback: usuario activo de la organización → pase firmado para esa org', async () => {
    const r = await completarLogin({ code: 'c1', state: state() }, { c, http: zoho({ usuarios: [{ user_id: 9, is_current_user: false, status: 'active' }, { user_id: 460000000012345, is_current_user: true, status: 'active', email: 'ana@x.mx', name: 'Ana', user_role: 'admin' }] }) });
    assert.equal(r.origen, ORIGEN); assert.equal(r.nonce, NONCE);
    const p = leerPase(r.pase);
    assert.equal(p.ok, true);
    assert.deepEqual([p.pase.org, p.pase.uid, p.pase.email, p.pase.rol], ['636939444', '460000000012345', 'ana@x.mx', 'admin']);
});

test('callback: usuario que no es administrador (la lista de usuarios lo rechaza) entra por /users/me', async () => {
    const llamadas = [];
    const r = await completarLogin({ code: 'c1', state: state() }, { c, http: zoho({ me: { user_id: 777, status: 'active', email: 'b@x.mx', name: 'Beto', user_role: 'staff', role_id: 4600000000123 }, users401: true, llamadas }) });
    const p = leerPase(r.pase);
    assert.deepEqual([p.ok, p.pase.uid, p.pase.rol, p.pase.rol_id], [true, '777', 'staff', '4600000000123']);
    assert.deepEqual(llamadas, ['users/me']);
});

test('callback: si /users/me no responde, busca en la lista con paginación', async () => {
    const llamadas = [];
    const r = await completarLogin({ code: 'c1', state: state() }, { c, http: zoho({ me: '404', paginas: [[{ user_id: 1, is_current_user: false }], [{ user_id: 2, is_current_user: true, status: 'active' }]], llamadas }) });
    assert.equal(leerPase(r.pase).pase.uid, '2');
    assert.deepEqual(llamadas, ['users/me', 'users#1', 'users#2']);
    // /users/me no responde y la lista rechaza (no administrador): no se dice "no pertenece", sino que no se pudo confirmar.
    await assert.rejects(completarLogin({ code: 'c', state: state() }, { c, http: zoho({ me: '404', users401: true }) }), e => e.status === 502);
});

test('callback: rechazos (otra org, inactivo, state alterado o vencido, error de Zoho, sin code)', async () => {
    await assert.rejects(completarLogin({ code: 'c', state: state() }, { c, http: zoho({ me: 'rechazo', users401: true }) }), e => e.status === 403 && e.nonce === NONCE);
    await assert.rejects(completarLogin({ code: 'c', state: state() }, { c, http: zoho({ me: { user_id: 5, status: 'inactive' } }) }), e => e.status === 403);
    await assert.rejects(completarLogin({ code: 'c', state: state() }, { c, http: zoho({ usuarios: [{ user_id: 1, is_current_user: true, status: 'inactive' }] }) }), e => e.status === 403);
    await assert.rejects(completarLogin({ code: 'c', state: state() + 'x' }, { c, http: zoho() }), /no es válido/);
    await assert.rejects(completarLogin({ code: 'c', state: state(Date.now() - 11 * 60_000) }, { c, http: zoho() }), /tardó/);
    await assert.rejects(completarLogin({ error: 'access_denied', state: state() }, { c, http: zoho() }), /No autorizaste/);
    await assert.rejects(completarLogin({ state: state() }, { c, http: zoho() }), /código/);
    await assert.rejects(completarLogin({ code: 'c', state: state() }, { c, http: zoho({ tokenFalla: true }) }), e => e.status === 502);
});

test('página de la ventana: postMessage solo al origen permitido, sin HTML inyectado', () => {
    const ok = paginaResultado({ origen: ORIGEN, nonce: NONCE, pase: 'a.b' });
    assert.ok(ok.includes(`"${ORIGEN}"`) && ok.includes('"aptus-pase"') && ok.includes('window.close()'));
    const mal = paginaResultado({ origen: 'https://evil.com', nonce: NONCE, error: '<script>x</script>' });
    assert.ok(mal.includes('o=null'));
    assert.ok(!mal.includes('<script>x'));
});
