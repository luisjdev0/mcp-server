import { GoogleAuth, OAuth2Client } from "google-auth-library";
import { z } from "zod";

/**
 * Cliente HTTP autenticado contra APIs de Google, compartido por los MCPs locales
 * (play, firebase, search-console, admob). Cada MCP pide sus propios scopes: la
 * misma service account sirve para todos, pero solo con los permisos que el
 * dueño le haya concedido en cada producto (Play Console, Firebase, GSC...).
 */
export interface GoogleHttp {
  get<T = unknown>(url: string, params?: Record<string, unknown>): Promise<T>;
  post<T = unknown>(url: string, body?: unknown, params?: Record<string, unknown>): Promise<T>;
  put<T = unknown>(url: string, body?: unknown, headers?: Record<string, string>): Promise<T>;
  delete<T = unknown>(url: string): Promise<T>;
  /** GET devolviendo también las cabeceras (p. ej. ETag de Remote Config). */
  getWithHeaders<T = unknown>(url: string): Promise<{ data: T; headers: Record<string, string> }>;
}

const MAX_RESULT_CHARS = 60_000;

type Raw = { data: unknown; headers?: Record<string, unknown> };

function wrap(client: { request: (opts: Record<string, unknown>) => Promise<Raw> }): GoogleHttp {
  async function callRaw(
    method: "GET" | "POST" | "PUT" | "DELETE",
    url: string,
    body?: unknown,
    params?: Record<string, unknown>,
    headers?: Record<string, string>,
  ): Promise<Raw> {
    try {
      return await client.request({ url, method, data: body, params, headers, timeout: 30_000 });
    } catch (err) {
      const e = err as { response?: { status?: number; data?: unknown }; message?: string };
      const status = e.response?.status;
      const detail = e.response?.data ? JSON.stringify(e.response.data) : e.message;
      throw new Error(`Google API error${status ? ` (${status})` : ""}: ${detail}`);
    }
  }
  const call = async <T>(...a: Parameters<typeof callRaw>) => (await callRaw(...a)).data as T;
  return {
    get: (url, params) => call("GET", url, undefined, params),
    post: (url, body, params) => call("POST", url, body, params),
    put: (url, body, headers) => call("PUT", url, body, undefined, headers),
    delete: (url) => call("DELETE", url),
    getWithHeaders: async <T>(url: string) => {
      const r = await callRaw("GET", url);
      return { data: r.data as T, headers: Object.fromEntries(Object.entries(r.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)])) };
    },
  };
}

/** Service account compartida. Devuelve null si GOOGLE_SA_KEY_PATH no está definido. */
export function serviceAccountHttp(scopes: string[]): GoogleHttp | null {
  const keyFile = process.env.GOOGLE_SA_KEY_PATH;
  if (!keyFile) return null;
  const auth = new GoogleAuth({ keyFile, scopes });
  return wrap({ request: (opts) => auth.request(opts as never) as never });
}

/** OAuth de usuario con refresh token (AdMob no admite service accounts). */
export function oauthUserHttp(clientId: string, clientSecret: string, refreshToken: string): GoogleHttp {
  const client = new OAuth2Client(clientId, clientSecret);
  client.setCredentials({ refresh_token: refreshToken });
  return wrap({ request: (opts) => client.request(opts as never) as never });
}

/** Resultado MCP en JSON, recortado para no desbordar el contexto del cliente. */
export function jsonResult(data: unknown) {
  let text = JSON.stringify(data, null, 2) ?? "null";
  if (text.length > MAX_RESULT_CHARS) {
    text = text.slice(0, MAX_RESULT_CHARS) + `\n… (recortado: ${text.length} caracteres en total; acota la consulta)`;
  }
  return { content: [{ type: "text" as const, text }] };
}

export function errorResult(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}

export const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const;
export const destructive = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true } as const;

export const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

export const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Formato YYYY-MM-DD");
