// What Nibble offers to agents: the platform's MCP server reads this from /nibble/tools and calls /nibble/api/<name>.
import { CATEGORIES, STATUSES, MADE, DIFFICULTIES } from "./recipe.js";

const obj = (properties = {}, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const str = { type: "string" };
const id = obj({ id: str }, ["id"]);
const fields = {
  title: str, category: { enum: CATEGORIES }, status: { enum: STATUSES }, made: { enum: MADE }, difficulty: { enum: [...DIFFICULTIES, null] },
  servings: { type: ["integer", "null"] }, total_minutes: { type: ["integer", "null"] }, freezable: { type: ["boolean", "null"] }, source_url: { type: ["string", "null"] },
  image_url: { type: ["string", "null"] }, description: str, notes: str, rating: { type: ["number", "null"] },
  tags: { type: "array", items: str }, extra: { type: "object" },
};

export const TOOLS = [
  { name: "recipe_format_guide", description: "The family recipe format and the recipe JSON shape. Read this before writing a recipe.", inputSchema: obj(), readOnly: true },
  { name: "recipe_list", description: "List or search the family recipes (summaries).", readOnly: true,
    inputSchema: obj({ query: str, category: { enum: CATEGORIES }, status: { enum: STATUSES }, tag: str, limit: { type: "integer" } }) },
  { name: "recipe_get", description: "One recipe in full.", inputSchema: id, readOnly: true },
  { name: "recipe_save", description: "Add a recipe, or replace one when recipe.id is given (send the whole recipe). New recipes should be status \"draft\".",
    inputSchema: obj({ recipe: { type: "object", properties: { id: str, ...fields, components: { type: "array", items: { type: "object" } } }, required: ["title", "category", "components"] } }, ["recipe"]) },
  { name: "recipe_patch", description: "Change a recipe's details (not its ingredients or steps).", inputSchema: obj({ id: str, fields: obj(fields) }, ["id", "fields"]) },
  { name: "recipe_delete", description: "Permanently delete a recipe.", inputSchema: id, destructive: true },
  { name: "recipe_fetch_page", description: "Fetch a recipe web page: its text, image and any structured recipe data.", inputSchema: obj({ url: str }, ["url"]), readOnly: true },
];
