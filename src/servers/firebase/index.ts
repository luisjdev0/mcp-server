import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { LocalMcpEntry } from "../../registry/types.js";
import { logger } from "../../logger.js";
import { serviceAccountHttp, jsonResult, errorResult, readOnly, write, destructive, type GoogleHttp } from "../../lib/google.js";

/**
 * Firebase (lectura + publicar Remote Config) con la service account compartida.
 *
 * - Firebase Management API: proyectos y apps.
 * - Remote Config: plantilla vigente y versiones.
 * - Crashlytics: Google NO ofrece una API REST para consultar issues. La vía
 *   soportada es el export a BigQuery (Firebase Console → Project settings →
 *   Integrations → BigQuery). Si el export está activo, `firebase_crashlytics_top_issues`
 *   consulta la tabla `<proyecto>.firebase_crashlytics.<paquete>_ANDROID`. La service
 *   account necesita BigQuery Job User + BigQuery Data Viewer sobre ese proyecto.
 *   Solo se ejecuta SQL propio (parametrizado), nunca SQL arbitrario del cliente.
 */
const MGMT = "https://firebase.googleapis.com/v1beta1";
const RC = "https://firebaseremoteconfig.googleapis.com/v1";
const FCM = "https://fcm.googleapis.com/v1";
const BQ = "https://bigquery.googleapis.com/bigquery/v2";
const SCOPES = [
  "https://www.googleapis.com/auth/firebase",
  "https://www.googleapis.com/auth/cloud-platform",
  "https://www.googleapis.com/auth/bigquery",
];

const projectId = z.string().regex(/^[a-z][a-z0-9-]{4,29}$/, "Firebase/GCP project ID").describe("Firebase project ID, e.g. luisjdev-lumen");

function createFirebaseServer(http: GoogleHttp): McpServer {
  const server = new McpServer({ name: "firebase", version: "1.0.0" });

  server.registerTool(
    "firebase_list_projects",
    { title: "List Firebase projects", description: "List Firebase projects visible to the service account.", inputSchema: {}, annotations: readOnly },
    async () => {
      try {
        return jsonResult(await http.get(`${MGMT}/projects`, { pageSize: 100 }));
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  server.registerTool(
    "firebase_list_apps",
    {
      title: "List Firebase apps",
      description: "List the Android, iOS and web apps registered in a Firebase project.",
      inputSchema: { project_id: projectId },
      annotations: readOnly,
    },
    async ({ project_id }) => {
      try {
        return jsonResult(await http.get(`${MGMT}/projects/${project_id}:searchApps`, { pageSize: 100 }));
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  server.registerTool(
    "firebase_remote_config_get",
    {
      title: "Get Remote Config template",
      description: "Return the current Remote Config template (parameters, conditions) of a project.",
      inputSchema: { project_id: projectId },
      annotations: readOnly,
    },
    async ({ project_id }) => {
      try {
        return jsonResult(await http.get(`${RC}/projects/${project_id}/remoteConfig`));
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  server.registerTool(
    "firebase_remote_config_versions",
    {
      title: "List Remote Config versions",
      description: "List recent Remote Config versions (who changed what and when).",
      inputSchema: { project_id: projectId, page_size: z.number().int().min(1).max(50).optional() },
      annotations: readOnly,
    },
    async ({ project_id, page_size }) => {
      try {
        return jsonResult(await http.get(`${RC}/projects/${project_id}/remoteConfig:listVersions`, { pageSize: page_size ?? 10 }));
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  server.registerTool(
    "firebase_remote_config_publish",
    {
      title: "Publish Remote Config template",
      description:
        "Publish a full Remote Config template (replaces the current one!). Fetches the current ETag automatically so concurrent edits are rejected. " +
        "Pass the complete template (parameters, conditions, parameterGroups) — start from firebase_remote_config_get and modify it. " +
        "Use validate_only=true first to dry-run.",
      inputSchema: {
        project_id: projectId,
        template: z.record(z.unknown()).describe("Full RemoteConfig template object"),
        validate_only: z.boolean().optional(),
      },
      annotations: write,
    },
    async ({ project_id, template, validate_only }) => {
      try {
        const url = `${RC}/projects/${project_id}/remoteConfig`;
        const { headers } = await http.getWithHeaders(url);
        const etag = headers["etag"];
        if (!etag) return errorResult("No ETag returned by Remote Config; aborting.");
        const { etag: _ignored, ...body } = template as Record<string, unknown>;
        const res = await http.put(validate_only ? `${url}?validateOnly=true` : url, body, { "If-Match": etag });
        return jsonResult({ ok: true, validated_only: !!validate_only, result: res });
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  server.registerTool(
    "firebase_remote_config_rollback",
    {
      title: "Roll back Remote Config",
      description: "Roll back Remote Config to a previous version number (see firebase_remote_config_versions). Creates a new version with that content.",
      inputSchema: { project_id: projectId, version_number: z.string().regex(/^\d+$/) },
      annotations: destructive,
    },
    async ({ project_id, version_number }) => {
      try {
        return jsonResult(await http.post(`${RC}/projects/${project_id}/remoteConfig:rollback`, { versionNumber: version_number }));
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  server.registerTool(
    "firebase_send_notification",
    {
      title: "Send FCM notification",
      description:
        "Send a push notification via Firebase Cloud Messaging to exactly one target: a topic, a device token or a condition (e.g. \"'news' in topics\"). " +
        "Use validate_only=true to dry-run. Real sends reach real users.",
      inputSchema: {
        project_id: projectId,
        topic: z.string().optional(),
        token: z.string().optional(),
        condition: z.string().optional(),
        title: z.string().max(200),
        body: z.string().max(1000),
        data: z.record(z.string()).optional().describe("Custom string key/values"),
        validate_only: z.boolean().optional(),
      },
      annotations: write,
    },
    async ({ project_id, topic, token, condition, title, body, data, validate_only }) => {
      try {
        const targets = [topic, token, condition].filter(Boolean);
        if (targets.length !== 1) return errorResult("Provide exactly one of topic, token or condition.");
        const message: Record<string, unknown> = { notification: { title, body }, ...(data ? { data } : {}) };
        if (topic) message.topic = topic;
        if (token) message.token = token;
        if (condition) message.condition = condition;
        return jsonResult(await http.post(`${FCM}/projects/${project_id}/messages:send`, { message, validate_only: !!validate_only }));
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  server.registerTool(
    "firebase_bigquery_query",
    {
      title: "BigQuery query (Firebase exports)",
      description:
        "Run a read-only SQL query (SELECT/WITH) in a project's BigQuery, e.g. Crashlytics (`<project>.firebase_crashlytics.<package>_ANDROID`) " +
        "or Analytics exports. Billed bytes capped at 2 GiB per query.",
      inputSchema: { project_id: projectId, sql: z.string().min(6).max(8000), max_results: z.number().int().min(1).max(1000).optional() },
      annotations: readOnly,
    },
    async ({ project_id, sql, max_results }) => {
      try {
        const q = sql.trim().replace(/;+\s*$/, "");
        if (!/^(select|with)\b/i.test(q) || q.includes(";")) return errorResult("Only a single SELECT/WITH statement is allowed.");
        return jsonResult(
          await http.post(`${BQ}/projects/${project_id}/queries`, {
            query: q,
            useLegacySql: false,
            maxResults: max_results ?? 200,
            timeoutMs: 25_000,
            maximumBytesBilled: String(2 * 1024 ** 3),
          }),
        );
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  server.registerTool(
    "firebase_crashlytics_top_issues",
    {
      title: "Crashlytics top issues (BigQuery export)",
      description:
        "Top Crashlytics issues by event count over the last N days, from the BigQuery export. " +
        "Requires the Crashlytics → BigQuery export to be enabled for the app; otherwise the table " +
        "does not exist and the error says so. Optionally filter by app version (display_version, e.g. 3.8.1).",
      inputSchema: {
        project_id: projectId,
        package_name: z.string().regex(/^[A-Za-z][A-Za-z0-9_.]*$/).describe("Android package, e.g. com.luisjdev.libros"),
        days: z.number().int().min(1).max(90).optional(),
        version: z.string().max(40).optional().describe("Filter by display version"),
        platform: z.enum(["ANDROID", "IOS"]).optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
      annotations: readOnly,
    },
    async ({ project_id, package_name, days, version, platform, limit }) => {
      try {
        const table = `${project_id}.firebase_crashlytics.${package_name.replace(/\./g, "_")}_${platform ?? "ANDROID"}`;
        const query =
          `SELECT issue_id, ANY_VALUE(issue_title) AS title, ANY_VALUE(issue_subtitle) AS subtitle, ` +
          `COUNT(*) AS events, COUNT(DISTINCT installation_uuid) AS users, ` +
          `COUNTIF(is_fatal) AS fatal_events, MAX(event_timestamp) AS last_seen ` +
          `FROM \`${table}\` ` +
          `WHERE event_timestamp >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL @days DAY) ` +
          `AND (@version IS NULL OR application.display_version = @version) ` +
          `GROUP BY issue_id ORDER BY events DESC LIMIT @limit`;
        const data = await http.post(`${BQ}/projects/${project_id}/queries`, {
          query,
          useLegacySql: false,
          parameterMode: "NAMED",
          queryParameters: [
            { name: "days", parameterType: { type: "INT64" }, parameterValue: { value: String(days ?? 7) } },
            { name: "version", parameterType: { type: "STRING" }, parameterValue: version ? { value: version } : { value: null } },
            { name: "limit", parameterType: { type: "INT64" }, parameterValue: { value: String(limit ?? 15) } },
          ],
          timeoutMs: 25_000,
          maximumBytesBilled: String(2 * 1024 ** 3),
        });
        return jsonResult(data);
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  return server;
}

function loadFirebaseEntry(): LocalMcpEntry | null {
  const http = serviceAccountHttp(SCOPES);
  if (!http) {
    logger.warn('MCP "firebase" deshabilitado: define GOOGLE_SA_KEY_PATH (service account con acceso al proyecto Firebase).');
    return null;
  }
  return { kind: "local", name: "firebase", path: "/firebase", createServer: () => createFirebaseServer(http) };
}

export const firebaseEntry = loadFirebaseEntry();
