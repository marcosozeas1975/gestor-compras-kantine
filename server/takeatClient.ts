import { getAppSettings } from '../client/src/lib/authService.js';

const TAKEAT_AUTH_URL = 'https://public-api.takeat.app/oauth/token';
const TAKEAT_BASE_URL = 'https://public-api.takeat.app/v1';

let cachedToken: { accessToken: string; expiresAt: number } | null = null;

export function getTakeatApiKey(): string {
  const envKey = (process.env.TAKEAT_API_KEY || '').trim();
  if (envKey) return envKey;
  throw new Error('Chave TAKEAT_API_KEY não configurada no backend.');
}

export function isTakeatConfigured(): boolean {
  return Boolean((process.env.TAKEAT_API_KEY || '').trim());
}

export async function getTakeatAccessToken(forceRefresh = false): Promise<string> {
  const now = Date.now();
  if (!forceRefresh && cachedToken && cachedToken.expiresAt > now + 60_000) {
    return cachedToken.accessToken;
  }

  const apiKey = getTakeatApiKey();
  const bodyParams = new URLSearchParams({
    grant_type: 'api_key',
    api_key: apiKey
  });
  const response = await fetch(TAKEAT_AUTH_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: bodyParams.toString()
  });

  if (!response.ok) {
    const errorText = await response.text();
    cachedToken = null;
    throw new Error(`Falha ao autenticar na Takeat (HTTP ${response.status}): ${errorText.slice(0, 160)}`);
  }

  const data = (await response.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) {
    throw new Error('Takeat não retornou access_token.');
  }

  const expiresInSeconds = Number(data.expires_in || 900);
  cachedToken = {
    accessToken: data.access_token,
    expiresAt: now + expiresInSeconds * 1000
  };

  return data.access_token;
}

export async function takeatApiGet<T>(path: string, queryParams: Record<string, string | number | boolean | undefined> = {}): Promise<T> {
  const token = await getTakeatAccessToken();
  const url = new URL(`${TAKEAT_BASE_URL.replace(/\/$/, '')}/${path.replace(/^\//, '')}`);
  Object.entries(queryParams).forEach(([key, value]) => {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
  });

  const response = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json'
    }
  });

  if (response.status === 401 && !url.pathname.includes('/oauth/token')) {
    // Retry once with a freshly minted token if expired.
    const freshToken = await getTakeatAccessToken(true);
    const retryResponse = await fetch(url.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${freshToken}`,
        Accept: 'application/json'
      }
    });
    if (!retryResponse.ok) {
      const text = await retryResponse.text();
      throw new Error(`Takeat API error (HTTP ${retryResponse.status}): ${text.slice(0, 180)}`);
    }
    return (await retryResponse.json()) as T;
  }

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Takeat API error (HTTP ${response.status}): ${text.slice(0, 180)}`);
  }

  return (await response.json()) as T;
}

export interface TakeatRestaurantItem {
  id: number | string;
  fantasy_name: string;
}

export interface TakeatBrandItem {
  id: number | string;
  name: string;
  fantasy_name?: string;
  is_default?: boolean;
}

export interface TakeatReceivedNfeSummary {
  id: number | string;
  restaurant_id: number | string;
  brand_id?: number | string;
  brand?: { id: number; name: string; fantasy_name?: string };
  identification: {
    access_key: string;
    number?: string;
    series?: string | null;
  };
  issuer?: {
    name?: string;
    document?: string;
  };
  amounts?: {
    total?: string;
  };
  status?: {
    situation?: string;
    complete?: boolean;
  };
  timestamps?: {
    issued_at?: string;
    created_at?: string;
  };
}

export interface TakeatReceivedNfeDetailItem {
  identification?: {
    numero_item?: string;
    codigo_produto?: string;
    descricao?: string;
  };
  commercial?: {
    codigo_barras_comercial?: string;
    unidade_comercial?: string;
    quantidade_comercial?: string;
    valor_unitario_comercial?: string;
  };
  amounts?: {
    valor_total_item?: string;
  };
}

export interface TakeatReceivedNfeDetail {
  id: number;
  restaurant_id: number;
  brand_id?: number;
  identification?: {
    access_key?: string;
    number?: string;
    series?: string | null;
  };
  issuer?: {
    name?: string;
    document?: string;
  };
  amounts?: {
    total?: string;
  };
  timestamps?: {
    issued_at?: string;
  };
  invoice?: {
    identification?: {
      data_emissao?: string;
      data_entrada_saida?: string;
      numero?: string;
      serie?: string;
      chave_nfe?: string;
    };
    issuer?: {
      nome_emitente?: string;
      cnpj_emitente?: string;
    };
    totals?: {
      valor_total?: string;
    };
    items?: TakeatReceivedNfeDetailItem[];
  };
}

export async function listTakeatRestaurants(): Promise<TakeatRestaurantItem[]> {
  return takeatApiGet<TakeatRestaurantItem[]>('restaurants');
}

export async function listTakeatBrands(restaurantId: number | string): Promise<TakeatBrandItem[]> {
  return takeatApiGet<TakeatBrandItem[]>('brands', { restaurant_id: restaurantId });
}

export async function listTakeatReceivedNfes(params: {
  restaurantId: number | string;
  startDate: string;
  endDate: string;
  pendente?: boolean;
  brandId?: number | string;
}): Promise<TakeatReceivedNfeSummary[]> {
  return takeatApiGet<TakeatReceivedNfeSummary[]>('nfe-received', {
    restaurant_id: params.restaurantId,
    start_date: params.startDate,
    end_date: params.endDate,
    pendente: params.pendente ?? true,
    brand_id: params.brandId
  });
}

export async function getTakeatReceivedNfeDetail(params: {
  restaurantId: number | string;
  nfeReceivedId: number | string;
}): Promise<TakeatReceivedNfeDetail> {
  return takeatApiGet<TakeatReceivedNfeDetail>(`nfe-received/info/${params.nfeReceivedId}`, {
    restaurant_id: params.restaurantId
  });
}
