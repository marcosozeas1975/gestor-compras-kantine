// Regras de lançamento de NF-e (Takeat + Hands) — funções puras, sem rede.
//
// Uma regra liga um item da NF de um fornecedor (pelo código do produto do
// fornecedor, "cProd") a um insumo do estoque da Takeat e a um fator de
// conversão: quantidade no estoque = quantidade na NF × fator.
// Ex.: NF traz 2 CX de muçarela; regra diz fator 10 e unidade KG → 20 KG.

import type { PurchaseOrderRecord, Supplier } from '../types';
import type { TakeatNfeLineParsed } from './takeatApi';

export type PaymentKind = 'despesa_financeira' | 'cartao_credito';

export const PAYMENT_KIND_LABELS: Record<PaymentKind, string> = {
  despesa_financeira: 'Despesa financeira',
  cartao_credito: 'Cartão de crédito'
};

/** Códigos de forma de pagamento da NF-e (tag tPag) mais comuns. */
export const NFE_PAYMENT_FORMS: Record<string, string> = {
  '01': 'Dinheiro',
  '02': 'Cheque',
  '03': 'Cartão de crédito',
  '04': 'Cartão de débito',
  '05': 'Crédito loja',
  '15': 'Boleto',
  '16': 'Depósito',
  '17': 'PIX',
  '18': 'Transferência',
  '90': 'Sem pagamento',
  '99': 'Outros'
};

export interface SupplierItemRule {
  id: string;
  supplierId: string;
  restaurantId: string;
  supplierItemCode: string;
  supplierItemDescription?: string;
  nfeUnit?: string;
  productId?: string;
  takeatInputName?: string;
  takeatUnit?: string;
  takeatInputId?: number;
  conversionFactor: number;
  notes?: string;
  updatedByName?: string;
  updatedAt?: string;
}

export interface SupplierFinanceDefaults {
  supplierId: string;
  handsAccount?: string;
  paymentKind?: PaymentKind;
  notes?: string;
}

export type LaunchLineStatus = 'ready' | 'needs_rule' | 'incomplete_rule' | 'unit_changed';

export interface LaunchLine {
  line: TakeatNfeLineParsed;
  /** Chave da regra: código do fornecedor; sem código, a descrição normalizada. */
  itemKey: string;
  rule?: SupplierItemRule;
  status: LaunchLineStatus;
  stockQuantity?: number;
  stockUnit?: string;
  /** Custo por unidade de estoque, já com o fator aplicado. */
  stockUnitCost?: number;
}

export function onlyDigits(value?: string): string {
  return (value || '').replace(/\D/g, '');
}

export function normalizeDescription(text?: string): string {
  return (text || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Código usado para casar o item da NF com a regra do fornecedor. */
export function lineItemKey(line: Pick<TakeatNfeLineParsed, 'takeatSku' | 'productName'>): string {
  const code = (line.takeatSku || '').trim();
  if (code) return code;
  return `DESC:${normalizeDescription(line.productName)}`;
}

export function findSupplierByDocument(suppliers: Supplier[], document?: string): Supplier | undefined {
  const digits = onlyDigits(document);
  if (!digits) return undefined;
  return suppliers.find((supplier) => onlyDigits(supplier.taxDocument) === digits);
}

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/** Aplica as regras do fornecedor às linhas da NF e diz o que falta. */
export function applyRulesToLines(lines: TakeatNfeLineParsed[], rules: SupplierItemRule[]): LaunchLine[] {
  const byKey = new Map(rules.map((rule) => [rule.supplierItemCode, rule]));
  return lines.map((line) => {
    const itemKey = lineItemKey(line);
    const rule = byKey.get(itemKey);
    if (!rule) return { line, itemKey, status: 'needs_rule' };
    if (!rule.takeatInputName || !(rule.conversionFactor > 0)) {
      return { line, itemKey, rule, status: 'incomplete_rule' };
    }
    const stockQuantity = round(line.quantity * rule.conversionFactor, 4);
    const total = line.totalPrice ?? (line.unitPrice !== undefined ? line.unitPrice * line.quantity : undefined);
    const stockUnitCost = total !== undefined && stockQuantity > 0 ? round(total / stockQuantity, 4) : undefined;
    const nfUnit = (line.rawUnit || line.unit || '').toUpperCase();
    const unitChanged = Boolean(rule.nfeUnit && nfUnit && rule.nfeUnit.toUpperCase() !== nfUnit);
    return {
      line,
      itemKey,
      rule,
      status: unitChanged ? 'unit_changed' : 'ready',
      stockQuantity,
      stockUnit: rule.takeatUnit || undefined,
      stockUnitCost
    };
  });
}

export function launchReadiness(launchLines: LaunchLine[]): { ready: number; pending: number; allReady: boolean } {
  const ready = launchLines.filter((l) => l.status === 'ready').length;
  return { ready, pending: launchLines.length - ready, allReady: launchLines.length > 0 && ready === launchLines.length };
}

/** Pedidos ativos do fornecedor que ainda esperam recebimento, mais recentes primeiro. */
export function openOrdersForSupplier(orders: PurchaseOrderRecord[], supplierId?: string): PurchaseOrderRecord[] {
  if (!supplierId) return [];
  return orders
    .filter((order) => order.supplierId === supplierId)
    .filter((order) => order.orderStatus !== 'cancelled')
    .filter((order) => order.source !== 'regularization')
    .filter((order) => order.receiptStatus === 'pending' || order.receiptStatus === 'partially_received')
    .sort((a, b) => (b.orderDate || '').localeCompare(a.orderDate || ''));
}

export interface OrderComparisonRow {
  productId: string;
  productName: string;
  orderedQuantity?: number;
  orderedUnit?: string;
  orderedPrice?: number;
  invoicedQuantity?: number;
  invoicedTotal?: number;
  kind: 'ok' | 'quantity_diff' | 'not_in_order' | 'not_invoiced';
}

/**
 * Compara o pedido com a NF pelos produtos do gestor ligados nas regras.
 * Linhas da NF sem produto ligado não entram na comparação.
 */
export function compareOrderWithInvoice(order: PurchaseOrderRecord, launchLines: LaunchLine[]): OrderComparisonRow[] {
  const invoiced = new Map<string, { quantity: number; total: number; name: string }>();
  for (const l of launchLines) {
    const productId = l.rule?.productId;
    if (!productId) continue;
    const current = invoiced.get(productId) || { quantity: 0, total: 0, name: l.line.productName };
    current.quantity += l.line.quantity;
    current.total += l.line.totalPrice ?? 0;
    invoiced.set(productId, current);
  }
  const rows: OrderComparisonRow[] = [];
  const seen = new Set<string>();
  for (const item of order.items || []) {
    seen.add(item.productId);
    const inv = invoiced.get(item.productId);
    const ordered = item.quantityBought ?? item.quantityRequested;
    let kind: OrderComparisonRow['kind'] = 'ok';
    if (!inv) kind = 'not_invoiced';
    else if (ordered !== undefined && Math.abs(inv.quantity - ordered) > 1e-6) kind = 'quantity_diff';
    rows.push({
      productId: item.productId,
      productName: item.productName,
      orderedQuantity: ordered,
      orderedUnit: item.unit,
      orderedPrice: item.pricePaid,
      invoicedQuantity: inv?.quantity,
      invoicedTotal: inv?.total,
      kind
    });
  }
  invoiced.forEach((inv, productId) => {
    if (seen.has(productId)) return;
    rows.push({ productId, productName: inv.name, invoicedQuantity: inv.quantity, invoicedTotal: inv.total, kind: 'not_in_order' });
  });
  return rows;
}

/** Sugere insumos da Takeat parecidos com a descrição do item da NF. */
export function suggestInputs(description: string, inputNames: string[], limit = 8): string[] {
  const words = normalizeDescription(description)
    .split(/[^A-Z0-9]+/)
    .filter((w) => w.length >= 3 && !/^\d+$/.test(w));
  if (words.length === 0) return [];
  const scored = inputNames.map((name) => {
    const norm = normalizeDescription(name);
    let score = 0;
    for (const w of words) if (norm.includes(w)) score += w.length;
    if (name.includes('*')) score += 1;
    return { name, score };
  });
  return scored
    .filter((s) => s.score > 1)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map((s) => s.name);
}

/**
 * Conversão cadastrada na cotação, por fornecedor + produto do gestor.
 * Ainda não conhece o código do item na NF; vira regra quando a NF chega.
 */
export interface SupplierProductConversion {
  supplierId: string;
  restaurantId: string;
  productId: string;
  /** Unidade em que o fornecedor vende (ex.: CX). */
  supplierUnit?: string;
  /** Quantas unidades de estoque há em 1 unidade do fornecedor. */
  conversionFactor: number;
  takeatInputName?: string;
  takeatUnit?: string;
}

export interface ConversionSuggestion {
  productId: string;
  takeatInputName?: string;
  takeatUnit?: string;
  /** Indefinido quando a unidade da NF não bate com a da cotação. */
  conversionFactor?: number;
  note: string;
}

function descriptionScore(a: string, b: string): number {
  const words = normalizeDescription(a).split(/[^A-Z0-9]+/).filter((w) => w.length >= 3 && !/^\d+$/.test(w));
  const target = normalizeDescription(b);
  let score = 0;
  for (const w of words) if (target.includes(w)) score += w.length;
  return score;
}

/**
 * Para um item da NF sem regra, procura entre as conversões da cotação do
 * mesmo fornecedor o produto mais parecido pela descrição.
 */
export function suggestRuleFromConversions(
  line: TakeatNfeLineParsed,
  conversions: SupplierProductConversion[],
  productNameById: Map<string, string>
): ConversionSuggestion | undefined {
  let best: { conv: SupplierProductConversion; score: number } | undefined;
  for (const conv of conversions) {
    const name = productNameById.get(conv.productId);
    if (!name) continue;
    const score = Math.max(descriptionScore(name, line.productName), descriptionScore(line.productName, name));
    if (score >= 4 && (!best || score > best.score)) best = { conv, score };
  }
  if (!best) return undefined;
  const { conv } = best;
  const nfUnit = (line.rawUnit || line.unit || '').toUpperCase();
  const supplierUnit = (conv.supplierUnit || '').toUpperCase();
  const stockUnit = (conv.takeatUnit || '').toUpperCase();
  let conversionFactor: number | undefined;
  let note = 'Sugerido pela cotação';
  if (!supplierUnit || supplierUnit === nfUnit) conversionFactor = conv.conversionFactor;
  else if (stockUnit && stockUnit === nfUnit) conversionFactor = 1;
  else note = `Cotação em ${supplierUnit}, NF em ${nfUnit}: confira o fator`;
  return {
    productId: conv.productId,
    takeatInputName: conv.takeatInputName,
    takeatUnit: conv.takeatUnit,
    conversionFactor,
    note
  };
}

export interface ParsedInputRow {
  name: string;
  unit?: string;
  category?: string;
}

const NAME_HEADERS = ['insumo', 'nome', 'name', 'descricao', 'produto', 'item'];
const UNIT_HEADERS = ['unidade', 'unid', 'un', 'unit', 'medida'];
const CATEGORY_HEADERS = ['categoria', 'category', 'subcategoria', 'grupo'];

function findHeader(headers: string[], candidates: string[]): number {
  const norm = headers.map((h) => normalizeDescription(h).toLowerCase());
  for (const c of candidates) {
    const exact = norm.indexOf(c);
    if (exact >= 0) return exact;
  }
  for (const c of candidates) {
    const partial = norm.findIndex((h) => h.split(/[^a-z0-9]+/).includes(c));
    if (partial >= 0) return partial;
  }
  return -1;
}

/**
 * Lê as linhas de uma planilha exportada da Takeat (primeira linha com
 * cabeçalho) e devolve os insumos sem duplicar nomes.
 */
export function parseInputSheetRows(rows: unknown[][]): ParsedInputRow[] {
  const headerIndex = rows.findIndex((r) => Array.isArray(r) && findHeader(r.map((c) => String(c ?? '')), NAME_HEADERS) >= 0);
  if (headerIndex < 0) return [];
  const headers = rows[headerIndex].map((c) => String(c ?? ''));
  const nameCol = findHeader(headers, NAME_HEADERS);
  const unitCol = findHeader(headers, UNIT_HEADERS);
  const catCol = findHeader(headers, CATEGORY_HEADERS);
  const seen = new Set<string>();
  const out: ParsedInputRow[] = [];
  for (const row of rows.slice(headerIndex + 1)) {
    const name = String(row?.[nameCol] ?? '').trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const unit = unitCol >= 0 ? String(row?.[unitCol] ?? '').trim().toUpperCase() || undefined : undefined;
    const category = catCol >= 0 ? String(row?.[catCol] ?? '').trim() || undefined : undefined;
    out.push({ name, unit, category });
  }
  return out;
}
