// Recipe shapes as this server uses them, independent of the two shapes Cookidoo returns.

export interface RecipeAnnotation {
  type: string;
  // MODE annotations carry the mode name ("dough", "turbo", …).
  name?: string;
  // Absent for modes without values (rice_cooker).
  data?: Record<string, unknown>;
  position: { offset: number; length: number };
}

export interface RecipeStep {
  text: string;
  annotations: RecipeAnnotation[];
}

export interface RecipeYield {
  value: number;
  unitText: string;
}

export interface Recipe {
  id: string;
  name: string;
  ingredients: string[];
  steps: RecipeStep[];
  tools: string[];
  prepTime?: number;
  cookTime?: number;
  totalTime?: number;
  yield?: RecipeYield;
  hints?: string;
  // Image URL or path as Cookidoo returns it.
  image?: string;
  // false when the response carried step text only (flattened website shape)
  hasAnnotations: boolean;
}

export interface RecipeSummary {
  id: string;
  name: string;
  modifiedAt?: string;
  url: string;
}

export interface PatchFields {
  ingredients?: string[];
  steps?: RecipeStep[];
  tools?: string[];
  prepTime?: number;
  cookTime?: number;
  totalTime?: number;
  yield?: RecipeYield;
  hints?: string;
  // Cookidoo image path from uploadImage.
  image?: string;
}

// One day of "Meine Woche".
export interface PlanDay {
  date: string;
  recipes: Array<{ id: string; name: string; source: "created" | "cookidoo"; url: string }>;
}

// One official Cookidoo recipe found by the search.
export interface SearchHit {
  id: string;
  name: string;
  url: string;
  total_time_s?: number;
  rating?: number;
}
