// Vercel entry point: every route is rewritten here (see vercel.json).

import { handle } from "hono/vercel";
import { createApp } from "../src/http/app.js";
import { loadAuthConfig, loadCookidooConfig } from "../src/config/env.js";
import { CookidooClient } from "../src/cookidoo/client.js";
import { createGoogleAuth } from "../src/auth/google.js";
import { labelsFor } from "../src/i18n/index.js";

const config = loadAuthConfig();
const cookidoo = loadCookidooConfig();
// Module-level: the Cookidoo token stays cached while the instance is warm.
const store = new CookidooClient(cookidoo);
const app = createApp({ config, google: createGoogleAuth(config), store, planner: store, collections: store, labels: labelsFor(cookidoo.locale) });
const handler = handle(app);

export const GET = handler;
export const POST = handler;
export const DELETE = handler;
export const OPTIONS = handler;
