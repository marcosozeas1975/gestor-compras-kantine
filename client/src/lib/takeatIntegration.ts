import {
  AppDatabase,
  Product,
  PurchaseOrderRecord,
  Supplier,
  TakeatNfeImportLine,
  TakeatNfeImportRecord,
  WeeklyOrderSelectionItem
} from '../types';
import { recordFinalPurchase } from './storage';

export const REGULARIZATION_REASONS = [
  { code: 'ceo_purchase', label: 'Compra feita pela CEO' },
  { code: 'emergency_store_purchase', label: 'Compra emergencial de loja/balcão' },
  { code: 'direct_delivery_without_order', label: 'Entrega direta sem processo prévio' },
  { code: 'administrative_correction', label: 'Ajuste administrativo / fiscal' }
] as const;

export function normalizeTextForMatching(text?: string): string {
  return (text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Preserva o nome digitado para auditoria. Só associa buyerId quando o nome
 * informado corresponde ao usuário autenticado; texto livre não prova identidade.
 */
export function resolveRegularizationBuyer(
  buyerName: string,
  currentUserId?: string,
  currentUserName?: string
): { buyerName: string; buyerId?: string } {
  const normalizedName = buyerName.trim();
  const isCurrentUser = Boolean(
    currentUserId && normalizedName &&
    normalizeTextForMatching(normalizedName) === normalizeTextForMatching(currentUserName)
  );
  return {
    buyerName: normalizedName,
    buyerId: isCurrentUser ? currentUserId : undefined
  };
}

/** Encontra o produto do catálogo Kantine por SKU Takeat, código de barras ou similaridade de nome. */
export function matchProductForTakeatLine(
  line: { takeatSku?: string; takeatBarcode?: string; productName: string },
  products: Product[]
): Product | undefined {
  if (line.takeatSku) {
    const bySku = products.find((p) => p.takeatSku && p.takeatSku.trim() === line.takeatSku?.trim());
    if (bySku) return bySku;
  }

  if (line.takeatBarcode) {
    const byBarcode = products.find((p) => p.takeatBarcode && p.takeatBarcode.trim() === line.takeatBarcode?.trim());
    if (byBarcode) return byBarcode;
  }

  const normalizedTarget = normalizeTextForMatching(line.productName);
  if (!normalizedTarget) return undefined;

  // Busca exata normalizada primeiro
  const exact = products.find((p) => normalizeTextForMatching(p.name) === normalizedTarget);
  if (exact) return exact;

  // Busca por contenção direta
  const contains = products.find((p) => {
    const norm = normalizeTextForMatching(p.name);
    return norm.length >= 4 && (normalizedTarget.includes(norm) || norm.includes(normalizedTarget));
  });
  return contains;
}

/** Encontra o fornecedor do Kantine por CNPJ ou nome aproximado. */
export function matchSupplierForTakeatNfe(
  nfe: { supplierName: string; supplierDocument?: string },
  suppliers: Supplier[],
  previousImports: TakeatNfeImportRecord[] = []
): Supplier | undefined {
  const targetName = normalizeTextForMatching(nfe.supplierName);
  const targetDocument = (nfe.supplierDocument || '').replace(/\D/g, '');
  const supplierById = new Map(suppliers.map((supplier) => [supplier.id, supplier]));

  // Reutiliza o de-para de CNPJ já confirmado em uma NF-e anterior.
  if (targetDocument) {
    const supplierIds = new Set(previousImports
      .filter((entry) => (entry.supplierDocument || '').replace(/\D/g, '') === targetDocument)
      .map((entry) => entry.supplierId)
      .filter((id): id is string => Boolean(id && supplierById.has(id))));
    if (supplierIds.size === 1) return supplierById.get(Array.from(supplierIds)[0]);
  }

  if (!targetName) return undefined;

  const exact = suppliers.filter((supplier) => normalizeTextForMatching(supplier.name) === targetName);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return undefined;

  const targetTokens = targetName
    .split(' ')
    .filter((token) => token.length >= 4 && !['ltda', 'eireli', 'me', 'epp', 'distr', 'distribuidora', 'comercial', 'alimentos', 'produtos', 'importacao', 'importadora'].includes(token));
  const candidates = suppliers.filter((supplier) => {
    const norm = normalizeTextForMatching(supplier.name);
    if (norm.length >= 4 && (targetName.includes(norm) || norm.includes(targetName))) return true;
    return targetTokens.some((token) => norm.split(' ').includes(token));
  });
  // Nunca escolhe o primeiro fornecedor ao acaso quando há nomes semelhantes.
  return candidates.length === 1 ? candidates[0] : undefined;
}

/** Converte linhas validadas de uma NF-e em itens do formato de compra Kantine. */
export function buildWeeklyItemsFromTakeatLines(
  lines: TakeatNfeImportLine[],
  products: Product[],
  supplierId?: string,
  buyerId?: string,
  buyerName?: string
): WeeklyOrderSelectionItem[] {
  const productMap = new Map(products.map((p) => [p.id, p]));

  return lines.map((line) => {
    const product = line.productId ? productMap.get(line.productId) : matchProductForTakeatLine(line, products);
    const resolvedProductId = product?.id || `prod_regularization_${line.takeatSku || Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const resolvedProductName = product?.name || line.productName;
    const resolvedUnit = product?.unit || line.unit;

    return {
      productId: resolvedProductId,
      productName: resolvedProductName,
      category: product?.category || 'Geral',
      unit: resolvedUnit,
      selected: true,
      desiredQuantity: line.quantity,
      requestedQuantity: line.quantity,
      currentPrice: line.unitPrice,
      supplierId,
      buyerId,
      buyerName,
      requesterName: 'Importação Takeat NF-e',
      notes: line.takeatSku ? `Takeat SKU: ${line.takeatSku}` : undefined
    };
  });
}

/** Cria um pedido espelho de regularização pendente (sem contabilizar estoque ainda). */
export function createRegularizationDraftOrder(
  db: AppDatabase,
  input: {
    nfe: TakeatNfeImportRecord;
    buyerId?: string;
    buyerName?: string;
    regularizationReasonCode: string;
    regularizationReason: string;
    orderDate?: string;
  }
): { db: AppDatabase; purchaseOrder: PurchaseOrderRecord; updatedNfe: TakeatNfeImportRecord } {
  const reasonObj = REGULARIZATION_REASONS.find((r) => r.code === input.regularizationReasonCode);
  const fullReason = input.regularizationReason?.trim() || reasonObj?.label || 'Regularização de compra';

  const items = buildWeeklyItemsFromTakeatLines(
    input.nfe.lines,
    db.products,
    input.nfe.supplierId,
    input.buyerId,
    input.buyerName
  );

  const { db: dbWithOrder, purchaseOrder } = recordFinalPurchase(db, {
    date: input.orderDate || input.nfe.issuedAt.slice(0, 10),
    items,
    supplierId: input.nfe.supplierId,
    source: 'regularization',
    takeatNfeImportId: input.nfe.id,
    regularizationReasonCode: input.regularizationReasonCode,
    regularizationReason: fullReason
  });

  const updatedNfe: TakeatNfeImportRecord = {
    ...input.nfe,
    status: 'regularization_pending',
    resolutionType: 'regularization',
    purchaseOrderId: purchaseOrder.id,
    regularizationReasonCode: input.regularizationReasonCode,
    regularizationReason: fullReason,
    buyerId: input.buyerId,
    buyerName: input.buyerName
  };

  const newDb: AppDatabase = {
    ...dbWithOrder,
    takeatNfeImports: [
      ...(dbWithOrder.takeatNfeImports || []).filter((item) => item.id !== input.nfe.id),
      updatedNfe
    ]
  };

  return { db: newDb, purchaseOrder, updatedNfe };
}

/** Atualiza no catálogo Kantine o de-para de SKU Takeat informado manualmente. */
export function linkProductToTakeatSku(
  db: AppDatabase,
  productId: string,
  takeatSku: string,
  takeatBarcode?: string
): AppDatabase {
  const trimmedSku = takeatSku.trim();
  const trimmedBarcode = takeatBarcode?.trim() || undefined;

  return {
    ...db,
    products: db.products.map((p) => {
      if (p.id !== productId) return p;
      return {
        ...p,
        takeatSku: trimmedSku || undefined,
        takeatBarcode: trimmedBarcode || p.takeatBarcode
      };
    })
  };
}
