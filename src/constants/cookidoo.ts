// Cookidoo endpoints and fixed values.
// Login flow and constants follow miaucl/cookidoo-api (MIT,
// https://github.com/miaucl/cookidoo-api, cookidoo_api/cookidoo.py and const.py).

export const CIAM_BASE_URL = "https://ciam.prod.cookidoo.vorwerk-digital.com";
export const OIDC_DISCOVERY_URL = `${CIAM_BASE_URL}/.well-known/openid-configuration`;
export const CIAM_LOGIN_SRV_URL = `${CIAM_BASE_URL}/login-srv/login`;
export const OAUTH_CLIENT_ID = "mobile-android";
export const OAUTH_REDIRECT_URI = "com.vorwerk.cookidoo://code-grant";
export const OAUTH_SCOPE = "openid profile email offline offline_access";
// The login is served behind Cloudflare and needs a browser-like User-Agent.
export const LOGIN_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";
export const EXPIRY_MARGIN_MS = 60_000;
export const MAX_REDIRECTS = 10;

export const FULL_VIEW_ACCEPT = "application/vnd.vorwerk.customer-recipe.full+json";

// Letters, digits, - and _ only: real ids are 26 characters of [0-9A-Z].
export const RECIPE_ID = /^[A-Za-z0-9_-]{1,64}$/;

// A plan day as Cookidoo keys it.
export const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

// Every outside call gets a timeout, so a stalled answer cannot hold the shared
// login/refresh lock (and the tools of a warm instance) for Node's default 5 minutes.
export const LOGIN_TIMEOUT_MS = 10_000;
export const API_TIMEOUT_MS = 20_000;
export const UPLOAD_TIMEOUT_MS = 30_000;

// Image upload as the web editor does it (flow from miaucl/cookidoo-api, MIT:
// upload_custom_recipe_image): Cookidoo signs the upload, Cloudinary stores it.
export const IMAGE_UPLOAD_URL = "https://api-eu.cloudinary.com/v1_1/vorwerk-users-gc/image/upload";
export const IMAGE_UPLOAD_API_KEY = "993585863591145";
export const IMAGE_UPLOAD_PRESET = "prod-customer-recipe-signed";
// A Cookidoo image path (prod/img/customer-recipe/<id>.jpg), without anchors: each user adds its own.
export const IMAGE_PATH_PATTERN = String.raw`(?:prod|nonprod)\/img\/customer-recipe\/[A-Za-z0-9_-]+\.(?:bmp|jpe|jpeg|jpg|png)`;
export const IMAGE_PATH = new RegExp(`^${IMAGE_PATH_PATTERN}$`);
// Where get_recipe's image URLs point (https://ugc.assets.tmecosys.com/image/upload/{transformation}/<path>).
export const IMAGE_CDN_HOST = "ugc.assets.tmecosys.com";

// Yield units the Cookidoo editor offers (Flasche, Tasse, Glas, Gramm, Becher, Liter, Unze, Portion, Stück, Scheibe).
export const YIELD_UNITS = ["bottle", "cup", "glass", "gram", "jar", "litre", "ounce", "portion", "piece", "slice"] as const;
