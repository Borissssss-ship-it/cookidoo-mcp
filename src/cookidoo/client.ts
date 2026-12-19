// Cookidoo client: authenticated requests to the Created Recipes API and the image upload.

import type { CookidooConfig } from "../config/env.js";
import {
  API_TIMEOUT_MS,
  FULL_VIEW_ACCEPT,
  IMAGE_PATH,
  IMAGE_UPLOAD_API_KEY,
  IMAGE_UPLOAD_PRESET,
  IMAGE_UPLOAD_URL,
  RECIPE_ID,
  UPLOAD_TIMEOUT_MS,
  DAY_KEY,
  IMAGE_PATH_PATTERN,
} from "../constants/cookidoo.js";
import { CiamSession } from "./auth.js";
import { CookidooError, fetchText, parseJson } from "./errors.js";
import { asRecord, normalizeRecipe, snippet, toPatchBody } from "./normalize.js";
import { DEFAULT_DEVICES } from "../constants/devices.js";
import type { PatchFields, PlanDay, Recipe, RecipeSummary, SearchHit } from "./types.js";

// A Cookidoo image path inside a CDN display URL.
const IMAGE_PATH_IN_URL = new RegExp(`(${IMAGE_PATH_PATTERN})`);

// Created Recipes API of one Cookidoo account (country and locale from the config).
export class CookidooClient {
  private readonly session: CiamSession;

  constructor(private readonly cfg: CookidooConfig) {
    this.session = new CiamSession(cfg);
  }

  get baseUrl(): string {
    return `https://cookidoo.${this.cfg.country}`;
  }

  recipeUrl(id: string): string {
    return `${this.baseUrl}/${this.recipePath(id)}`;
  }

  // Path of one recipe. Refuses ids that could leave created-recipes ("..", "/", "%", "?"):
  // Cookidoo ids look like 01M8MB4S19KVM19CN44Y6EMQYH.
  private recipePath(id: string): string {
    if (!RECIPE_ID.test(id)) throw new CookidooError("api", 0, `Not a recipe id: ${JSON.stringify(id.slice(0, 40))}`);
    return `created-recipes/${this.cfg.locale}/${encodeURIComponent(id)}`;
  }

  // POST a blank Created Recipe and return its id.
  async createRecipe(name: string): Promise<string> {
    const { data } = await this.request("POST", `created-recipes/${this.cfg.locale}`, { body: { recipeName: name } });
    const id = asRecord(data)?.recipeId;
    if (typeof id !== "string" || !id) throw new CookidooError("api", 200, "Create returned no recipeId");
    return id;
  }

  async patchRecipe(id: string, fields: PatchFields): Promise<void> {
    let body = toPatchBody(fields);
    // Cookidoo checks the whole recipe when its content or devices change, and rejects a partial
    // body with a bare "clientError" (seen on cookidoo.ch). Those changes go as the full recipe,
    // as the editor and the other Cookidoo clients send it.
    if (body.ingredients !== undefined || body.instructions !== undefined || body.tools !== undefined) body = await this.fullBody(id, body);
    await this.request("PATCH", this.recipePath(id), { body });
  }

  // The stored recipe as a complete PATCH body, with patch laid over it.
  private async fullBody(id: string, patch: Record<string, unknown>): Promise<Record<string, unknown>> {
    const { data } = await this.request("GET", this.recipePath(id), { accept: FULL_VIEW_ACCEPT });
    const top = asRecord(data) ?? {};
    const content = asRecord(top.recipeContent) ?? top;
    const stored = normalizeRecipe(data, id);
    const image = typeof content.image === "string" ? IMAGE_PATH_IN_URL.exec(content.image)?.[1] : undefined;
    const prep = stored.prepTime ?? 0;
    const total = stored.totalTime ?? prep;
    const base: Record<string, unknown> = {
      name: stored.name,
      image: image ?? null,
      isImageOwnedByUser: image ? content.isImageOwnedByUser === true || content.isImageCopyrightOwned === true : false,
      tools: stored.tools.length ? stored.tools : DEFAULT_DEVICES,
      yield: stored.yield ?? { value: 4, unitText: "portion" },
      prepTime: prep,
      cookTime: Math.max(0, total - prep),
      totalTime: total,
      ...toPatchBody({ ingredients: stored.ingredients, steps: stored.steps }),
      hints: stored.hints ?? "",
      workStatus: typeof top.workStatus === "string" ? top.workStatus : "PRIVATE",
      recipeMetadata: { requiresAnnotationsCheck: false },
    };
    const body = { ...base, ...patch };
    if (patch.image === undefined) body.isImageOwnedByUser = base.isImageOwnedByUser;
    return body;
  }

  // Upload a JPEG/PNG and return its Cookidoo image path (prod/img/customer-recipe/<id>.jpg).
  // The upload alone does not attach it; PATCH the path as `image`.
  async uploadImage(bytes: Uint8Array<ArrayBuffer>, contentType: string): Promise<string> {
    const timestamp = Math.floor(Date.now() / 1000);
    let signature: unknown;
    try {
      const { data } = await this.request("POST", `created-recipes/${this.cfg.locale}/image/signature`, { body: { timestamp, source: "uw" } });
      signature = asRecord(data)?.signature;
    } catch (e) {
      // Only an API answer is a signing failure; a login failure keeps its own stage.
      if (e instanceof CookidooError && e.stage === "api") throw new CookidooError("image-signature", e.status, `Cookidoo did not sign the image upload: ${e.message}`, e.body);
      throw e;
    }
    if (typeof signature !== "string") throw new CookidooError("image-signature", 200, "Cookidoo returned no image upload signature");

    const form = new FormData();
    form.set("api_key", IMAGE_UPLOAD_API_KEY);
    form.set("timestamp", String(timestamp));
    form.set("source", "uw");
    form.set("upload_preset", IMAGE_UPLOAD_PRESET);
    form.set("file", new Blob([bytes], { type: contentType }), "image");
    form.set("signature", signature);
    const { res, text } = await fetchText(IMAGE_UPLOAD_URL, { method: "POST", body: form }, UPLOAD_TIMEOUT_MS, "image-upload", "The image upload");
    if (!res.ok) throw new CookidooError("image-upload", res.status, `The image upload was rejected (${res.status})`, snippet(text));
    let uploaded: Record<string, unknown> | undefined;
    try {
      uploaded = asRecord(JSON.parse(text));
    } catch {
      // handled below
    }
    const path = `${String(uploaded?.public_id ?? "")}.${String(uploaded?.format ?? "")}`;
    if (!IMAGE_PATH.test(path)) throw new CookidooError("image-upload", res.status, `The image upload returned an unexpected path: ${path}`);
    return path;
  }

  // Deletes exactly one Created Recipe. The tool confirms the name first.
  async deleteRecipe(id: string): Promise<void> {
    await this.request("DELETE", this.recipePath(id));
  }

  async getRecipe(id: string): Promise<Recipe> {
    const { data } = await this.request("GET", this.recipePath(id), { accept: FULL_VIEW_ACCEPT });
    const body = asRecord(data);
    if (!body || !(asRecord(body.recipeContent) || "instructions" in body || "recipeInstructions" in body)) {
      throw new CookidooError("api", 200, `The recipe ${id} came back without recipe content`);
    }
    return normalizeRecipe(data, id);
  }

  async listRecipes(): Promise<{ items: RecipeSummary[]; limit?: number }> {
    const { data } = await this.request("GET", `created-recipes/${this.cfg.locale}`, { accept: FULL_VIEW_ACCEPT });
    const body = asRecord(data);
    if (!Array.isArray(body?.items)) throw new CookidooError("api", 200, "The recipe list came back without an items list");
    const items = body.items;
    const limit = asRecord(body?.meta)?.recipeLimit;
    return {
      items: items.map((raw) => {
        const r = asRecord(raw) ?? {};
        const id = String(r.recipeId ?? "");
        // An id that is not a recipe id gets no link instead of failing the whole list.
        return { id, name: String(asRecord(r.recipeContent)?.name ?? ""), modifiedAt: typeof r.modifiedAt === "string" ? r.modifiedAt : undefined, url: RECIPE_ID.test(id) ? this.recipeUrl(id) : "" };
      }),
      limit: typeof limit === "number" ? limit : undefined,
    };
  }

  // ---- Planning ("Meine Woche") and search, paths as in planning/.well-known/home ----

  // The planning and search APIs take the language (de-CH), the search path the bare language (de).
  private dayPath(day: string): string {
    if (!DAY_KEY.test(day)) throw new CookidooError("api", 0, `Not a date (YYYY-MM-DD): ${JSON.stringify(day.slice(0, 20))}`);
    return day;
  }

  // The week (Monday to Sunday) that contains day, as Cookidoo plans it.
  async getWeek(day: string): Promise<PlanDay[]> {
    const { data } = await this.request("GET", `planning/${this.cfg.locale}/api/my-week/${this.dayPath(day)}`);
    const days = asRecord(data)?.myDays;
    if (!Array.isArray(days)) throw new CookidooError("api", 200, "The week plan came back without myDays");
    return days.map((raw) => {
      const d = asRecord(raw) ?? {};
      const official = Array.isArray(d.recipes) ? d.recipes : [];
      const customObjects = Array.isArray(d.customerRecipes) ? d.customerRecipes : [];
      const customIds = Array.isArray(d.customerRecipeIds) ? d.customerRecipeIds.filter((x): x is string => typeof x === "string") : [];
      const recipes: PlanDay["recipes"] = [];
      for (const r of official) {
        const o = asRecord(r) ?? {};
        const id = String(o.id ?? "");
        recipes.push({ id, name: String(o.title ?? ""), source: "cookidoo", url: RECIPE_ID.test(id) ? `${this.baseUrl}/recipes/recipe/${this.cfg.locale}/${id}` : "" });
      }
      for (const r of customObjects) {
        const o = asRecord(r) ?? {};
        const id = String(o.id ?? "");
        recipes.push({ id, name: String(o.title ?? ""), source: "created", url: RECIPE_ID.test(id) ? this.recipeUrl(id) : "" });
      }
      for (const id of customIds) {
        if (recipes.some((r) => r.id === id)) continue;
        recipes.push({ id, name: "", source: "created", url: RECIPE_ID.test(id) ? this.recipeUrl(id) : "" });
      }
      return { date: String(d.dayKey ?? ""), recipes };
    });
  }

  // Plans recipes of one source on one day. Created recipes go with recipeSource CUSTOMER.
  async planRecipes(day: string, ids: string[], source: "created" | "cookidoo"): Promise<void> {
    for (const id of ids) if (!RECIPE_ID.test(id)) throw new CookidooError("api", 0, `Not a recipe id: ${JSON.stringify(id.slice(0, 40))}`);
    const body: Record<string, unknown> = { recipeIds: ids, dayKey: this.dayPath(day) };
    if (source === "created") body.recipeSource = "CUSTOMER";
    await this.request("PUT", `planning/${this.cfg.locale}/api/my-day`, { body });
  }

  // Removes one recipe from one day of the plan.
  async unplanRecipe(day: string, id: string, source: "created" | "cookidoo"): Promise<void> {
    if (!RECIPE_ID.test(id)) throw new CookidooError("api", 0, `Not a recipe id: ${JSON.stringify(id.slice(0, 40))}`);
    const query = source === "created" ? "?recipeSource=CUSTOMER" : "";
    await this.request("DELETE", `planning/${this.cfg.locale}/api/my-day/${this.dayPath(day)}/recipes/${encodeURIComponent(id)}${query}`);
  }

  // Searches the official Cookidoo recipes.
  async searchRecipes(query: string, opts: { device?: string; page?: number; pageSize?: number } = {}): Promise<{ total: number; hits: SearchHit[] }> {
    const params = new URLSearchParams({ query });
    if (opts.device) params.set("tmv", opts.device);
    if (opts.page !== undefined) params.set("page", String(opts.page));
    if (opts.pageSize !== undefined) params.set("pageSize", String(opts.pageSize));
    const lang = this.cfg.locale.split("-")[0] ?? "de";
    const { data } = await this.request("GET", `search/${encodeURIComponent(lang)}?${params.toString()}`);
    const body = asRecord(data) ?? {};
    const raw = Array.isArray(body.data) ? body.data : Array.isArray(body.recipes) ? body.recipes : [];
    const hits: SearchHit[] = [];
    for (const item of raw) {
      const o = asRecord(item);
      if (!o) continue;
      const id = typeof o.id === "string" ? o.id : "";
      if (!RECIPE_ID.test(id)) continue;
      const name = typeof o.title === "string" ? o.title : typeof o.name === "string" ? o.name : "";
      const time = typeof o.totalTime === "number" ? o.totalTime : undefined;
      const rating = typeof o.rating === "number" ? o.rating : undefined;
      hits.push({ id, name, url: `${this.baseUrl}/recipes/recipe/${this.cfg.locale}/${id}`, ...(time !== undefined ? { total_time_s: time } : {}), ...(rating !== undefined ? { rating } : {}) });
    }
    return { total: typeof body.total === "number" ? body.total : hits.length, hits };
  }

  // Authenticated JSON request against https://cookidoo.<country>/<path>.
  // DELETE is used only by deleteRecipe, which deletes one recipe by id.
  private async request(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, opts: { body?: unknown; accept?: string } = {}): Promise<{ status: number; data: unknown }> {
    let { res, text } = await this.send(method, path, opts, await this.session.accessToken());
    // The cached token can be rejected before it expires (a login elsewhere, say): renew once and resend.
    if (res.status === 401) {
      await this.session.renew();
      ({ res, text } = await this.send(method, path, opts, await this.session.accessToken()));
    }
    if (!res.ok) {
      // Cookidoo reports failed text moderation only in the error body text.
      const moderated = /moderation/i.test(text);
      throw new CookidooError(
        "api",
        res.status,
        moderated ? "Cookidoo rejected the text: it has not passed text moderation" : `${method} ${path} failed (${res.status})`,
        snippet(text),
        moderated,
      );
    }
    // A 2xx that is not JSON (a login or challenge page, say) must not read as "nothing there" when
    // we read data (GET, POST). PATCH and DELETE need no body: their 2xx means the change was made.
    if (!text || method === "PATCH" || method === "DELETE") return { status: res.status, data: undefined };
    return { status: res.status, data: parseJson(text, res.status, "api", `${method} ${path}`) };
  }

  private send(method: string, path: string, opts: { body?: unknown; accept?: string }, token: string): Promise<{ res: Response; text: string }> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: opts.accept ?? "application/json",
    };
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    const url = `${this.baseUrl}/${path.replace(/^\//, "")}`;
    const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    // No silent redirects: a redirect to a login page would otherwise come back as a 200 page.
    return fetchText(url, { method, headers, body, redirect: "manual" }, API_TIMEOUT_MS, "api", `${method} ${path}`);
  }
}

export type RecipeStore = Pick<CookidooClient, "createRecipe" | "patchRecipe" | "getRecipe" | "listRecipes" | "recipeUrl" | "deleteRecipe" | "uploadImage">;
export type PlannerStore = Pick<CookidooClient, "getWeek" | "planRecipes" | "unplanRecipe" | "searchRecipes">;
