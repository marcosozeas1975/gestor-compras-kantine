import { describe, it, expect } from 'vitest';
import { selectAllPaged } from './cloudDatabase';

/** Cliente falso que imita o PostgREST: no máximo `cap` linhas por consulta. */
function fakeClient(total: number, cap = 1000, failOrder = false) {
  const rows = Array.from({ length: total }, (_, i) => ({ id: `r${String(i).padStart(5, '0')}` }));
  return {
    from: () => {
      let ordered = false;
      const q: any = {
        select: () => q,
        order: () => { ordered = true; return q; },
        range: async (from: number, to: number) => {
          if (failOrder && ordered) return { data: null, error: { message: 'column "id" does not exist' } };
          const end = Math.min(to, from + cap - 1);
          return { data: rows.slice(from, end + 1), error: null };
        }
      };
      return q;
    }
  } as any;
}

describe('Leitura paginada do Supabase', () => {
  it('lê todas as linhas mesmo acima do limite de 1000 por consulta', async () => {
    const out = await selectAllPaged(fakeClient(7365), 'quote_request_items');
    expect(out).toHaveLength(7365);
    expect(new Set(out.map((r: any) => r.id)).size).toBe(7365);
  });

  it('funciona com tabela pequena e com tabela sem coluna id', async () => {
    expect(await selectAllPaged(fakeClient(12), 'x')).toHaveLength(12);
    expect(await selectAllPaged(fakeClient(2500, 1000, true), 'x')).toHaveLength(2500);
  });
});
