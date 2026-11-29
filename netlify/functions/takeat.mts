// Proxy da Takeat para a Netlify: substitui as rotas /api/takeat/* do server/index.ts.
// A chave TAKEAT_API_KEY fica só no ambiente da Netlify; o navegador nunca a vê.
// Toda chamada exige um usuário logado e ativo no Supabase do Gestor de Compras.
import type { Config } from "@netlify/functions";
import {
  isTakeatConfigured,
  listTakeatRestaurants,
  listTakeatBrands,
  listTakeatReceivedNfes,
  getTakeatReceivedNfeDetail
} from "../../server/takeatClient";

const json = (status: number, data: unknown) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
  });

async function requireActiveUser(req: Request): Promise<Response | null> {
  const supabaseUrl = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
  const anonKey = process.env.SUPABASE_ANON_KEY || "";
  if (!supabaseUrl || !anonKey) {
    return json(500, { error: "SUPABASE_URL/SUPABASE_ANON_KEY não configurados na Netlify." });
  }
  const authorization = req.headers.get("authorization") || "";
  if (!authorization.startsWith("Bearer ")) {
    return json(401, { error: "Sessão não informada. Entre novamente no Gestor de Compras." });
  }
  // current_profile_role() devolve o papel do usuário ativo, ou null.
  const res = await fetch(`${supabaseUrl}/rest/v1/rpc/current_profile_role`, {
    method: "POST",
    headers: {
      apikey: anonKey,
      Authorization: authorization,
      "Content-Type": "application/json"
    },
    body: "{}"
  });
  if (res.status === 401 || res.status === 403) {
    return json(401, { error: "Sessão inválida ou expirada. Entre novamente." });
  }
  if (!res.ok) return json(502, { error: `Falha ao validar a sessão (HTTP ${res.status}).` });
  const role = await res.json().catch(() => null);
  if (!role) return json(403, { error: "Usuário inativo ou sem perfil no Gestor de Compras." });
  return null;
}

export default async (req: Request) => {
  if (req.method !== "GET") return json(405, { error: "Método não permitido." });

  const url = new URL(req.url);
  const pathname = url.pathname.replace(/\/$/, "");
  const q = url.searchParams;

  if (pathname === "/api/takeat/status") {
    return json(200, {
      configured: isTakeatConfigured(),
      service: "Takeat V1 REST API",
      timestamp: new Date().toISOString()
    });
  }

  const denied = await requireActiveUser(req);
  if (denied) return denied;

  try {
    if (!isTakeatConfigured()) {
      return json(503, { error: "Integração Takeat não configurada no servidor." });
    }

    if (pathname === "/api/takeat/restaurants") {
      return json(200, { restaurants: await listTakeatRestaurants() });
    }

    if (pathname === "/api/takeat/brands") {
      const restaurantId = q.get("restaurant_id");
      if (!restaurantId) return json(400, { error: "Parâmetro restaurant_id é obrigatório." });
      return json(200, { brands: await listTakeatBrands(restaurantId) });
    }

    if (pathname === "/api/takeat/nfe-received") {
      const restaurantId = q.get("restaurant_id");
      if (!restaurantId) return json(400, { error: "Parâmetro restaurant_id é obrigatório." });
      const nfes = await listTakeatReceivedNfes({
        restaurantId,
        startDate: q.get("start_date") || "2026-10-08T00:00:00-03:00",
        endDate: q.get("end_date") || new Date().toISOString(),
        pendente: q.get("pendente") === "false" ? false : true,
        brandId: q.get("brand_id") || undefined
      });
      return json(200, { nfes });
    }

    const infoMatch = pathname.match(/^\/api\/takeat\/nfe-received\/info\/([^/]+)$/);
    if (infoMatch) {
      const restaurantId = q.get("restaurant_id");
      if (!restaurantId) return json(400, { error: "restaurant_id e id da NF-e são obrigatórios." });
      const detail = await getTakeatReceivedNfeDetail({
        restaurantId,
        nfeReceivedId: decodeURIComponent(infoMatch[1])
      });
      return json(200, { detail });
    }

    return json(404, { error: "Endpoint não encontrado" });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return json(500, { error: message });
  }
};

export const config: Config = {
  path: "/api/takeat/*"
};
