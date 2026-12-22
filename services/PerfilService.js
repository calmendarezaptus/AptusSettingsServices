// Perfil del despacho para las pantallas (GET /:org/perfil): lo que distingue a este despacho, en un solo lugar.
// Sale de /config-despacho de su instancia (core/perfil.js, con caché). Mientras la instancia no mande la moneda,
// se toma de Books como en GET /:org/monedas. Solo lectura. Formato en docs/PERFIL_DESPACHO.md.
import { modoDeOrg } from '../core/pase.js';
import { perfilPorOmision } from '../core/perfil.js';
import MonedasService from './MonedasService.js';

export default class PerfilService {
    constructor(organizationId, { req = null, perfil = perfilPorOmision, modo = modoDeOrg, monedas = null } = {}) {
        this.organizationId = organizationId;
        this.perfil = perfil;
        this.modo = modo;
        this.req = req; // sin la petición Catalyst no puede leer la conexión a la instancia
        this.monedas = monedas ?? (() => new MonedasService(organizationId, { req }).obtener());
    }

    async obtener() {
        const org = String(this.organizationId);
        if (!/^\d+$/.test(org)) { const e = new Error('Organización inválida.'); e.status = 400; throw e; }
        const p = await this.perfil(org, this.req).catch(() => null);
        const delServidor = !!p && (p.pais || p.impuesto || p.moneda_base || p.entrar_con_zoho || Object.keys(p.modulos_books ?? {}).length);
        const m = p?.moneda_base ? { moneda_base: p.moneda_base, monedas: p.monedas, fuente: 'servidor' } : await this.monedas();
        return {
            organization_id: org,
            pais: p?.pais ?? null,
            impuesto: p?.impuesto ?? null,
            moneda_base: m.moneda_base ?? null,
            monedas: m.monedas ?? [],
            entrar_con_zoho: await this.modo(org, { req: this.req }),
            modulos_books: p?.modulos_books ?? {},
            fuente: { perfil: delServidor ? 'servidor' : null, monedas: m.fuente ?? null },
        };
    }
}
