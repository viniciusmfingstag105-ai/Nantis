import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestDatabase } from '../src/test-db.js';
import type { TestDatabase } from '../src/test-db.js';

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Milissegundos Unix gravados nos primeiros 48 bits de um UUID v7. */
const timestampOf = (uuid: string) => Number.parseInt(uuid.replaceAll('-', '').slice(0, 12), 16);

describe('app.uuid_generate_v7()', () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await createTestDatabase();
  });

  afterAll(async () => {
    await db.close();
  });

  it('gera UUID versão 7 com a variante RFC 9562', async () => {
    const [row] = await db.query<{ id: string }>('select app.uuid_generate_v7()::text as id');
    expect(row?.id).toMatch(UUID_V7);
  });

  it('os primeiros 48 bits são o horário atual em milissegundos', async () => {
    const before = Date.now();
    const [row] = await db.query<{ id: string }>('select app.uuid_generate_v7()::text as id');
    const after = Date.now();
    const stamp = timestampOf(row?.id ?? '');
    // Tolerância para relógio do banco e do processo (PGlite roda no mesmo processo).
    expect(stamp).toBeGreaterThanOrEqual(before - 1000);
    expect(stamp).toBeLessThanOrEqual(after + 1000);
  });

  it('IDs gerados em milissegundos diferentes ficam em ordem de criação', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const [row] = await db.query<{ id: string }>('select app.uuid_generate_v7()::text as id');
      ids.push(row?.id ?? '');
      await new Promise((resolve) => setTimeout(resolve, 3));
    }
    expect([...ids].sort()).toEqual(ids);
  });

  it('não repete num lote de 10 mil', async () => {
    const [row] = await db.query<{ total: number; distinct: number }>(
      'select count(*)::int as total, count(distinct id)::int as distinct from (select app.uuid_generate_v7() as id from generate_series(1, 10000)) s',
    );
    expect(row).toEqual({ total: 10000, distinct: 10000 });
  });
});
