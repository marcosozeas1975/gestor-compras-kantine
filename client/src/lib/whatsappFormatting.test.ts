import { describe, expect, it } from 'vitest';
import type { PurchaseOrderRecord, Supplier } from '../types';
import {
  buildWhatsAppSendUrl,
  formatPurchaseConfirmationForWhatsApp,
  formatSupplierOrderForWhatsApp
} from './storage';

const supplier: Supplier = {
  id: 'supplier-1',
  name: 'Fornecedor de teste',
  contactName: 'Rodrigo',
  phone: '11999998888'
};

describe('mensagens de WhatsApp', () => {
  it('mantém nomes com acentos, espaços, pontuação e quantidades na cotação', () => {
    const message = formatSupplierOrderForWhatsApp(supplier, [
      { productName: 'FRAPÊ ORIGINAL', unit: 'KG', quantity: 4 },
      { productName: 'CHOCOLATE AO LEITE', unit: 'KG', quantity: 17 },
      { productName: 'MANTEIGA DE CACAU', unit: 'KG', quantity: 10 },
      { productName: 'FARINHA DE TRIGO', unit: 'KG', quantity: 25 },
      { productName: 'CEREJA COM TALO', unit: 'KG', quantity: 3.1 },
      { productName: 'GLAÇÚCAR', unit: 'KG', quantity: 30 },
      { productName: 'GUARDANAPO 28X20 5 500X2', unit: 'UN', quantity: 2000 }
    ], '2026-11-17');

    expect(message).toContain('- FRAPÊ ORIGINAL: 4 KG');
    expect(message).toContain('- CHOCOLATE AO LEITE: 17 KG');
    expect(message).toContain('- MANTEIGA DE CACAU: 10 KG');
    expect(message).toContain('- FARINHA DE TRIGO: 25 KG');
    expect(message).toContain('- CEREJA COM TALO: 3.1 KG');
    expect(message).toContain('- GLAÇÚCAR: 30 KG');
    expect(message).toContain('- GUARDANAPO 28X20 5 500X2: 2000 UN');
    expect(message).not.toContain('*');
  });

  it('preserva o nome do produto e os caracteres na confirmação do pedido', () => {
    const order: PurchaseOrderRecord = {
      id: 'purchase-1',
      orderDate: '2026-11-17',
      recordedAt: '2026-11-17T12:00:00.000Z',
      weekLabel: 'Compra operacional',
      supplierId: supplier.id,
      source: 'operational',
      totalAmount: 68,
      items: [{
        productId: 'product-1',
        productName: 'CHOCOLATE AO LEITE',
        unit: 'KG',
        quantityBought: 2,
        pricePaid: 34,
        supplierId: supplier.id
      }]
    };

    const message = formatPurchaseConfirmationForWhatsApp(supplier, order);
    expect(message).toContain('- CHOCOLATE AO LEITE: 2 KG × R$ 34,00 / KG = R$ 68,00');
    expect(message).not.toContain('*');
  });

  it('transporta o texto integral na URL do WhatsApp, sem perder acentos ou sinais', () => {
    const message = 'Olá Rodrigo: FRAPÊ, GLAÇÚCAR, 17 KG & 28X20 5 500X2';
    const url = new URL(buildWhatsAppSendUrl(supplier.phone, message));

    expect(url.searchParams.get('phone')).toBe('5511999998888');
    expect(url.searchParams.get('text')).toBe(message);
  });
});
