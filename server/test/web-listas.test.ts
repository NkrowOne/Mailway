import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { coincide, normalizar } from '../../web/src/lib/busqueda';
import {
  alPulsar,
  leerOrden,
  opcionActual,
  opcionesDeOrden,
  ordenarPor,
  sentidoDe,
  textoDeOrden,
  type Columna,
} from '../../web/src/lib/orden';

interface Fila {
  buzon: string;
  uso: number | null;
}
const COLUMNAS: readonly Columna<Fila>[] = [
  { clave: 'buzon', texto: 'Buzón', tipo: 'texto', valor: (f) => f.buzon },
  { clave: 'uso', texto: 'Ocupación', tipo: 'numero', valor: (f) => f.uso },
];
const FILAS: Fila[] = [
  { buzon: 'óptica10', uso: 5 },
  { buzon: 'zapatería', uso: null },
  { buzon: 'Óptica9', uso: 20 },
  { buzon: 'academia', uso: 5 },
];
const buzones = (pedido: string) => ordenarPor(FILAS, leerOrden(pedido, COLUMNAS, 'uso')).map((f) => f.buzon);

test('los textos se ordenan sin fijarse en tildes ni mayúsculas, y los números de dentro como números', () => {
  assert.deepEqual(buzones('buzon'), ['academia', 'Óptica9', 'óptica10', 'zapatería']);
  assert.deepEqual(buzones('-buzon'), ['zapatería', 'óptica10', 'Óptica9', 'academia']);
});

test('lo que no tiene valor va al final en los dos sentidos, y los empates no se mueven', () => {
  assert.deepEqual(buzones('uso'), ['Óptica9', 'óptica10', 'academia', 'zapatería']);
  assert.deepEqual(buzones('-uso'), ['óptica10', 'academia', 'Óptica9', 'zapatería']);
});

test('un orden que no existe en la lista se ignora, y el inicial no se escribe en la dirección', () => {
  assert.equal(opcionActual(leerOrden('inventado', COLUMNAS, 'uso')), 'uso');
  assert.equal(leerOrden('uso', COLUMNAS, 'uso').valor, '');
  assert.equal(leerOrden('-uso', COLUMNAS, 'uso').valor, '-uso');
});

test('pulsar una columna la ordena, y volver a pulsarla invierte el sentido', () => {
  const inicial = leerOrden('', COLUMNAS, 'uso');
  assert.equal(alPulsar(inicial, 'buzon'), 'buzon');
  assert.equal(alPulsar(inicial, 'uso'), '-uso');
  assert.equal(sentidoDe(inicial, 'uso'), 'desc');
  assert.equal(sentidoDe(inicial, 'buzon'), null);
  assert.equal(textoDeOrden(inicial, '-uso'), 'Ocupación: de menor a mayor');
  assert.equal(opcionesDeOrden(inicial).length, 4);
});

test('la búsqueda admite varias palabras, en cualquier orden y sin tildes', () => {
  assert.equal(normalizar('  GARCÍA '), 'garcia');
  assert.ok(coincide(['info@optica.example', 'Óptica García'], 'garcia info'));
  assert.ok(!coincide(['info@optica.example', null], 'garcia'));
  assert.ok(coincide([], '   '));
});

test('las listas de la gestión usan la barra y la cabecera comunes', () => {
  for (const f of ['Buzones', 'Alias', 'Dominios', 'Formularios', 'admin/Clientes']) {
    const codigo = readFileSync(path.join(__dirname, `../../web/src/pages/${f}.tsx`), 'utf8');
    for (const pieza of ['<BarraLista', '<Buscador', '<SelectorOrden', '<ColumnaOrden']) {
      assert.ok(codigo.includes(pieza), `${f} no usa ${pieza}`);
    }
  }
});
