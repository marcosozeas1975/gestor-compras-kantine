import { describe, it, expect } from 'vitest';
import {
  applyRulesToLines,
  compareOrderWithInvoice,
  findSupplierByDocument,
  launchReadiness,
  lineItemKey,
  openOrdersForSupplier,
  suggestInputs,
  type SupplierItemRule
} from './nfeLaunch';
import type { TakeatNfeLineParsed } from './takeatApi';
import type { PurchaseOrderRecord, Supplier } from '../types';

const baconLine: TakeatNfeLineParsed = {
  lineNumber: '1',
  takeatSku: '202',
  productName: 'BACON SEARA FRAMB',
  unit: 'KG',
  rawUnit: 'KG',
  quantity: 15.146,
  unitPrice: 35.899908,
  totalPrice: 562.24
};

const mussarelaLine: TakeatNfeLineParsed = {
  lineNumber: '2',
  takeatSku: 'M-10',
  productName: 'MUSSARELA CX 10KG',
  unit: 'CX',
  rawUnit: 'CX',
  quantity: 2,
  totalPrice: 600
};

const rule = (over: Partial<SupplierItemRule>): SupplierItemRule => ({
  id: 'r1',
  supplierId: 'sup_indi',
  restaurantId: '40695',
  supplierItemCode: '202',
  conversionFactor: 1,
  ...over
});

describe('Regras de lançamento de NF-e', () => {
  it('usa o código do fornecedor como chave e cai na descrição quando não há código', () => {
    expect(lineItemKey(baconLine)).toBe('202');
    expect(lineItemKey({ productName: '  Açúcar   Cristal ' })).toBe('DESC:ACUCAR CRISTAL');
  });

  it('converte quantidade e custo pelo fator da regra', () => {
    const [l] = applyRulesToLines([mussarelaLine], [
      rule({ supplierItemCode: 'M-10', nfeUnit: 'CX', takeatInputName: 'MUÇARELA *', takeatUnit: 'KG', conversionFactor: 10 })
    ]);
    expect(l.status).toBe('ready');
    expect(l.stockQuantity).toBe(20);
    expect(l.stockUnit).toBe('KG');
    expect(l.stockUnitCost).toBe(30);
  });

  it('marca item sem regra, regra incompleta e unidade diferente da regra', () => {
    const lines = applyRulesToLines([baconLine, mussarelaLine], [
      rule({ supplierItemCode: 'M-10', nfeUnit: 'UN', takeatInputName: 'MUÇARELA *', conversionFactor: 10 })
    ]);
    expect(lines[0].status).toBe('needs_rule');
    expect(lines[1].status).toBe('unit_changed');
    const incomplete = applyRulesToLines([baconLine], [rule({ takeatInputName: '' })]);
    expect(incomplete[0].status).toBe('incomplete_rule');
    expect(launchReadiness(lines)).toEqual({ ready: 0, pending: 2, allReady: false });
  });

  it('reconhece o fornecedor pelo CNPJ com ou sem pontuação', () => {
    const suppliers = [{ id: 'sup_indi', name: 'INDI', taxDocument: '13.449.676/0002-90' }] as Supplier[];
    expect(findSupplierByDocument(suppliers, '13449676000290')?.id).toBe('sup_indi');
    expect(findSupplierByDocument(suppliers, '')).toBeUndefined();
  });

  it('lista só pedidos ativos aguardando recebimento do fornecedor', () => {
    const base = { recordedAt: '', weekLabel: '', totalAmount: 0, items: [] };
    const orders = [
      { ...base, id: 'a', orderDate: '2026-11-20', supplierId: 's', receiptStatus: 'pending' },
      { ...base, id: 'b', orderDate: '2026-11-25', supplierId: 's', receiptStatus: 'partially_received' },
      { ...base, id: 'c', orderDate: '2026-11-26', supplierId: 's', receiptStatus: 'received' },
      { ...base, id: 'd', orderDate: '2026-11-27', supplierId: 's', receiptStatus: 'pending', orderStatus: 'cancelled' },
      { ...base, id: 'e', orderDate: '2026-11-27', supplierId: 'x', receiptStatus: 'pending' }
    ] as PurchaseOrderRecord[];
    expect(openOrdersForSupplier(orders, 's').map((o) => o.id)).toEqual(['b', 'a']);
  });

  it('compara pedido e NF pelos produtos ligados nas regras', () => {
    const order = {
      id: 'o1', orderDate: '2026-11-25', recordedAt: '', weekLabel: '', totalAmount: 0, supplierId: 'sup_indi',
      items: [
        { productId: 'p_bacon', productName: 'Bacon', unit: 'KG', quantityBought: 15, supplierId: 'sup_indi' },
        { productId: 'p_ovo', productName: 'Ovo', unit: 'UN', quantityBought: 30, supplierId: 'sup_indi' }
      ]
    } as unknown as PurchaseOrderRecord;
    const launch = applyRulesToLines([baconLine, mussarelaLine], [
      rule({ productId: 'p_bacon', takeatInputName: 'BACON FATIADO *' }),
      rule({ id: 'r2', supplierItemCode: 'M-10', productId: 'p_mus', takeatInputName: 'MUÇARELA *', conversionFactor: 10 })
    ]);
    const rows = compareOrderWithInvoice(order, launch);
    expect(rows.find((r) => r.productId === 'p_bacon')?.kind).toBe('quantity_diff');
    expect(rows.find((r) => r.productId === 'p_ovo')?.kind).toBe('not_invoiced');
    expect(rows.find((r) => r.productId === 'p_mus')?.kind).toBe('not_in_order');
  });

  it('sugere insumos pelo nome, priorizando os marcados com *', () => {
    const names = ['BACON FATIADO *', 'BACON EM CUBOS *', 'BACON SEARA FRAMB 1KG', 'ALHO *'];
    const s = suggestInputs('BACON SEARA FRAMB', names);
    expect(s[0]).toBe('BACON SEARA FRAMB 1KG');
    expect(s).toContain('BACON FATIADO *');
    expect(s).not.toContain('ALHO *');
  });
});

import { daysAgoIso } from '../components/NfeLaunchSection';

describe('Período de busca na Takeat', () => {
  it('envia data e hora ISO com fuso de Brasília', () => {
    expect(daysAgoIso(15, new Date('2026-11-30T15:00:00Z'))).toBe('2026-11-15T00:00:00-03:00');
  });
});

import { suggestRuleFromConversions } from './nfeLaunch';

describe('Conversão cadastrada na cotação', () => {
  const names = new Map([['p_choc', 'CHOCOLATE BRANCO'], ['p_leite', 'LEITE CONDENSADO']]);
  const convs = [
    { supplierId: 's', restaurantId: '40695', productId: 'p_choc', supplierUnit: 'CX', conversionFactor: 10, takeatInputName: 'CHOCOLATE BRANCO *', takeatUnit: 'KG' },
    { supplierId: 's', restaurantId: '40695', productId: 'p_leite', supplierUnit: 'CX', conversionFactor: 27, takeatInputName: 'LEITE CONDENSADO *', takeatUnit: 'KG' }
  ];

  it('sugere a regra pelo produto mais parecido e usa o fator quando a unidade bate', () => {
    const s = suggestRuleFromConversions({ lineNumber: '1', productName: 'CHOC BRANCO CHOCOLATE NOBRE 1KG CX10', unit: 'CX', rawUnit: 'CX', quantity: 2 }, convs, names);
    expect(s?.productId).toBe('p_choc');
    expect(s?.conversionFactor).toBe(10);
    expect(s?.takeatUnit).toBe('KG');
  });

  it('usa fator 1 quando a NF já vem na unidade de estoque e pede conferência se a unidade for outra', () => {
    expect(suggestRuleFromConversions({ lineNumber: '1', productName: 'LEITE CONDENSADO ITAMBE', unit: 'KG', rawUnit: 'KG', quantity: 5 }, convs, names)?.conversionFactor).toBe(1);
    const odd = suggestRuleFromConversions({ lineNumber: '1', productName: 'LEITE CONDENSADO ITAMBE', unit: 'UN', rawUnit: 'UN', quantity: 5 }, convs, names);
    expect(odd?.conversionFactor).toBeUndefined();
    expect(odd?.note).toMatch(/confira/);
  });

  it('não sugere nada quando nenhum produto da cotação parece com o item', () => {
    expect(suggestRuleFromConversions({ lineNumber: '1', productName: 'DETERGENTE YPE', unit: 'UN', quantity: 1 }, convs, names)).toBeUndefined();
  });
});

import { parseInputSheetRows } from './nfeLaunch';

describe('Importação da lista de insumos da Takeat', () => {
  it('acha as colunas pelo cabeçalho e ignora linhas vazias e repetidas', () => {
    const rows = [
      ['Relatório de insumos'],
      ['Insumo', 'Unidade', 'Quantidade', 'Categoria'],
      ['AÇUCAR CRISTAL *', 'kg', 1139, 'Despesas: Estoque'],
      ['', '', '', ''],
      ['ALHO *', 'KG', 105, 'Despesas: Estoque'],
      ['ALHO *', 'KG', 3, 'Despesas: Estoque']
    ];
    expect(parseInputSheetRows(rows)).toEqual([
      { name: 'AÇUCAR CRISTAL *', unit: 'KG', category: 'Despesas: Estoque' },
      { name: 'ALHO *', unit: 'KG', category: 'Despesas: Estoque' }
    ]);
  });

  it('devolve vazio quando não encontra a coluna de nome', () => {
    expect(parseInputSheetRows([['a', 'b'], [1, 2]])).toEqual([]);
  });
});
