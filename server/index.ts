import express from "express";
import { createServer } from "http";
import path from "path";
import { fileURLToPath } from "url";
import {
  isTakeatConfigured,
  listTakeatRestaurants,
  listTakeatBrands,
  listTakeatReceivedNfes,
  getTakeatReceivedNfeDetail
} from "./takeatClient.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const server = createServer(app);

  app.use(express.json({ limit: "4mb" }));

  // ---------------------------------------------------------------------------
  // Proxy seguro da Takeat: autenticação no backend sem expor chave nem tokens.
  // ---------------------------------------------------------------------------
  app.get("/api/takeat/status", (_req, res) => {
    res.json({
      configured: isTakeatConfigured(),
      service: "Takeat V1 REST API",
      timestamp: new Date().toISOString()
    });
  });

  app.get("/api/takeat/restaurants", async (_req, res) => {
    try {
      if (!isTakeatConfigured()) {
        return res.status(503).json({ error: "Integração Takeat não configurada no servidor." });
      }
      const restaurants = await listTakeatRestaurants();
      res.json({ restaurants });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: message });
    }
  });

  app.get("/api/takeat/brands", async (req, res) => {
    try {
      const restaurantId = req.query.restaurant_id ? String(req.query.restaurant_id) : undefined;
      if (!restaurantId) {
        return res.status(400).json({ error: "Parâmetro restaurant_id é obrigatório." });
      }
      const brands = await listTakeatBrands(restaurantId);
      res.json({ brands });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: message });
    }
  });

  app.get("/api/takeat/nfe-received", async (req, res) => {
    try {
      const restaurantId = req.query.restaurant_id ? String(req.query.restaurant_id) : undefined;
      const startDate = req.query.start_date ? String(req.query.start_date) : "2026-10-08T00:00:00-03:00";
      const endDate = req.query.end_date ? String(req.query.end_date) : new Date().toISOString();
      const pendente = req.query.pendente === "false" ? false : true;
      const brandId = req.query.brand_id ? String(req.query.brand_id) : undefined;

      if (!restaurantId) {
        return res.status(400).json({ error: "Parâmetro restaurant_id é obrigatório." });
      }

      const nfes = await listTakeatReceivedNfes({
        restaurantId,
        startDate,
        endDate,
        pendente,
        brandId
      });

      res.json({ nfes });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: message });
    }
  });

  app.get("/api/takeat/nfe-received/info/:id", async (req, res) => {
    try {
      const restaurantId = req.query.restaurant_id ? String(req.query.restaurant_id) : undefined;
      const nfeId = req.params.id;

      if (!restaurantId || !nfeId) {
        return res.status(400).json({ error: "restaurant_id e id da NF-e são obrigatórios." });
      }

      const detail = await getTakeatReceivedNfeDetail({
        restaurantId,
        nfeReceivedId: nfeId
      });

      res.json({ detail });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: message });
    }
  });

  // Serve static files from dist/public in production
  const staticPath =
    process.env.NODE_ENV === "production"
      ? path.resolve(__dirname, "public")
      : path.resolve(__dirname, "..", "dist", "public");

  app.use(express.static(staticPath));

  // Handle client-side routing - serve index.html for all non-API routes
  app.get("*", (req, res) => {
    if (req.path.startsWith("/api/")) {
      return res.status(404).json({ error: "Endpoint não encontrado" });
    }
    res.sendFile(path.join(staticPath, "index.html"));
  });

  const port = process.env.PORT || 3000;

  server.listen(port, () => {
    console.log(`Server running on http://localhost:${port}/`);
  });
}

startServer().catch(console.error);
