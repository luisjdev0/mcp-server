import { createEchoServer } from "../servers/echo/index.js";
import { analyticsProxyEntry } from "../servers/analytics/index.js";
import { freelancerEntry } from "../servers/freelancer/index.js";
import { playEntry } from "../servers/play/index.js";
import { firebaseEntry } from "../servers/firebase/index.js";
import { searchConsoleEntry } from "../servers/search-console/index.js";
import { admobEntry } from "../servers/admob/index.js";
import type { McpRegistryEntry } from "./types.js";

export type { LocalMcpEntry, ProxiedMcpEntry, McpRegistryEntry } from "./types.js";

/**
 * Lista de MCPs activos. Para agregar uno propio (implementado con el SDK):
 * copia src/servers/_template, impleméntalo, e importa/agrega su entrada aquí
 * con `kind: "local"`. Para integrar un MCP de terceros que corre como su
 * propio servicio, agrega una entrada `kind: "proxy"` (ver src/servers/analytics
 * como ejemplo).
 */
export const registry: McpRegistryEntry[] = [
  {
    kind: "local",
    name: "echo",
    path: "/echo",
    createServer: createEchoServer,
  },
  ...(analyticsProxyEntry ? [analyticsProxyEntry] : []),
  ...(freelancerEntry ? [freelancerEntry] : []),
  ...(playEntry ? [playEntry] : []),
  ...(firebaseEntry ? [firebaseEntry] : []),
  ...(searchConsoleEntry ? [searchConsoleEntry] : []),
  ...(admobEntry ? [admobEntry] : []),
];
