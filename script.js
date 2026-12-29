// ------------------------------------
// CONFIGURACIÓN
// ------------------------------------
// URL pública del proxy en Railway (rama Proxy)
const EN_LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname);
const PROXY_URL = EN_LOCAL
    ? "http://localhost:3000"
    : "https://inventarioinicialfinalplasticauchos-production.up.railway.app";
const TIEMPO_MAXIMO_MS = 60000;
const TERMINADO = "TERMINADO";

// Errores que sacan a la persona del inventario y qué se le muestra
const BLOQUEOS = {
    SIN_INGRESO: { icono: "📍", titulo: "Te falta el ingreso de hoy" },
    YA_SALIO: { icono: "🚪", titulo: "Ya marcaste salida" },
    INGRESO_SIN_PDV: { icono: "📍", titulo: "Tu ingreso no tiene punto de venta" },
    PDV_SIN_PRODUCTOS: { icono: "📦", titulo: "Punto sin productos" },
};

// ------------------------------------
// ESTADO
// ------------------------------------
let cedula = "";
let visita = null;
let inventarios = null;
let inventario = null;      // el inventario abierto, con sus modelos y productos
let modeloActual = null;    // nombre del modelo abierto
let volver = null;          // qué hace el botón Volver en la pantalla actual
const borradores = new Map(); // id -> cantidad escrita y todavía sin enviar
const editando = new Set();   // ids ya enviados que se están corrigiendo

const $ = (id) => document.getElementById(id);
const pantalla = $("pantalla");

// ------------------------------------
// UTILIDADES
// ------------------------------------
function esc(valor) {
    return String(valor ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

const normalizar = (t) => String(t).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase();

function mostrar(html, { atras = null } = {}) {
    pantalla.innerHTML = html;
    $("aviso").hidden = true;
    volver = atras;
    $("btnVolver").hidden = !atras;
    $("btnSalir").hidden = !cedula;
    window.scrollTo(0, 0);
}

let temporizadorAviso;
function avisar(mensaje, tipo = "error") {
    const aviso = $("aviso");
    aviso.textContent = mensaje;
    aviso.className = `aviso ${tipo}`;
    aviso.hidden = false;
    clearTimeout(temporizadorAviso);
    temporizadorAviso = setTimeout(() => { aviso.hidden = true; }, tipo === "ok" ? 2000 : 6000);
}

// Muestra una ventana y devuelve el valor del botón tocado ("" si se cierra)
function preguntar(html, botones) {
    const dialogo = $("dialogo");
    dialogo.innerHTML = `<form method="dialog">${html}<div class="dialogo-botones">${botones.map((b) =>
        `<button class="btn ${b.clase || ""}" value="${esc(b.valor)}">${esc(b.texto)}</button>`).join("")}</div></form>`;
    dialogo.returnValue = "";
    dialogo.showModal();
    return new Promise((ok) => dialogo.addEventListener("close", () => ok(dialogo.returnValue), { once: true }));
}

async function conCarga(texto, fn) {
    $("cargandoTexto").textContent = texto;
    $("cargando").hidden = false;
    try { return await fn(); } finally { $("cargando").hidden = true; }
}

async function api(metodo, ruta, body) {
    let respuesta;
    let datos;
    try {
        respuesta = await fetch(`${PROXY_URL}/api${ruta}`, {
            method: metodo,
            headers: body ? { "Content-Type": "application/json" } : undefined,
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout ? AbortSignal.timeout(TIEMPO_MAXIMO_MS) : undefined,
        });
        datos = await respuesta.json();
    } catch {
        throw Object.assign(new Error("No hay conexión. Revisa tu internet e intenta de nuevo."), { codigo: "SIN_CONEXION" });
    }
    if (!respuesta.ok) throw Object.assign(new Error(datos.error || "Ocurrió un error. Intenta de nuevo."), datos);
    return datos;
}

// Errores comunes a todas las pantallas
async function resolverError(err) {
    if (BLOQUEOS[err.codigo]) return pantallaBloqueo(err);
    if (["FALTA_INICIAL", "INVENTARIO_TERMINADO"].includes(err.codigo)) {
        await preguntar(`<h2>${err.codigo === "FALTA_INICIAL" ? "Primero el inventario inicial" : "Ya está terminado"}</h2><p>${esc(err.message)}</p>${
            err.modelosFaltantes ? `<p>Te faltan estos modelos:</p><ul>${err.modelosFaltantes.map((m) => `<li>${esc(m)}</li>`).join("")}</ul>` : ""}`,
        [{ texto: "Entendido", valor: "ok" }]);
        return ingresar(cedula);
    }
    if (err.codigo === "MODELO_TERMINADO") {
        await abrirInventario(inventario.tipo);
        return avisar(err.message);
    }
    avisar(err.message);
}

// ------------------------------------
// 1. CÉDULA
// ------------------------------------
function pantallaCedula(valor = "") {
    cedula = "";
    visita = inventarios = inventario = modeloActual = null;
    borradores.clear();
    editando.clear();
    try { sessionStorage.removeItem("cedula"); } catch { /* sin almacenamiento */ }
    mostrar(`
        <section class="tarjeta centro">
            <div class="icono">👋</div>
            <h1>¡Hola!</h1>
            <p>Escribe tu cédula para empezar</p>
            <form id="formCedula" novalidate>
                <input id="cedula" class="campo-grande" type="text" inputmode="numeric" autocomplete="off" maxlength="15"
                    placeholder="Número de cédula" aria-label="Número de cédula" value="${esc(valor)}">
                <button class="btn">Ingresar</button>
            </form>
        </section>`);
    $("cedula").addEventListener("input", (e) => { e.target.value = e.target.value.replace(/\D/g, ""); });
    $("formCedula").addEventListener("submit", (e) => {
        e.preventDefault();
        const numero = $("cedula").value;
        if (numero.length < 3) return avisar("Escribe tu número de cédula.");
        document.activeElement.blur();
        ingresar(numero);
    });
}

async function ingresar(numero) {
    try {
        const datos = await conCarga("Revisando tu ingreso de hoy…", () => api("GET", `/ingreso/${numero}`));
        cedula = numero;
        visita = datos.visita;
        inventarios = datos.inventarios;
        try { sessionStorage.setItem("cedula", numero); } catch { /* sin almacenamiento */ }
        pantallaMenu();
    } catch (err) {
        if (BLOQUEOS[err.codigo]) return pantallaBloqueo(err, numero);
        if (!cedula) pantallaCedula(numero);
        avisar(err.message);
    }
}

function pantallaBloqueo(err, numero = cedula) {
    const { icono, titulo } = BLOQUEOS[err.codigo];
    const nombre = err.nombre || visita?.nombre;
    mostrar(`
        <section class="tarjeta centro">
            <div class="icono">${icono}</div>
            <h1>${titulo}</h1>
            ${nombre ? `<p class="fuerte">${esc(nombre)}</p>` : ""}
            <p>${esc(err.message)}</p>
            <button class="btn" id="reintentar">${err.codigo === "PDV_SIN_PRODUCTOS" ? "Revisar de nuevo" : "Ya lo hice, revisar de nuevo"}</button>
            <button class="btn claro" id="otra">Usar otra cédula</button>
        </section>`);
    $("reintentar").onclick = () => ingresar(numero);
    $("otra").onclick = () => pantallaCedula();
}

// ------------------------------------
// 2. MENÚ: INICIAL O FINAL
// ------------------------------------
function tarjetaTipo(tipo, icono, titulo, ayuda) {
    const inv = inventarios[tipo];
    const listo = inv.estado === TERMINADO;
    const texto = listo ? "✅ Terminado"
        : tipo === "final" && inventarios.inicial.estado !== TERMINADO ? "🔒 Primero termina el inicial"
            : inv.estado === "PENDIENTE" ? "Toca para empezar" : `Continuar · ${inv.modelosTerminados} de ${inv.modelosTotal} modelos`;
    return `
        <button class="opcion ${listo ? "listo" : inv.disponible ? "" : "bloqueado"}" data-tipo="${tipo}" type="button">
            <span class="opcion-icono">${icono}</span>
            <span><strong>${titulo}</strong><small>${ayuda}</small><em>${texto}</em></span>
        </button>`;
}

function encabezado() {
    return `<p class="punto">📍 <strong>${esc(visita.pdv)}</strong><br>${esc(visita.poblacion)} · SAP ${esc(visita.sap)}</p>`;
}

function pantallaMenu() {
    inventario = modeloActual = null;
    const todo = inventarios.inicial.estado === TERMINADO && inventarios.final.estado === TERMINADO;
    mostrar(`
        <h1>Bienvenido(a), ${esc(visita.nombre)}</h1>
        ${encabezado()}
        ${todo ? `<div class="nota ok">🎉 Ya terminaste los dos inventarios de hoy. Puedes volver al bot.</div>`
            : `<h2>¿Qué inventario vas a hacer?</h2>`}
        ${tarjetaTipo("inicial", "🌅", "Inventario inicial", "Al empezar la jornada")}
        ${tarjetaTipo("final", "🌙", "Inventario final", "Antes de salir del punto")}`);
    pantalla.querySelectorAll("[data-tipo]").forEach((b) => { b.onclick = () => abrirInventario(b.dataset.tipo); });
}

// ------------------------------------
// 3. MODELOS
// ------------------------------------
async function abrirInventario(tipo) {
    try {
        inventario = await conCarga("Cargando tus productos…", () => api("GET", `/inventario/${tipo}/${cedula}`));
        borradores.clear();
        editando.clear();
        pantallaModelos();
    } catch (err) {
        await resolverError(err);
    }
}

const nombreTipo = () => `Inventario ${inventario.tipo}`;
const buscador = (texto) => `
    <div class="buscador">
        <input id="buscar" type="search" autocomplete="off" placeholder="🔍 ${texto}" aria-label="${texto}">
    </div>`;

// Cada palabra debe estar en el nombre, el modelo o la talla
function coincide(producto, modelo, consulta) {
    const contenido = normalizar(`${producto.producto} ${modelo} ${producto.talla}`);
    return normalizar(consulta).split(/\s+/).filter(Boolean).every((palabra) => contenido.includes(palabra));
}

function pantallaModelos() {
    modeloActual = null;
    const { modelos, modelosTerminados, modelosTotal, progreso } = inventario;
    mostrar(`
        ${buscador("Buscar producto")}
        <div id="lista">
            <h1>${nombreTipo()}</h1>
            <p>Hola, <strong>${esc(visita.nombre)}</strong></p>
            ${encabezado()}
            <div class="progreso">
                <div class="progreso-texto"><span>Modelos terminados</span><strong>${modelosTerminados} de ${modelosTotal}</strong></div>
                <div class="progreso-barra" role="progressbar" aria-valuenow="${progreso}" aria-valuemin="0" aria-valuemax="100"
                    aria-label="Modelos terminados"><div style="width:${progreso}%"></div></div>
            </div>
            <h2>Elige un modelo</h2>
            <div class="modelos">${modelos.map((m) => `
                <button class="modelo ${m.estado === TERMINADO ? "listo" : m.guardados ? "proceso" : ""}" data-modelo="${esc(m.modelo)}" type="button">
                    <strong>${esc(m.modelo)}</strong>
                    <small>${m.estado === TERMINADO ? "✅ Terminado" : `${m.guardados} de ${m.total} enviados`}</small>
                </button>`).join("")}
            </div>
        </div>
        <div id="hallados" hidden></div>`, { atras: () => ingresar(cedula) });

    pantalla.querySelectorAll("[data-modelo]").forEach((b) => { b.onclick = () => tocarModelo(b.dataset.modelo); });
    $("buscar").oninput = (e) => {
        const consulta = e.target.value.trim();
        $("lista").hidden = Boolean(consulta);
        $("hallados").hidden = !consulta;
        if (!consulta) return;
        const hallados = modelos.flatMap((m) => m.productos.filter((p) => coincide(p, m.modelo, consulta)).map((p) => ({ ...p, modelo: m })));
        $("hallados").innerHTML = hallados.length
            ? hallados.slice(0, 60).map((p, i) => `
                <button class="hallado" data-i="${i}" type="button">
                    <span><strong>${esc(p.producto)}</strong><small>Talla ${esc(p.talla)} · Modelo ${esc(p.modelo.modelo)}</small></span>
                    <em>${p.cantidad === null ? "Falta" : `✅ ${p.cantidad}`}</em>
                </button>`).join("") + (hallados.length > 60 ? `<p class="centro">Hay más resultados. Escribe también la talla.</p>` : "")
            : `<p class="centro">No hay productos con “${esc(consulta)}” en tu punto.</p>`;
        $("hallados").querySelectorAll("[data-i]").forEach((b) => {
            b.onclick = () => tocarModelo(hallados[b.dataset.i].modelo.modelo, hallados[b.dataset.i].id);
        });
    };
}

function tocarModelo(nombre, idProducto) {
    const modelo = inventario.modelos.find((m) => m.modelo === nombre);
    if (modelo.estado === TERMINADO) return avisar(`El modelo ${nombre} ya está finalizado y no se puede editar.`);
    pantallaModelo(nombre, idProducto);
}

// ------------------------------------
// 4. PRODUCTOS DEL MODELO
// ------------------------------------
const obtenerModelo = () => inventario.modelos.find((m) => m.modelo === modeloActual);
const estaEnviado = (p) => p.cantidad !== null && !editando.has(p.id);

function contenidoFila(p) {
    const enviado = estaEnviado(p);
    const valor = borradores.get(p.id) ?? (p.cantidad === null ? "" : p.cantidad);
    return `
        <span class="talla">Talla<strong>${esc(p.talla)}</strong></span>
        <input type="text" inputmode="numeric" enterkeyhint="send" autocomplete="off" maxlength="5" placeholder="0"
            aria-label="Cantidad de ${esc(p.producto)} talla ${esc(p.talla)}" value="${esc(valor)}" ${enviado ? "disabled" : ""}>
        <button class="mini enviar" type="button" ${enviado ? "disabled" : ""}>${enviado ? "✓ Listo" : "Enviar"}</button>
        <button class="mini editar" type="button" ${enviado ? "" : "disabled"}>Editar</button>`;
}

function pantallaModelo(nombre, idProducto) {
    modeloActual = nombre;
    const modelo = obtenerModelo();
    const grupos = new Map();
    for (const p of modelo.productos) grupos.set(p.producto, [...(grupos.get(p.producto) || []), p]);

    mostrar(`
        ${buscador("Buscar producto o talla")}
        <h1>${esc(nombre)}</h1>
        <p class="ayuda">Escribe cuántos pares tienes y toca <strong>Enviar</strong>. Si no tienes, escribe <strong>0</strong>.</p>
        <p class="contador" id="contador"></p>
        <div id="productos">${[...grupos].map(([producto, tallas]) => `
            <section class="grupo">
                <h2>${esc(producto)}</h2>
                ${tallas.map((p) => `<div class="fila ${estaEnviado(p) ? "enviado" : ""}" data-id="${esc(p.id)}">${contenidoFila(p)}</div>`).join("")}
            </section>`).join("")}
        </div>
        <p id="sinResultados" class="centro" hidden>No hay productos con esa búsqueda en este modelo.</p>
        <div class="pie"><button class="btn verde" id="finalizar" type="button">Finalizar modelo ${esc(nombre)}</button></div>`,
    { atras: salirDelModelo });
    actualizarContador();

    $("buscar").oninput = (e) => {
        let visibles = 0;
        pantalla.querySelectorAll(".fila").forEach((fila) => {
            fila.hidden = !coincide(productoDe(fila), nombre, e.target.value);
            if (!fila.hidden) visibles += 1;
        });
        pantalla.querySelectorAll(".grupo").forEach((g) => { g.hidden = !g.querySelector(".fila:not([hidden])"); });
        $("sinResultados").hidden = visibles > 0;
    };
    $("finalizar").onclick = finalizarModelo;

    const lista = $("productos");
    lista.addEventListener("input", (e) => {
        e.target.value = e.target.value.replace(/\D/g, "");
        const { id } = productoDe(e.target.closest(".fila"));
        if (e.target.value === "") borradores.delete(id); else borradores.set(id, e.target.value);
    });
    lista.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && e.target.matches("input")) { e.preventDefault(); enviar(e.target.closest(".fila"), true); }
    });
    lista.addEventListener("click", (e) => {
        const fila = e.target.closest(".fila");
        if (e.target.closest(".enviar")) enviar(fila, false);
        if (e.target.closest(".editar")) editar(fila);
    });
    if (idProducto) irAlProducto(idProducto);
}

const productoDe = (fila) => obtenerModelo().productos.find((p) => p.id === fila.dataset.id);
const filaDe = (id) => [...pantalla.querySelectorAll(".fila")].find((f) => f.dataset.id === id);

function pintarFila(fila) {
    const p = productoDe(fila);
    fila.innerHTML = contenidoFila(p);
    fila.classList.toggle("enviado", estaEnviado(p));
    fila.classList.remove("falta");
}

function actualizarContador() {
    const { productos } = obtenerModelo();
    const enviados = productos.filter(estaEnviado).length;
    const faltan = productos.length - enviados;
    $("contador").textContent = faltan ? `${enviados} de ${productos.length} enviados · Faltan ${faltan}`
        : `✅ ${enviados} de ${productos.length} enviados. Ya puedes finalizar.`;
}

function editar(fila) {
    editando.add(fila.dataset.id);
    pintarFila(fila);
    actualizarContador();
    const input = fila.querySelector("input");
    input.focus();
    input.select();
}

async function enviar(fila, pasarAlSiguiente) {
    const p = productoDe(fila);
    const input = fila.querySelector("input");
    const boton = fila.querySelector(".enviar");
    if (boton.disabled) return;
    if (input.value === "") {
        fila.classList.add("falta");
        input.focus();
        return avisar("Escribe la cantidad. Si no tienes, escribe 0.");
    }

    // Se pasa a la siguiente talla sin esperar, para que sea más rápido
    if (pasarAlSiguiente) {
        const filas = [...pantalla.querySelectorAll(".fila:not([hidden])")];
        const siguiente = filas.slice(filas.indexOf(fila) + 1).find((f) => !f.querySelector("input").disabled);
        if (siguiente) siguiente.querySelector("input").focus(); else input.blur();
    }
    const cantidad = input.value;
    const { modelo, tipo } = { modelo: obtenerModelo(), tipo: inventario.tipo };
    input.disabled = boton.disabled = true;
    boton.textContent = "…";
    try {
        const r = await api("PUT", `/inventario/${tipo}/${cedula}/cantidad`, { id: p.id, cantidad });
        p.cantidad = r.cantidad;
        borradores.delete(p.id);
        editando.delete(p.id);
        modelo.guardados = modelo.productos.filter((x) => x.cantidad !== null).length;
        if (fila.isConnected) { pintarFila(fila); actualizarContador(); }
    } catch (err) {
        if (fila.isConnected) { pintarFila(fila); fila.classList.add("falta"); }
        await resolverError(err);
    }
}

function irAlProducto(id) {
    if ($("buscar").value) { $("buscar").value = ""; $("buscar").oninput({ target: $("buscar") }); }
    const fila = filaDe(id);
    if (!fila) return;
    fila.scrollIntoView({ block: "center" });
    const input = fila.querySelector("input");
    if (!input.disabled) input.focus({ preventScroll: true });
}

async function salirDelModelo() {
    if (obtenerModelo().productos.some((p) => borradores.has(p.id))) {
        const r = await preguntar("<h2>Tienes cantidades sin enviar</h2><p>Si sales, lo que escribiste y no enviaste se borra.</p>",
            [{ texto: "Quedarme aquí", valor: "" }, { texto: "Salir sin enviar", valor: "salir", clase: "claro" }]);
        if (r !== "salir") return;
    }
    borradores.clear();
    editando.clear();
    pantallaModelos();
}

async function mostrarFaltantes(faltantes) {
    pantalla.querySelectorAll(".fila.falta").forEach((f) => f.classList.remove("falta"));
    faltantes.forEach((p) => filaDe(p.id)?.classList.add("falta"));
    const n = faltantes.length;
    await preguntar(`
        <h2>Te ${n === 1 ? "falta 1 producto" : `faltan ${n} productos`}</h2>
        <p>Escribe la cantidad y toca <strong>Enviar</strong>. Si no tienes, escribe <strong>0</strong>.</p>
        <ul class="faltantes">${faltantes.map((p) => `<li>${esc(p.producto)} · Talla <strong>${esc(p.talla)}</strong>${
            borradores.has(p.id) ? " <em>(escrito, falta enviar)</em>" : ""}</li>`).join("")}</ul>`,
    [{ texto: "Ir al primero que falta", valor: "ir" }]);
    irAlProducto(faltantes[0].id);
}

async function finalizarModelo() {
    const faltantes = obtenerModelo().productos.filter((p) => !estaEnviado(p));
    if (faltantes.length) return mostrarFaltantes(faltantes);

    const r = await preguntar(`<h2>¿Finalizar ${esc(modeloActual)}?</h2><p>Después de finalizar <strong>ya no podrás cambiar</strong> las cantidades de este modelo.</p>`,
        [{ texto: "Sí, finalizar", valor: "si", clase: "verde" }, { texto: "No, seguir revisando", valor: "", clase: "claro" }]);
    if (r !== "si") return;

    try {
        const datos = await conCarga("Finalizando el modelo, no cierres la página…",
            () => api("POST", `/inventario/${inventario.tipo}/${cedula}/finalizar`, { modelo: modeloActual }));
        for (const m of datos.modelos) Object.assign(inventario.modelos.find((x) => x.modelo === m.modelo), m);
        Object.assign(inventario, { modelosTerminados: datos.modelosTerminados, modelosTotal: datos.modelosTotal, progreso: datos.progreso });
        if (datos.inventarioTerminado) return pantallaTerminado();
        pantallaModelos();
        avisar(datos.mensaje, "ok");
    } catch (err) {
        if (err.codigo === "FALTAN_PRODUCTOS") {
            for (const f of err.faltantes) {
                const p = obtenerModelo().productos.find((x) => x.id === f.id);
                if (p) { p.cantidad = null; pintarFila(filaDe(p.id)); }
            }
            actualizarContador();
            return mostrarFaltantes(err.faltantes);
        }
        await resolverError(err);
    }
}

// ------------------------------------
// 5. INVENTARIO TERMINADO
// ------------------------------------
function pantallaTerminado() {
    const esInicial = inventario.tipo === "inicial";
    mostrar(`
        <section class="tarjeta centro">
            <div class="icono">🎉</div>
            <h1>¡Terminaste el inventario ${inventario.tipo}!</h1>
            <p>Todo quedó guardado, <strong>${esc(visita.nombre)}</strong>.</p>
            <p>${esInicial
                ? "Ya puedes volver al bot. Antes de marcar tu salida, regresa aquí para hacer el inventario final."
                : "Ya terminaste los dos inventarios de hoy. Puedes volver al bot si necesitas hacer otra acción."}</p>
            <button class="btn" id="menu" type="button">Volver al menú</button>
        </section>`);
    $("menu").onclick = () => ingresar(cedula);
}

// ------------------------------------
// NAVEGACIÓN
// ------------------------------------
$("btnVolver").onclick = () => volver?.();
$("btnSalir").onclick = async () => {
    const r = await preguntar("<h2>¿Quieres salir?</h2><p>Lo que ya enviaste queda guardado y puedes continuar después.</p>",
        [{ texto: "Sí, salir", valor: "si" }, { texto: "No", valor: "", clase: "claro" }]);
    if (r === "si") pantallaCedula();
};

// El botón "atrás" del celular hace lo mismo que Volver, en vez de cerrar la página
history.pushState(null, "");
window.addEventListener("popstate", () => {
    if (!cedula) return history.back();
    history.pushState(null, "");
    if ($("dialogo").open) return $("dialogo").close("");
    if ($("cargando").hidden) volver?.();
});
window.addEventListener("beforeunload", (e) => { if (borradores.size) e.preventDefault(); });

let guardada = "";
try { guardada = sessionStorage.getItem("cedula") || ""; } catch { /* sin almacenamiento */ }
pantallaCedula(guardada);
if (guardada) ingresar(guardada);
