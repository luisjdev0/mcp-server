# mcp-gateway

Gateway Express que aloja múltiples servidores MCP bajo un mismo dominio, cada uno
en su propio path (`/echo`, `/mcp2`, ...), protegido por token. Ver `plan-desarrollo.md`
para el diseño completo.

## Variables de entorno

Copia `.env.example` a `.env` y ajusta:

- `PORT`: puerto interno de Express (dentro del contenedor).
- `MCP_AUTH_TOKENS`: tokens de acceso, formato `token[:scope1|scope2],token2[:scope]`.
  - Un token sin scope (o con `*`) tiene acceso a todos los MCPs registrados.
  - Un token con scope(s) solo accede a los MCPs cuyo `name` (definido en
    `src/registry/index.ts`) coincida.
  - Genera tokens con `openssl rand -hex 32`.
- `HOST_BIND` / `HOST_PORT`: solo para docker-compose — host/puerto donde se publica
  el contenedor (por defecto `127.0.0.1:3000`) para que el Caddy ya instalado en el
  servidor le haga `reverse_proxy`.

## Desarrollo local

```bash
npm install
cp .env.example .env   # y edita MCP_AUTH_TOKENS
npm run dev
```

## Build / producción (sin Docker)

```bash
npm run build
npm start
```

## Docker

Este repo trae `Dockerfile` y `docker-compose.yml` con un único servicio (`app`).
No incluye proxy: se asume que el Caddy ya existente en el servidor apunta a
`127.0.0.1:${HOST_PORT}`. El despliegue (levantar el compose, configurar el
Caddyfile del servidor, DNS, etc.) queda a cargo de quien administra el servidor.

Ejemplo de bloque en el Caddy ya existente:

```
mcp.dominio.com {
    reverse_proxy 127.0.0.1:3000
}
```

## Autenticación: token estático vs. OAuth (custom connector de cuenta)

Hay dos formas de autenticarse contra este gateway, pensadas para clientes distintos:

- **Token estático (`MCP_AUTH_TOKENS`)**: pensado para clientes "locales" — Claude
  Code, `claude_desktop_config.json` con [`mcp-remote`](https://www.npmjs.com/package/mcp-remote)
  como bridge, `curl`, el MCP Inspector, etc. Es el mecanismo original de este
  gateway (ver sección de variables de entorno arriba).
- **OAuth 2.1 + Dynamic Client Registration (`OAUTH_*`)**: necesario para registrar
  este gateway como **custom connector a nivel de cuenta en claude.ai**
  (Settings → Connectors → Add custom connector). Ese flujo, al no pasar por
  ningún archivo de config local, solo sabe hacer el handshake OAuth — no hay
  forma de pegar un Bearer token estático ahí. Este repo implementa un
  authorization server mínimo (`src/auth/oauth.ts` + `src/http/mountOAuth.ts`)
  para un único usuario administrador: no hay noción de múltiples cuentas, un
  login válido da acceso total a todos los MCPs del gateway.

Ambos mecanismos conviven: `requireAuth` (`src/auth/middleware.ts`) acepta
cualquiera de los dos en el header `Authorization: Bearer <token>`.

### Activar el custom connector de cuenta en claude.ai

1. Completa en `.env`: `OAUTH_JWT_SECRET` (`openssl rand -hex 32`),
   `OAUTH_ADMIN_USER` y `OAUTH_ADMIN_PASSWORD`. Si falta cualquiera, el
   authorization server queda deshabilitado y el resto del gateway sigue
   funcionando normal.
2. `docker compose up -d --build` (el volumen `oauth_data` persiste los
   clientes que claude.ai registre dinámicamente, para no perderlos en cada
   reinicio del contenedor).
3. En claude.ai: **Settings → Connectors → Add custom connector**, con la URL
   del MCP que quieras conectar, ej. `https://mcp.tudominio.com/analytics`.
4. Claude.ai se auto-registra como cliente OAuth (Dynamic Client Registration)
   y te redirige a una pantalla de login (`/authorize`) servida por este
   gateway. Ingresa `OAUTH_ADMIN_USER`/`OAUTH_ADMIN_PASSWORD`.
5. Listo: claude.ai guarda el access/refresh token y los renueva solo. El
   login vale para **todo el gateway** (cualquier path `/echo`, `/analytics`,
   `/freelancer`), así que solo hace falta hacerlo una vez aunque agregues el
   conector para más de un MCP.

**Notas de seguridad:**

- Los access tokens (JWT, 1h) y refresh tokens (JWT, 90 días) están firmados
  con `OAUTH_JWT_SECRET`; no hay lista de revocación — para invalidar todo,
  rota `OAUTH_JWT_SECRET` (cierra la sesión de todos los conectores
  registrados, no solo uno).
- `OAUTH_ADMIN_PASSWORD` viaja en texto plano en `.env`, igual que
  cualquier otro secreto: nunca subas `.env` al repo (ya está en `.gitignore`).
- Al ser un único usuario, no hay scopes por conector: todo login OAuth
  equivale a un token estático con scope `*`.

## Cómo agregar un MCP nuevo

1. Copia `src/servers/_template` a `src/servers/<nombre>/index.ts`.
2. Renombra la función `createTemplateServer`, ajusta `name`/`version` y define
   sus `tools`/`resources`/`prompts` con `server.registerTool(...)`, etc.
3. Agrega una entrada en `src/registry/index.ts`:
   ```ts
   {
     kind: "local",
     name: "mi-mcp",
     path: "/mi-mcp",
     createServer: createMiMcpServer,
   }
   ```
4. Si quieres un token restringido solo a ese MCP, usa `mi-mcp` como scope en
   `MCP_AUTH_TOKENS` (ej. `MCP_AUTH_TOKENS=token-general:*,token-limitado:mi-mcp`).
5. No hace falta tocar `src/index.ts` ni `src/http/mountMcp.ts`: el bootstrap
   recorre el registry y monta auth + transporte HTTP automáticamente.

## Cómo integrar un MCP de terceros (reverse proxy)

Para un MCP que no implementamos nosotros y corre como su propio servicio
(otro contenedor, otro proceso), se usa una entrada `kind: "proxy"` en vez de
`kind: "local"` — ver `src/servers/analytics` como ejemplo real. El patrón:

1. Agrega el servicio como container aparte en `docker-compose.yml`, sin
   publicar su puerto al host (solo alcanzable por `app` en la red interna).
2. Crea `src/servers/<nombre>/index.ts` que arme un `ProxiedMcpEntry` (path
   público, `target` con la URL interna + su endpoint, y opcionalmente
   `upstreamAuthHeader` con el token/credencial que esa app necesita).
3. Agrega la entrada al `registry` (se filtra sola si falta configuración,
   igual que analytics).

Nuestro middleware de auth (`MCP_AUTH_TOKENS`, scope = `name` del MCP) protege
el path público antes de reenviar; `mountProxy` reemplaza el header
`Authorization` por el que el servicio downstream espera, así el cliente nunca
ve ni necesita el token interno de esa integración.

## MCPs incluidos

### `/echo` (local)

Incluido para validar el pipeline completo (auth → sesión MCP → tools). Expone
dos tools: `echo` (repite texto) y `server_time` (hora actual del servidor).
Pruébalo con el [MCP Inspector](https://github.com/modelcontextprotocol/inspector)
apuntando a `http://localhost:3000/echo` con el header
`Authorization: Bearer <tu-token>`.

### `/freelancer` (local, port de [godesigntech/freelancer-mcp-server](https://github.com/godesigntech/freelancer-mcp-server), MIT)

Este MCP **no es un proxy a un sidecar**: es un port 1:1 (mismos
nombres de tools, mismos endpoints) del servidor de terceros de arriba, reimplementado
para hablar HTTP directo contra la API pública de `freelancer.com` en vez de correr su
paquete npm (stdio-only) en un contenedor aparte. Se auditó el código original línea por
línea antes de portarlo: solo toca `freelancer.com/api`, sin telemetría ni dependencias
de terceros. Expone 18 tools (`freelancer_*`): buscar y pujar proyectos, leer/enviar
mensajes, ver hitos, y gestionar skills/perfiles de especialidad — incluye acciones con
consecuencia real (`freelancer_place_bid`, `freelancer_send_message`, edición de
skills/perfiles), marcadas con `destructiveHint`/`readOnlyHint` en sus `annotations` para
que el cliente MCP las muestre claramente antes de ejecutarlas.

Soporta múltiples cuentas de Freelancer en un mismo servidor (la tuya + cuentas de
clientes que gestiones), seleccionables por tool call con el argumento `account`.

Para activarlo:

1. Genera un token en [freelancer.com/settings/develop](https://www.freelancer.com/settings/develop)
   (Application Dashboard → Generate Token) — no requiere OAuth ni revisión de app.
2. Completa en `.env`: `FREELANCER_OAUTH_TOKEN` (una cuenta) o `FREELANCER_ACCOUNTS`
   (JSON `{"etiqueta":"token", ...}`, varias cuentas — la primera etiqueta es la cuenta
   por defecto).
3. Da a un token de `MCP_AUTH_TOKENS` acceso al scope `freelancer`.
4. El cliente MCP se conecta a `https://mcp.dominio.com/freelancer` con
   `Authorization: Bearer <su-token>` — el/los token(s) de Freelancer nunca salen del
   contenedor, viajan solo en el header propio de Freelancer (`freelancer-oauth-v1`)
   hacia `freelancer.com`.

Si ni `FREELANCER_OAUTH_TOKEN` ni `FREELANCER_ACCOUNTS` están definidos, este MCP se
omite del arranque.

### `/play`, `/firebase`, `/search-console`, `/admob` (locales)

Cuatro MCPs que hablan HTTP directo con APIs de Google (código en `src/servers/*`,
cliente compartido en `src/lib/google.ts`). `/play` embebe el paquete `google-play-developer-mcp` (150 tools: publicar versiones, fichas, suscripciones, pedidos/reembolsos, reseñas, usuarios, vitals). `/firebase` añade a la lectura `firebase_remote_config_publish`/`_rollback`, `firebase_send_notification` (FCM) y `firebase_bigquery_query` (solo SELECT). `/search-console` permite enviar/borrar sitemaps. AdMob es solo lectura (su API no permite más). Cada uno se omite del arranque
si falta su configuración.

| Ruta | Tools | Credenciales |
|---|---|---|
| `/play` | `play_list_apps`, `play_crash_rate`, `play_anr_rate`, `play_error_issues`, `play_reviews`, `play_reply_review` | service account (`GOOGLE_SA_KEY_HOST_PATH`) invitada en Play Console |
| `/firebase` | `firebase_list_projects`, `firebase_list_apps`, `firebase_remote_config_get`, `firebase_remote_config_versions`, `firebase_crashlytics_top_issues` | misma service account, rol Firebase Viewer |
| `/search-console` | `gsc_list_sites`, `gsc_search_analytics`, `gsc_list_sitemaps`, `gsc_inspect_url` | misma service account, añadida a cada propiedad |
| `/admob` | `admob_list_accounts`, `admob_list_apps`, `admob_network_report`, `admob_mediation_report` | OAuth de usuario (`ADMOB_*`); la API no admite service accounts |

Limitaciones a tener en cuenta:

- **Crashlytics no tiene API REST pública.** `firebase_crashlytics_top_issues` lee el export
  a BigQuery; si no está activado, devuelve el error de tabla inexistente.
- **Play vitals** devuelve vacío si la app está por debajo del umbral de volumen de Google.
  `play_reviews` solo ve los últimos 7 días (límite de la API).
- Los permisos de la service account se conceden en cada producto (Play Console, Firebase,
  Search Console); no se pueden dar desde este repo.
