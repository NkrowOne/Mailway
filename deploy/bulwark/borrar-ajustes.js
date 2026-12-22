/*
 * Elimina los ajustes que Bulwark guarda de buzones ya eliminados.
 *
 * Lo ejecuta «deploy/copias.sh almacen preparar» dentro del contenedor de
 * Bulwark (node -e), con la lista del panel por la entrada estándar:
 *   {"borrados":[{"nombre":"ana@ejemplo.es","borradoAt":1700000000000,"reutilizado":false}]}
 *
 * Bulwark no guarda el nombre: el fichero se llama como la huella de
 * «usuario:servidor», con el usuario tal como se escribió al acceder. Se prueban
 * las formas habituales (minúsculas, primera letra en mayúscula y todo en
 * mayúsculas). Si otro buzón usa hoy la misma dirección, solo se elimina lo que
 * no se ha modificado desde que se eliminó el anterior.
 */
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const carpeta = process.env.SETTINGS_DATA_DIR || '/app/data/settings';
const servidor = process.env.JMAP_SERVER_URL;
const huella = (texto) => createHash('sha256').update(texto).digest('hex');

if (!servidor) {
  console.error('Bulwark no tiene JMAP_SERVER_URL: no se pueden calcular los nombres de sus ficheros.');
  process.exit(1);
}
const sinBarra = servidor.replace(/\/+$/, '');

function ficheros(nombre) {
  const usuarios = new Set([nombre, nombre[0].toUpperCase() + nombre.slice(1), nombre.toUpperCase()]);
  const lista = [path.join('account-archives', `${huella(JSON.stringify([nombre, sinBarra]))}.json`)];
  for (const usuario of usuarios) {
    for (const url of [sinBarra, `${sinBarra}/`]) lista.push(`${huella(`${usuario}:${url}`)}.enc`);
  }
  return lista;
}

let eliminados = 0;
for (const { nombre, borradoAt, reutilizado } of JSON.parse(fs.readFileSync(0, 'utf8')).borrados) {
  for (const fichero of ficheros(nombre)) {
    const ruta = path.join(carpeta, fichero);
    const datos = fs.statSync(ruta, { throwIfNoEntry: false });
    if (!datos || (reutilizado && datos.mtimeMs > borradoAt)) continue;
    fs.rmSync(ruta);
    eliminados += 1;
  }
}
console.log(`OK: ${eliminados}`);
