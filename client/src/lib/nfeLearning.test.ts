import { describe, it, expect } from 'vitest';
import { learnRules } from './nfeLearning';
import { parseSpedStockLines, type TakeatNfeDetailParsed } from './takeatApi';

const brfSped = `|C100|0|1|754398|55|00|1|6538233|31261101838723044337550010065382331666245648|30112026|30112026|842,82|
|C170|1|560221||7,1000|@{560221}@|143,78||0|060|1101||135,26|
|C170|2|510207||24,0000|@{510207}@|361,92||0|060|1101||0,00|
|C170|3|520793||2,0000|@{520793}@|337,12||0|060|1101||0,00|
|C190|060|1101|18,00|143,78|`;

const brf = (key: string, issuedAt: string, sped = brfSped): TakeatNfeDetailParsed => ({
  id: key, restaurantId: '40695', accessKey: key, issuedAt, supplierName: 'BRF S.A.', supplierDocument: '01838723044337',
  totalAmount: 842.82,
  lines: [
    { lineNumber: '1', takeatSku: '500779', productName: 'PRESUNTO COZ S/ CAPA GORDURA FS', unit: 'CX', rawUnit: 'CX', quantity: 1, totalPrice: 143.78 },
    { lineNumber: '2', takeatSku: '614068', productName: 'FPB012 FILEZINHO FGO BDJ 1KG CX 12KG', unit: 'CX', rawUnit: 'CX', quantity: 2, totalPrice: 361.92 },
    { lineNumber: '3', takeatSku: '176366', productName: 'PRESUNTO TIPO PARMA FAT SPECIALE', unit: 'CX', rawUnit: 'CX', quantity: 1, totalPrice: 337.12 }
  ],
  stockLines: parseSpedStockLines(sped)
});

describe('Aprendizado de regras pelo histórico da Takeat', () => {
  it('lê o C170 do SPED (insumo, quantidade no estoque e valor)', () => {
    expect(parseSpedStockLines(brfSped)).toEqual([
      { itemNumber: '1', takeatInputId: 560221, stockQuantity: 7.1, value: 143.78 },
      { itemNumber: '2', takeatInputId: 510207, stockQuantity: 24, value: 361.92 },
      { itemNumber: '3', takeatInputId: 520793, stockQuantity: 2, value: 337.12 }
    ]);
    expect(parseSpedStockLines('|C170|1|1096423||1.234,5000|x|10,00|')[0].stockQuantity).toBe(1234.5);
  });

  it('calcula insumo e fator por fornecedor + código do item (NF da BRF)', () => {
    const rules = learnRules([brf('k1', '2026-11-30')]);
    const byCode = Object.fromEntries(rules.map((r) => [r.supplierItemCode, r]));
    expect(byCode['500779']).toMatchObject({ takeatInputId: 560221, conversionFactor: 7.1, conflicting: false });
    expect(byCode['614068']).toMatchObject({ takeatInputId: 510207, conversionFactor: 12 });
    expect(byCode['176366']).toMatchObject({ takeatInputId: 520793, conversionFactor: 2, nfeUnit: 'CX' });
  });

  it('usa o insumo mais frequente e marca conflito quando o item caiu em insumos diferentes', () => {
    const other = brfSped.replace('|C170|1|560221||7,1000|', '|C170|1|999999||7,1000|');
    const rules = learnRules([brf('k1', '2026-10-01'), brf('k2', '2026-10-15'), brf('k3', '2026-11-30', other)]);
    const presunto = rules.find((r) => r.supplierItemCode === '500779')!;
    expect(presunto.takeatInputId).toBe(560221);
    expect(presunto.samples).toBe(3);
    expect(presunto.conflicting).toBe(true);
    expect(presunto.alternatives).toEqual([{ takeatInputId: 999999, conversionFactor: 7.1, samples: 1 }]);
  });

  it('ignora NFs ainda não confirmadas (sem C170)', () => {
    expect(learnRules([{ ...brf('k1', '2026-11-30'), stockLines: [] }])).toEqual([]);
  });
});
