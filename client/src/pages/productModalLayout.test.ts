import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const homeSource = readFileSync(new URL('../pages/Home.tsx', import.meta.url), 'utf8');

describe('modal de novo produto', () => {
  it('mantém o modal limitado à viewport e o conteúdo rolável', () => {
    expect(homeSource).toContain('max-h-[calc(100vh-1rem)] overflow-hidden flex flex-col');
    expect(homeSource).toContain('min-h-0 flex-1 overflow-y-auto overscroll-contain');
  });

  it('limita a lista extensa de fornecedores e mantém as ações fora da rolagem', () => {
    const supplierList = 'max-h-[min(38vh,280px)] overflow-y-auto overscroll-contain';
    const footer = 'shrink-0 border-t border-slate-100 bg-background pt-3 mt-3';

    expect(homeSource).toContain(supplierList);
    expect(homeSource).toContain(footer);
    expect(homeSource.indexOf(supplierList)).toBeLessThan(homeSource.indexOf(footer));
  });
});
