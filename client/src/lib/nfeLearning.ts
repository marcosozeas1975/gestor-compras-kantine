// Aprende regras de conversão a partir das NFs já confirmadas na Takeat.
// Na confirmação, a Takeat grava no SPED (registro C170) o insumo usado em
// cada item e a quantidade que entrou no estoque. Comparando com a NF:
//   fator = quantidade no estoque ÷ quantidade na NF.

import { lineItemKey, onlyDigits } from './nfeLaunch';
import type { TakeatNfeDetailParsed } from './takeatApi';

export interface LearnedRule {
  supplierDocument: string;
  supplierName: string;
  supplierItemCode: string;
  supplierItemDescription: string;
  nfeUnit?: string;
  takeatInputId: number;
  conversionFactor: number;
  samples: number;
  /** Mesmo item caiu em insumos diferentes ou com fatores muito diferentes. */
  conflicting: boolean;
  alternatives: Array<{ takeatInputId: number; conversionFactor: number; samples: number }>;
  lastInvoiceKey: string;
  lastSeenAt: string;
}

interface Sample {
  inputId: number;
  factor: number;
  description: string;
  unit?: string;
  supplierName: string;
  invoiceKey: string;
  issuedAt: string;
}

function median(values: number[]): number {
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;

/** Pareia itens da NF com as linhas C170 pelo número do item. */
export function samplesFromInvoice(detail: TakeatNfeDetailParsed): Array<Sample & { document: string; code: string }> {
  const document = onlyDigits(detail.supplierDocument);
  if (!document || !detail.stockLines?.length) return [];
  const byItem = new Map(detail.stockLines.map((s) => [String(Number(s.itemNumber)), s]));
  const out: Array<Sample & { document: string; code: string }> = [];
  for (const line of detail.lines) {
    const stock = byItem.get(String(Number(line.lineNumber)));
    if (!stock || !(line.quantity > 0)) continue;
    out.push({
      document,
      code: lineItemKey(line),
      inputId: stock.takeatInputId,
      factor: stock.stockQuantity / line.quantity,
      description: line.productName,
      unit: line.rawUnit || line.unit,
      supplierName: detail.supplierName,
      invoiceKey: detail.accessKey,
      issuedAt: detail.issuedAt
    });
  }
  return out;
}

/** Agrega as amostras por fornecedor + item e escolhe o insumo mais usado. */
export function learnRules(details: TakeatNfeDetailParsed[]): LearnedRule[] {
  const groups = new Map<string, Array<Sample & { document: string; code: string }>>();
  for (const d of details) {
    for (const s of samplesFromInvoice(d)) {
      const key = `${s.document}|${s.code}`;
      const list = groups.get(key) || [];
      list.push(s);
      groups.set(key, list);
    }
  }
  const rules: LearnedRule[] = [];
  groups.forEach((samples) => {
    samples.sort((a, b) => b.issuedAt.localeCompare(a.issuedAt));
    const byInput = new Map<number, number[]>();
    for (const s of samples) byInput.set(s.inputId, [...(byInput.get(s.inputId) || []), s.factor]);
    const ranked = Array.from(byInput.entries())
      .map(([takeatInputId, factors]) => ({ takeatInputId, conversionFactor: round(median(factors)), samples: factors.length, factors }))
      .sort((a, b) => b.samples - a.samples || 0);
    // Empate: vale o insumo da NF mais recente.
    const latestInput = samples[0].inputId;
    const top = ranked.filter((r) => r.samples === ranked[0].samples);
    const best = top.find((r) => r.takeatInputId === latestInput) || top[0];
    const spread = best.factors.some((f) => Math.abs(f - best.conversionFactor) / best.conversionFactor > 0.05);
    const latest = samples[0];
    rules.push({
      supplierDocument: latest.document,
      supplierName: latest.supplierName,
      supplierItemCode: latest.code,
      supplierItemDescription: latest.description,
      nfeUnit: latest.unit,
      takeatInputId: best.takeatInputId,
      conversionFactor: best.conversionFactor,
      samples: samples.length,
      conflicting: ranked.length > 1 || spread,
      alternatives: ranked.filter((r) => r !== best).map(({ takeatInputId, conversionFactor, samples: n }) => ({ takeatInputId, conversionFactor, samples: n })),
      lastInvoiceKey: latest.invoiceKey,
      lastSeenAt: latest.issuedAt
    });
  });
  return rules;
}
