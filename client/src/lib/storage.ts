import {
  AppDatabase,
  PendingProductSuggestion,
  Product,
  ProductSuggestionExport,
  QuoteHistoryEntry,
  Supplier,
  SupplierProductLink,
  WeeklyOrderExport,
  WeeklyOrderSelectionItem
} from '../types';

const STORAGE_KEY = 'lista_compras_db_v1';

export const DEFAULT_CATEGORIES = [
  'Hortifrúti',
  'Mercearia & Secos',
  'Limpeza & Higiene',
  'Embalagens & Descartáveis',
  'Bebidas & Laticínios',
  'Carnes & Frios'
];

export const INITIAL_SUPPLIERS: Supplier[] = [
  { id: 'sup_1', name: 'Distribuidora Ceasa Sul', contactName: 'Marcos', phone: '11987654321', email: 'vendas@ceasasul.example' },
  { id: 'sup_2', name: 'Atacadão da Limpeza', contactName: 'Silvia', phone: '11976543210', email: 'comercial@atacadaolimpeza.example' },
  { id: 'sup_3', name: 'PackMaster Embalagens', contactName: 'Rogério', phone: '11965432109', email: 'vendas@packmaster.example' },
  { id: 'sup_4', name: 'Laticínios & Bebidas Real', contactName: 'Carla', phone: '11954321098', email: 'pedidos@laticiniosreal.example' }
];

export const INITIAL_PRODUCTS: Product[] = [
  {
    id: 'prod_1',
    name: 'Tomate Italiano',
    category: 'Hortifrúti',
    unit: 'KG',
    defaultSupplierId: 'sup_1',
    supplierIds: ['sup_1'],
    history: [
      { id: 'h1', date: '2026-09-06', weekLabel: 'Semana 36', quantityBought: 30, pricePaid: 6.50 },
      { id: 'h2', date: '2026-09-13', weekLabel: 'Semana 37', quantityBought: 35, pricePaid: 7.20 },
      { id: 'h3', date: '2026-09-20', weekLabel: 'Semana 38', quantityBought: 28, pricePaid: 6.90 }
    ]
  },
  {
    id: 'prod_2',
    name: 'Cebola Roxa Especial',
    category: 'Hortifrúti',
    unit: 'KG',
    defaultSupplierId: 'sup_1',
    supplierIds: ['sup_1'],
    history: [
      { id: 'h4', date: '2026-09-13', weekLabel: 'Semana 37', quantityBought: 20, pricePaid: 5.40 },
      { id: 'h5', date: '2026-09-20', weekLabel: 'Semana 38', quantityBought: 20, pricePaid: 5.80 }
    ]
  },
  {
    id: 'prod_3',
    name: 'Batata Inglesa Lavada',
    category: 'Hortifrúti',
    unit: 'KG',
    defaultSupplierId: 'sup_1',
    supplierIds: ['sup_1'],
    history: [
      { id: 'h6', date: '2026-09-20', weekLabel: 'Semana 38', quantityBought: 50, pricePaid: 4.20 }
    ]
  },
  {
    id: 'prod_4',
    name: 'Detergente Neutro 5L',
    category: 'Limpeza & Higiene',
    unit: 'FD',
    defaultSupplierId: 'sup_2',
    supplierIds: ['sup_2'],
    history: [
      { id: 'h7', date: '2026-09-06', weekLabel: 'Semana 36', quantityBought: 4, pricePaid: 28.00 },
      { id: 'h8', date: '2026-09-20', weekLabel: 'Semana 38', quantityBought: 4, pricePaid: 29.50 }
    ]
  },
  {
    id: 'prod_5',
    name: 'Água Sanitária 5L',
    category: 'Limpeza & Higiene',
    unit: 'FD',
    defaultSupplierId: 'sup_2',
    supplierIds: ['sup_2'],
    history: [
      { id: 'h9', date: '2026-09-13', weekLabel: 'Semana 37', quantityBought: 3, pricePaid: 21.00 }
    ]
  },
  {
    id: 'prod_6',
    name: 'Papel Toalha Interfolhado 1000 fls',
    category: 'Limpeza & Higiene',
    unit: 'CX',
    defaultSupplierId: 'sup_2',
    supplierIds: ['sup_2'],
    history: [
      { id: 'h10', date: '2026-09-20', weekLabel: 'Semana 38', quantityBought: 6, pricePaid: 44.00 }
    ]
  },
  {
    id: 'prod_7',
    name: 'Sacola Plástica Reforçada 40x50',
    category: 'Embalagens & Descartáveis',
    unit: 'FD',
    defaultSupplierId: 'sup_3',
    supplierIds: ['sup_3'],
    history: [
      { id: 'h11', date: '2026-09-06', weekLabel: 'Semana 36', quantityBought: 5, pricePaid: 85.00 },
      { id: 'h12', date: '2026-09-20', weekLabel: 'Semana 38', quantityBought: 5, pricePaid: 85.00 }
    ]
  },
  {
    id: 'prod_8',
    name: 'Bobina Plástica Picotada 2kg',
    category: 'Embalagens & Descartáveis',
    unit: 'CX',
    defaultSupplierId: 'sup_3',
    supplierIds: ['sup_3'],
    history: [
      { id: 'h13', date: '2026-09-13', weekLabel: 'Semana 37', quantityBought: 2, pricePaid: 110.00 }
    ]
  },
  {
    id: 'prod_9',
    name: 'Óleo de Soja 900ml',
    category: 'Mercearia & Secos',
    unit: 'CX',
    defaultSupplierId: 'sup_1',
    supplierIds: ['sup_1'],
    history: [
      { id: 'h14', date: '2026-09-13', weekLabel: 'Semana 37', quantityBought: 10, pricePaid: 78.00 },
      { id: 'h15', date: '2026-09-20', weekLabel: 'Semana 38', quantityBought: 10, pricePaid: 81.50 }
    ]
  },
  {
    id: 'prod_10',
    name: 'Arroz Tipo 1 - Fardo 6x5kg',
    category: 'Mercearia & Secos',
    unit: 'FD',
    defaultSupplierId: 'sup_1',
    supplierIds: ['sup_1'],
    history: [
      { id: 'h16', date: '2026-09-20', weekLabel: 'Semana 38', quantityBought: 8, pricePaid: 145.00 }
    ]
  },
  {
    id: 'prod_11',
    name: 'Leite Integral UHT 1L',
    category: 'Bebidas & Laticínios',
    unit: 'CX',
    defaultSupplierId: 'sup_4',
    supplierIds: ['sup_4'],
    history: [
      { id: 'h17', date: '2026-09-13', weekLabel: 'Semana 37', quantityBought: 12, pricePaid: 58.00 },
      { id: 'h18', date: '2026-09-20', weekLabel: 'Semana 38', quantityBought: 15, pricePaid: 56.50 }
    ]
  }
];

export function normalizeDatabase(input: Partial<AppDatabase>): AppDatabase {
  const products = (input.products || INITIAL_PRODUCTS).map((product) => ({
    ...product,
    supplierIds: product.supplierIds || (product.defaultSupplierId ? [product.defaultSupplierId] : []),
    history: (product.history || []).map((entry) => ({ ...entry }))
  }));
  const supplierProductLinks = input.supplierProductLinks || products.flatMap((product) =>
    product.supplierIds.map((supplierId) => ({
      id: `link_${product.id}_${supplierId}`,
      productId: product.id,
      supplierId,
      linkedAt: new Date().toISOString(),
      source: 'manual' as const
    }))
  );
  return {
    products,
    suppliers: input.suppliers || INITIAL_SUPPLIERS,
    categories: input.categories || DEFAULT_CATEGORIES,
    pendingProductSuggestions: input.pendingProductSuggestions || [],
    supplierProductLinks,
    quoteHistory: input.quoteHistory || []
  };
}

export function getDatabase(): AppDatabase {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      const initial = normalizeDatabase({});
      saveDatabase(initial);
      return initial;
    }
    return normalizeDatabase(JSON.parse(raw) as Partial<AppDatabase>);
  } catch (err) {
    console.error('Erro ao ler do localStorage, usando valores padrão', err);
    return normalizeDatabase({});
  }
}

export function saveDatabase(db: AppDatabase): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
  } catch (err) {
    console.error('Erro ao salvar no localStorage', err);
  }
}

export function getLastPurchase(product: Product) {
  if (!product.history || product.history.length === 0) return null;
  return product.history[product.history.length - 1];
}

export function getPreviousPurchase(product: Product) {
  if (!product.history || product.history.length < 2) return null;
  return product.history[product.history.length - 2];
}

export function calculatePriceChange(currentPrice?: number, lastPrice?: number): {
  diff: number;
  percentage: number;
  trend: 'up' | 'down' | 'equal' | 'none';
} {
  if (currentPrice === undefined || lastPrice === undefined || lastPrice === 0) {
    return { diff: 0, percentage: 0, trend: 'none' };
  }
  const diff = currentPrice - lastPrice;
  const percentage = (diff / lastPrice) * 100;
  if (Math.abs(percentage) < 0.01) {
    return { diff: 0, percentage: 0, trend: 'equal' };
  }
  return {
    diff,
    percentage,
    trend: diff > 0 ? 'up' : 'down'
  };
}

// Gera o catálogo base para a gerente preencher
export function generateManagerCatalog(products: Product[]): WeeklyOrderExport {
  const now = new Date();
  const dateStr = now.toISOString().split('T')[0];

  return {
    version: '1.0',
    exportedAt: now.toISOString(),
    generatedBy: 'admin',
    orderDate: dateStr,
    title: `Checklist de Compras - ${dateStr}`,
    items: products.map((p) => {
      const last = getLastPurchase(p);
      return {
        productId: p.id,
        productName: p.name,
        category: p.category,
        unit: p.unit,
        desiredQuantity: undefined,
        lastPurchasedQuantity: last?.quantityBought,
        notes: ''
      };
    })
  };
}

// Formata texto pronto para WhatsApp com a lista legível E o código compacto integrado
export function formatManagerOrderForWhatsApp(exportData: WeeklyOrderExport): string {
  const selectedItems = exportData.items.filter(
    (item) => (item.desiredQuantity !== undefined && item.desiredQuantity > 0) || (item.notes && item.notes.trim().length > 0)
  );

  if (selectedItems.length === 0) {
    return `*Lista de Compras da Semana (${exportData.orderDate})*\nNenhum item marcado com quantidade.`;
  }

  // Agrupa por categoria para leitura humana
  const groups: Record<string, typeof selectedItems> = {};
  selectedItems.forEach((item) => {
    if (!groups[item.category]) groups[item.category] = [];
    groups[item.category].push(item);
  });

  let message = `🛒 *PEDIDO DA SEMANA - ${exportData.orderDate}*\n`;
  message += `Total de itens solicitados: ${selectedItems.length}\n\n`;

  for (const [category, items] of Object.entries(groups)) {
    message += `📂 *${category.toUpperCase()}*\n`;
    items.forEach((it) => {
      const qtdStr = it.desiredQuantity !== undefined ? `${it.desiredQuantity} ${it.unit}` : `(Verificar)`;
      const lastQtd = it.lastPurchasedQuantity !== undefined ? ` [Última: ${it.lastPurchasedQuantity} ${it.unit}]` : '';
      const notes = it.notes ? ` - Obs: ${it.notes}` : '';
      message += `• *${it.productName}*: ${qtdStr}${lastQtd}${notes}\n`;
    });
    message += '\n';
  }

  // Mantém a mensagem curta para que o botão "Enviar WhatsApp" funcione
  // também no celular. O comprador pode colar este texto no app e o parser
  // reconhece as linhas com "• Produto: quantidade unidade".
  message += `_Enviado via App Lista de Compras_`;

  return message;
}

// Parser inteligente: extrai dados de texto colado do WhatsApp ou JSON bruto
export function parsePastedOrderText(
  pastedText: string,
  existingProducts: Product[]
): {
  date: string;
  items: Array<{
    productId: string;
    productName: string;
    category: string;
    unit: any;
    desiredQuantity?: number;
    lastPurchasedQuantity?: number;
    notes?: string;
  }>;
} {
  // Arquivos baixados de celular/WhatsApp podem vir com BOM, bloco markdown
  // ```json ... ``` ou pequenos caracteres antes/depois do objeto JSON.
  const withoutBom = pastedText.replace(/^\uFEFF/, '').trim();
  const fencedMatch = withoutBom.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const trimmed = (fencedMatch ? fencedMatch[1] : withoutBom).trim();
  const today = new Date().toISOString().split('T')[0];

  // 1. Tenta extrair pelo bloco compacto delimitado: ---DADOS-PEDIDO-START--- ... ---DADOS-PEDIDO-END---
  const startTag = '---DADOS-PEDIDO-START---';
  const endTag = '---DADOS-PEDIDO-END---';
  if (trimmed.includes(startTag) && trimmed.includes(endTag)) {
    try {
      const part = trimmed.split(startTag)[1].split(endTag)[0].trim();
      const parsed = JSON.parse(part);
      if (parsed && Array.isArray(parsed.it)) {
        return {
          date: parsed.d || today,
          items: parsed.it.map((it: any) => ({
            productId: it.id,
            productName: it.n,
            category: it.c,
            unit: it.u,
            desiredQuantity: it.q,
            lastPurchasedQuantity: it.lq,
            notes: it.o
          }))
        };
      }
    } catch (e) {
      console.warn('Falha ao processar bloco compacto, tentando outros parsers', e);
    }
  }

  // 2. Tenta parsear como JSON direto (export completo ou payload)
  try {
    const directJson = JSON.parse(trimmed);
    if (directJson && Array.isArray(directJson.items)) {
      return {
        date: directJson.orderDate || today,
        items: directJson.items
      };
    }
    if (directJson && Array.isArray(directJson.it)) {
      return {
        date: directJson.d || today,
        items: directJson.it.map((it: any) => ({
          productId: it.id,
          productName: it.n,
          category: it.c,
          unit: it.u,
          desiredQuantity: it.q,
          lastPurchasedQuantity: it.lq,
          notes: it.o
        }))
      };
    }
  } catch (e) {
    // Não é JSON puro, continua para o parser de texto linha por linha
  }

  // 3. Parser de texto formatado do WhatsApp (linhas com "• Produto: 10 UN...")
  const lines = trimmed.split('\n');
  const items: Array<{
    productId: string;
    productName: string;
    category: string;
    unit: any;
    desiredQuantity?: number;
    lastPurchasedQuantity?: number;
    notes?: string;
  }> = [];

  let extractedDate = today;
  const dateMatch = trimmed.match(/(\d{4}-\d{2}-\d{2}|\d{2}\/\d{2}\/\d{4})/);
  if (dateMatch) {
    extractedDate = dateMatch[1].replace(/(\d{2})\/(\d{2})\/(\d{4})/, '$3-$2-$1');
  }

  let currentCategory = 'Geral';

  for (const line of lines) {
    const l = line.trim();
    if (!l) continue;

    // Detecta cabeçalhos de categoria como "📂 HORTIFRÚTI"
    if (l.startsWith('📂') || l.startsWith('*📂') || l.startsWith('Setor:')) {
      const cleanCat = l.replace(/[📂*]/g, '').trim();
      if (cleanCat) currentCategory = cleanCat;
      continue;
    }

    // Detecta linhas de produto com marcador "•" ou "-"
    if (l.startsWith('•') || l.startsWith('-') || l.startsWith('*•')) {
      const cleanLine = l.replace(/^[•\-\*]+\s*/, '').replace(/\*+/g, '');
      // Exemplo de formato: "Tomate Italiano: 25 KG [Última: 20 KG] - Obs: bem maduro"
      const colonIdx = cleanLine.indexOf(':');
      if (colonIdx > 0) {
        const rawName = cleanLine.substring(0, colonIdx).trim();
        const rest = cleanLine.substring(colonIdx + 1).trim();

        // Extrai quantidade e unidade (ex: "25 KG")
        const qtdMatch = rest.match(/^([\d.,]+)\s*([A-Za-zÇç]+)?/);
        let desiredQuantity: number | undefined;
        let unit = 'UN';

        if (qtdMatch) {
          const numStr = qtdMatch[1].replace(',', '.');
          const val = parseFloat(numStr);
          if (!isNaN(val)) desiredQuantity = val;
          if (qtdMatch[2]) unit = qtdMatch[2].toUpperCase();
        }

        // Extrai observação
        let notes = '';
        if (rest.includes('Obs:') || rest.includes('obs:')) {
          const obsParts = rest.split(/Obs:|obs:/);
          if (obsParts.length > 1) {
            notes = obsParts[1].replace(/^[ \-_]+/, '').replace(/[\*\_]+/g, '').trim();
          }
        }

        // Tenta associar a um produto existente pelo nome
        const matchedProduct = existingProducts.find(
          (p) => p.name.toLowerCase().trim() === rawName.toLowerCase().trim()
        ) || existingProducts.find(
          (p) => p.name.toLowerCase().includes(rawName.toLowerCase()) || rawName.toLowerCase().includes(p.name.toLowerCase())
        );

        items.push({
          productId: matchedProduct?.id || `prod_text_${Date.now()}_${items.length}`,
          productName: matchedProduct?.name || rawName,
          category: matchedProduct?.category || currentCategory,
          unit: (matchedProduct?.unit || unit) as any,
          desiredQuantity,
          lastPurchasedQuantity: matchedProduct ? getLastPurchase(matchedProduct)?.quantityBought : undefined,
          notes
        });
      }
    }
  }

  return {
    date: extractedDate,
    items
  };
}

// Disparo de pedido formatado por fornecedor para WhatsApp
export function formatSupplierOrderForWhatsApp(
  supplier: Supplier,
  items: Array<{
    productName: string;
    unit: string;
    quantity: number;
    price?: number;
    notes?: string;
  }>,
  orderDate: string
): string {
  const dateFormatted = orderDate || new Date().toISOString().split('T')[0];
  let msg = `Olá *${supplier.contactName || supplier.name}*, tudo bem?\n`;
  msg += `Segue nosso pedido desta semana (*${dateFormatted}*):\n\n`;

  let totalEstimated = 0;
  let hasPrice = false;

  items.forEach((item) => {
    msg += `• *${item.productName}*: ${item.quantity} ${item.unit}`;
    if (item.price && item.price > 0) {
      hasPrice = true;
      const sub = item.quantity * item.price;
      totalEstimated += sub;
      msg += ` (R$ ${item.price.toFixed(2)} / ${item.unit})`;
    }
    if (item.notes) {
      msg += ` - _${item.notes}_`;
    }
    msg += '\n';
  });

  if (hasPrice && totalEstimated > 0) {
    msg += `\n*Total Estimado:* R$ ${totalEstimated.toFixed(2)}\n`;
  }

  msg += `\nFavor confirmar recebimento e prazo de entrega. Obrigado!`;
  return msg;
}

export function getSupplierIdsForProduct(db: AppDatabase, productId: string): string[] {
  const product = db.products.find((item) => item.id === productId);
  const linked = db.supplierProductLinks
    .filter((link) => link.productId === productId)
    .map((link) => link.supplierId);
  return Array.from(new Set([
    ...linked,
    ...(product?.supplierIds || []),
    ...(product?.defaultSupplierId ? [product.defaultSupplierId] : [])
  ]));
}

export function createSuggestionExport(
  suggestions: PendingProductSuggestion[],
  suppliers: Supplier[]
): ProductSuggestionExport {
  const supplierMap = new Map(suppliers.map((supplier) => [supplier.id, supplier.name]));
  return {
    version: '1.0',
    type: 'product-suggestions',
    exportedAt: new Date().toISOString(),
    items: suggestions.map((suggestion) => ({
      ...suggestion,
      supplierNames: suggestion.supplierIds.map((id) => supplierMap.get(id)).filter(Boolean) as string[]
    }))
  };
}
