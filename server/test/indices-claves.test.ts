import assert from 'node:assert/strict';
import { test } from 'node:test';
import { db } from '../src/core/db';

/** Columnas que apuntan a otra tabla y no encabezan ningún índice completo (ni la clave). */
function clavesSinIndice(): string[] {
  const nombres = (sql: string): string[] => (db.prepare(sql).all() as { name: string }[]).map((r) => r.name);
  const sinIndice: string[] = [];
  for (const tabla of nombres("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")) {
    const primeras = new Set(
      (db.pragma(`index_list(${tabla})`) as { name: string; partial: number }[])
        // Un índice parcial (con WHERE) no sirve para el ON DELETE.
        .filter((i) => !i.partial)
        .map((i) => (db.pragma(`index_info(${i.name})`) as { name: string }[])[0]?.name),
    );
    for (const c of db.pragma(`table_info(${tabla})`) as { name: string; pk: number }[]) if (c.pk === 1) primeras.add(c.name);
    for (const f of db.pragma(`foreign_key_list(${tabla})`) as { from: string }[]) {
      if (!primeras.has(f.from)) sinIndice.push(`${tabla}.${f.from}`);
    }
  }
  return sinIndice;
}

test('toda columna que apunta a otra tabla tiene índice', () => {
  assert.deepEqual(clavesSinIndice(), []);
});
