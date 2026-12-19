import { Hono } from "hono";
import { handleMcp, type ToolContext } from "../mcp/server.js";
import { mountAuthorize } from "./oauth/authorize.js";
import { mountGoogleCallback } from "./oauth/callback.js";
import { mountMetadata } from "./oauth/metadata.js";
import { mountRegister } from "./oauth/register.js";
import type { AuthVariables, OAuthDeps } from "./oauth/shared.js";
import { mountToken } from "./oauth/token.js";
import { mountLanding, redirectBrowsers } from "./landing.js";
import { createRateLimiter, requestLog, requireBearer } from "./middleware.js";

export interface AppEnv {
  Variables: AuthVariables;
}

export interface AppDeps extends OAuthDeps {
  store: ToolContext["store"];
  planner?: ToolContext["planner"];
  collections?: ToolContext["collections"];
  // Label language from COOKIDOO_LOCALE; default German.
  labels?: ToolContext["labels"];
}

// The whole HTTP app: request log, the info page, OAuth routes, and /mcp behind the bearer check and rate limit.
export function createApp(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const limit = createRateLimiter();

  app.use(requestLog);

  mountLanding(app, deps);
  mountMetadata(app, deps);
  mountRegister(app, deps);
  mountAuthorize(app, deps);
  mountGoogleCallback(app, deps);
  mountToken(app, deps);
  app.use("/mcp", redirectBrowsers);
  app.use("/mcp", requireBearer<AppEnv>(deps.config));
  app.all("/mcp", (c) => {
    const user = c.get("user");
    return handleMcp(c.req.raw, { store: deps.store, planner: deps.planner, collections: deps.collections, labels: deps.labels, checkRate: () => limit(user) });
  });
  app.notFound((c) => c.text("Not found", 404));
  app.onError((err, c) => {
    console.error(JSON.stringify({ path: c.req.path, error: err.name }));
    return c.json({ error: "server_error" }, 500);
  });
  return app;
}
