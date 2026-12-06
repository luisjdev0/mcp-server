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
}

const MAX_RESULT_CHARS = 60_000;

function wrap(client: { request: (opts: Record<string, unknown>) => Promise<{ data: unknown }> }): GoogleHttp {
  async function call<T>(method: "GET" | "POST", url: string, body?: unknown, params?: Record<string, unknown>): Promise<T> {
    try {
      const res = await client.request({ url, method, data: body, params, timeout: 30_000 });
      return res.data as T;
    } catch (err) {
      const e = err as { response?: { status?: number; data?: unknown }; message?: string };
      const status = e.response?.status;
      const detail = e.response?.data ? JSON.stringify(e.response.data) : e.message;
      throw new Error(`Google API error${status ? ` (${status})` : ""}: ${detail}`);
    }
  }
  return {
    get: (url, params) => call("GET", url, undefined, params),
    post: (url, body, params) => call("POST", url, body, params),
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

export const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

export const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Formato YYYY-MM-DD");
