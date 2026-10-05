import { describe, expect, it } from 'vitest';
import type { WeeklyOrderSelectionItem } from '../types';
import {
  buildPendingWeeklyListText,
  escapeHtml,
  formatTodayBrazilianDate,
  sortPendingWeeklyItems
} from './storage';

describe('Pendências de Compra - Ordenação, Formatação e Impressão', () => {
  it('formata data brasileira no padrão DD/MM/AAAA', () => {
    const fixedDate = new Date(2026, 9, 5); // 05/10/2026 (outubro é mês 9 em 0-index)
    expect(formatTodayBrazilianDate(fixedDate)).toBe('05/10/2026');
  });

  it('agrupa e ordena alfabeticamente por categoria e dentro da categoria por produto', () => {
    const items: WeeklyOrderSelectionItem[] = [
      {
        productId: 'p1',
        productName: 'Detergente Neutro',
        category: 'Limpeza',
        unit: 'UN',
        desiredQuantity: 5
      },
      {
        productId: 'p2',
        productName: 'Suco de Uva 1L',
        category: 'Bebidas',
        unit: 'UN',
        desiredQuantity: 10
      },
      {
        productId: 'p3',
        productName: 'Água Mineral 500ml',
        category: 'Bebidas',
        unit: 'FD',
        desiredQuantity: 2
      },
      {
        productId: 'p4',
        productName: 'Chocolate Meio Amargo',
        category: 'Chocolates',
        unit: 'KG',
        desiredQuantity: 3
      },
      {
        productId: 'p5',
        productName: 'Água Sanitária 2L',
        category: 'Limpeza',
        unit: 'UN',
        desiredQuantity: 4
      }
    ];

    const sorted = sortPendingWeeklyItems(items);

    // Categorias em ordem alfabética: Bebidas, Chocolates, Limpeza
    expect(sorted.map((item) => `${item.category} -> ${item.productName}`)).toEqual([
      'Bebidas -> Água Mineral 500ml',
      'Bebidas -> Suco de Uva 1L',
      'Chocolates -> Chocolate Meio Amargo',
      'Limpeza -> Água Sanitária 2L',
      'Limpeza -> Detergente Neutro'
    ]);
  });

  it('gera texto com Produto antes de Categoria e data do dia atual em DD/MM/AAAA', () => {
    const items: WeeklyOrderSelectionItem[] = [
      {
        productId: 'p1',
        productName: 'Queijo Mussarela',
        category: 'Laticínios',
        unit: 'KG',
        desiredQuantity: 12,
        requestedAt: '2026-10-04T12:00:00.000Z'
      },
      {
        productId: 'p2',
        productName: 'Café Torrado',
        category: 'Bebidas',
        unit: 'PCT',
        desiredQuantity: 6
      }
    ];

    const text = buildPendingWeeklyListText(items, '05/10/2026');

    expect(text).toContain('PENDÊNCIAS DE COMPRA - 05/10/2026');
    expect(text).toContain('Produto | Categoria | Quantidade | Solicitado em');
    expect(text).toContain('• Café Torrado | Bebidas | 6 PCT | não informada');
    expect(text).toContain('• Queijo Mussarela | Laticínios | 12 KG | 04/10/2026');
  });

  it('escapa corretamente caracteres especiais para HTML de impressão', () => {
    expect(escapeHtml('<script>alert("teste" & \'1\')</script>')).toBe(
      '&lt;script&gt;alert(&quot;teste&quot; &amp; &#039;1&#039;)&lt;/script&gt;'
    );
  });
});
