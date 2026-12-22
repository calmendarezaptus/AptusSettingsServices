import crypto from 'node:crypto';
import axios from 'axios';
import { firmarPase, modoDeOrg } from '../core/pase.js';
import { isValidOrganizationId } from '../core/http.js';

// "Entrar con Zoho" (docs/DISENO_AUTH_ZOHO.md §4). Solo esta función firma pases.
//   GET /auth/login?organization_id&origen&nonce  → redirige a Zoho Accounts
//   GET /auth/callback?code&state[&accounts-server] → confirma en Books que el usuario es de la organización,
//                                                     firma el pase y lo entrega a la pantalla con postMessage
// Variables (.env, nunca en el repo): ZOHO_OAUTH_CLIENT_ID, ZOHO_OAUTH_CLIENT_SECRET, APTUS_PASE_PRIVADA,
// APTUS_PASE_KID y APTUS_AUTH_CALLBACK_URL. Opcional: APTUS_AUTH_SCOPE (por omisión, solo lectura de usuarios).
// El access token del usuario se usa una vez para leer /users y se descarta: no se guarda en ningún lado.

export const ORIGENES = [/^https:\/\/universal-[a-z0-9-]+\.onslate\.com$/, /^https:\/\/aptuslegal\.app$/];
export const origenPermitido = o => typeof o === 'string' && ORIGENES.some(r => r.test(o));
const CUENTAS = /^https:\/\/accounts\.zoho\.(com|eu|in|com\.au|jp|com\.cn|sa|ca|uk)$/;
const APIS = /^https:\/\/www\.zohoapis\.(com|eu|in|com\.au|jp|com\.cn|sa|ca|uk)$/;
const NONCE = /^[A-Za-z0-9_-]{16,64}$/;
const VIGENCIA_STATE_MS = 10 * 60 * 1000;
const SCOPE = 'ZohoBooks.settings.READ';

export class LoginError extends Error {
    constructor(message, status = 400) { super(message); this.status = status; }
}

export function configuracion(env = process.env) {
    const c = {
        clientId: env.ZOHO_OAUTH_CLIENT_ID, clientSecret: env.ZOHO_OAUTH_CLIENT_SECRET,
        privada: env.APTUS_PASE_PRIVADA, kid: env.APTUS_PASE_KID, callback: env.APTUS_AUTH_CALLBACK_URL,
        scope: env.APTUS_AUTH_SCOPE || SCOPE,
    };
    c.lista = !!(c.clientId && c.clientSecret && c.privada && c.kid && c.callback);
    return c;
}

// El state va firmado con HMAC (llave derivada de la privada del pase) y vence en 10 min.
const llaveState = privada => crypto.createHash('sha256').update('aptus-state:' + privada).digest();
export function firmarState(datos, privada, ahora = Date.now()) {
    const cuerpo = Buffer.from(JSON.stringify({ ...datos, exp: ahora + VIGENCIA_STATE_MS })).toString('base64url');
    return `${cuerpo}.${crypto.createHmac('sha256', llaveState(privada)).update(cuerpo).digest('base64url')}`;
}
export function leerState(state, privada, ahora = Date.now()) {
    const [cuerpo, firma] = String(state ?? '').split('.');
    if (!cuerpo || !firma) throw new LoginError('El inicio de sesión no es válido. Vuelve a intentarlo.');
    const esperada = crypto.createHmac('sha256', llaveState(privada)).update(cuerpo).digest();
    const recibida = Buffer.from(firma, 'base64url');
    if (recibida.length !== esperada.length || !crypto.timingSafeEqual(recibida, esperada)) throw new LoginError('El inicio de sesión no es válido. Vuelve a intentarlo.');
    const datos = JSON.parse(Buffer.from(cuerpo, 'base64url').toString('utf8'));
    if (!(datos.exp > ahora)) throw new LoginError('El inicio de sesión tardó demasiado. Vuelve a intentarlo.');
    return datos;
}

// modo(org): modo de Entrar con Zoho del despacho (por omisión, el de su perfil; core/pase.js).
export async function urlLogin(query, c = configuracion(), ahora = Date.now(), { req = null, modo = o => modoDeOrg(o, { req }) } = {}) {
    const { organization_id: org, origen, nonce } = query;
    if (!isValidOrganizationId(org)) throw new LoginError('Falta la organización.');
    if (!origenPermitido(origen)) throw new LoginError('Esta pantalla no puede iniciar sesión.');
    if (await modo(org) === 'apagado') throw new LoginError('Entrar con Zoho todavía no está habilitado para esta organización.', 403);
    if (typeof nonce !== 'string' || !NONCE.test(nonce)) throw new LoginError('El inicio de sesión no es válido. Vuelve a intentarlo.');
    if (!c.lista) throw new LoginError('El inicio de sesión con Zoho todavía no está configurado. Avisa a un administrador.', 503);
    const u = new URL('https://accounts.zoho.com/oauth/v2/auth');
    u.search = new URLSearchParams({
        scope: c.scope, client_id: c.clientId, response_type: 'code', access_type: 'online',
        redirect_uri: c.callback, state: firmarState({ org, origen, nonce }, c.privada, ahora),
    }).toString();
    return u.toString();
}

// Devuelve { origen, nonce, pase } o lanza LoginError (con origen/nonce si ya se conocen, para avisar a la pantalla).
export async function completarLogin(query, { c = configuracion(), http = axios, ahora = Date.now() } = {}) {
    if (!c.lista) throw new LoginError('El inicio de sesión con Zoho todavía no está configurado.', 503);
    const st = leerState(query.state, c.privada, ahora);
    const avisar = (mensaje, status = 400) => Object.assign(new LoginError(mensaje, status), { origen: st.origen, nonce: st.nonce });
    if (query.error) throw avisar(query.error === 'access_denied' ? 'No autorizaste el acceso en Zoho.' : 'Zoho no completó el inicio de sesión.');
    if (typeof query.code !== 'string' || !query.code) throw avisar('Zoho no devolvió el código de acceso.');
    const cuentas = query['accounts-server'] && CUENTAS.test(query['accounts-server']) ? query['accounts-server'] : 'https://accounts.zoho.com';

    let token, api;
    try {
        const r = await http.post(`${cuentas}/oauth/v2/token`, null, {
            params: { grant_type: 'authorization_code', client_id: c.clientId, client_secret: c.clientSecret, redirect_uri: c.callback, code: query.code },
            timeout: 15000,
        });
        token = r.data?.access_token;
        api = APIS.test(r.data?.api_domain ?? '') ? r.data.api_domain : 'https://www.zohoapis.com';
    } catch { throw avisar('No se pudo completar el inicio de sesión con Zoho.', 502); }
    if (!token) throw avisar('No se pudo completar el inicio de sesión con Zoho.', 502);

    // ¿El usuario que entró pertenece al Books de la organización? Con su propio token.
    let yo;
    try { yo = await usuarioDeBooks(http, api, st.org, token); }
    catch (error) {
        if (error.rechazo) throw avisar('Tu usuario de Zoho no pertenece a esta organización.', 403);
        throw avisar('No se pudo confirmar tu usuario con Zoho Books.', 502);
    }
    if (!yo) { console.warn('[login] sin usuario actual en Books', { org: st.org }); throw avisar('Tu usuario de Zoho no pertenece a esta organización.', 403); }
    if (yo.status && yo.status !== 'active') { console.warn('[login] usuario no activo en Books', { org: st.org, status: yo.status }); throw avisar('Tu usuario de Zoho no pertenece a esta organización.', 403); }

    const pase = firmarPase({ org: st.org, uid: String(yo.user_id), email: yo.email ?? '', nombre: yo.name ?? '', rol: yo.user_role ?? '', rol_id: yo.role_id != null ? String(yo.role_id) : '' }, { privada: c.privada, kid: c.kid, ahora });
    return { origen: st.origen, nonce: st.nonce, pase };
}

// El usuario que entró, según el Books de la organización, o null. Lanza { rechazo: true } si Books dice que no
// tiene acceso. Primero /users/me: cualquier usuario puede leerse a sí mismo. La lista de usuarios (/users) solo
// la ven los administradores de ese Books; queda como respaldo, con paginación. En la bitácora solo van org,
// paso, status y código de Books: nunca el token ni el correo.
const RECHAZO = new Set([57, 6041]);
const esRechazo = error => [401, 403].includes(error.response?.status) || RECHAZO.has(error.response?.data?.code);
export async function usuarioDeBooks(http, api, org, token) {
    const headers = { Authorization: `Zoho-oauthtoken ${token}` };
    const anotar = (paso, error) => console.warn('[login] Books rechazó la consulta', { org, paso, status: error.response?.status ?? null, code: error.response?.data?.code ?? null });
    let primero;
    try {
        const r = await http.get(`${api}/books/v3/users/me`, { params: { organization_id: org }, headers, timeout: 15000 });
        if (r.data?.user?.user_id) return r.data.user;
    } catch (error) { anotar('users/me', error); primero = error; }
    try {
        for (let page = 1; page <= 10; page++) {
            const r = await http.get(`${api}/books/v3/users`, { params: { organization_id: org, per_page: 200, page }, headers, timeout: 15000 });
            const yo = (r.data?.users ?? []).find(u => u.is_current_user);
            if (yo) return yo;
            if (!r.data?.page_context?.has_more_page) return null;
        }
        return null;
    } catch (error) {
        anotar('users', error);
        // La lista también rechaza a quien no es administrador: solo es "no pertenece" si /users/me también falló así.
        throw Object.assign(new Error('books'), { rechazo: esRechazo(error) && (!primero || esRechazo(primero)) });
    }
}

// Página mínima de la ventana emergente: entrega el resultado a la pantalla que la abrió y se cierra.
export function paginaResultado({ origen, nonce, pase, error }) {
    const mensaje = pase ? { tipo: 'aptus-pase', nonce, pase } : { tipo: 'aptus-pase-error', nonce, mensaje: error };
    const json = JSON.stringify(mensaje).replace(/</g, '\\u003c');
    const destino = JSON.stringify(origenPermitido(origen) ? origen : null);
    const texto = (pase ? 'Listo. Ya puedes cerrar esta ventana.' : String(error ?? 'No se pudo iniciar sesión.')).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
    return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>Aptus · Entrar con Zoho</title>
<meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="font-family:system-ui,sans-serif;padding:24px;color:#334155"><p>${texto}</p>
<script>(function(){var m=${json},o=${destino};try{if(o&&window.opener){window.opener.postMessage(m,o);${pase ? 'window.close();' : ''}}}catch(e){}})();</script>
</body></html>`;
}
