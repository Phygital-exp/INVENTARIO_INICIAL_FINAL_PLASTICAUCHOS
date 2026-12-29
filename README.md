# Proxy inventario Plasticauchos

Back del inventario inicial y final. Guarda el token fuera de la web y aplica todas las reglas.

| Ruta | Qué hace |
|---|---|
| `GET /` | Healthcheck |
| `GET /api/ingreso/:cedula` | Valida el ingreso de hoy y dice qué inventarios están disponibles |
| `GET /api/inventario/:tipo/:cedula` | Modelos y productos del punto, con lo ya guardado |
| `PUT /api/inventario/:tipo/:cedula/cantidad` | Guarda o edita una cantidad: `{ "id", "cantidad" }` |
| `POST /api/inventario/:tipo/:cedula/finalizar` | Cierra un modelo: `{ "modelo" }` |

`:tipo` es `inicial` o `final`. Los errores responden `{ codigo, error }`, con el mensaje listo para mostrar.

## Reglas

- Hay que tener ingreso registrado hoy (hora de Colombia) y no haber marcado salida.
- El inventario es de cada persona, por punto de venta y día.
- Un modelo solo se finaliza con todas sus cantidades (0 es válido) y después no se edita.
- El final exige el inicial terminado. Uno terminado no se repite.

## Railway

1. Crear un servicio desde este repositorio y elegir la rama `Proxy`.
2. Agregar las variables `API_TOKEN` y `ALLOWED_ORIGINS` (ver `.env.example`).
3. Generar un dominio público en Settings → Networking.
4. Usar una sola réplica: el orden de los envíos se controla en memoria.

## Pruebas

`npm test` usa una base simulada; no toca la real.
