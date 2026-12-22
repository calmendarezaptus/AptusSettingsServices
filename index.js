"use strict";
// Función del proyecto Configuración (Catalyst): abogados, configuración del despacho y tarifas y clientes. Todo pasa
// por ReportesSandbox (core/PrebillApiClient). NO escribe en Books ni crea Usuarios de Books.
import express from 'express';
import dotenv from 'dotenv';
import AbogadoConfigService from './services/AbogadoConfigService.js';
import DespachoService, { CATALOGOS } from './services/DespachoService.js';
import TarifaClienteService from './services/TarifaClienteService.js';
import RazonSocialService from './services/RazonSocialService.js';
import MonedasService from './services/MonedasService.js';
import PerfilService from './services/PerfilService.js';
import { registerCatalogRoutes } from './core/catalogs.js';
import { sendError } from './core/http.js';
import { usarPase } from './core/pase.js';
import { urlLogin, completarLogin, paginaResultado, LoginError } from './services/LoginZohoService.js';

dotenv.config();

const app = express();
app.use(express.json());
// "Entrar con Zoho": verifica el pase (X-Aptus-Pase) y expone GET /:org/auth/yo. Modo por APTUS_AUTH_MODO (observar por omisión).
usarPase(app, { funcion: 'aptus_settings_services' });

// ── Entrar con Zoho (ventana emergente; docs/DISENO_AUTH_ZOHO.md) ─────────────
const sinCache = res => res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
app.get('/auth/login', async (req, res) => {
    sinCache(res);
    try { return res.redirect(302, await urlLogin(req.query, undefined, undefined, { req })); }
    catch (error) { return res.status(error instanceof LoginError ? error.status : 500).type('html').send(paginaResultado({ origen: req.query.origen, nonce: req.query.nonce, error: error instanceof LoginError ? error.message : 'Error interno iniciando sesión.' })); }
});
app.get('/auth/callback', async (req, res) => {
    sinCache(res);
    try { return res.type('html').send(paginaResultado(await completarLogin(req.query))); }
    catch (error) {
        if (!(error instanceof LoginError)) console.error('Error interno en /auth/callback');
        return res.status(error instanceof LoginError ? error.status : 500).type('html').send(paginaResultado({ origen: error.origen, nonce: error.nonce, error: error instanceof LoginError ? error.message : 'Error interno iniciando sesión.' }));
    }
});

// Cada ruta crea su servicio dentro del try: una organización inválida responde 400 en JSON.
const route = (internalMessage, handler) => async (req, res) => {
    try { return res.json(await handler(req)); }
    catch (error) { return sendError(res, error, internalMessage); }
};
const abogados = req => new AbogadoConfigService(req.params.organizationId, { req });

// ── Abogados ─────────────────────────────────────────────────────────────────
app.get('/:organizationId/usuarios-books', route('Error interno consultando usuarios de Books.', req => abogados(req).usuariosBooks()));
app.get('/:organizationId/abogados/:abogadoId', route('Error interno consultando el abogado.', req => abogados(req).get(req.params.abogadoId)));
app.patch('/:organizationId/abogados/:abogadoId', route('Error interno actualizando el abogado.', req => abogados(req).update(req.params.abogadoId, req.body)));
app.post('/:organizationId/abogados/:abogadoId/sincronizar-books', route('Error interno sincronizando el abogado.', req => abogados(req).sincronizar(req.params.abogadoId)));

// ── Despacho ─────────────────────────────────────────────────────────────────
const despacho = req => new DespachoService(req.params.organizationId, { req });
app.get('/:organizationId/config-despacho', route('Error interno consultando la configuración.', req => despacho(req).config()));
app.patch('/:organizationId/config-despacho', route('Error interno guardando la configuración.', req => despacho(req).updateConfig(req.body)));
app.post('/:organizationId/config-despacho/restablecer', route('Error interno restableciendo la configuración.', req => despacho(req).restablecer(req.body)));
app.get('/:organizationId/conceptos-factura', route('Error interno consultando los conceptos.', req => despacho(req).conceptos()));
app.get('/:organizationId/conceptos-factura/faltantes', route('Error interno consultando los conceptos.', req => despacho(req).conceptosFaltantes()));
app.patch('/:organizationId/conceptos-factura/:clave', route('Error interno vinculando el concepto.', req => despacho(req).updateConcepto(req.params.clave, req.body)));
// Moneda base y monedas del despacho (solo eso: la configuración completa trae datos bancarios).
// Perfil del despacho: país, impuesto, monedas, modo de Entrar con Zoho y módulos de Books (docs/PERFIL_DESPACHO.md).
app.get('/:organizationId/perfil', route('Error interno consultando el perfil del despacho.', req => new PerfilService(req.params.organizationId, { req }).obtener()));
app.get('/:organizationId/monedas', route('Error interno consultando las monedas.', req => new MonedasService(req.params.organizationId, { req }).obtener()));
app.get('/:organizationId/articulos-books', route('Error interno consultando artículos de Books.', req => despacho(req).articulos()));
for (const name of Object.keys(CATALOGOS)) {
    app.post(`/:organizationId/${name}`, route('Error interno guardando el catálogo.', req => despacho(req).createItem(name, req.body)));
    app.patch(`/:organizationId/${name}/:id`, route('Error interno guardando el catálogo.', req => despacho(req).updateItem(name, req.params.id, req.body)));
    if (CATALOGOS[name].deletable) app.delete(`/:organizationId/${name}/:id`, route('Error interno borrando del catálogo.', req => despacho(req).deleteItem(name, req.params.id)));
}

// ── Tarifas y clientes (general y de cliente; las de abogado, nivel y proyecto tienen su propio lugar) ──
const tarifas = req => new TarifaClienteService(req.params.organizationId, { req });
app.get('/:organizationId/tarifas/cobertura', route('Error interno consultando la cobertura de tarifas.', req => tarifas(req).cobertura()));
app.post('/:organizationId/tarifas', route('Error interno guardando la tarifa.', req => tarifas(req).createTarifa(req.body)));
app.patch('/:organizationId/tarifas/:tarifaId', route('Error interno actualizando la tarifa.', req => tarifas(req).updateTarifa(req.params.tarifaId, req.body)));
app.delete('/:organizationId/tarifas/:tarifaId', route('Error interno borrando la tarifa.', req => tarifas(req).deleteTarifa(req.params.tarifaId)));
app.get('/:organizationId/impuestos', route('Error interno consultando impuestos.', req => tarifas(req).impuestos()));
app.get('/:organizationId/clientes/:clienteId/config', route('Error interno consultando el cliente.', req => tarifas(req).clienteConfig(req.params.clienteId)));
app.patch('/:organizationId/clientes/:clienteId/config', route('Error interno guardando el cliente.', req => tarifas(req).updateClienteConfig(req.params.clienteId, req.body)));

// ── Razones sociales hijas de un cliente (receptores de CFDI ligados al cliente padre) ──
const razones = req => new RazonSocialService(req.params.organizationId, { req });
app.get('/:organizationId/clientes/:clienteId/razones-sociales', route('Error interno consultando las razones sociales.', req => razones(req).delCliente(req.params.clienteId, req.query)));
app.post('/:organizationId/clientes/:clienteId/razones-sociales', route('Error interno guardando la razón social.', req => razones(req).crear(req.params.clienteId, req.body)));
app.get('/:organizationId/razones-sociales', route('Error interno consultando las razones sociales.', req => razones(req).lista(req.query)));
app.patch('/:organizationId/razones-sociales/:razonId', route('Error interno guardando la razón social.', req => razones(req).actualizar(req.params.razonId, req.body)));
app.delete('/:organizationId/razones-sociales/:razonId', route('Error interno borrando la razón social.', req => razones(req).borrar(req.params.razonId)));

// ── Lecturas permitidas (GET /:organizationId/<catalogo>) y filtros que se reenvían ──
export const CATALOGS = {
    abogados: [],
    'tipos-abogado': [],
    responsables: [],
    'tareas-estandar': ['todos'],
    'categorias-gasto': ['todos'],
    clientes: [],
    tarifas: ['moneda', 'cliente_id', 'abogado_id', 'tipo_id', 'nivel'],
};
registerCatalogRoutes(app, CATALOGS);

// Sin `stage` a propósito: un 404 con `stage` significa "el registro ya no existe".
app.use((req, res) => res.status(404).json({ error: 'Ruta no encontrada en aptus_settings_services.' }));

export default app;
