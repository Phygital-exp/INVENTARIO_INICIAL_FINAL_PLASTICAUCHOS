const express = require("express");
const cors = require("cors");
const app = express();

// ========== CONFIGURACIÓN (variables de entorno en Railway) ==========
const PORT = process.env.PORT || 3000;
const { API_TOKEN } = process.env;
const API_BASE_URL = (process.env.API_BASE_URL ||
    "https://botai.smartdataautomation.com/api_backend_ai/dinamic-db/report/119").replace(/\/+$/, "");
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || "https://phygital-exp.github.io")
    .split(",").map((o) => o.trim().replace(/\/+$/, "")).filter(Boolean);

if (!API_TOKEN) {
    console.error("❌ Falta la variable de entorno API_TOKEN");
    process.exit(1);
}

const COLECCIONES = {
    ingresos: "ingreso_salida_plastico",
    pdvs: "pdv_plastico",
    usuarios: "usuarios_plastico",
    productos: "productos_plastico",
};

const TIPOS = {
    inicial: { coleccion: "inventario_inicial_plastico", registro: "INVENTARIO_INICIAL" },
    final: { coleccion: "inventario_final_plastico", registro: "INVENTARIO_FINAL" },
};

const EN_PROCESO = "EN PROCESO";
const TERMINADO = "TERMINADO";
const ESTADOS_EN_PUNTO = ["EN PDV", "EN PUNTO"]; // el bot guarda "EN PDV"
const ZONA_HORARIA = "America/Bogota";
const CANTIDAD_MAXIMA = 99999;
const ENVIOS_SIMULTANEOS = 8;
const CACHE_MS = 5 * 60 * 1000;
const CACHE_VISITA_MS = 30 * 1000; // corto: al marcar salida se debe bloquear pronto
const TIEMPO_MAXIMO_MS = 30 * 1000;

app.use(cors({ origin: ALLOWED_ORIGINS }));
app.use(express.json({ limit: "100kb" }));

// ========== UTILIDADES ==========
class ErrorApi extends Error {
    constructor(status, codigo, mensaje, extra = {}) {
        super(mensaje);
        Object.assign(this, { status, codigo, extra });
    }
}

const manejar = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const texto = (valor) => String(valor ?? "").trim().replace(/\s+/g, " ");
const mayusculas = (valor) => texto(valor).toUpperCase();
const mismo = (a, b) => texto(a) !== "" && texto(a) === texto(b);
// Conserva como número lo que es número, igual que en las demás tablas
const numeroOTexto = (valor) => (/^[1-9]\d{0,14}$/.test(texto(valor)) ? Number(valor) : mayusculas(valor));

const diaBogota = (fecha) => new Intl.DateTimeFormat("en-CA", { timeZone: ZONA_HORARIA }).format(fecha);
const hoy = () => diaBogota(new Date());
const horaActual = () => new Intl.DateTimeFormat("en-GB", {
    timeZone: ZONA_HORARIA, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
}).format(new Date());

// Acepta "2026-12-29", "2026-12-29T00:00:00" y "29/12/2026"
function diaDe(valor) {
    const t = texto(valor);
    const latino = t.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
    if (latino) return `${latino[3]}-${latino[2].padStart(2, "0")}-${latino[1].padStart(2, "0")}`;
    return t.slice(0, 10);
}

function primero(fila, campos) {
    for (const campo of campos) if (texto(fila?.[campo]) !== "") return fila[campo];
    return null;
}

// Evita que dos envíos simultáneos del mismo punto se pisen
const colas = new Map();
function enOrden(clave, fn) {
    const actual = (colas.get(clave) || Promise.resolve()).then(fn);
    const cola = actual.catch(() => {});
    colas.set(clave, cola);
    cola.then(() => { if (colas.get(clave) === cola) colas.delete(clave); });
    return actual;
}

// Si un envío falla, termina los demás y después informa el error
async function enParalelo(items, fn) {
    let siguiente = 0;
    let error = null;
    await Promise.all(Array.from({ length: Math.min(ENVIOS_SIMULTANEOS, items.length) }, async () => {
        while (siguiente < items.length) {
            const item = items[siguiente++];
            try { await fn(item); } catch (err) { error = err; }
        }
    }));
    if (error) throw error;
}

// ========== BASE DE DATOS (dinamic-db) ==========
async function llamar(coleccion, { filtros, documento } = {}) {
    const query = filtros ? `?${new URLSearchParams(filtros)}` : "";
    let response;
    try {
        response = await fetch(`${API_BASE_URL}/${coleccion}${query}`, {
            method: documento ? "POST" : "GET",
            headers: { Authorization: `Token ${API_TOKEN}`, "Content-Type": "application/json" },
            body: documento ? JSON.stringify(documento) : undefined,
            signal: AbortSignal.timeout(TIEMPO_MAXIMO_MS),
        });
        if (response.ok) return await response.json();
        console.error(`❌ ${coleccion} respondió ${response.status}: ${(await response.text()).slice(0, 200)}`);
    } catch (err) {
        console.error(`❌ ${coleccion}:`, err.message);
    }
    throw new ErrorApi(502, "SIN_CONEXION", documento
        ? "No pudimos guardar. Revisa tu conexión e intenta de nuevo."
        : "No pudimos consultar la información. Intenta de nuevo.");
}

async function consultar(coleccion, filtros) {
    const datos = await llamar(coleccion, { filtros });
    if (!Array.isArray(datos?.result)) {
        console.error(`❌ ${coleccion}: respuesta sin "result"`);
        throw new ErrorApi(502, "SIN_CONEXION", "No pudimos consultar la información. Intenta de nuevo.");
    }
    return datos.result;
}

// POST sin _id crea el documento; con _id actualiza solo los campos enviados
async function crear(coleccion, documento) {
    const datos = await llamar(coleccion, { documento });
    return datos?.insert_id ? String(datos.insert_id) : null;
}
const actualizar = (coleccion, id, campos) => llamar(coleccion, { documento: { _id: String(id), ...campos } });

// ========== PERSONA E INGRESO ==========
function validarCedula(valor) {
    const cedula = texto(valor);
    if (!/^\d{3,15}$/.test(cedula)) {
        throw new ErrorApi(400, "CEDULA_INVALIDA", "Escribe tu cédula solo con números, sin puntos ni espacios.");
    }
    return cedula;
}

// "created" lo pone la base en UTC; las demás fechas ya vienen en hora de Colombia
function diaIngreso(ingreso) {
    const fecha = primero(ingreso, ["FECHA_INGRESO", "FECHA_REGISTRO", "FECHA"]);
    if (fecha) return diaDe(fecha);
    const creado = new Date(`${texto(ingreso.created).slice(0, 19)}Z`);
    return Number.isNaN(creado.getTime()) ? "" : diaBogota(creado);
}

// El bot deja ESTADO "EN PDV" mientras la persona está en el punto. La salida puede venir como otro ESTADO, como fecha u hora de salida, o como registro aparte
function yaSalio(ingreso) {
    const estado = mayusculas(ingreso.ESTADO);
    return (estado !== "" && !ESTADOS_EN_PUNTO.includes(estado))
        || primero(ingreso, ["FECHA_SALIDA", "HORA_SALIDA"]) !== null
        || ["TIPO", "REGISTRO", "ACCION"].some((campo) => mayusculas(ingreso[campo]) === "SALIDA");
}

// Al guardar cantidades se reutiliza la visita unos segundos; en lo demás siempre se consulta de nuevo
const cacheVisitas = new Map();

async function obtenerVisita(valorCedula) {
    const cedula = validarCedula(valorCedula);
    const guardada = cacheVisitas.get(cedula);
    if (guardada && Date.now() < guardada.expira && guardada.dia === hoy()) return guardada.visita;
    return consultarVisita(cedula);
}

// Toma el ingreso más reciente de hoy y completa los datos con usuarios y puntos de venta
async function consultarVisita(cedula) {
    const [ingresos, usuarios] = await Promise.all([
        consultar(COLECCIONES.ingresos, { CEDULA: cedula }),
        consultar(COLECCIONES.usuarios, { CEDULA: cedula }),
    ]);
    const usuario = usuarios.find((u) => mismo(u.CEDULA, cedula));
    const ingreso = ingresos
        .filter((i) => mismo(i.CEDULA, cedula) && diaIngreso(i) === hoy())
        .sort((a, b) => texto(b.created).localeCompare(texto(a.created)))[0];

    if (!ingreso) {
        if (!usuario) {
            throw new ErrorApi(404, "USUARIO_NO_EXISTE", "No encontramos esa cédula. Revísala e intenta de nuevo.");
        }
        throw new ErrorApi(409, "SIN_INGRESO",
            "Hoy no has registrado tu ingreso. Vuelve al bot, realiza el ingreso del día de hoy y regresa aquí.",
            { nombre: mayusculas(usuario.NOMBRE) });
    }

    if (yaSalio(ingreso)) {
        throw new ErrorApi(409, "YA_SALIO",
            "Ya registraste tu salida del punto de venta, por eso no puedes hacer inventario. Si sigues en el punto, vuelve al bot y registra tu ingreso.",
            { nombre: mayusculas(primero(ingreso, ["USUARIO", "NOMBRE", "NOMBRE_USUARIO"]) ?? usuario?.NOMBRE) });
    }

    const sap = texto(primero(ingreso, ["SAP_PDV", "SAP"]));
    if (!sap) {
        throw new ErrorApi(409, "INGRESO_SIN_PDV",
            "Tu ingreso de hoy no tiene punto de venta. Vuelve al bot y regístralo de nuevo.");
    }
    const pdv = (await consultar(COLECCIONES.pdvs, { SAP: sap })).find((p) => mismo(p.SAP, sap));
    const visita = {
        cedula,
        sap,
        nombre: mayusculas(primero(ingreso, ["USUARIO", "NOMBRE", "NOMBRE_USUARIO"]) ?? usuario?.NOMBRE),
        telefono: numeroOTexto(primero(ingreso, ["TELEFONO", "CELULAR"]) ?? usuario?.TELEFONO),
        direccion: mayusculas(pdv?.DIRECCION),
        pdv: mayusculas(pdv?.PDV ?? primero(ingreso, ["NOMBRE_PDV", "PDV"])),
        poblacion: mayusculas(pdv?.POBLACION ?? primero(ingreso, ["CIUDAD_PDV", "POBLACION", "CIUDAD"])),
    };
    for (const [k, v] of cacheVisitas) if (Date.now() >= v.expira) cacheVisitas.delete(k);
    cacheVisitas.set(cedula, { visita, dia: hoy(), expira: Date.now() + CACHE_VISITA_MS });
    return visita;
}

// ========== PRODUCTOS DEL PUNTO ==========
const clave = (producto, talla) => `${mayusculas(producto)}|${texto(talla)}`;
const cacheProductos = new Map();

async function obtenerProductos({ sap, pdv, poblacion, nombre }) {
    const guardado = cacheProductos.get(sap);
    if (guardado && Date.now() < guardado.expira) return guardado.productos;

    const unicos = new Map();
    for (const p of await consultar(COLECCIONES.productos, { SAP_PDV: sap })) {
        if (!mismo(p.SAP_PDV, sap) || !texto(p.PRODUCTO) || !texto(p.MODELO)) continue;
        unicos.set(clave(p.PRODUCTO, p.TALLA), {
            clave: clave(p.PRODUCTO, p.TALLA),
            sapProducto: p.SAP,
            producto: mayusculas(p.PRODUCTO),
            talla: numeroOTexto(p.TALLA),
            modelo: mayusculas(p.MODELO),
        });
    }
    if (!unicos.size) {
        throw new ErrorApi(409, "PDV_SIN_PRODUCTOS",
            `El punto ${[pdv, poblacion].filter(Boolean).join(", ")} (SAP ${sap}) no tiene productos asignados. Avísale a tu supervisor.`, { nombre });
    }
    const productos = [...unicos.values()].sort((a, b) => a.modelo.localeCompare(b.modelo)
        || a.producto.localeCompare(b.producto) || Number(a.talla) - Number(b.talla));
    cacheProductos.set(sap, { productos, expira: Date.now() + CACHE_MS });
    return productos;
}

// ========== INVENTARIOS ==========
// Un inventario es: tipo (inicial/final) + persona + punto de venta + día.
// registros: Map clave producto|talla -> documento guardado en la base
const cacheInventarios = new Map();
const idInventario = (tipo, { cedula, sap }) => `${tipo}|${cedula}|${sap}|${hoy()}`;

async function obtenerRegistros(tipo, visita) {
    const dia = hoy();
    const id = idInventario(tipo, visita);
    const guardado = cacheInventarios.get(id);
    if (guardado && Date.now() < guardado.expira) return guardado.registros;

    for (const [k, v] of cacheInventarios) if (Date.now() >= v.expira) cacheInventarios.delete(k);
    const registros = new Map();
    const filas = (await consultar(TIPOS[tipo].coleccion, { CEDULA: visita.cedula, SAP: visita.sap }))
        .filter((r) => mismo(r.CEDULA, visita.cedula) && mismo(r.SAP, visita.sap) && diaDe(r.FECHA_REGISTRO) === dia)
        .sort((a, b) => texto(a.created).localeCompare(texto(b.created)));
    for (const r of filas) registros.set(clave(r.PRODUCTO, r.TALLA), r);
    cacheInventarios.set(id, { registros, expira: Date.now() + CACHE_MS });
    return registros;
}

const olvidarRegistros = (tipo, visita) => cacheInventarios.delete(idInventario(tipo, visita));

const tieneCantidad = (r) => Boolean(r) && /^\d+$/.test(texto(r.CANTIDAD));

function resumir(productos, registros) {
    const modelos = new Map();
    for (const p of productos) {
        const r = registros.get(p.clave);
        const m = modelos.get(p.modelo) || { modelo: p.modelo, total: 0, guardados: 0, cerrados: 0 };
        m.total += 1;
        if (tieneCantidad(r)) m.guardados += 1;
        if (tieneCantidad(r) && r.ESTADO_MODELO === TERMINADO) m.cerrados += 1;
        modelos.set(p.modelo, m);
    }
    const lista = [...modelos.values()].map(({ cerrados, ...m }) => ({
        ...m,
        estado: cerrados === m.total ? TERMINADO : m.guardados ? EN_PROCESO : "PENDIENTE",
    }));
    const terminados = lista.filter((m) => m.estado === TERMINADO).length;
    return {
        estado: terminados === lista.length ? TERMINADO
            : lista.some((m) => m.guardados) ? EN_PROCESO : "PENDIENTE",
        modelosTotal: lista.length,
        modelosTerminados: terminados,
        progreso: Math.floor((terminados / lista.length) * 100),
        modelos: lista,
    };
}

// Marca ESTADO_GENERAL en todos los registros. Si se corta a la mitad, se completa en la siguiente consulta.
function cerrarGeneral(tipo, visita, registros) {
    enOrden(idInventario(tipo, visita), async () => {
        const pendientes = [...registros.values()].filter((r) => r.ESTADO_GENERAL !== TERMINADO);
        await enParalelo(pendientes, async (r) => {
            await actualizar(TIPOS[tipo].coleccion, r._id, { ESTADO_GENERAL: TERMINADO });
            r.ESTADO_GENERAL = TERMINADO;
        });
        if (pendientes.length) console.log(`🏁 ${TIPOS[tipo].registro} ${visita.sap}: estado general terminado`);
    }).catch((err) => console.error(`❌ Estado general de ${visita.sap}:`, err.message));
}

async function estadoInventario(tipo, visita) {
    const [productos, registros] = await Promise.all([obtenerProductos(visita), obtenerRegistros(tipo, visita)]);
    const resumen = resumir(productos, registros);
    if (resumen.estado === TERMINADO && [...registros.values()].some((r) => r.ESTADO_GENERAL !== TERMINADO)) {
        cerrarGeneral(tipo, visita, registros);
    }
    return { productos, registros, resumen };
}

function validarTipo(valor) {
    const tipo = texto(valor).toLowerCase();
    if (!Object.hasOwn(TIPOS, tipo)) throw new ErrorApi(400, "TIPO_INVALIDO", "Selecciona inventario inicial o final.");
    return tipo;
}

// Reglas de entrada: no repetir uno terminado y no hacer el final sin completar el inicial
async function abrirInventario(tipo, visita) {
    const inventario = await estadoInventario(tipo, visita);
    if (inventario.resumen.estado === TERMINADO) {
        throw new ErrorApi(409, "INVENTARIO_TERMINADO",
            `El inventario ${tipo} de hoy ya está terminado y no se puede volver a realizar.`);
    }
    if (tipo === "final") {
        const { resumen } = await estadoInventario("inicial", visita);
        if (resumen.estado !== TERMINADO) {
            throw new ErrorApi(409, "FALTA_INICIAL",
                "Primero debes terminar tu inventario inicial de hoy en este punto de venta.",
                { modelosFaltantes: resumen.modelos.filter((m) => m.estado !== TERMINADO).map((m) => m.modelo) });
        }
    }
    return inventario;
}

const datosVisita = (v) => ({ nombre: v.nombre, cedula: v.cedula, pdv: v.pdv, sap: v.sap, poblacion: v.poblacion, direccion: v.direccion });

function vistaInventario(tipo, visita, { productos, registros }) {
    const resumen = resumir(productos, registros);
    return {
        tipo,
        visita: datosVisita(visita),
        ...resumen,
        modelos: resumen.modelos.map((m) => ({
            ...m,
            productos: productos.filter((p) => p.modelo === m.modelo).map((p) => {
                const r = registros.get(p.clave);
                return {
                    id: p.clave,
                    producto: p.producto,
                    talla: p.talla,
                    cantidad: tieneCantidad(r) ? Number(r.CANTIDAD) : null,
                };
            }),
        })),
    };
}

function validarCantidad(cantidad) {
    if (!/^\d+$/.test(cantidad) || Number(cantidad) > CANTIDAD_MAXIMA) {
        throw new ErrorApi(400, "CANTIDAD_INVALIDA", "Escribe la cantidad solo con números. Si no tienes, escribe 0.");
    }
}

// Crea o actualiza la cantidad de un producto y deja el registro al día
async function guardarCantidad(tipo, visita, registros, producto, cantidad) {
    const { coleccion, registro } = TIPOS[tipo];
    const actual = registros.get(producto.clave);
    const momento = { FECHA_REGISTRO: `${hoy()}T00:00:00`, HORA_REGISTRO: horaActual() };
    if (actual) {
        const cambios = {
            CANTIDAD: Number(cantidad), CEDULA: numeroOTexto(visita.cedula), NOMBRE_USUARIO: visita.nombre,
            TELEFONO: visita.telefono, ...momento, ESTADO_MODELO: EN_PROCESO, ESTADO_GENERAL: EN_PROCESO,
        };
        await actualizar(coleccion, actual._id, cambios);
        Object.assign(actual, cambios);
    } else {
        const documento = {
            REGISTRO: registro,
            PRODUCTO: producto.producto,
            TALLA: producto.talla,
            CANTIDAD: Number(cantidad),
            MODELO: producto.modelo,
            SAP_PRODUCTO: producto.sapProducto,
            NOMBRE_USUARIO: visita.nombre,
            CEDULA: numeroOTexto(visita.cedula),
            TELEFONO: visita.telefono,
            SAP: numeroOTexto(visita.sap),
            PDV: visita.pdv,
            POBLACION: visita.poblacion,
            ...momento,
            ESTADO_MODELO: EN_PROCESO,
            ESTADO_GENERAL: EN_PROCESO,
        };
        let id = null;
        try {
            id = await crear(coleccion, documento);
        } finally {
            // Sin id no se sabe si quedó guardado: se vuelve a leer la base para no duplicar
            if (!id) olvidarRegistros(tipo, visita);
        }
        if (id) registros.set(producto.clave, { _id: id, ...documento });
    }
}

// ========== RUTAS ==========
app.get("/", (req, res) => res.json({ status: "ok", service: "proxy-inventario-plasticauchos" }));

// 1. Cédula: valida el ingreso de hoy y dice qué inventarios puede hacer
app.get("/api/ingreso/:cedula", manejar(async (req, res) => {
    const visita = await consultarVisita(validarCedula(req.params.cedula));
    const [inicial, final] = await Promise.all(["inicial", "final"].map((t) => estadoInventario(t, visita)));
    const resumen = ({ resumen: { modelos, ...r } }, disponible) => ({ ...r, disponible });
    res.json({
        visita: datosVisita(visita),
        inventarios: {
            inicial: resumen(inicial, inicial.resumen.estado !== TERMINADO),
            final: resumen(final, inicial.resumen.estado === TERMINADO && final.resumen.estado !== TERMINADO),
        },
    });
}));

// 2. Abre el inventario con sus modelos, productos y lo que ya estaba guardado
app.get("/api/inventario/:tipo/:cedula", manejar(async (req, res) => {
    const tipo = validarTipo(req.params.tipo);
    const visita = await consultarVisita(validarCedula(req.params.cedula));
    res.json(vistaInventario(tipo, visita, await abrirInventario(tipo, visita)));
}));

// 3. Guarda o edita la cantidad de un producto: { id, cantidad }
app.put("/api/inventario/:tipo/:cedula/cantidad", manejar(async (req, res) => {
    const tipo = validarTipo(req.params.tipo);
    const cantidad = texto(req.body?.cantidad);
    validarCantidad(cantidad);
    const visita = await obtenerVisita(req.params.cedula);

    const resumen = await enOrden(idInventario(tipo, visita), async () => {
        const { productos, registros, resumen: antes } = await abrirInventario(tipo, visita);
        const producto = productos.find((p) => p.clave === mayusculas(req.body?.id));
        if (!producto) throw new ErrorApi(404, "PRODUCTO_NO_EXISTE", "Ese producto no pertenece a tu punto de venta.");
        if (antes.modelos.find((m) => m.modelo === producto.modelo).estado === TERMINADO) {
            throw new ErrorApi(409, "MODELO_TERMINADO", `El modelo ${producto.modelo} ya está finalizado y no se puede editar.`);
        }

        await guardarCantidad(tipo, visita, registros, producto, cantidad);
        return resumir(productos, await obtenerRegistros(tipo, visita));
    });
    res.json({ guardado: true, id: mayusculas(req.body.id), cantidad: Number(cantidad), ...resumen });
}));

// 4. Finaliza un modelo: { modelo, cantidades: [{ id, cantidad }] }. "cantidades" es lo escrito sin enviar.
// Si falta algo no guarda ni cierra nada y responde qué productos faltan
app.post("/api/inventario/:tipo/:cedula/finalizar", manejar(async (req, res) => {
    const tipo = validarTipo(req.params.tipo);
    const visita = await consultarVisita(validarCedula(req.params.cedula));
    const modelo = mayusculas(req.body?.modelo);
    const recibidas = req.body?.cantidades ?? [];
    if (!Array.isArray(recibidas)) throw new ErrorApi(400, "DATOS_INVALIDOS", "Los datos enviados no son válidos.");
    const cantidades = new Map(recibidas.map((c) => [mayusculas(c?.id), texto(c?.cantidad)]));
    cantidades.forEach(validarCantidad);

    const { resumen, registros } = await enOrden(idInventario(tipo, visita), async () => {
        let inventario = await abrirInventario(tipo, visita);
        const delModelo = inventario.productos.filter((p) => p.modelo === modelo);
        if (!delModelo.length) throw new ErrorApi(404, "MODELO_NO_EXISTE", "Ese modelo no pertenece a tu punto de venta.");

        const faltantes = delModelo.filter((p) => !cantidades.has(p.clave) && !tieneCantidad(inventario.registros.get(p.clave)));
        if (faltantes.length) {
            throw new ErrorApi(409, "FALTAN_PRODUCTOS",
                `Te ${faltantes.length === 1 ? "falta 1 producto" : `faltan ${faltantes.length} productos`} por enviar en ${modelo}. Si no tienes, escribe 0.`,
                { faltantes: faltantes.map((p) => ({ id: p.clave, producto: p.producto, talla: p.talla })) });
        }

        // Lo que ya está guardado igual no se vuelve a enviar
        const porGuardar = delModelo.filter((p) => cantidades.has(p.clave)
            && texto(inventario.registros.get(p.clave)?.CANTIDAD) !== String(Number(cantidades.get(p.clave))));
        if (porGuardar.length) {
            if (inventario.resumen.modelos.find((m) => m.modelo === modelo).estado === TERMINADO) {
                throw new ErrorApi(409, "MODELO_TERMINADO", `El modelo ${modelo} ya está finalizado y no se puede editar.`);
            }
            const { registros } = inventario;
            await enParalelo(porGuardar, (p) => guardarCantidad(tipo, visita, registros, p, cantidades.get(p.clave)));
            inventario = await abrirInventario(tipo, visita);
            if (delModelo.some((p) => !tieneCantidad(inventario.registros.get(p.clave)))) {
                olvidarRegistros(tipo, visita);
                throw new ErrorApi(502, "SIN_CONEXION", "No pudimos confirmar todas las cantidades. Toca Finalizar otra vez.");
            }
        }

        const otrosListos = inventario.resumen.modelos.every((m) => m.modelo === modelo || m.estado === TERMINADO);
        const cambios = { ESTADO_MODELO: TERMINADO, ...(otrosListos && { ESTADO_GENERAL: TERMINADO }) };
        const abiertos = delModelo.map((p) => inventario.registros.get(p.clave)).filter((r) => r.ESTADO_MODELO !== TERMINADO);
        await enParalelo(abiertos, async (r) => {
            await actualizar(TIPOS[tipo].coleccion, r._id, cambios);
            Object.assign(r, cambios);
        });
        return { resumen: resumir(inventario.productos, inventario.registros), registros: inventario.registros };
    });

    const terminado = resumen.estado === TERMINADO;
    if (terminado) cerrarGeneral(tipo, visita, registros);
    console.log(`✅ ${TIPOS[tipo].registro} ${visita.sap}: modelo ${modelo} finalizado`);
    res.json({
        finalizado: true,
        modelo,
        inventarioTerminado: terminado,
        mensaje: terminado
            ? `Terminaste el inventario ${tipo}. Ya puedes volver al bot o regresar al menú.`
            : `Modelo ${modelo} finalizado. Continúa con el siguiente.`,
        ...resumen,
    });
}));

// ========== PÁGINA (respaldo de GitHub Pages) ==========
// /app/ muestra la página leyéndola de la rama Web, sin esperar a que GitHub Pages la publique
const WEB_URL = "https://raw.githubusercontent.com/Phygital-exp/INVENTARIO_INICIAL_FINAL_PLASTICAUCHOS/Web";
const TIPOS_ARCHIVO = { html: "text/html", js: "text/javascript", css: "text/css", webp: "image/webp" };
const CACHE_WEB_MS = 60 * 1000;
const cacheWeb = new Map();

async function archivoWeb(ruta) {
    const guardado = cacheWeb.get(ruta);
    if (guardado && Date.now() < guardado.expira) return guardado.contenido;
    try {
        const r = await fetch(`${WEB_URL}/${ruta}`, { signal: AbortSignal.timeout(TIEMPO_MAXIMO_MS) });
        if (r.status === 404) return null;
        if (!r.ok) throw new Error(`GitHub respondió ${r.status}`);
        const contenido = Buffer.from(await r.arrayBuffer());
        cacheWeb.set(ruta, { contenido, expira: Date.now() + CACHE_WEB_MS });
        return contenido;
    } catch (err) {
        console.error(`❌ Página ${ruta}:`, err.message);
        if (guardado) return guardado.contenido;
        throw new ErrorApi(502, "SIN_CONEXION", "No pudimos cargar la página. Intenta de nuevo.");
    }
}

app.get("/app", (req, res, next) => (req.path.endsWith("/") ? next() : res.redirect("/app/")));
app.get(/^\/app\/(index\.html|script\.js|styles\.css|fotos\/[a-z0-9-]+\.webp)?$/, manejar(async (req, res) => {
    const ruta = req.params[0] || "index.html";
    const contenido = await archivoWeb(ruta);
    if (!contenido) return res.status(404).end();
    res.set("Cache-Control", ruta.startsWith("fotos/") ? "public, max-age=86400" : "no-cache");
    res.type(TIPOS_ARCHIVO[ruta.split(".").pop()]).send(contenido);
}));

// ========== ERRORES ==========
app.use((req, res) => res.status(404).json({ codigo: "RUTA_NO_EXISTE", error: "Ruta no encontrada" }));

app.use((err, req, res, next) => {
    if (err instanceof ErrorApi) {
        return res.status(err.status).json({ codigo: err.codigo, error: err.message, ...err.extra });
    }
    if (err.type === "entity.parse.failed" || err.type === "entity.too.large") {
        return res.status(400).json({ codigo: "DATOS_INVALIDOS", error: "Los datos enviados no son válidos." });
    }
    console.error("❌ Error inesperado:", err);
    res.status(500).json({ codigo: "ERROR", error: "Ocurrió un error inesperado. Intenta de nuevo." });
});

app.listen(PORT, () => {
    console.log(`Proxy de inventario escuchando en el puerto ${PORT}`);
    console.log(`Orígenes permitidos: ${ALLOWED_ORIGINS.join(", ")}`);
});
