# Nombre personalizado de categorías (torneos relámpago)

Permite mostrar una categoría con otro nombre **solo dentro de un torneo** (ej. 8va → "SUMA 15").
Es solo visual: `categoria_id` sigue siendo el del catálogo y las parejas, zonas, partidos, llave, resultados y ranking no cambian.

## Modalidades
Aplica a las modalidades con `relampago: true` en `formatoPartido.FORMATOS`:
- `relampago`
- `relampago_rr`
- `zona_unica`

En `tradicional` el nombre se ignora y se limpia. Pasar un torneo relámpago a tradicional vuelve a mostrar los nombres originales.

## Base de datos (migración 079)
- Columna nueva: `torneo_categorias.nombre_personalizado VARCHAR(30) NULL`.
- `NULL` muestra el nombre del catálogo.
- La columna se guarda en todas las divisiones (géneros) de esa categoría en ese torneo.
- `padel_categorias` (el catálogo) no se modifica.
- **Rollback:** `npx sequelize-cli db:migrate:undo` quita la columna; los torneos vuelven a mostrar el nombre original.

## API
`POST /torneos` y `PUT /torneos/:id` aceptan:

```json
{ "nombres_categorias": { "8": "SUMA 15", "7": "" } }
```

- `""` o `null` restaura el nombre original.
- Escribir el nombre del catálogo (ej. "8va") equivale a no personalizar.

**Validaciones**
- Recorta y colapsa los espacios.
- Hasta 30 caracteres.
- Solo letras, números y signos básicos; sin `<` `>` ni caracteres de control.
- La categoría tiene que pertenecer al torneo (si no, 400).

**Permisos:** los mismos que para editar el torneo (multi-tenant: otro complejo recibe 404).

**Auditoría:** cada cambio queda en el log como `[torneos] torneo X · nombres de categoría: 8va → SUMA 15 · <usuario>`.

**Respuestas:** cada división de `categorias[]` trae:
- `nombre` ("SUMA 15 Masculino");
- `categoria_nombre` ("SUMA 15");
- `categoria_original` ("8va");
- `nombre_personalizado`.

Se usa en el panel, la API pública, el portal del jugador, el fixture y la grilla.

## Código
**Backend**
- `services/torneos/divisiones.js`: `nombreDe(tc)`, `categoriaNombreDe(tc)`, `normalizarNombre`.
- `controllers/torneosController.js`: `validarNombres` y `guardarNombres`.
- `services/torneos/grillaService.js`.

**Frontend**
- `CategoriasSelect.jsx`: el componente `NombresCategorias`, con lápiz, Guardar, Cancelar y Restaurar.
- `TorneoForm.jsx`.
- `utils/torneos.js`: `catNombreTorneo` y `catsTexto`.

## Tests
`npm run test:torneos:nombres`
