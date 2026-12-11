import PrebillApiClient from '../core/PrebillApiClient.js';

// Razones sociales hijas de un cliente (fase 3 de CFDI): a quién se puede expedir un CFDI sin dejar de
// estar ligado al cliente padre. Viven en ReportesSandbox; NO se escriben en Books. Aquí solo se revisa la
// forma de los datos; las reglas fiscales (RFC contra régimen, etc.) las valida ReportesSandbox.
export class RazonSocialError extends Error {
    constructor(message, status = 400) { super(message); this.status = status; }
}

export const TIPOS = ['nacional', 'extranjero', 'publico_general'];
const orgId = v => typeof v === 'string' && /^\d{1,20}$/.test(v);
const clienteId = v => typeof v === 'string' && /^\d{1,25}$/.test(v);
const idParam = v => typeof v === 'string' && /^\d{1,9}$/.test(v);
const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
const texto = (v, max) => typeof v === 'string' && v.trim().length <= max;

// Campo → [validación, mensaje]. `null` o '' borra los opcionales.
const RFC = /^([A-ZÑ&]{3,4})\d{6}[A-Z0-9]{3}$/;
const CAMPOS = {
    rfc: [v => typeof v === 'string' && RFC.test(v.trim().toUpperCase()), 'RFC inválido (12 o 13 caracteres; XEXX010101000 para extranjeros).'],
    nombre: [v => texto(v, 254) && v.trim().length > 0, 'Escribe la razón social (máximo 254 caracteres).'],
    regimen_fiscal: [v => typeof v === 'string' && /^\d{3}$/.test(v.trim()), 'Régimen fiscal: la clave de 3 dígitos del SAT (p. ej. 601).'],
    cp: [v => typeof v === 'string' && /^\d{5}$/.test(v.trim()), 'Código postal de 5 dígitos.'],
    uso_cfdi_omision: [v => typeof v === 'string' && /^[A-Z]{1,2}\d{2}$/.test(v.trim().toUpperCase()), 'Uso del CFDI: una clave del SAT (p. ej. G03).'],
    residencia_fiscal: [v => typeof v === 'string' && /^[A-Z]{3}$/.test(v.trim().toUpperCase()), 'Residencia fiscal: clave de país de 3 letras (p. ej. USA).'],
    num_reg_id_trib: [v => texto(v, 40), 'Número de registro tributario: máximo 40 caracteres.'],
    email: [v => typeof v === 'string' && v.trim().length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()), 'Correo inválido.'],
    notas: [v => texto(v, 500), 'Notas: máximo 500 caracteres.'],
};
const OPCIONALES = ['residencia_fiscal', 'num_reg_id_trib', 'email', 'notas', 'uso_cfdi_omision'];
const MAYUSCULAS = ['rfc', 'uso_cfdi_omision', 'residencia_fiscal'];

// Alta (todos los obligatorios) o cambio (solo lo que venga).
export function validateRazonSocial(body, { parcial = false } = {}) {
    if (!isObject(body)) throw new RazonSocialError('Se requiere un objeto JSON.');
    const out = {};
    for (const [campo, [ok, msg]] of Object.entries(CAMPOS)) {
        const v = body[campo];
        if (v === undefined) continue;
        if ((v === null || v === '') && OPCIONALES.includes(campo)) { out[campo] = null; continue; }
        if (!ok(v)) throw new RazonSocialError(msg);
        out[campo] = MAYUSCULAS.includes(campo) ? v.trim().toUpperCase() : v.trim();
    }
    if (body.tipo !== undefined) {
        if (!TIPOS.includes(body.tipo)) throw new RazonSocialError('tipo debe ser nacional, extranjero o publico_general.');
        out.tipo = body.tipo;
    }
    if (body.activa !== undefined) {
        if (typeof body.activa !== 'boolean') throw new RazonSocialError('activa debe ser verdadero o falso.');
        out.activa = body.activa;
    }
    if (!parcial) for (const c of ['rfc', 'nombre', 'regimen_fiscal', 'cp']) if (out[c] === undefined) throw new RazonSocialError(`Falta ${c === 'cp' ? 'el código postal' : c === 'regimen_fiscal' ? 'el régimen fiscal' : c === 'rfc' ? 'el RFC' : 'la razón social'}.`);
    if (parcial && !Object.keys(out).length) throw new RazonSocialError('No hay cambios que guardar.');
    return out;
}

export function validateFiltros(query = {}) {
    const params = {};
    if (query.cliente_id) { if (!clienteId(query.cliente_id)) throw new RazonSocialError('cliente_id inválido.'); params.cliente_id = query.cliente_id; }
    if (query.activa !== undefined && query.activa !== '') { if (!['0', '1'].includes(query.activa)) throw new RazonSocialError('activa debe ser 0 o 1.'); params.activa = query.activa; }
    if (query.q) { if (typeof query.q !== 'string' || query.q.length > 80) throw new RazonSocialError('Búsqueda demasiado larga.'); params.q = query.q; }
    return params;
}

const unexpected = what => Object.assign(new RazonSocialError(`El servicio de Aptus devolvió ${what} con formato inesperado.`, 502), { stage: 'response', outcome_unknown: true });

export default class RazonSocialService {
    constructor(organizationId, { api = null, req = null } = {}) {
        if (!orgId(organizationId)) throw new RazonSocialError('Organización inválida.');
        this.api = api ?? new PrebillApiClient(organizationId, { req });
    }
    // Padre + hijas de un cliente.
    async delCliente(id, query = {}) {
        if (!clienteId(id)) throw new RazonSocialError('ID de cliente inválido.');
        const data = await this.api.request('get', `/clientes/${id}/razones-sociales`, { params: query.activa === '1' ? { activa: '1' } : {}, stage: 'razones_cliente' });
        if (!isObject(data) || !Array.isArray(data.razones)) throw unexpected('las razones sociales');
        return data;
    }
    // Reporte de todas las razones sociales hijas.
    async lista(query = {}) {
        const data = await this.api.request('get', '/razones-sociales', { params: validateFiltros(query), stage: 'razones_lista', timeout: 25000 });
        if (!isObject(data) || !Array.isArray(data.razones)) throw unexpected('las razones sociales');
        return data;
    }
    async crear(id, body) {
        if (!clienteId(id)) throw new RazonSocialError('ID de cliente inválido.');
        const data = await this.api.request('post', `/clientes/${id}/razones-sociales`, { data: validateRazonSocial(body), stage: 'crear_razon_social' });
        if (!isObject(data) || !isObject(data.razon_social)) throw unexpected('la razón social');
        return data;
    }
    async actualizar(id, body) {
        if (!idParam(id)) throw new RazonSocialError('ID de razón social inválido.');
        const data = await this.api.request('patch', `/razones-sociales/${id}`, { data: validateRazonSocial(body, { parcial: true }), stage: 'actualizar_razon_social' });
        if (!isObject(data) || !isObject(data.razon_social)) throw unexpected('la razón social');
        return data;
    }
    // Con CFDI se desactiva (se conserva lo timbrado); sin CFDI se borra.
    async borrar(id) {
        if (!idParam(id)) throw new RazonSocialError('ID de razón social inválido.');
        const data = await this.api.request('delete', `/razones-sociales/${id}`, { stage: 'borrar_razon_social' });
        if (!isObject(data) || !['desactivada', 'borrada'].includes(data.accion)) throw unexpected('el borrado');
        return data;
    }
}
