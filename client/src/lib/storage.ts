import { AppDatabase, Product, Supplier, WeeklyOrderExport, WeeklyOrderSelectionItem } from '../types';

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
  { id: 'sup_1', name: 'Distribuidora Ceasa Sul', contactName: 'Marcos', phone: '11987654321' },
  { id: 'sup_2', name: 'Atacadão da Limpeza', contactName: 'Silvia', phone: '11976543210' },
  { id: 'sup_3', name: 'PackMaster Embalagens', contactName: 'Rogério', phone: '11965432109' },
  { id: 'sup_4', name: 'Laticínios & Bebidas Real', contactName: 'Carla', phone: '11954321098' }
];

export const INITIAL_PRODUCTS: Product[] = [
  {
    id: 'prod_1',
    name: 'Tomate Italiano',
    category: 'Hortifrúti',
    unit: 'KG',
    defaultSupplierId: 'sup_1',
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
    history: [
      { id: 'h17', date: '2026-09-13', weekLabel: 'Semana 37', quantityBought: 12, pricePaid: 58.00 },
      { id: 'h18', date: '2026-09-20', weekLabel: 'Semana 38', quantityBought: 15, pricePaid: 56.50 }
    ]
  }
];

export function getDatabase(): AppDatabase {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      const initial: AppDatabase = {
        products: INITIAL_PRODUCTS,
        suppliers: INITIAL_SUPPLIERS,
        categories: DEFAULT_CATEGORIES
      };
      saveDatabase(initial);
      return initial;
    }
    return JSON.parse(raw);
  } catch (err) {
    console.error('Erro ao ler do localStorage, usando valores padrão', err);
    return {
      products: INITIAL_PRODUCTS,
      suppliers: INITIAL_SUPPLIERS,
      categories: DEFAULT_CATEGORIES
    };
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
  // Retorna a última entrada do array (ordenado cronologicamente)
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

// Formata texto pronto para WhatsApp para enviar à gerente ou dela para o comprador
export function formatManagerOrderForWhatsApp(exportData: WeeklyOrderExport): string {
  const selectedItems = exportData.items.filter((item) => (item.desiredQuantity && item.desiredQuantity > 0) || item.notes);
  
  if (selectedItems.length === 0) {
    return `*Lista de Compras da Semana (${exportData.orderDate})*\nNenhum item marcado com quantidade.`;
  }

  // Agrupa por categoria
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
      const qtdStr = it.desiredQuantity ? `${it.desiredQuantity} ${it.unit}` : `(Verificar)`;
      const lastQtd = it.lastPurchasedQuantity ? ` [Última: ${it.lastPurchasedQuantity} ${it.unit}]` : '';
      const notes = it.notes ? ` - Obs: ${it.notes}` : '';
      message += `• *${it.productName}*: ${qtdStr}${lastQtd}${notes}\n`;
    });
    message += '\n';
  }

  message += `_Enviado via App Lista de Compras_`;
  return message;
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
