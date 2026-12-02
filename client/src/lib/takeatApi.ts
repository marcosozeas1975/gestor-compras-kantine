import { UnitOfMeasure } from '../types';
import { getSupabaseClient } from './supabaseClient';
// Envia a sessão do usuário logado: o proxy da Takeat recusa chamadas anônimas.
async function takeatFetch(input: string): Promise<Response> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  const client = getSupabaseClient();
  if (client) {
    const { data } = await client.auth.getSession();
    const token = data.session?.access_token;
    if (token) headers.Authorization = `Bearer ${token}`;
  }
  return fetch(input, { headers });
}


export interface TakeatIntegrationStatus {
  configured: boolean;
  service: string;
  timestamp: string;
}

export interface TakeatRestaurantOption {
  id: string;
  name: string;
}

export interface TakeatBrandOption {
  id: string;
  name: string;
  isDefault?: boolean;
}

export interface TakeatNfeListItem {
  id: string;
  restaurantId: string;
  brandId?: string;
  accessKey: string;
  number?: string;
  series?: string;
  issuedAt: string;
  supplierName: string;
  supplierDocument?: string;
  totalAmount: number;
  situation?: string;
  /** ciencia | confirmacao | ... — "confirmacao" = já recebida na Takeat. */
  manifestationType?: string;
  /** false = a Takeat só tem o resumo da NF (ainda sem itens). */
  complete?: boolean;
}

/**
 * Linha do registro C170 (SPED) que a Takeat gera ao confirmar a NF:
 * qual insumo recebeu o item e quanto entrou no estoque.
 */
export interface TakeatStockLine {
  itemNumber: string;
  takeatInputId: number;
  stockQuantity: number;
  value?: number;
}

/** Lê os registros C170 do SPED gerado pela Takeat na confirmação da NF. */
export function parseSpedStockLines(body?: string): TakeatStockLine[] {
  if (!body) return [];
  const toNum = (v?: string) => Number(String(v || '').replace(/\./g, '').replace(',', '.'));
  const out: TakeatStockLine[] = [];
  for (const raw of body.split(/\r?\n/)) {
    const f = raw.split('|');
    if (f[1] !== 'C170') continue;
    const inputId = Number(f[3]);
    const qty = toNum(f[5]);
    if (!Number.isFinite(inputId) || inputId <= 0 || !(qty > 0)) continue;
    const value = toNum(f[7]);
    out.push({ itemNumber: String(f[2]), takeatInputId: inputId, stockQuantity: qty, value: Number.isFinite(value) ? value : undefined });
  }
  return out;
}

export interface TakeatNfeLineParsed {
  lineNumber: string;
  takeatSku?: string;
  takeatBarcode?: string;
  productName: string;
  unit: UnitOfMeasure;
  /** Unidade comercial exatamente como veio na NF-e (ex.: CX, PC, GL). */
  rawUnit?: string;
  quantity: number;
  unitPrice?: number;
  totalPrice?: number;
}

export interface TakeatNfeBilling {
  duplicatas: Array<{ numero?: string; vencimento?: string; valor: number }>;
  formasPagamento: Array<{ forma?: string; valor: number }>;
}

export interface TakeatNfeDetailParsed {
  id: string;
  restaurantId: string;
  brandId?: string;
  accessKey: string;
  number?: string;
  series?: string;
  issuedAt: string;
  receivedAt?: string;
  supplierName: string;
  supplierDocument?: string;
  totalAmount: number;
  lines: TakeatNfeLineParsed[];
  billing?: TakeatNfeBilling;
  manifestationType?: string;
  /** Preenchido só em NFs já confirmadas na Takeat. */
  stockLines?: TakeatStockLine[];
}

function normalizeUnit(raw?: string): UnitOfMeasure {
  const clean = (raw || '').trim().toUpperCase();
  if (clean === 'KG' || clean === 'QUILO') return 'KG';
  if (clean === 'L' || clean === 'LT' || clean === 'LITRO') return 'L';
  if (clean === 'ML') return 'ML';
  if (clean === 'CX' || clean === 'CAIXA') return 'CX';
  if (clean === 'PCT' || clean === 'PACOTE') return 'PCT';
  if (clean === 'FD' || clean === 'FARDO') return 'FD';
  if (clean === 'LATA') return 'LATA';
  if (clean === 'MÇ' || clean === 'MACO') return 'MÇ';
  return 'UN';
}

export async function fetchTakeatStatus(): Promise<TakeatIntegrationStatus> {
  const res = await takeatFetch('/api/takeat/status');
  if (!res.ok) throw new Error(`Falha ao consultar status da Takeat (HTTP ${res.status})`);
  return res.json();
}

export async function fetchTakeatRestaurants(): Promise<TakeatRestaurantOption[]> {
  const res = await takeatFetch('/api/takeat/restaurants');
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  const data = await res.json();
  return (data.restaurants || []).map((r: { id: number | string; fantasy_name: string }) => ({
    id: String(r.id),
    name: r.fantasy_name || `Loja #${r.id}`
  }));
}

export async function fetchTakeatBrands(restaurantId: string): Promise<TakeatBrandOption[]> {
  const res = await takeatFetch(`/api/takeat/brands?restaurant_id=${encodeURIComponent(restaurantId)}`);
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  const data = await res.json();
  return (data.brands || []).map((b: { id: number | string; name: string; fantasy_name?: string; is_default?: boolean }) => ({
    id: String(b.id),
    name: b.fantasy_name || b.name,
    isDefault: b.is_default === true
  }));
}

export async function fetchTakeatReceivedNfes(params: {
  restaurantId: string;
  startDate: string;
  endDate?: string;
  brandId?: string;
  pendente?: boolean;
}): Promise<TakeatNfeListItem[]> {
  const query = new URLSearchParams({
    restaurant_id: params.restaurantId,
    start_date: params.startDate
  });
  if (params.endDate) query.set('end_date', params.endDate);
  if (params.brandId) query.set('brand_id', params.brandId);
  if (params.pendente !== undefined) query.set('pendente', String(params.pendente));

  const res = await takeatFetch(`/api/takeat/nfe-received?${query.toString()}`);
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  const data = await res.json();
  return (data.nfes || []).map((row: any) => ({
    id: String(row.id),
    restaurantId: String(row.restaurant_id),
    brandId: row.brand_id ? String(row.brand_id) : undefined,
    accessKey: String(row.identification?.access_key || ''),
    number: row.identification?.number ? String(row.identification.number) : undefined,
    series: row.identification?.series ? String(row.identification.series) : undefined,
    issuedAt: String(row.timestamps?.issued_at || row.timestamps?.created_at || new Date().toISOString()),
    supplierName: String(row.issuer?.name || 'Fornecedor não identificado'),
    supplierDocument: row.issuer?.document ? String(row.issuer.document) : undefined,
    totalAmount: Number(row.amounts?.total || 0),
    situation: row.status?.situation ? String(row.status.situation) : undefined,
    manifestationType: row.manifestation?.type ? String(row.manifestation.type) : undefined,
    complete: row.status?.complete === undefined ? undefined : Boolean(row.status.complete)
  }));
}

export async function fetchTakeatNfeDetail(params: {
  restaurantId: string;
  nfeReceivedId: string;
}): Promise<TakeatNfeDetailParsed> {
  const query = new URLSearchParams({ restaurant_id: params.restaurantId });
  const res = await takeatFetch(`/api/takeat/nfe-received/info/${encodeURIComponent(params.nfeReceivedId)}?${query.toString()}`);
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  const { detail } = await res.json();
  const rawItems = detail?.invoice?.items || [];
  const lines: TakeatNfeLineParsed[] = rawItems.map((item: any, idx: number) => {
    const qty = Number(item.commercial?.quantidade_comercial || 1);
    const unitPrice = item.commercial?.valor_unitario_comercial != null ? Number(item.commercial.valor_unitario_comercial) : undefined;
    const total = item.amounts?.valor_total_item != null ? Number(item.amounts.valor_total_item) : (unitPrice ? qty * unitPrice : undefined);
    return {
      lineNumber: String(item.identification?.numero_item || idx + 1),
      takeatSku: item.identification?.codigo_produto ? String(item.identification.codigo_produto) : undefined,
      takeatBarcode: item.commercial?.codigo_barras_comercial ? String(item.commercial.codigo_barras_comercial) : undefined,
      productName: String(item.identification?.descricao || `Item ${idx + 1}`),
      unit: normalizeUnit(item.commercial?.unidade_comercial),
      rawUnit: item.commercial?.unidade_comercial ? String(item.commercial.unidade_comercial).trim().toUpperCase() : undefined,
      quantity: qty > 0 ? qty : 1,
      unitPrice,
      totalPrice: total
    };
  });

  return {
    id: String(detail.id),
    restaurantId: String(detail.restaurant_id),
    brandId: detail.brand_id ? String(detail.brand_id) : undefined,
    accessKey: String(detail.identification?.access_key || detail.invoice?.identification?.chave_nfe || ''),
    number: detail.invoice?.identification?.numero || detail.identification?.number || undefined,
    series: detail.invoice?.identification?.serie || detail.identification?.series || undefined,
    issuedAt: String(detail.invoice?.identification?.data_emissao || detail.timestamps?.issued_at || new Date().toISOString()),
    receivedAt: detail.invoice?.identification?.data_entrada_saida ? String(detail.invoice.identification.data_entrada_saida) : undefined,
    supplierName: String(detail.invoice?.issuer?.nome_emitente || detail.issuer?.name || 'Fornecedor não informado'),
    supplierDocument: detail.invoice?.issuer?.cnpj_emitente || detail.issuer?.document || undefined,
    totalAmount: Number(detail.invoice?.totals?.valor_total || detail.amounts?.total || 0),
    lines,
    manifestationType: detail.manifestation?.type ? String(detail.manifestation.type) : undefined,
    stockLines: parseSpedStockLines(detail.fiscal?.sped?.body),
    billing: {
      duplicatas: (detail.invoice?.billing?.duplicatas || []).map((dup: any) => ({
        numero: dup.numero ? String(dup.numero) : undefined,
        vencimento: dup.data_vencimento ? String(dup.data_vencimento) : undefined,
        valor: Number(dup.valor || 0)
      })),
      formasPagamento: (detail.invoice?.billing?.formas_pagamento || []).map((fp: any) => ({
        forma: fp.forma_pagamento ? String(fp.forma_pagamento) : undefined,
        valor: Number(fp.valor_pagamento || 0)
      }))
    }
  };
}
