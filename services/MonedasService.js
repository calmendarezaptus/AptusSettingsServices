// Moneda base y monedas del despacho, para que las pantallas no supongan MXN (Ríos Legal trabaja en DOP y USD).
// Primero lo que mande ReportesSandbox en /config-despacho (`moneda_base`, `monedas`); si todavía no lo manda,
// Books: la moneda de la organización y las monedas dadas de alta. Solo lectura, en ninguno de los dos se escribe.
// Si nada responde: { moneda_base: null, monedas: [] } y las pantallas siguen como hoy (MXN, USD, EUR).
import axios from 'axios';
import AuthService from '../core/AuthService.js';
import PrebillApiClient from '../core/PrebillApiClient.js';

const TTL_MS = 10 * 60 * 1000;
// Books trae dadas de alta muchas monedas que nadie usa (AED, AUD, CNY…). De Books solo se toman la base y, de estas,
// las que estén activas; la lista completa del despacho la define ReportesSandbox (`monedas`).
export const MONEDAS_COMUNES = ['USD', 'EUR', 'MXN'];
const cache = new Map();

export const codigoMoneda = value => {
    const v = typeof value === 'string' ? value.trim().toUpperCase() : '';
    return /^[A-Z]{3}$/.test(v) ? v : null;
};

// La base va primero; sin repetidos; lo que no sea un código ISO de 3 letras se descarta.
export function normalizarMonedas(base, lista) {
    const b = codigoMoneda(base);
    const monedas = [];
    for (const item of Array.isArray(lista) ? lista : []) {
        const c = codigoMoneda(typeof item === 'string' ? item : item?.currency_code ?? item?.codigo ?? item?.moneda);
        if (c && !monedas.includes(c)) monedas.push(c);
    }
    if (!b) return { moneda_base: null, monedas: [] };
    return { moneda_base: b, monedas: [b, ...monedas.filter(m => m !== b)] };
}

export function limpiarCacheMonedas() { cache.clear(); }

export default class MonedasService {
    constructor(organizationId, { req = null, api = null, auth = null, http = axios, ahora = Date.now } = {}) {
        this.organizationId = organizationId;
        this.api = api ?? new PrebillApiClient(organizationId, { req });
        this.auth = auth ?? new AuthService(organizationId);
        this.http = http;
        this.ahora = ahora;
    }

    async desdeServidor() {
        try {
            const data = await this.api.request('get', '/config-despacho', { stage: 'monedas', timeout: 10000 });
            // Formato acordado: perfil.moneda_base / perfil.monedas (docs/PERFIL_DESPACHO.md); también en el nivel superior o en config.
            const base = data?.perfil?.moneda_base ?? data?.moneda_base ?? data?.config?.moneda_base;
            const lista = data?.perfil?.monedas ?? data?.monedas ?? data?.config?.monedas;
            return normalizarMonedas(base, lista);
        } catch (error) {
            console.warn('[monedas] el servidor no respondió', { org: this.organizationId, status: error?.status ?? null, stage: error?.stage ?? null });
            return normalizarMonedas(null);
        }
    }

    async desdeBooks() {
        const api = (process.env.ZOHO_BOOKS_API_BASE_URL || 'https://www.zohoapis.com/books/v3').replace(/\/$/, '');
        const org = this.organizationId;
        try {
            return await this.auth.withToken(async token => {
                const options = { headers: { Authorization: 'Zoho-oauthtoken ' + token }, params: { organization_id: org }, timeout: 15000 };
                const { data } = await this.http.get(`${api}/organizations/${org}`, options);
                const base = data?.organization?.currency_code;
                let lista = [];
                try { lista = (await this.http.get(`${api}/settings/currencies`, options)).data?.currencies ?? []; }
                catch (error) { console.warn('[monedas] Books no dio la lista de monedas', { org, status: error?.response?.status ?? null }); }
                const activas = new Set(normalizarMonedas(base, lista).monedas);
                return normalizarMonedas(base, MONEDAS_COMUNES.filter(m => activas.has(m)));
            });
        } catch (error) {
            console.warn('[monedas] Books no respondió', { org, status: error?.response?.status ?? null, code: error?.response?.data?.code ?? null });
            return normalizarMonedas(null);
        }
    }

    async obtener() {
        if (!/^\d+$/.test(String(this.organizationId))) { const e = new Error('Organización inválida.'); e.status = 400; throw e; }
        const hit = cache.get(this.organizationId);
        if (hit && hit.hasta > this.ahora()) return hit.valor;
        let valor = { ...(await this.desdeServidor()), fuente: 'servidor' };
        if (!valor.moneda_base) {
            const books = await this.desdeBooks();
            valor = { ...books, fuente: books.moneda_base ? 'books' : null };
        }
        if (valor.moneda_base) cache.set(this.organizationId, { valor, hasta: this.ahora() + TTL_MS });
        return valor;
    }
}
