'use strict';
/**
 * Contador de traslados SIMULADO, solo para las pruebas de la pila
 * (deploy/prueba-stack.py): ocupa el lugar de server/dist/tools/traslado.js en
 * el contenedor que hace de panel. Los abiertos son los que la prueba escriba
 * en el fichero de estado (`traslados`; sin él, ninguno).
 */
const { traslados = 0 } = JSON.parse(
  require('node:fs').readFileSync(process.env.MAILWAY_PRUEBA_ESTADO || '/app/datos/estado.json', 'utf8'),
);
console.log(JSON.stringify({ ok: true, abiertos: traslados, porEstado: traslados ? { pendiente: traslados } : {} }));
