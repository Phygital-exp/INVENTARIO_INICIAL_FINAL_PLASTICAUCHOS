// Recorre el flujo completo contra una base simulada: no toca la real
const { test, before, after } = require("node:test");
const assert = require("node:assert");
const http = require("node:http");
const { spawn } = require("node:child_process");
const path = require("node:path");

const HOY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(new Date());
const AYER = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(new Date(Date.now() - 864e5));
const producto = (SAP_PDV, SAP, PRODUCTO, MODELO, TALLA) => ({ SAP_PDV, SAP, PRODUCTO, MODELO, TALLA });
const db = {
    usuarios_plastico: [
        { CEDULA: 111, NOMBRE: "Ana Pruebas", TELEFONO: 300 }, { CEDULA: 222, NOMBRE: "Beto Pruebas", TELEFONO: 301 },
        { CEDULA: 333, NOMBRE: "Caro", TELEFONO: 302 }, { CEDULA: 444, NOMBRE: "Dani", TELEFONO: 303 },
        ...[555, 661, 662, 663, 664].map((CEDULA) => ({ CEDULA, NOMBRE: `Persona ${CEDULA}`, TELEFONO: 304 })),
    ],
    ingreso_salida_plastico: [
        // Igual a como lo guarda el bot
        { CEDULA: 111, TELEFONO: 300, CIUDAD_USUARIO: "BOGOTA", FECHA: `${HOY}T00:00:00`, HORA: "04:01:42 PM", USUARIO: "ANA PRUEBAS",
            ESTADO: "EN PDV", CIUDAD_PDV: "CALI", NOMBRE_PDV: "PUNTO 1", SAP_PDV: 1, UBICACION_INGRESO: "(1, 1)", created: "2" },
        { CEDULA: 222, SAP: 1, FECHA_INGRESO: `${AYER}T00:00:00`, created: "1" },
        { CEDULA: 333, SAP: 2, FECHA_INGRESO: HOY.split("-").reverse().join("/"), created: "1" },
        { CEDULA: 444, SAP: 3, created: new Date().toISOString().slice(0, 23) },
        { CEDULA: 555, SAP: 1, FECHA_INGRESO: HOY, ESTADO: "EN PUNTO", created: "1" },
        { CEDULA: 661, SAP: 1, FECHA_INGRESO: HOY, ESTADO: "FUERA DEL PUNTO", created: "1" },
        { CEDULA: 662, SAP: 1, FECHA_INGRESO: HOY, HORA_SALIDA: "17:00:00", created: "1" },
        { CEDULA: 663, SAP: 1, FECHA: HOY, TIPO: "INGRESO", created: "1" },
        { CEDULA: 663, SAP: 1, FECHA: HOY, TIPO: "SALIDA", created: "2" },
        { CEDULA: 664, SAP: 1, FECHA_INGRESO: HOY, ESTADO: "FUERA DEL PUNTO", created: "1" },
        { CEDULA: 664, SAP: 3, FECHA_INGRESO: HOY, ESTADO: "EN PUNTO", created: "2" },
    ],
    pdv_plastico: [1, 2, 3].map((n) => ({ SAP: n, PDV: `PUNTO ${n}`, POBLACION: "CALI", DIRECCION: `Calle ${n}` })),
    productos_plastico: [
        producto(1, 10, "ARES NG", "ARES", 34), producto(1, 10, "ARES NG", "ARES", 35),
        producto(1, 20, "ZOE BL", "ZOE", 36), producto(3, 30, "NIX BL", "NIX", 24), producto(3, 30, "NIX BL", "NIX", 25),
    ],
    inventario_inicial_plastico: [{ _id: "viejo", SAP: 1, PRODUCTO: "ARES NG", TALLA: 34, CANTIDAD: 9, FECHA_REGISTRO: `${AYER}T00:00:00` }],
    inventario_final_plastico: [],
};
let fallar = false;
let secuencia = 0;
const base = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const tabla = db[url.pathname.slice(1)];
    res.setHeader("Content-Type", "application/json");
    if (req.headers.authorization !== "Token prueba" || !tabla) { res.statusCode = 401; return res.end("{}"); }
    if (req.method === "GET") {
        const filas = tabla.filter((f) => [...url.searchParams].every(([k, v]) => String(f[k]) === v));
        return res.end(JSON.stringify({ status: "ok", result: filas, count: filas.length }));
    }
    let cuerpo = "";
    for await (const parte of req) cuerpo += parte;
    if (fallar) { res.statusCode = 500; return res.end("{}"); }
    const doc = JSON.parse(cuerpo);
    if (doc._id) { Object.assign(tabla.find((f) => f._id === doc._id), doc); return res.end('{"status":"ok"}'); }
    const _id = `id${++secuencia}`;
    tabla.push({ _id, created: new Date().toISOString(), ...doc });
    res.end(JSON.stringify({ status: "ok", insert_id: _id }));
});

const PUERTO = 34571;
let proxy;
const pedir = async (metodo, ruta, body) => {
    const r = await fetch(`http://127.0.0.1:${PUERTO}/api${ruta}`, {
        method: metodo, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body),
    });
    return { status: r.status, ...(await r.json()) };
};
const guardar = (tipo, id, cantidad, cedula = 111) => pedir("PUT", `/inventario/${tipo}/${cedula}/cantidad`, { id, cantidad });
const finalizar = (tipo, modelo, cedula = 111) => pedir("POST", `/inventario/${tipo}/${cedula}/finalizar`, { modelo });

before(async () => {
    await new Promise((ok) => base.listen(0, "127.0.0.1", ok));
    proxy = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
        env: { ...process.env, PORT: PUERTO, API_TOKEN: "prueba", API_BASE_URL: `http://127.0.0.1:${base.address().port}` },
    });
    await new Promise((ok, mal) => {
        proxy.stdout.once("data", ok);
        proxy.once("exit", () => mal(new Error("El proxy no arrancó")));
    });
});
after(() => { proxy.kill(); base.close(); base.closeAllConnections(); });

test("cédula e ingreso", async () => {
    assert.equal((await pedir("GET", "/ingreso/abc")).codigo, "CEDULA_INVALIDA");
    assert.equal((await pedir("GET", "/ingreso/999")).codigo, "USUARIO_NO_EXISTE");
    const ayer = await pedir("GET", "/ingreso/222");
    assert.equal(ayer.codigo, "SIN_INGRESO");
    assert.match(ayer.error, /bot/);
    const sinProductos = await pedir("GET", "/ingreso/333");
    assert.equal(sinProductos.codigo, "PDV_SIN_PRODUCTOS");
    assert.match(sinProductos.error, /PUNTO 2, CALI \(SAP 2\)/);
    const ok = await pedir("GET", "/ingreso/111");
    assert.deepEqual(ok.visita, { nombre: "ANA PRUEBAS", cedula: "111", pdv: "PUNTO 1", sap: "1", poblacion: "CALI", direccion: "CALLE 1" });
    assert.equal(ok.inventarios.inicial.disponible, true);
    assert.equal(ok.inventarios.final.disponible, false);
});

test("solo ve los productos de su punto y no cuenta lo de ayer", async () => {
    const inv = await pedir("GET", "/inventario/inicial/111");
    assert.deepEqual(inv.modelos.map((m) => [m.modelo, m.total, m.guardados]), [["ARES", 2, 0], ["ZOE", 1, 0]]);
    assert.equal((await guardar("inicial", "NIX BL|24", 1)).codigo, "PRODUCTO_NO_EXISTE");
});

test("final bloqueado sin el inicial", async () => {
    const r = await pedir("GET", "/inventario/final/111");
    assert.equal(r.codigo, "FALTA_INICIAL");
    assert.deepEqual(r.modelosFaltantes, ["ARES", "ZOE"]);
    assert.equal((await guardar("final", "ARES NG|34", 1)).codigo, "FALTA_INICIAL");
    assert.equal(db.inventario_final_plastico.length, 0);
});

test("cantidades: solo números, 0 válido, editar no duplica", async () => {
    for (const mala of ["", "-1", "1.5", "abc", null, 100000]) {
        assert.equal((await guardar("inicial", "ARES NG|34", mala)).codigo, "CANTIDAD_INVALIDA");
    }
    // Dos toques seguidos al botón no crean dos registros
    const dobles = await Promise.all([guardar("inicial", "ARES NG|34", 0), guardar("inicial", "ARES NG|34", 5)]);
    assert.ok(dobles.every((r) => r.guardado));
    const hoy = db.inventario_inicial_plastico.filter((r) => r._id !== "viejo");
    assert.equal(hoy.length, 1);
    assert.equal(hoy[0].CANTIDAD, 5);
    await guardar("inicial", "ARES NG|34", 0);
    assert.equal(hoy[0].CANTIDAD, 0);
    const { _id, created, HORA_REGISTRO, ...doc } = hoy[0];
    assert.match(HORA_REGISTRO, /^\d\d:\d\d:\d\d$/);
    assert.deepEqual(doc, {
        REGISTRO: "INVENTARIO_INICIAL", PRODUCTO: "ARES NG", TALLA: 34, CANTIDAD: 0, MODELO: "ARES", SAP_PRODUCTO: 10,
        NOMBRE_USUARIO: "ANA PRUEBAS", CEDULA: 111, TELEFONO: 300, SAP: 1, PDV: "PUNTO 1", POBLACION: "CALI",
        FECHA_REGISTRO: `${HOY}T00:00:00`, ESTADO_MODELO: "EN PROCESO", ESTADO_GENERAL: "EN PROCESO",
    });
});

test("no finaliza con faltantes y dice cuáles", async () => {
    const r = await finalizar("inicial", "ARES");
    assert.equal(r.codigo, "FALTAN_PRODUCTOS");
    assert.deepEqual(r.faltantes, [{ id: "ARES NG|35", producto: "ARES NG", talla: 35 }]);
});

test("si la base falla lo informa y se puede reintentar", async () => {
    fallar = true;
    assert.equal((await guardar("inicial", "ARES NG|35", 3)).codigo, "SIN_CONEXION");
    fallar = false;
    assert.equal((await guardar("inicial", "ARES NG|35", 3)).guardado, true);
    fallar = true;
    assert.equal((await finalizar("inicial", "ARES")).codigo, "SIN_CONEXION");
    fallar = false;
});

test("finalizar cierra el modelo y termina el inventario con el último", async () => {
    const r = await finalizar("inicial", "ARES");
    assert.equal(r.inventarioTerminado, false);
    assert.equal(r.progreso, 50);
    assert.equal((await guardar("inicial", "ARES NG|35", 8)).codigo, "MODELO_TERMINADO");
    assert.equal((await pedir("GET", "/inventario/final/111")).codigo, "FALTA_INICIAL");

    await guardar("inicial", "ZOE BL|36", 2);
    const fin = await finalizar("inicial", "ZOE");
    assert.equal(fin.inventarioTerminado, true);
    assert.equal((await pedir("GET", "/inventario/inicial/111")).codigo, "INVENTARIO_TERMINADO");
    await new Promise((ok) => setTimeout(ok, 300));
    const hoy = db.inventario_inicial_plastico.filter((x) => x._id !== "viejo");
    assert.equal(hoy.length, 3);
    assert.ok(hoy.every((x) => x.ESTADO_MODELO === "TERMINADO" && x.ESTADO_GENERAL === "TERMINADO"));
    assert.equal(db.inventario_inicial_plastico[0].ESTADO_GENERAL, undefined);
});

test("final completo y ninguno se repite", async () => {
    assert.equal((await pedir("GET", "/ingreso/111")).inventarios.final.disponible, true);
    for (const [id, n] of [["ARES NG|34", 0], ["ARES NG|35", 1], ["ZOE BL|36", 1]]) await guardar("final", id, n);
    await finalizar("final", "ARES");
    assert.equal((await finalizar("final", "ZOE")).inventarioTerminado, true);
    const { inventarios } = await pedir("GET", "/ingreso/111");
    assert.equal(inventarios.inicial.disponible, false);
    assert.equal(inventarios.final.disponible, false);
    assert.equal((await pedir("GET", "/inventario/final/111")).codigo, "INVENTARIO_TERMINADO");
    assert.ok(db.inventario_final_plastico.every((x) => x.REGISTRO === "INVENTARIO_FINAL"));
});

test("ingreso sin campo de fecha usa la fecha de creación en hora de Colombia", async () => {
    assert.equal((await pedir("GET", "/ingreso/444")).visita.sap, "3");
});

test("quien ya marcó salida no puede inventariar", async () => {
    for (const cedula of [661, 662, 663]) {
        assert.equal((await pedir("GET", `/ingreso/${cedula}`)).codigo, "YA_SALIO");
        assert.equal((await pedir("GET", `/inventario/inicial/${cedula}`)).codigo, "YA_SALIO");
        assert.equal((await guardar("inicial", "ZOE BL|36", 1, cedula)).codigo, "YA_SALIO");
    }
    // Salió de un punto y volvió a ingresar en otro: vale el último ingreso
    assert.equal((await pedir("GET", "/ingreso/664")).visita.sap, "3");
});

test("el avance es de cada persona, aunque estén en el mismo punto", async () => {
    const { inventarios } = await pedir("GET", "/ingreso/555");
    assert.equal(inventarios.inicial.estado, "PENDIENTE");
    assert.equal(inventarios.inicial.disponible, true);
    assert.equal((await pedir("GET", "/inventario/final/555")).codigo, "FALTA_INICIAL");
    const r = await guardar("inicial", "ZOE BL|36", 7, 555);
    assert.equal(r.modelos.find((m) => m.modelo === "ZOE").guardados, 1);
    assert.equal(r.modelos.find((m) => m.modelo === "ARES").guardados, 0);
    const filas = db.inventario_inicial_plastico.filter((x) => x.PRODUCTO === "ZOE BL");
    assert.deepEqual(filas.map((x) => [x.CEDULA, x.CANTIDAD]), [[111, 2], [555, 7]]);
});

test("si marca salida a mitad del inventario no puede finalizar", async () => {
    db.ingreso_salida_plastico.find((x) => x.CEDULA === 555).ESTADO = "SALIDA";
    assert.equal((await finalizar("inicial", "ZOE", 555)).codigo, "YA_SALIO");
    assert.equal(db.inventario_inicial_plastico.find((x) => x.CEDULA === 555).ESTADO_MODELO, "EN PROCESO");
});

test("finalizar envía de una vez todo lo escrito", async () => {
    const con = (cantidades, modelo = "NIX") => pedir("POST", "/inventario/inicial/664/finalizar", { modelo, cantidades });
    const filas = () => db.inventario_inicial_plastico.filter((r) => r.CEDULA === 664);
    const falta = await con([{ id: "NIX BL|24", cantidad: "5" }]);
    assert.deepEqual(falta.faltantes.map((f) => f.talla), [25]);
    assert.equal((await con([{ id: "NIX BL|24", cantidad: "5" }, { id: "NIX BL|25", cantidad: "" }])).codigo, "CANTIDAD_INVALIDA");
    assert.equal(filas().length, 0);

    const todo = [{ id: "NIX BL|24", cantidad: "5" }, { id: "NIX BL|25", cantidad: "0" }];
    fallar = true;
    assert.equal((await con(todo)).codigo, "SIN_CONEXION");
    fallar = false;
    assert.equal((await con(todo)).finalizado, true);
    assert.deepEqual(filas().map((r) => [r.TALLA, r.CANTIDAD, r.ESTADO_MODELO, r.ESTADO_GENERAL]).sort(),
        [[24, 5, "TERMINADO", "TERMINADO"], [25, 0, "TERMINADO", "TERMINADO"]]);
});
