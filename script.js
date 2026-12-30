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
    SIN_INGRESO: { icono: "pin", titulo: "Te falta el ingreso de hoy" },
    YA_SALIO: { icono: "salida", titulo: "Ya marcaste salida" },
    INGRESO_SIN_PDV: { icono: "pin", titulo: "Tu ingreso no tiene punto de venta" },
    PDV_SIN_PRODUCTOS: { icono: "caja", titulo: "Punto sin productos" },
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

// Íconos de línea, dibujados aquí para no depender de otra página
const TRAZOS = {
    pin: '<path d="M12 21s7-6.2 7-11.500a7 7 0 0 0-14 0C5 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
    check: '<path d="M5 12.500l4.5 4.500L19 7.5"/>',
    lupa: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
    sol: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.600L7 7M17 17l1.4 1.400M5.6 18.400L7 17M17 7l1.4-1.4"/>',
    luna: '<path d="M20 14.500A8 8 0 1 1 9.5 4 6.5 6.5 0 0 0 20 14.500z"/>',
    candado: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    caja: '<path d="M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8"/>',
    salida: '<path d="M14 4H6v16h8M10 12h10M17 8.500l3.5 3.5-3.5 3.5"/>',
    persona: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.6-4 3.4-6 7-6s6.4 2 7 6"/>',
    zapato: '<path d="M3 8v9h18v-2.500c0-1.8-1.3-2.7-3-3l-4.5-1L10 7C8 9 5.5 9 3 8zM3 14h18"/>',
};
const icono = (nombre) => `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${TRAZOS[nombre]}</svg>`;

// ------------------------------------
// UTILIDADES
// ------------------------------------
function esc(valor) {
    return String(valor ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

const normalizar = (t) => String(t).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase();

function mostrar(html, { atras = null, punto = Boolean(cedula) } = {}) {
    pantalla.innerHTML = html;
    pintarPunto(punto);
    $("titulo").textContent = inventario ? nombreTipo() : "Inventario Plasticauchos";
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
// PUNTO DE VENTA (siempre visible)
// ------------------------------------
const lugar = () => [visita.direccion, visita.poblacion].filter(Boolean).map(esc).join(" · ");

// Ficha completa: se muestra en la pantalla de inicio
function fichaPunto(accion) {
    return `
        <section class="ficha">
            <p class="ficha-titulo">${icono("pin")} ${accion}</p>
            <div class="ficha-cuerpo">
                <strong>${esc(visita.pdv)}</strong>
                <dl>
                    ${visita.direccion ? `<div><dt>Dirección</dt><dd>${esc(visita.direccion)}</dd></div>` : ""}
                    <div><dt>Ciudad</dt><dd>${esc(visita.poblacion)}</dd></div>
                    <div><dt>SAP</dt><dd>${esc(visita.sap)}</dd></div>
                </dl>
            </div>
        </section>`;
}

// Franja debajo de la barra: aparece cuando la ficha no está a la vista
const vigia = new IntersectionObserver(([e]) => document.body.classList.toggle("con-punto", !e.isIntersecting), { rootMargin: "-52px 0px 0px" });
function pintarPunto(visible) {
    vigia.disconnect();
    const ficha = pantalla.querySelector(".ficha");
    const fija = Boolean(visible && visita && !ficha);
    document.body.classList.toggle("con-punto", fija);
    document.body.classList.toggle("punto-arriba", fija);
    if (!visible || !visita) return;
    $("punto").innerHTML = `<em>${icono("pin")}Estás en</em><span><strong>${esc(visita.pdv)}</strong><small>${lugar()}</small></span>`;
    if (ficha) vigia.observe(ficha);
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
            <div class="icono">${icono("persona")}</div>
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
    const bloqueo = BLOQUEOS[err.codigo];
    const nombre = err.nombre || visita?.nombre;
    mostrar(`
        <section class="tarjeta centro">
            <div class="icono alerta">${icono(bloqueo.icono)}</div>
            <h1>${bloqueo.titulo}</h1>
            ${nombre ? `<p class="fuerte">${esc(nombre)}</p>` : ""}
            <p>${esc(err.message)}</p>
            <button class="btn" id="reintentar">${err.codigo === "PDV_SIN_PRODUCTOS" ? "Revisar de nuevo" : "Ya lo hice, revisar de nuevo"}</button>
            <button class="btn claro" id="otra">Usar otra cédula</button>
        </section>`, { punto: false });
    $("reintentar").onclick = () => ingresar(numero);
    $("otra").onclick = () => pantallaCedula();
}

// ------------------------------------
// 2. MENÚ: INICIAL O FINAL
// ------------------------------------
function tarjetaTipo(tipo, dibujo, titulo, ayuda) {
    const inv = inventarios[tipo];
    const listo = inv.estado === TERMINADO;
    const texto = listo ? `${icono("check")} Terminado`
        : tipo === "final" && inventarios.inicial.estado !== TERMINADO ? `${icono("candado")} Primero termina el inicial`
            : inv.estado === "PENDIENTE" ? "Toca para empezar" : `Continuar · ${inv.modelosTerminados} de ${inv.modelosTotal} modelos`;
    return `
        <button class="opcion ${listo ? "listo" : inv.disponible ? "" : "bloqueado"}" data-tipo="${tipo}" type="button">
            <span class="opcion-icono ${tipo}">${icono(dibujo)}</span>
            <span><strong>${titulo}</strong><small>${ayuda}</small><em>${texto}</em></span>
        </button>`;
}

function pantallaMenu() {
    inventario = modeloActual = null;
    const todo = inventarios.inicial.estado === TERMINADO && inventarios.final.estado === TERMINADO;
    mostrar(`
        <div class="saludo"><span>Bienvenido(a)</span><h1>${esc(visita.nombre)}</h1></div>
        ${fichaPunto("Estás haciendo inventario en")}
        ${todo ? `<div class="nota ok">Ya terminaste los dos inventarios de hoy. Puedes volver al bot.</div>`
            : `<h2>¿Qué inventario vas a hacer?</h2>`}
        ${tarjetaTipo("inicial", "sol", "Inventario inicial", "Al empezar la jornada")}
        ${tarjetaTipo("final", "luna", "Inventario final", "Antes de salir del punto")}`);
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

const pares = (n) => `${n} ${Number(n) === 1 ? "par" : "pares"}`;
// Cada producto tiene su foto en fotos/, con el mismo nombre. Si no hay foto, queda el ícono
function foto(producto) {
    const archivo = normalizar(producto).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    return `<span class="foto">${icono("zapato")}<img src="fotos/${archivo}.webp" alt="" loading="lazy"
        onload="this.parentNode.classList.add('lista')" onerror="this.remove()"></span>`;
}
const nombreTipo = () => `Inventario ${inventario.tipo}`;
const buscador = (texto) => `
    <div class="buscador">
        ${icono("lupa")}
        <input id="buscar" type="search" autocomplete="off" placeholder="${texto}" aria-label="${texto}">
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
            <div class="saludo"><span>Bienvenido(a) a tu ${nombreTipo().toLowerCase()}</span><h1>${esc(visita.nombre)}</h1></div>
            <div class="progreso">
                <div class="progreso-texto"><span>Modelos terminados</span><strong>${modelosTerminados} de ${modelosTotal}</strong></div>
                <div class="progreso-barra" role="progressbar" aria-valuenow="${progreso}" aria-valuemin="0" aria-valuemax="100"
                    aria-label="Modelos terminados"><div style="width:${progreso}%"></div></div>
            </div>
            <h2>Elige un modelo</h2>
            <div class="modelos">${modelos.map((m) => `
                <button class="modelo ${m.estado === TERMINADO ? "listo" : m.guardados ? "proceso" : ""}" data-modelo="${esc(m.modelo)}" type="button">
                    ${foto(m.productos[0].producto)}
                    <strong>${esc(m.modelo)}</strong>
                    <small>${m.estado === TERMINADO ? `${icono("check")} Terminado` : m.guardados ? `${m.guardados} de ${m.total} enviados` : `${m.total} por contar`}</small>
                    <span class="avance"><span style="width:${(m.guardados / m.total) * 100}%"></span></span>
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
                    <em class="${p.cantidad === null ? "" : "tiene"}">${p.cantidad === null ? "Falta" : pares(p.cantidad)}</em>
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
        <div class="progreso">
            <h1>${esc(nombre)}</h1>
            <div class="progreso-barra"><div id="avance"></div></div>
            <p class="contador" id="contador"></p>
        </div>
        <p class="ayuda">Escribe cuántos pares tienes en cada talla. Si no tienes, escribe <strong>0</strong>. Puedes enviar uno por uno, o llenar todo y tocar <strong>Finalizar</strong> al final.</p>
        <div id="productos">${[...grupos].map(([producto, tallas]) => `
            <section class="grupo">
                <h2>${foto(producto)}<span>${esc(producto)}</span></h2>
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
        e.target.closest(".fila").classList.remove("falta");
        actualizarContador();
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
// Lo que se ve escrito en la casilla, esté enviado o no
const escrito = (p) => filaDe(p.id).querySelector("input").value;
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
    const faltan = productos.filter((p) => escrito(p) === "").length;
    const sinEnviar = productos.length - enviados - faltan;
    $("avance").style.width = `${((productos.length - faltan) / productos.length) * 100}%`;
    $("contador").textContent = [`${productos.length - faltan} de ${productos.length} llenos`,
        sinEnviar && `${sinEnviar} sin enviar`, faltan ? `Faltan ${faltan}` : "Ya puedes finalizar"].filter(Boolean).join(" · ");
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
        <p>Escribe la cantidad de estas tallas para poder finalizar. Si no tienes, escribe <strong>0</strong>.</p>
        <ul class="faltantes">${faltantes.map((p) => `<li>${esc(p.producto)} · Talla <strong>${esc(p.talla)}</strong></li>`).join("")}</ul>`,
    [{ texto: "Ir al primero que falta", valor: "ir" }]);
    irAlProducto(faltantes[0].id);
}

async function finalizarModelo() {
    const { productos } = obtenerModelo();
    const faltantes = productos.filter((p) => escrito(p) === "");
    if (faltantes.length) return mostrarFaltantes(faltantes);
    const cantidades = productos.filter((p) => !estaEnviado(p)).map((p) => ({ id: p.id, cantidad: escrito(p) }));

    const r = await preguntar(`<h2>¿Seguro que quieres finalizar ${esc(modeloActual)}?</h2>
        ${cantidades.length ? `<p>Se ${cantidades.length === 1 ? "enviará <strong>1 cantidad</strong> que escribiste" : `enviarán <strong>${cantidades.length} cantidades</strong> que escribiste`} y aún no habías enviado.</p>` : ""}
        <p>Después de finalizar <strong>ya no podrás cambiar</strong> las cantidades de este modelo.</p>
        <p class="donde">${icono("pin")}<span><strong>${esc(visita.pdv)}</strong><br>${lugar()}</span></p>`,
        [{ texto: cantidades.length ? "Sí, enviar y finalizar" : "Sí, finalizar", valor: "si", clase: "verde" }, { texto: "No, seguir revisando", valor: "", clase: "claro" }]);
    if (r !== "si") return;

    try {
        const datos = await conCarga("Guardando todo, no cierres la página…",
            () => api("POST", `/inventario/${inventario.tipo}/${cedula}/finalizar`, { modelo: modeloActual, cantidades }));
        for (const c of cantidades) productos.find((p) => p.id === c.id).cantidad = Number(c.cantidad);
        borradores.clear();
        editando.clear();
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
            <div class="icono ok">${icono("check")}</div>
            <h1>¡Terminaste el inventario ${inventario.tipo}!</h1>
            <p>Todo quedó guardado, <strong>${esc(visita.nombre)}</strong>.</p>
            <p class="donde">${icono("pin")}<span><strong>${esc(visita.pdv)}</strong><br>${lugar()}</span></p>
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
