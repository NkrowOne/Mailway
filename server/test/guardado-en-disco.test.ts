import assert from 'node:assert/strict';
import { test } from 'node:test';
import type Database from 'better-sqlite3';
import { db } from '../src/core/db';
import { dbTrafico } from '../src/core/dbtrafico';

/**
 * Con `NORMAL`, el de fábrica, SQLite no espera al disco al guardar. Reproducido
 * copiando un ext4 justo después de crear un buzón: tras el «corte» no estaba.
 */
test('lo que el panel confirma sobrevive a un corte de luz', () => {
  const COMPLETO = 2;
  const modo = (base: Database.Database) => [base.pragma('journal_mode', { simple: true }), base.pragma('synchronous', { simple: true })];
  assert.deepEqual(modo(db), ['wal', COMPLETO]);
  assert.deepEqual(modo(dbTrafico), ['wal', COMPLETO]);
});
