// Obtiene UNA vez el refresh token de AdMob (la API no admite service accounts).
// Uso (en tu PC, no en el servidor):
//   ADMOB_CLIENT_ID=... ADMOB_CLIENT_SECRET=... node scripts/admob-auth.mjs
// Con --write-env guarda el token en .env en vez de imprimirlo.
// El cliente OAuth debe ser de tipo "Aplicación de escritorio" y la AdMob API
// debe estar habilitada en su proyecto de GCP. Imprime ADMOB_REFRESH_TOKEN.
import http from "node:http";
import { appendFileSync } from "node:fs";
import { OAuth2Client } from "google-auth-library";

const { ADMOB_CLIENT_ID: id, ADMOB_CLIENT_SECRET: secret } = process.env;
if (!id || !secret) {
  console.error("Define ADMOB_CLIENT_ID y ADMOB_CLIENT_SECRET.");
  process.exit(1);
}

const port = 53682;
const redirect = `http://127.0.0.1:${port}`;
const client = new OAuth2Client(id, secret, redirect);
const url = client.generateAuthUrl({
  access_type: "offline",
  prompt: "consent",
  scope: ["https://www.googleapis.com/auth/admob.readonly"],
});

const server = http.createServer(async (req, res) => {
  const code = new URL(req.url, redirect).searchParams.get("code");
  if (!code) {
    res.end("Falta el parametro code");
    return;
  }
  try {
    const { tokens } = await client.getToken(code);
    res.end("Listo. Puedes cerrar esta pestana.");
    console.log("\nADMOB_REFRESH_TOKEN=" + tokens.refresh_token);
    if (!tokens.refresh_token) console.log("(No vino refresh token: revoca el acceso previo en tu cuenta de Google y repite.)");
  } catch (e) {
    res.end("Error: " + e.message);
    console.error(e);
  }
  server.close();
});
server.listen(port, "127.0.0.1", () => console.log("Abre esta URL en el navegador:\n\n" + url + "\n"));
