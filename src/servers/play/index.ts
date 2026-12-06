import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { LocalMcpEntry } from "../../registry/types.js";
import { logger } from "../../logger.js";
import { serviceAccountHttp, jsonResult, errorResult, readOnly, write, dateSchema, type GoogleHttp } from "../../lib/google.js";

/**
 * Google Play (lectura + responder reseñas): Play Developer Reporting API (vitals: crashes, ANR,
 * errores agrupados) y Android Publisher API (reseñas). La service account debe estar
 * invitada en Play Console con permisos de ver datos de la app / ver información de la app.
 */
const REPORTING = "https://playdeveloperreporting.googleapis.com/v1beta1";
const PUBLISHER = "https://androidpublisher.googleapis.com/androidpublisher/v3";
const SCOPES = [
  "https://www.googleapis.com/auth/playdeveloperreporting",
  "https://www.googleapis.com/auth/androidpublisher",
];

const pkg = z.string().describe("Package name, e.g. com.luisjdev.libros");

function ymd(date: string, timeZone?: string) {
  const [year, month, day] = date.split("-").map(Number);
  return { year, month, day, ...(timeZone ? { timeZone: { id: timeZone } } : {}) };
}

function createPlayServer(http: GoogleHttp): McpServer {
  const server = new McpServer({ name: "play", version: "1.0.0" });

  server.registerTool(
    "play_list_apps",
    {
      title: "List Play apps",
      description: "List the apps the service account can see in Play Console (vitals access).",
      inputSchema: {},
      annotations: readOnly,
    },
    async () => {
      try {
        return jsonResult(await http.get(`${REPORTING}/apps:search`));
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  for (const [tool, set, label, defaultMetrics] of [
    ["play_crash_rate", "crashRateMetricSet", "crash rate", ["crashRate", "userPerceivedCrashRate", "distinctUsers"]],
    ["play_anr_rate", "anrRateMetricSet", "ANR rate", ["anrRate", "userPerceivedAnrRate", "distinctUsers"]],
  ] as const) {
    server.registerTool(
      tool,
      {
        title: `Play ${label}`,
        description:
          `Query the ${label} timeline from Android vitals (daily, America/Los_Angeles). ` +
          "Empty results usually mean the app is below Play's minimum-volume threshold, or the dates are too recent " +
          "(vitals lag 1-2 days). Optional dimensions: versionCode, deviceModel, apiLevel, countryCode.",
        inputSchema: {
          package_name: pkg,
          start_date: dateSchema.describe("Start date (YYYY-MM-DD)"),
          end_date: dateSchema.describe("End date, exclusive (YYYY-MM-DD)"),
          dimensions: z.array(z.string()).optional(),
          metrics: z.array(z.string()).optional().describe(`Default: ${defaultMetrics.join(", ")}`),
        },
        annotations: readOnly,
      },
      async ({ package_name, start_date, end_date, dimensions, metrics }) => {
        try {
          const tz = "America/Los_Angeles";
          const data = await http.post(`${REPORTING}/apps/${package_name}/${set}:query`, {
            timelineSpec: {
              aggregationPeriod: "DAILY",
              startTime: ymd(start_date, tz),
              endTime: ymd(end_date, tz),
            },
            dimensions,
            metrics: metrics ?? [...defaultMetrics],
            pageSize: 1000,
          });
          const empty = !data || Object.keys(data as object).length === 0;
          return jsonResult(empty ? { rows: [], note: "No data returned (below volume threshold or range too recent)." } : data);
        } catch (e) {
          return errorResult((e as Error).message);
        }
      },
    );
  }

  server.registerTool(
    "play_error_issues",
    {
      title: "Play grouped error issues",
      description:
        "Search grouped crash/ANR issues from Android vitals for the last N days (default 30). " +
        "Optional filter, e.g. `errorIssueType = CRASH` or `versionCode = 20`.",
      inputSchema: {
        package_name: pkg,
        days: z.number().int().min(1).max(60).optional(),
        filter: z.string().optional(),
        page_size: z.number().int().min(1).max(100).optional(),
      },
      annotations: readOnly,
    },
    async ({ package_name, days, filter, page_size }) => {
      try {
        const end = new Date(Date.now() - 2 * 86_400_000);
        const start = new Date(end.getTime() - (days ?? 30) * 86_400_000);
        const params: Record<string, unknown> = {
          "interval.startTime.year": start.getUTCFullYear(),
          "interval.startTime.month": start.getUTCMonth() + 1,
          "interval.startTime.day": start.getUTCDate(),
          "interval.endTime.year": end.getUTCFullYear(),
          "interval.endTime.month": end.getUTCMonth() + 1,
          "interval.endTime.day": end.getUTCDate(),
          pageSize: page_size ?? 25,
        };
        if (filter) params.filter = filter;
        const data = await http.get(`${REPORTING}/apps/${package_name}/errorIssues:search`, params);
        const empty = !data || Object.keys(data as object).length === 0;
        return jsonResult(empty ? { errorIssues: [], note: "No issues returned (below volume threshold or none in range)." } : data);
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  server.registerTool(
    "play_reviews",
    {
      title: "Play reviews (last 7 days)",
      description:
        "List user reviews. The Google API only returns reviews created or modified in the last 7 days.",
      inputSchema: {
        package_name: pkg,
        max_results: z.number().int().min(1).max(100).optional(),
        translation_language: z.string().optional().describe("e.g. es"),
        token: z.string().optional().describe("Pagination token from a previous call"),
      },
      annotations: readOnly,
    },
    async ({ package_name, max_results, translation_language, token }) => {
      try {
        const params: Record<string, unknown> = { maxResults: max_results ?? 50 };
        if (translation_language) params.translationLanguage = translation_language;
        if (token) params.token = token;
        const data = await http.get(`${PUBLISHER}/applications/${package_name}/reviews`, params);
        const empty = !data || Object.keys(data as object).length === 0;
        return jsonResult(empty ? { reviews: [], note: "No reviews in the last 7 days." } : data);
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  server.registerTool(
    "play_reply_review",
    {
      title: "Reply to a Play review",
      description: "Publish (or replace) the developer reply to a review. Public and visible to the user; max 350 characters.",
      inputSchema: {
        package_name: pkg,
        review_id: z.string().describe("reviewId from play_reviews"),
        reply_text: z.string().min(1).max(350),
      },
      annotations: write,
    },
    async ({ package_name, review_id, reply_text }) => {
      try {
        return jsonResult(
          await http.post(`${PUBLISHER}/applications/${package_name}/reviews/${encodeURIComponent(review_id)}:reply`, {
            replyText: reply_text,
          }),
        );
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  return server;
}

function loadPlayEntry(): LocalMcpEntry | null {
  const http = serviceAccountHttp(SCOPES);
  if (!http) {
    logger.warn('MCP "play" deshabilitado: define GOOGLE_SA_KEY_PATH (service account con acceso en Play Console).');
    return null;
  }
  return { kind: "local", name: "play", path: "/play", createServer: () => createPlayServer(http) };
}

export const playEntry = loadPlayEntry();
