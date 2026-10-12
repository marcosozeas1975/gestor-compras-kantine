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

/** Atualiza a quantidade conciliada recalculando o preço unitário pelo total fiscal da linha. */
export function updateTakeatLineQuantity(
  line: TakeatNfeImportLine,
  quantity: number
): TakeatNfeImportLine {
  if (!Number.isFinite(quantity) || quantity <= 0) return line;
  const totalPrice = Number.isFinite(line.totalPrice)
    ? line.totalPrice
    : Number.isFinite(line.unitPrice)
      ? line.quantity * (line.unitPrice as number)
      : undefined;

  return {
    ...line,
    quantity,
    totalPrice,
    unitPrice: totalPrice === undefined
      ? line.unitPrice
      : totalPrice / quantity
  };
}

/** Liga uma linha fiscal a um produto sem substituir sua descrição original. */
export function linkTakeatLineToProduct(
  line: TakeatNfeImportLine,
  product: Product
): TakeatNfeImportLine {
  return {
    ...line,
    nfeProductName: line.nfeProductName || line.productName,
    nfeUnit: line.nfeUnit || line.unit,
    nfeQuantity: line.nfeQuantity ?? line.quantity,
    nfeUnitPrice: line.nfeUnitPrice ?? line.unitPrice,
    productId: product.id,
    productName: product.name,
    unit: product.unit
  };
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

  if (targetDocument) {
    const byDocument = suppliers.filter((supplier) => (supplier.taxDocument || '').replace(/\D/g, '') === targetDocument);
    if (byDocument.length === 1) return byDocument[0];
    if (byDocument.length > 1) return undefined;
  }

  // Reutiliza o de-para de CNPJ já confirmado em uma NF-e anterior.
  if (targetDocument) {
    const supplierIds = new Set(previousImports
      .filter((entry) => (entry.supplierDocument || '').replace(/\D/g, '') === targetDocument)
      .map((entry) => entry.supplierId)
      .filter((id): id is string => Boolean(id && supplierById.has(id))));
    if (supplierIds.size === 1) return supplierById.get(Array.from(supplierIds)[0]);

    // Com documento fiscal disponível, só aceitamos nome exatamente igual;
    // similaridade textual não é suficiente para vincular uma NF a um CNPJ.
    const exactName = suppliers.filter((supplier) => normalizeTextForMatching(supplier.name) === targetName);
    if (exactName.length === 1 && (!exactName[0].taxDocument || exactName[0].taxDocument.replace(/\D/g, '') === targetDocument)) return exactName[0];
    return undefined;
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

/**
 * Retorna o fornecedor correspondente ou prepara um novo cadastro mínimo com
 * razão social e CNPJ/CPF fiscal extraídos da NF-e. Sem documento fiscal não
 * cria registro automaticamente, para evitar duplicatas por nome aproximado.
 */
export function resolveOrCreateSupplierFromTakeatNfe(
  nfe: { supplierName: string; supplierDocument?: string },
  suppliers: Supplier[],
  previousImports: TakeatNfeImportRecord[] = []
): { supplier: Supplier; created: boolean; updated: boolean } {
  const matched = matchSupplierForTakeatNfe(nfe, suppliers, previousImports);
  if (matched) {
    const document = nfe.supplierDocument?.trim() || '';
    const updated = Boolean(document && !matched.taxDocument);
    return {
      supplier: updated ? { ...matched, taxDocument: document } : matched,
      created: false,
      updated
    };
  }

  const name = nfe.supplierName.trim();
  const document = nfe.supplierDocument?.trim() || '';
  const digits = document.replace(/\D/g, '');
  if (!name || !digits || (digits.length !== 11 && digits.length !== 14)) {
    throw new Error('Não foi possível identificar o fornecedor com segurança. Confira a razão social e o CNPJ/CPF da NF-e.');
  }

  const sameDocument = suppliers.filter((supplier) => (supplier.taxDocument || '').replace(/\D/g, '') === digits);
  if (sameDocument.length === 1) {
    const supplier = sameDocument[0];
    return {
      supplier: supplier.name === name ? supplier : { ...supplier, name },
      created: false,
      updated: supplier.name !== name
    };
  }
  if (sameDocument.length > 1) throw new Error('Há mais de um fornecedor cadastrado com este CNPJ/CPF. Corrija os duplicados antes de continuar.');

  return {
    supplier: {
      id: `sup_takeat_${digits}`,
      name,
      taxDocument: document
    },
    created: true,
    updated: false
  };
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
    if (!product) {
      throw new Error(`O item "${line.productName}" da NF-e não foi vinculado a um produto de estoque. Reabra a conciliação e tente novamente.`);
    }

    return {
      productId: product.id,
      productName: product.name,
      category: product.category || 'Geral',
      unit: line.unit || product.unit,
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

/** Garante um registro de catálogo/estoque real para cada linha fiscal antes de criar o pedido. */
function ensureTakeatProductsForLines(
  db: AppDatabase,
  nfe: TakeatNfeImportRecord
): { db: AppDatabase; lines: TakeatNfeImportLine[] } {
  const products = [...db.products];
  const lines = nfe.lines.map((line, index) => {
    const byId = line.productId ? products.find((product) => product.id === line.productId) : undefined;
    const product = byId || matchProductForTakeatLine(line, products);
    if (product) return {
      ...line,
      nfeProductName: line.nfeProductName || line.productName,
      productId: product.id,
      productName: product.name
    };

    const name = line.productName.trim();
    if (!name) throw new Error(`A linha ${line.lineNumber || index + 1} da NF-e não tem descrição de produto.`);

    const identity = line.takeatSku?.trim()
      ? `sku_${line.takeatSku.trim()}`
      : `${nfe.accessKey}_${line.lineNumber || index + 1}`;
    const baseId = `prod_takeat_${identity.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 100)}`;
    let id = baseId;
    let suffix = 1;
    while (products.some((candidate) => candidate.id === id)) {
      id = `${baseId}_${suffix++}`;
    }

    const stockProduct: Product = {
      id,
      name,
      category: 'Geral',
      unit: line.unit,
      takeatSku: line.takeatSku?.trim() || undefined,
      takeatBarcode: line.takeatBarcode?.trim() || undefined,
      itemType: 'product',
      inventoryOnly: true,
      supplierIds: [],
      history: []
    };
    products.push(stockProduct);
    return {
      ...line,
      nfeProductName: line.nfeProductName || line.productName,
      productId: stockProduct.id,
      productName: stockProduct.name
    };
  });

  return {
    db: products.length === db.products.length ? db : { ...db, products },
    lines
  };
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
  const prepared = ensureTakeatProductsForLines(db, input.nfe);

  const items = buildWeeklyItemsFromTakeatLines(
    prepared.lines,
    prepared.db.products,
    input.nfe.supplierId,
    input.buyerId,
    input.buyerName
  );

  const { db: dbWithOrder, purchaseOrder } = recordFinalPurchase(prepared.db, {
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
    lines: prepared.lines,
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
