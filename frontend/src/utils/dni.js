/**
 * Identificador provisional: lo asigna el backend a un jugador inscripto sin DNI (9 dígitos que empiezan con 9,
 * rango reservado que no se cruza con DNI reales). No es un documento: se muestra distinto y se puede reemplazar
 * por el DNI real editando al jugador.
 */
export const esDniProvisional = (dni) => /^9\d{8}$/.test(String(dni ?? ''));

/** Texto para listados: «DNI 30111222» o «ID provisional 912345678». */
export const etiquetaDni = (dni) => (esDniProvisional(dni) ? `ID provisional ${dni}` : `DNI ${dni}`);
