import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { LocalMcpEntry } from "../../registry/types.js";
import { logger } from "../../logger.js";
import { serviceAccountHttp, jsonResult, errorResult, readOnly, write, destructive, dateSchema, type GoogleHttp } from "../../lib/google.js";

/**
 * Google Search Console (lectura + gestionar sitemaps). La service account debe añadirse como usuario
 * en cada propiedad (Search Console → Configuración → Usuarios y permisos).
 */
const API = "https://www.googleapis.com/webmasters/v3";
const INSPECT = "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect";
const SCOPES = ["https://www.googleapis.com/auth/webmasters"];

const site = z
  .string()
  .describe("Property exactly as listed by gsc_list_sites, e.g. https://luisjdev.com/ or sc-domain:luisjdev.com");

function createSearchConsoleServer(http: GoogleHttp): McpServer {
  const server = new McpServer({ name: "search-console", version: "1.0.0" });

  server.registerTool(
    "gsc_list_sites",
    { title: "List Search Console properties", description: "List the properties the service account can access.", inputSchema: {}, annotations: readOnly },
    async () => {
      try {
        return jsonResult(await http.get(`${API}/sites`));
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  server.registerTool(
    "gsc_search_analytics",
    {
      title: "Search analytics query",
      description:
        "Clicks, impressions, CTR and position by query/page/country/device/date. " +
        "Data lags ~2 days. Max 1000 rows per call.",
      inputSchema: {
        site_url: site,
        start_date: dateSchema,
        end_date: dateSchema,
        dimensions: z.array(z.enum(["query", "page", "country", "device", "date", "searchAppearance"])).max(4).optional(),
        search_type: z.enum(["web", "image", "video", "news", "discover", "googleNews"]).optional(),
        row_limit: z.number().int().min(1).max(1000).optional(),
        start_row: z.number().int().min(0).optional(),
      },
      annotations: readOnly,
    },
    async ({ site_url, start_date, end_date, dimensions, search_type, row_limit, start_row }) => {
      try {
        return jsonResult(
          await http.post(`${API}/sites/${encodeURIComponent(site_url)}/searchAnalytics/query`, {
            startDate: start_date,
            endDate: end_date,
            dimensions: dimensions ?? ["query"],
            type: search_type ?? "web",
            rowLimit: row_limit ?? 100,
            startRow: start_row ?? 0,
          }),
        );
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  server.registerTool(
    "gsc_list_sitemaps",
    {
      title: "List sitemaps",
      description: "List submitted sitemaps and their status for a property.",
      inputSchema: { site_url: site },
      annotations: readOnly,
    },
    async ({ site_url }) => {
      try {
        return jsonResult(await http.get(`${API}/sites/${encodeURIComponent(site_url)}/sitemaps`));
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  server.registerTool(
    "gsc_submit_sitemap",
    {
      title: "Submit sitemap",
      description: "Submit (or resubmit) a sitemap URL for a property.",
      inputSchema: { site_url: site, sitemap_url: z.string().url() },
      annotations: write,
    },
    async ({ site_url, sitemap_url }) => {
      try {
        await http.put(`${API}/sites/${encodeURIComponent(site_url)}/sitemaps/${encodeURIComponent(sitemap_url)}`);
        return jsonResult({ ok: true, submitted: sitemap_url });
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  server.registerTool(
    "gsc_delete_sitemap",
    {
      title: "Delete sitemap",
      description: "Remove a submitted sitemap from a property.",
      inputSchema: { site_url: site, sitemap_url: z.string().url() },
      annotations: destructive,
    },
    async ({ site_url, sitemap_url }) => {
      try {
        await http.delete(`${API}/sites/${encodeURIComponent(site_url)}/sitemaps/${encodeURIComponent(sitemap_url)}`);
        return jsonResult({ ok: true, deleted: sitemap_url });
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  server.registerTool(
    "gsc_inspect_url",
    {
      title: "Inspect URL",
      description: "Index status of a URL (coverage, canonical, last crawl, mobile usability, rich results).",
      inputSchema: {
        site_url: site,
        inspection_url: z.string().url().describe("Fully-qualified URL inside the property"),
        language_code: z.string().optional().describe("e.g. es-ES"),
      },
      annotations: readOnly,
    },
    async ({ site_url, inspection_url, language_code }) => {
      try {
        return jsonResult(
          await http.post(INSPECT, { siteUrl: site_url, inspectionUrl: inspection_url, languageCode: language_code ?? "es" }),
        );
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  return server;
}

function loadSearchConsoleEntry(): LocalMcpEntry | null {
  const http = serviceAccountHttp(SCOPES);
  if (!http) {
    logger.warn('MCP "search-console" deshabilitado: define GOOGLE_SA_KEY_PATH (service account añadida a las propiedades).');
    return null;
  }
  return { kind: "local", name: "search-console", path: "/search-console", createServer: () => createSearchConsoleServer(http) };
}

export const searchConsoleEntry = loadSearchConsoleEntry();
