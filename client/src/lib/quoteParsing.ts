import type {
  Product,
  QuoteLineMatchStatus,
  QuoteRequestItem,
  QuoteResponseLine,
  QuoteResponseSource,
  UnitOfMeasure
} from '../types';
import { HISTORICAL_PRODUCT_REFERENCES } from './historicalProductReferences';
import { findSimilarProductReferences, normalizeProductName } from './productSearch';

export interface ParsedSupplierQuote {
  lines: QuoteResponseLine[];
  paymentCondition?: string;
  paymentMethod?: string;
  deliveryDeadline?: string;
  notes?: string;
}

const UNIT_PATTERN = '(UN|CX|KG|PCT|LT|L|ML|FD|LATA|MÇ|MAÇO|PC|PÇ|DZ|CAIXA|FARDO|PACOTE|LITROS?)';

function normalizeText(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function parseBrazilianNumber(value: string): number | undefined {
  const cleaned = value.replace(/[^\d,.-]/g, '').trim();
  if (!cleaned) return undefined;

  let normalized = cleaned;
  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) {
    normalized = lastComma > lastDot
      ? cleaned.replace(/\./g, '').replace(',', '.')
      : cleaned.replace(/,/g, '');
  } else if (lastComma >= 0) {
    normalized = cleaned.replace(/\./g, '').replace(',', '.');
  } else if ((cleaned.match(/\./g) || []).length > 1) {
    normalized = cleaned.replace(/\./g, '');
  }

  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseQuantityAndUnit(text: string, fallbackUnit: UnitOfMeasure): { quantity?: number; unit: UnitOfMeasure } {
  const match = text.match(new RegExp(`([\\d.,]+)\\s*${UNIT_PATTERN}\\b`, 'i'));
  if (!match) {
    const onlyNumber = text.match(/(?:^|\s)(\d+(?:[.,]\d+)?)(?:\s|$)/);
    return { quantity: onlyNumber ? parseBrazilianNumber(onlyNumber[1]) : undefined, unit: fallbackUnit };
  }

  const normalizedUnit = match[2].toUpperCase();
  const unitMap: Record<string, UnitOfMeasure> = {
    PC: 'UN',
    PÇ: 'UN',
    DZ: 'UN',
    CAIXA: 'CX',
    FARDO: 'FD',
    PACOTE: 'PCT',
    MAÇO: 'MÇ',
    LITRO: 'L',
    LITROS: 'L'
  };
  return {
    quantity: parseBrazilianNumber(match[1]),
    unit: unitMap[normalizedUnit] || normalizedUnit as UnitOfMeasure
  };
}

function extractPrices(text: string): number[] {
  const matches = text.match(/(?:R\$\s*)?\d{1,3}(?:\.\d{3})*,\d{2}|(?:R\$\s*)?\d+(?:[.,]\d{2})/gi) || [];
  return matches
    .map((match) => parseBrazilianNumber(match))
    .filter((value): value is number => value !== undefined);
}

function splitResponseLine(line: string): string[] {
  if (line.includes('\t')) return line.split('\t').map((part) => part.trim()).filter(Boolean);
  if (line.includes(';')) return line.split(';').map((part) => part.trim()).filter(Boolean);
  if (line.includes('|')) return line.split('|').map((part) => part.trim()).filter(Boolean);
  return [];
}

function cleanProductName(value: string): string {
  return value
    .replace(/^[\s•*\-–—]+/, '')
    .replace(/\s+/g, ' ')
    .replace(/^item\s*[:\-]\s*/i, '')
    .trim();
}

function isMetadataLine(line: string): boolean {
  const normalized = normalizeText(line);
  return /^(total|subtotal|valor total|condicao|forma de pagamento|pagamento|prazo|entrega|previsao|validade|observacao|obs\b)/.test(normalized);
}

function findProductMatch(name: string, products: Product[]) {
  const candidates = findSimilarProductReferences(name, products, HISTORICAL_PRODUCT_REFERENCES, 4);
  const best = candidates[0];
  if (!best || !best.productId) {
    return { product: undefined, status: 'unmatched' as QuoteLineMatchStatus, confidence: best?.score || 0 };
  }
  const status: QuoteLineMatchStatus = best.score >= 0.82 ? 'matched' : 'ambiguous';
  return {
    product: products.find((product) => product.id === best.productId),
    status,
    confidence: best.score
  };
}

function parseResponseRow(line: string, products: Product[]): {
  name: string;
  unit: UnitOfMeasure;
  quantity?: number;
  unitPrice?: number;
  totalPrice?: number;
  notes?: string;
  status: QuoteLineMatchStatus;
  product?: Product;
  confidence: number;
} | null {
  const trimmed = line.trim();
  if (!trimmed || isMetadataLine(trimmed) || /^[-_=|\s]+$/.test(trimmed)) return null;
  if (/^(produto|item|descri[cç][aã]o|nome)\b/i.test(trimmed)) return null;

  const fields = splitResponseLine(trimmed);
  let name = '';
  let searchArea = trimmed;
  let notes = '';

  if (fields.length >= 2) {
    const firstField = cleanProductName(fields[0]);
    const quantityInName = firstField.match(new RegExp(`^(.+?)\\s+([\\d.,]+)\\s*${UNIT_PATTERN}\\b`, 'i'));
    name = cleanProductName(quantityInName ? quantityInName[1] : firstField);
    searchArea = [quantityInName ? `${quantityInName[2]} ${quantityInName[3]}` : '', ...fields.slice(1)].filter(Boolean).join(' | ');
    notes = fields.slice(4).join(' | ');
  } else {
    const quantityStart = trimmed.search(new RegExp(`\\b\\d+(?:[.,]\\d+)?\\s*${UNIT_PATTERN}\\b`, 'i'));
    const priceStart = trimmed.search(/R\$|\d{1,3}(?:\.\d{3})*,\d{2}|\d+[.,]\d{2}/i);
    const cutAt = quantityStart >= 0 ? quantityStart : priceStart >= 0 ? priceStart : -1;
    name = cleanProductName(cutAt > 0 ? trimmed.slice(0, cutAt).replace(/[:\-–—]+\s*$/, '') : trimmed);
    const obsMatch = trimmed.match(/(?:obs(?:erva[cç][aã]o)?|marca|condi[cç][aã]o)\s*[:\-]\s*(.+)$/i);
    if (obsMatch) notes = obsMatch[1].trim();
  }

  if (name.length < 2) return null;
  const match = findProductMatch(name, products);
  const fallbackUnit = match.product?.unit || 'UN';
  let quantityData = parseQuantityAndUnit(searchArea, fallbackUnit);
  let prices = extractPrices(searchArea);
  const tableQuantity = fields.length >= 3 ? parseBrazilianNumber(fields[1]) : undefined;
  const tableUnit = fields.length >= 3 ? fields[2].match(new RegExp(`^${UNIT_PATTERN}$`, 'i')) : null;
  if (tableQuantity !== undefined && tableUnit) {
    quantityData = { quantity: tableQuantity, unit: tableUnit[1].toUpperCase() as UnitOfMeasure };
    prices = fields.slice(3).flatMap((field) => extractPrices(field));
  }
  const normalizedSearch = normalizeText(searchArea);
  const hasTotalHint = /total|subtotal|valor final|valor total/.test(normalizedSearch);

  let unitPrice: number | undefined = prices[0];
  let totalPrice: number | undefined = prices.length > 1 ? prices[prices.length - 1] : undefined;
  if (hasTotalHint && prices.length > 0) {
    totalPrice = prices[prices.length - 1];
    unitPrice = prices.length > 1 ? prices[0] : undefined;
  } else if (prices.length === 1 && quantityData.quantity && quantityData.quantity > 1 && /total|fechado|pacote|fardo/.test(normalizedSearch)) {
    totalPrice = prices[0];
    unitPrice = totalPrice / quantityData.quantity;
  }

  if (fields.length >= 2) {
    const numericFields = fields.slice(1).flatMap((field) => extractPrices(field));
    if (numericFields.length >= 2) {
      unitPrice = numericFields[0];
      totalPrice = numericFields[numericFields.length - 1];
    }
  }

  return {
    name,
    unit: match.product?.unit || quantityData.unit,
    quantity: quantityData.quantity,
    unitPrice,
    totalPrice,
    notes: notes || undefined,
    status: match.status,
    product: match.product,
    confidence: match.confidence
  };
}

function inferMetadata(text: string): Pick<ParsedSupplierQuote, 'paymentCondition' | 'paymentMethod' | 'deliveryDeadline'> {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const valueAfterLabel = (line: string) => line.replace(/^[-•*\s]*(?:condi[cç][aã]o|forma de pagamento|pagamento|prazo|previs[aã]o de entrega|entrega)\s*[:\-]?\s*/i, '').trim();
  const paymentLine = lines.find((line) => /(pagamento|condi[cç][aã]o)/i.test(normalizeText(line)));
  const paymentValue = paymentLine ? valueAfterLabel(paymentLine) : '';
  const deliveryLine = lines.find((line) => /(entrega|previs[aã]o|prazo)/i.test(normalizeText(line)));
  const deliveryValue = deliveryLine ? valueAfterLabel(deliveryLine) : undefined;
  const methodMatch = paymentValue.match(/\b(boleto|pix|cart[aã]o(?: de cr[eé]dito| de d[eé]bito)?|transfer[eê]ncia|dinheiro|dep[oó]sito)\b/i);
  const conditionMatch = paymentValue.match(/(?:[àa]\s+vista|\d+\s*(?:ddl|dias?|x|parcelas?)(?:\s*[\/]\s*\d+)?)/i);
  return {
    paymentCondition: conditionMatch?.[0] || (paymentLine && /vista|ddl|dias|parcel/i.test(normalizeText(paymentValue)) ? paymentValue : undefined),
    paymentMethod: methodMatch?.[0],
    deliveryDeadline: deliveryValue
  };
}

export function parseSupplierQuoteText(
  rawText: string,
  requestItems: QuoteRequestItem[],
  products: Product[],
  source: QuoteResponseSource
): ParsedSupplierQuote {
  const parsedRows = rawText
    .split(/\r?\n/)
    .map((line) => parseResponseRow(line, products))
    .filter((row): row is NonNullable<typeof row> => Boolean(row));

  const baseLines: QuoteResponseLine[] = requestItems.map((item, index) => ({
    id: `quote_line_${Date.now()}_${index}`,
    productId: item.productId,
    productName: item.productName,
    unit: item.unit,
    requestedQuantity: item.quantity,
    quoted: false,
    matchStatus: 'matched',
    confidence: 1
  }));

  parsedRows.forEach((row, rowIndex) => {
    const target = row.product
      ? baseLines.find((line) => line.productId === row.product?.id)
      : baseLines.find((line) => normalizeProductName(line.productName) === normalizeProductName(row.name));

    const line: QuoteResponseLine = {
      id: target?.id || `quote_line_${Date.now()}_response_${rowIndex}`,
      productId: row.product?.id || target?.productId,
      productName: row.product?.name || target?.productName || row.name,
      unit: row.product?.unit || target?.unit || row.unit,
      requestedQuantity: target?.requestedQuantity,
      quotedQuantity: row.quantity,
      unitPrice: row.unitPrice,
      totalPrice: row.totalPrice,
      notes: row.notes,
      quoted: row.unitPrice !== undefined || row.totalPrice !== undefined,
      matchStatus: target ? 'matched' : row.status,
      confidence: target ? 1 : row.confidence
    };

    const targetIndex = target ? baseLines.findIndex((candidate) => candidate.id === target.id) : -1;
    if (targetIndex >= 0) baseLines[targetIndex] = line;
    else baseLines.push(line);
  });

  const metadata = inferMetadata(rawText);
  return {
    lines: baseLines,
    ...metadata,
    notes: source === 'image-ocr' ? 'Dados extraídos de imagem por OCR; revise os campos marcados antes de emitir o pedido.' : undefined
  };
}
