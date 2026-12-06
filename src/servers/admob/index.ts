import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { LocalMcpEntry } from "../../registry/types.js";
import { logger } from "../../logger.js";
import { oauthUserHttp, jsonResult, errorResult, readOnly, dateSchema, type GoogleHttp } from "../../lib/google.js";

/**
 * AdMob (solo lectura). La API de AdMob NO admite service accounts: exige OAuth de
 * usuario. Se hace una sola vez con `node scripts/admob-auth.mjs` (ver README) y se
 * guarda el refresh token en ADMOB_REFRESH_TOKEN. Scope: admob.readonly.
 */
const API = "https://admob.googleapis.com/v1";

const account = z.string().describe("AdMob publisher account, e.g. accounts/pub-1234567890123456 (see admob_list_accounts)");

function ymd(date: string) {
  const [year, month, day] = date.split("-").map(Number);
  return { year, month, day };
}

const reportDimensions = z
  .array(z.enum(["DATE", "MONTH", "WEEK", "APP", "AD_UNIT", "COUNTRY", "FORMAT", "PLATFORM", "AD_SOURCE", "AD_TYPE"]))
  .optional();
const reportMetrics = z
  .array(
    z.enum([
      "AD_REQUESTS",
      "CLICKS",
      "ESTIMATED_EARNINGS",
      "IMPRESSIONS",
      "IMPRESSION_CTR",
      "IMPRESSION_RPM",
      "MATCHED_REQUESTS",
      "MATCH_RATE",
      "SHOW_RATE",
    ]),
  )
  .optional();

function reportBody(a: { start_date: string; end_date: string; dimensions?: string[]; metrics?: string[]; currency?: string }) {
  return {
    reportSpec: {
      dateRange: { startDate: ymd(a.start_date), endDate: ymd(a.end_date) },
      dimensions: a.dimensions ?? ["DATE"],
      metrics: a.metrics ?? ["ESTIMATED_EARNINGS", "IMPRESSIONS", "CLICKS", "IMPRESSION_RPM", "MATCH_RATE", "SHOW_RATE"],
      localizationSettings: { currencyCode: a.currency ?? "USD", languageCode: "en-US" },
    },
  };
}

function createAdmobServer(http: GoogleHttp): McpServer {
  const server = new McpServer({ name: "admob", version: "1.0.0" });

  server.registerTool(
    "admob_list_accounts",
    { title: "List AdMob accounts", description: "List the AdMob publisher accounts of the authorized user.", inputSchema: {}, annotations: readOnly },
    async () => {
      try {
        return jsonResult(await http.get(`${API}/accounts`));
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  server.registerTool(
    "admob_list_apps",
    {
      title: "List AdMob apps",
      description: "List the apps registered in an AdMob account.",
      inputSchema: { account },
      annotations: readOnly,
    },
    async ({ account }) => {
      try {
        return jsonResult(await http.get(`${API}/${account}/apps`, { pageSize: 100 }));
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  for (const [tool, path, title] of [
    ["admob_network_report", "networkReport", "AdMob network report"],
    ["admob_mediation_report", "mediationReport", "AdMob mediation report"],
  ] as const) {
    server.registerTool(
      tool,
      {
        title,
        description:
          `Generate an ${path === "networkReport" ? "AdMob Network" : "mediation"} report (earnings, impressions, clicks, eCPM/RPM, match and show rate) ` +
          "by date/app/ad unit/country/format. Dates are YYYY-MM-DD in the account's time zone.",
        inputSchema: {
          account,
          start_date: dateSchema,
          end_date: dateSchema,
          dimensions: reportDimensions,
          metrics: reportMetrics,
          currency: z.string().length(3).optional().describe("ISO 4217, default USD"),
        },
        annotations: readOnly,
      },
      async ({ account, ...rest }) => {
        try {
          return jsonResult(await http.post(`${API}/${account}/${path}:generate`, reportBody(rest)));
        } catch (e) {
          return errorResult((e as Error).message);
        }
      },
    );
  }

  return server;
}

function loadAdmobEntry(): LocalMcpEntry | null {
  const { ADMOB_CLIENT_ID: id, ADMOB_CLIENT_SECRET: secret, ADMOB_REFRESH_TOKEN: refresh } = process.env;
  if (!id || !secret || !refresh) {
    logger.warn('MCP "admob" deshabilitado: define ADMOB_CLIENT_ID, ADMOB_CLIENT_SECRET y ADMOB_REFRESH_TOKEN (ver README).');
    return null;
  }
  const http = oauthUserHttp(id, secret, refresh);
  return { kind: "local", name: "admob", path: "/admob", createServer: () => createAdmobServer(http) };
}

export const admobEntry = loadAdmobEntry();
