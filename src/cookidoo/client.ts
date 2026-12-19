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
} from "../constants/cookidoo.js";
import { CiamSession } from "./auth.js";
import { CookidooError, fetchText, parseJson } from "./errors.js";
import { asRecord, normalizeRecipe, snippet, toPatchBody } from "./normalize.js";
import type { CollectionDetail, CollectionSummary, OfficialRecipe, PatchFields, PlanDay, Recipe, RecipeSummary, SearchHit } from "./types.js";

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

  // cookidoo.ch accepts one field group per PATCH: ingredients, instructions, tools, yield,
  // times, hints, image, each alone (the editor saves them the same way). Two groups in one body
  // come back as a bare 400 "clientError". Ingredients go first, so step chips can refer to them.
  // A recipe created a moment ago rejects its first PATCH with the same 400 for about a second:
  // the first group is resent after a short wait.
  async patchRecipe(id: string, fields: PatchFields): Promise<void> {
    const groups = patchGroups(toPatchBody(fields));
    for (const [i, body] of groups.entries()) {
      for (let attempt = 0; ; attempt++) {
        try {
          await this.request("PATCH", this.recipePath(id), { body });
          break;
        } catch (e) {
          if (i > 0 || attempt >= 3 || !(e instanceof CookidooError) || e.status !== 400) throw e;
          await sleep(FIRST_PATCH_RETRY_MS * (attempt + 1));
        }
      }
    }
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

  // ---- Collections ("Meine Sammlungen" and saved official collections) ----

  private listPath(kind: "custom" | "official", id?: string): string {
    const base = `organize/${this.cfg.locale}/api/${kind === "custom" ? "custom-list" : "managed-list"}`;
    if (id === undefined) return base;
    if (!RECIPE_ID.test(id)) throw new CookidooError("api", 0, `Not a collection id: ${JSON.stringify(id.slice(0, 40))}`);
    return `${base}/${encodeURIComponent(id)}`;
  }

  // All custom lists and saved official collections, every page.
  async listCollections(): Promise<CollectionSummary[]> {
    const out: CollectionSummary[] = [];
    for (const kind of ["custom", "official"] as const) {
      const key = kind === "custom" ? "customlists" : "managedlists";
      for (let page = 0; page < 20; page++) {
        const { data } = await this.request("GET", `${this.listPath(kind)}?page=${page}`);
        const body = asRecord(data) ?? {};
        const lists = Array.isArray(body[key]) ? (body[key] as unknown[]) : [];
        for (const raw of lists) out.push(collectionSummary(raw, kind));
        const pages = asRecord(body.page)?.totalPages;
        if (typeof pages !== "number" || page + 1 >= pages) break;
      }
    }
    return out;
  }

  // One collection with its recipes (official recipes; Cookidoo keeps Created Recipes out of collections).
  async getCollection(id: string, kind: "custom" | "official"): Promise<CollectionDetail> {
    const { data } = await this.request("GET", this.listPath(kind, id));
    const body = asRecord(asRecord(data)?.content) ?? asRecord(data) ?? {};
    const recipes: CollectionDetail["recipes"] = [];
    const seen = new Set<string>();
    for (const ch of Array.isArray(body.chapters) ? body.chapters : []) {
      for (const r of Array.isArray(asRecord(ch)?.recipes) ? (asRecord(ch)!.recipes as unknown[]) : []) {
        const o = asRecord(r) ?? {};
        const rid = String(o.id ?? "");
        if (!RECIPE_ID.test(rid) || seen.has(rid)) continue;
        seen.add(rid);
        recipes.push({ id: rid, name: String(o.title ?? o.asciiTitle ?? ""), url: this.officialUrl(rid) });
      }
    }
    for (const rid of Array.isArray(body.recipeIds) ? body.recipeIds : []) {
      if (typeof rid !== "string" || !RECIPE_ID.test(rid) || seen.has(rid)) continue;
      seen.add(rid);
      recipes.push({ id: rid, name: "", url: this.officialUrl(rid) });
    }
    return { ...collectionSummary(body, kind), recipes };
  }

  // Creates a custom list and returns it.
  async createCollection(title: string): Promise<CollectionSummary> {
    const { data } = await this.request("POST", this.listPath("custom"), { body: { title } });
    const content = asRecord(asRecord(data)?.content) ?? asRecord(data);
    if (!content || typeof content.id !== "string") throw new CookidooError("api", 200, "Creating the collection returned no id");
    return collectionSummary(content, "custom");
  }

  // Adds official recipes to a custom list.
  async collectRecipes(id: string, recipeIds: string[]): Promise<void> {
    for (const r of recipeIds) if (!RECIPE_ID.test(r)) throw new CookidooError("api", 0, `Not a recipe id: ${JSON.stringify(r.slice(0, 40))}`);
    await this.request("PUT", this.listPath("custom", id), { body: { recipeIds } });
  }

  // Takes one recipe out of a custom list; the recipe itself stays.
  async uncollectRecipe(id: string, recipeId: string): Promise<void> {
    if (!RECIPE_ID.test(recipeId)) throw new CookidooError("api", 0, `Not a recipe id: ${JSON.stringify(recipeId.slice(0, 40))}`);
    await this.request("DELETE", `${this.listPath("custom", id)}/recipes/${encodeURIComponent(recipeId)}`);
  }

  // Saves an official collection (e.g. col501810) to the account.
  async subscribeCollection(id: string): Promise<void> {
    if (!RECIPE_ID.test(id)) throw new CookidooError("api", 0, `Not a collection id: ${JSON.stringify(id.slice(0, 40))}`);
    await this.request("POST", this.listPath("official"), { body: { collectionId: id } });
  }

  // Takes a saved official collection off the account; the collection itself stays at Cookidoo.
  async unsubscribeCollection(id: string): Promise<void> {
    await this.request("DELETE", this.listPath("official", id));
  }

  // ---- Official recipes ----

  private officialUrl(id: string): string {
    return `${this.baseUrl}/recipes/recipe/${this.cfg.locale}/${id}`;
  }

  // Reads one official recipe as plain text.
  async getOfficialRecipe(id: string): Promise<OfficialRecipe> {
    if (!RECIPE_ID.test(id)) throw new CookidooError("api", 0, `Not a recipe id: ${JSON.stringify(id.slice(0, 40))}`);
    const { data } = await this.request("GET", `recipes/recipe/${this.cfg.locale}/${encodeURIComponent(id)}`);
    const body = asRecord(data);
    if (!body || typeof body.title !== "string") throw new CookidooError("api", 200, `The recipe ${id} came back without a title`);
    return officialRecipe(body, this.officialUrl(id));
  }

  // Authenticated JSON request against https://cookidoo.<country>/<path>.
  // DELETE removes one recipe, one plan entry, one collection entry or one saved collection, each by id.
  private async request(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, opts: { body?: unknown; accept?: string } = {}): Promise<{ status: number; data: unknown }> {
    let { res, text } = await this.send(method, path, opts, await this.session.accessToken());
    // Several PATCHes in a row can hit Cookidoo's rate limit: wait and resend, up to three times.
    for (let attempt = 0; res.status === 429 && attempt < 3; attempt++) {
      const after = Number(res.headers.get("retry-after"));
      await sleep(Number.isFinite(after) && after > 0 ? Math.min(after, 5) * 1000 : 500 * 2 ** attempt);
      ({ res, text } = await this.send(method, path, opts, await this.session.accessToken()));
    }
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

// Wait before resending the first PATCH of a fresh recipe (times 1, 2, 3).
export const FIRST_PATCH_RETRY_MS = 800;

// Order in which the field groups are sent.
const PATCH_GROUPS: string[][] = [["ingredients"], ["instructions"], ["tools"], ["yield"], ["prepTime", "cookTime", "totalTime"], ["hints"], ["image", "isImageOwnedByUser"], ["name"]];

// Split a PATCH body into the single-group bodies cookidoo.ch accepts.
export function patchGroups(body: Record<string, unknown>): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (const keys of PATCH_GROUPS) {
    const part: Record<string, unknown> = {};
    for (const k of keys) if (body[k] !== undefined) { part[k] = body[k]; seen.add(k); }
    if (Object.keys(part).length) out.push(part);
  }
  for (const [k, v] of Object.entries(body)) if (!seen.has(k) && v !== undefined) out.push({ [k]: v });
  return out;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export type RecipeStore = Pick<CookidooClient, "createRecipe" | "patchRecipe" | "getRecipe" | "listRecipes" | "recipeUrl" | "deleteRecipe" | "uploadImage">;
export type PlannerStore = Pick<CookidooClient, "getWeek" | "planRecipes" | "unplanRecipe" | "searchRecipes">;
export type CollectionStore = Pick<
  CookidooClient,
  "listCollections" | "getCollection" | "createCollection" | "collectRecipes" | "uncollectRecipe" | "subscribeCollection" | "unsubscribeCollection" | "getOfficialRecipe"
>;

function collectionSummary(raw: unknown, kind: "custom" | "official"): CollectionSummary {
  const o = asRecord(raw) ?? {};
  const id = String(o.id ?? o.collectionId ?? "");
  const ids = Array.isArray(o.recipeIds) ? o.recipeIds.length : 0;
  const count = typeof o.recipeCount === "number" ? o.recipeCount : ids;
  return { id, title: String(o.title ?? o.asciiTitle ?? ""), kind, recipe_count: count };
}

// Cookidoo step and tip text comes as HTML with <NOBR>, <strong> and entities.
export function plainText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .trim();
}

function quantityText(q: unknown): string {
  const o = asRecord(q) ?? {};
  const fmt = (n: unknown) => (typeof n === "number" ? String(n).replace(".", ",") : "");
  if (o.value !== undefined) return fmt(o.value);
  if (o.from !== undefined && o.to !== undefined) return `${fmt(o.from)}-${fmt(o.to)}`;
  return "";
}

function officialRecipe(b: Record<string, unknown>, url: string): OfficialRecipe {
  const arr = (v: unknown) => (Array.isArray(v) ? v : []);
  const ingredients: string[] = [];
  for (const g of arr(b.recipeIngredientGroups)) {
    const group = asRecord(g) ?? {};
    const title = typeof group.title === "string" && group.title.trim() ? group.title.trim() : "";
    for (const i of arr(group.recipeIngredients)) {
      const o = asRecord(i) ?? {};
      const line = [quantityText(o.quantity), String(o.unitNotation ?? ""), String(o.ingredientNotation ?? "")].filter(Boolean).join(" ");
      const prep = typeof o.preparation === "string" && o.preparation ? `, ${o.preparation}` : "";
      const opt = o.optional === true ? " (optional)" : "";
      ingredients.push(`${line}${prep}${opt}${title ? ` [${title}]` : ""}`);
    }
  }
  const steps: string[] = [];
  for (const g of arr(b.recipeStepGroups)) {
    const group = asRecord(g) ?? {};
    const title = typeof group.title === "string" && group.title.trim() ? `${group.title.trim()}: ` : "";
    for (const st of arr(group.recipeSteps)) steps.push(title + plainText(String(asRecord(st)?.formattedText ?? "")));
  }
  const times = arr(b.times).map(asRecord);
  const time = (type: string) => {
    const v = asRecord(times.find((t) => t?.type === type)?.quantity)?.value;
    return typeof v === "number" ? v : undefined;
  };
  const serving = asRecord(b.servingSize);
  const servingValue = asRecord(serving?.quantity)?.value;
  let nutrition: Record<string, string> | undefined;
  const firstGroup = asRecord(arr(b.nutritionGroups)[0]);
  const firstNutrition = asRecord(arr(firstGroup?.recipeNutritions)[0]);
  if (firstNutrition) {
    nutrition = {};
    for (const n of arr(firstNutrition.nutritions)) {
      const o = asRecord(n) ?? {};
      if (typeof o.type === "string") nutrition[o.type] = `${String(o.number ?? "")} ${String(o.unittype ?? "")}`.trim();
    }
  }
  const hints = arr(b.additionalInformation)
    .map((h) => plainText(String(asRecord(h)?.content ?? "")))
    .filter(Boolean);
  const active = time("activeTime");
  const total = time("totalTime");
  return {
    id: String(b.id ?? ""),
    name: String(b.title),
    url,
    devices: arr(b.thermomixVersions).filter((d): d is string => typeof d === "string"),
    ...(typeof servingValue === "number" ? { servings: { value: servingValue, unit: String(serving?.unitNotation ?? "") } } : {}),
    ...(active !== undefined ? { active_time_s: active } : {}),
    ...(total !== undefined ? { total_time_s: total } : {}),
    ...(typeof b.difficulty === "string" ? { difficulty: b.difficulty } : {}),
    ingredients,
    steps,
    hints,
    ...(nutrition ? { nutrition_per_portion: nutrition } : {}),
    collections: arr(b.inCollections)
      .map(asRecord)
      .filter((c): c is Record<string, unknown> => !!c && typeof c.id === "string")
      .map((c) => ({ id: String(c.id), title: String(c.title ?? "") })),
  };
}
