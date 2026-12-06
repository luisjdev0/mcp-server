import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import type { LocalMcpEntry } from "../../registry/types.js";
import { logger } from "../../logger.js";

/**
 * Google Play completo: embebe `google-play-developer-mcp` (150 tools: Android Publisher
 * v3 + Play Developer Reporting; ediciones, pistas/releases, fichas, monetización,
 * suscripciones, pedidos/reembolsos, reseñas, usuarios y vitals). Ese paquete lee la
 * service account desde ~/.google-play-developer-mcp/accounts.json, así que al arrancar
 * se registra ahí GOOGLE_SA_KEY_PATH (HOME apunta a un directorio escribible, ver compose).
 */
function registerAccount(keyFile: string): void {
  const dir = path.join(os.homedir(), ".google-play-developer-mcp");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const store = { currentAccount: "gateway", accounts: { gateway: { name: "gateway", keyFile, description: "Service account del gateway" } } };
  fs.writeFileSync(path.join(dir, "accounts.json"), JSON.stringify(store, null, 2), { mode: 0o600 });
}

async function loadPlayEntry(): Promise<LocalMcpEntry | null> {
  const keyFile = process.env.GOOGLE_SA_KEY_PATH;
  if (!keyFile) {
    logger.warn('MCP "play" deshabilitado: define GOOGLE_SA_KEY_PATH (service account con acceso en Play Console).');
    return null;
  }
  registerAccount(keyFile);
  // Import dinámico DESPUÉS de registrar la cuenta (el paquete lee el HOME al cargar).
  const { createServer } = await import("google-play-developer-mcp/dist/server.js");
  return { kind: "local", name: "play", path: "/play", createServer: () => createServer() as Server };
}

export const playEntry = await loadPlayEntry();
