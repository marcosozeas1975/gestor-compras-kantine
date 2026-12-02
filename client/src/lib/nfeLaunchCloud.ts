// Acesso ao Supabase para a tela de Lançamentos de NF-e.
// Escreve só nas tabelas novas e nas colunas novas de takeat_nfe_imports,
// para não conflitar com o salvamento geral do app (que faz upsert das
// colunas antigas a partir do estado em memória).

import { getSupabaseClient } from './supabaseClient';
import type { PaymentKind, SupplierFinanceDefaults, SupplierItemRule, SupplierProductConversion } from './nfeLaunch';
import type { TakeatNfeDetailParsed } from './takeatApi';
import type { LearnedRule } from './nfeLearning';

function client() {
  const c = getSupabaseClient();
  if (!c) throw new Error('Supabase não configurado.');
  return c;
}

const toRule = (row: Record<string, any>): SupplierItemRule => ({
  id: String(row.id),
  supplierId: String(row.supplier_id),
  restaurantId: String(row.restaurant_id),
  supplierItemCode: String(row.supplier_item_code),
  supplierItemDescription: row.supplier_item_description || undefined,
  nfeUnit: row.nfe_unit || undefined,
  productId: row.product_id || undefined,
  takeatInputName: row.takeat_input_name || undefined,
  takeatUnit: row.takeat_unit || undefined,
  takeatInputId: row.takeat_input_id ? Number(row.takeat_input_id) : undefined,
  conversionFactor: Number(row.conversion_factor || 1),
  notes: row.notes || undefined,
  updatedByName: row.updated_by_name || undefined,
  updatedAt: row.updated_at || undefined
});

export async function loadSupplierRules(supplierId: string, restaurantId: string): Promise<SupplierItemRule[]> {
  const { data, error } = await client()
    .from('supplier_item_rules')
    .select('*')
    .eq('supplier_id', supplierId)
    .eq('restaurant_id', restaurantId);
  if (error) throw error;
  return (data || []).map(toRule);
}

export async function upsertSupplierRule(
  rule: Omit<SupplierItemRule, 'id' | 'updatedAt'> & { id?: string },
  user: { id?: string; name?: string }
): Promise<SupplierItemRule> {
  const row = {
    supplier_id: rule.supplierId,
    restaurant_id: rule.restaurantId,
    supplier_item_code: rule.supplierItemCode,
    supplier_item_description: rule.supplierItemDescription || null,
    nfe_unit: rule.nfeUnit || null,
    product_id: rule.productId || null,
    takeat_input_name: rule.takeatInputName?.trim() || null,
    takeat_unit: rule.takeatUnit?.trim().toUpperCase() || null,
    takeat_input_id: rule.takeatInputId || null,
    conversion_factor: rule.conversionFactor,
    notes: rule.notes || null,
    updated_by: user.id || null,
    updated_by_name: user.name || null,
    updated_at: new Date().toISOString()
  };
  const { data, error } = await client()
    .from('supplier_item_rules')
    .upsert(row, { onConflict: 'supplier_id,restaurant_id,supplier_item_code' })
    .select('*')
    .single();
  if (error) throw error;
  return toRule(data);
}

export async function loadFinanceDefaults(supplierId: string): Promise<SupplierFinanceDefaults | undefined> {
  const { data, error } = await client()
    .from('supplier_finance_defaults')
    .select('*')
    .eq('supplier_id', supplierId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return undefined;
  return {
    supplierId: String(data.supplier_id),
    handsAccount: data.hands_account || undefined,
    paymentKind: (data.payment_kind || undefined) as PaymentKind | undefined,
    notes: data.notes || undefined
  };
}

export async function saveFinanceDefaults(defaults: SupplierFinanceDefaults, user: { id?: string; name?: string }) {
  const { error } = await client()
    .from('supplier_finance_defaults')
    .upsert({
      supplier_id: defaults.supplierId,
      hands_account: defaults.handsAccount?.trim() || null,
      payment_kind: defaults.paymentKind || null,
      notes: defaults.notes || null,
      updated_by: user.id || null,
      updated_by_name: user.name || null,
      updated_at: new Date().toISOString()
    }, { onConflict: 'supplier_id' });
  if (error) throw error;
}

/** Nomes dos insumos da Takeat já sincronizados para a loja (catálogo local). */
export async function loadTakeatInputNames(restaurantId: string): Promise<Array<{ name: string; unit?: string }>> {
  const out: Array<{ name: string; unit?: string }> = [];
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await client()
      .from('takeat_inputs')
      .select('name, unit')
      .eq('restaurant_id', restaurantId)
      .eq('active', true)
      .order('name')
      .range(from, from + pageSize - 1);
    if (error) throw error;
    out.push(...(data || []).map((r) => ({ name: String(r.name), unit: r.unit || undefined })));
    if (!data || data.length < pageSize) break;
  }
  return out;
}

export interface LaunchStatus {
  importId: string;
  accessKey: string;
  approvedAt?: string;
  approvedByName?: string;
  takeatPostedAt?: string;
  takeatPostedByName?: string;
  handsPostedAt?: string;
  handsPostedByName?: string;
  handsAccount?: string;
  paymentKind?: PaymentKind;
  launchNotes?: string;
  purchaseOrderId?: string;
  resolutionType?: string;
}

export async function loadLaunchStatuses(restaurantId: string, accessKeys: string[]): Promise<Map<string, LaunchStatus>> {
  const map = new Map<string, LaunchStatus>();
  if (accessKeys.length === 0) return map;
  const { data, error } = await client()
    .from('takeat_nfe_imports')
    .select('id, access_key, approved_at, approved_by_name, takeat_posted_at, takeat_posted_by_name, hands_posted_at, hands_posted_by_name, hands_account, payment_kind, launch_notes, purchase_order_id, resolution_type')
    .eq('restaurant_id', restaurantId)
    .in('access_key', accessKeys);
  if (error) throw error;
  for (const row of data || []) {
    map.set(String(row.access_key), {
      importId: String(row.id),
      accessKey: String(row.access_key),
      approvedAt: row.approved_at || undefined,
      approvedByName: row.approved_by_name || undefined,
      takeatPostedAt: row.takeat_posted_at || undefined,
      takeatPostedByName: row.takeat_posted_by_name || undefined,
      handsPostedAt: row.hands_posted_at || undefined,
      handsPostedByName: row.hands_posted_by_name || undefined,
      handsAccount: row.hands_account || undefined,
      paymentKind: (row.payment_kind || undefined) as PaymentKind | undefined,
      launchNotes: row.launch_notes || undefined,
      purchaseOrderId: row.purchase_order_id || undefined,
      resolutionType: row.resolution_type || undefined
    });
  }
  return map;
}

export type LaunchPatch = Partial<{
  approved_at: string | null;
  approved_by: string | null;
  approved_by_name: string | null;
  takeat_posted_at: string | null;
  takeat_posted_by_name: string | null;
  hands_posted_at: string | null;
  hands_posted_by_name: string | null;
  hands_account: string | null;
  payment_kind: PaymentKind | null;
  launch_notes: string | null;
}>;

/**
 * Grava a situação de lançamento da NF. Se a NF ainda não existe no app,
 * cria o registro com os dados básicos (status pending_review), sem mexer
 * em NFs que o fluxo antigo já guardou.
 */
export async function saveLaunchStatus(
  detail: TakeatNfeDetailParsed,
  supplierId: string | undefined,
  patch: LaunchPatch,
  user: { id?: string }
): Promise<void> {
  const c = client();
  const billing = detail.billing || { duplicatas: [], formasPagamento: [] };
  const { data: existing, error: lookupError } = await c
    .from('takeat_nfe_imports')
    .select('id')
    .eq('restaurant_id', detail.restaurantId)
    .eq('access_key', detail.accessKey)
    .maybeSingle();
  if (lookupError) throw lookupError;

  if (existing) {
    const { error } = await c
      .from('takeat_nfe_imports')
      .update({ ...patch, billing_json: billing, updated_at: new Date().toISOString() })
      .eq('id', existing.id);
    if (error) throw error;
    return;
  }

  const { error } = await c.from('takeat_nfe_imports').insert({
    id: crypto.randomUUID(),
    takeat_nfe_id: detail.id,
    restaurant_id: detail.restaurantId,
    access_key: detail.accessKey,
    invoice_number: detail.number || null,
    invoice_series: detail.series || null,
    issued_at: detail.issuedAt,
    received_at: detail.receivedAt || null,
    supplier_name: detail.supplierName,
    supplier_document: detail.supplierDocument || null,
    supplier_id: supplierId || null,
    total_amount: detail.totalAmount,
    status: 'pending_review',
    lines_json: detail.lines,
    details_fetched_at: new Date().toISOString(),
    imported_by: user.id || null,
    billing_json: billing,
    ...patch
  });
  if (error) throw error;
}

/** Conversões cadastradas na cotação (fornecedor + produto). Sem a tabela, devolve vazio. */
export async function loadProductConversions(supplierId: string, restaurantId: string): Promise<SupplierProductConversion[]> {
  const { data, error } = await client()
    .from('supplier_product_conversions')
    .select('*')
    .eq('supplier_id', supplierId)
    .eq('restaurant_id', restaurantId);
  if (error) {
    if (/does not exist|could not find the table/i.test(error.message || '')) return [];
    throw error;
  }
  return (data || []).map((row: Record<string, any>) => ({
    supplierId: String(row.supplier_id),
    restaurantId: String(row.restaurant_id),
    productId: String(row.product_id),
    supplierUnit: row.supplier_unit || undefined,
    conversionFactor: Number(row.conversion_factor || 1),
    takeatInputName: row.takeat_input_name || undefined,
    takeatUnit: row.takeat_unit || undefined
  }));
}

export async function saveProductConversions(
  conversions: SupplierProductConversion[],
  user: { id?: string; name?: string }
): Promise<void> {
  if (conversions.length === 0) return;
  const now = new Date().toISOString();
  const { error } = await client()
    .from('supplier_product_conversions')
    .upsert(conversions.map((c) => ({
      supplier_id: c.supplierId,
      restaurant_id: c.restaurantId,
      product_id: c.productId,
      supplier_unit: c.supplierUnit?.trim().toUpperCase() || null,
      conversion_factor: c.conversionFactor,
      takeat_input_name: c.takeatInputName?.trim() || null,
      takeat_unit: c.takeatUnit?.trim().toUpperCase() || null,
      updated_by: user.id || null,
      updated_by_name: user.name || null,
      updated_at: now
    })), { onConflict: 'supplier_id,restaurant_id,product_id' });
  if (error) throw error;
}

/**
 * Substitui o catálogo de insumos da loja pela lista importada: grava todos
 * como ativos e desativa os que não vieram na lista (sem apagar nada).
 */
export async function replaceTakeatInputCatalog(
  restaurantId: string,
  inputs: Array<{ name: string; unit?: string; category?: string }>
): Promise<{ active: number; deactivated: number }> {
  if (inputs.length === 0) throw new Error('A lista de insumos está vazia.');
  const c = client();
  const syncedAt = new Date().toISOString();
  const rows = inputs.map((i) => ({
    restaurant_id: restaurantId,
    name: i.name,
    unit: i.unit || null,
    category: i.category || null,
    is_master: false,
    active: true,
    synced_at: syncedAt
  }));
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await c.from('takeat_inputs').upsert(rows.slice(i, i + 500), { onConflict: 'restaurant_id,name' });
    if (error) throw error;
  }
  const { data, error } = await c
    .from('takeat_inputs')
    .update({ active: false })
    .eq('restaurant_id', restaurantId)
    .eq('active', true)
    .lt('synced_at', syncedAt)
    .select('name');
  if (error) throw error;
  return { active: rows.length, deactivated: (data || []).length };
}

// ---------------------------------------------------------------------------
// Regras aprendidas com o histórico de NFs confirmadas na Takeat


export async function saveLearnedRules(restaurantId: string, rules: LearnedRule[]): Promise<void> {
  const c = client();
  const learnedAt = new Date().toISOString();
  const rows = rules.map((r) => ({
    restaurant_id: restaurantId,
    supplier_document: r.supplierDocument,
    supplier_item_code: r.supplierItemCode,
    supplier_name: r.supplierName,
    supplier_item_description: r.supplierItemDescription,
    nfe_unit: r.nfeUnit || null,
    takeat_input_id: r.takeatInputId,
    conversion_factor: r.conversionFactor,
    samples: r.samples,
    conflicting: r.conflicting,
    alternatives: r.alternatives,
    last_invoice_key: r.lastInvoiceKey,
    last_seen_at: r.lastSeenAt,
    learned_at: learnedAt
  }));
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await c.from('nfe_learned_rules')
      .upsert(rows.slice(i, i + 500), { onConflict: 'restaurant_id,supplier_document,supplier_item_code' });
    if (error) throw error;
  }
}

export interface StoredLearnedRule {
  supplierItemCode: string;
  supplierItemDescription?: string;
  nfeUnit?: string;
  takeatInputId?: number;
  conversionFactor?: number;
  samples: number;
  conflicting: boolean;
  alternatives: Array<{ takeatInputId: number; conversionFactor: number; samples: number }>;
}

export async function loadLearnedRules(restaurantId: string, supplierDocument: string): Promise<StoredLearnedRule[]> {
  const { data, error } = await client()
    .from('nfe_learned_rules')
    .select('*')
    .eq('restaurant_id', restaurantId)
    .eq('supplier_document', supplierDocument);
  if (error) {
    if (/does not exist|could not find the table/i.test(error.message || '')) return [];
    throw error;
  }
  return (data || []).map((r: Record<string, any>) => ({
    supplierItemCode: String(r.supplier_item_code),
    supplierItemDescription: r.supplier_item_description || undefined,
    nfeUnit: r.nfe_unit || undefined,
    takeatInputId: r.takeat_input_id ? Number(r.takeat_input_id) : undefined,
    conversionFactor: r.conversion_factor != null ? Number(r.conversion_factor) : undefined,
    samples: Number(r.samples || 0),
    conflicting: Boolean(r.conflicting),
    alternatives: Array.isArray(r.alternatives) ? r.alternatives : []
  }));
}

/** Catálogo de insumos com o ID da Takeat (para traduzir ID → nome). */
export async function loadTakeatInputsById(restaurantId: string): Promise<Map<number, { name: string; unit?: string }>> {
  const map = new Map<number, { name: string; unit?: string }>();
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await client()
      .from('takeat_inputs')
      .select('takeat_input_id, name, unit')
      .eq('restaurant_id', restaurantId)
      .not('takeat_input_id', 'is', null)
      .order('takeat_input_id')
      .range(from, from + pageSize - 1);
    if (error) throw error;
    for (const r of data || []) map.set(Number(r.takeat_input_id), { name: String(r.name), unit: r.unit || undefined });
    if (!data || data.length < pageSize) break;
  }
  return map;
}
