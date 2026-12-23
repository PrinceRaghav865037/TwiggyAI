import { expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export const API = "http://localhost:4010";
const data = (f: string) => JSON.parse(readFileSync(resolve(__dirname, "../../../data/twiggy_genie_v1", f), "utf8"));
export const restaurants: any[] = data("restaurants.json");
export const dishes: any[] = data("dishes.json");

let n = 0;
export const uniqueEmail = () => `e2e-${Date.now()}-${++n}@twiggy-test.local`;

/** Sign up through the real UI form. */
export async function register(page: Page, o: { diet?: RegExp; allergens?: string[]; city?: string; budget?: string } = {}) {
  await page.goto("/register");
  await page.getByLabel("Name").fill("Asha Rao");
  await page.getByLabel("Email").fill(uniqueEmail());
  await page.getByLabel(/^Password/).fill("supersecret1");
  await page.getByLabel("City").selectOption(o.city ?? "Pune");
  await page.getByLabel(o.diet ?? /Vegetarian/).first().check({ force: true });
  for (const a of o.allergens ?? []) await page.getByLabel(a, { exact: true }).check({ force: true });
  if (o.budget) await page.getByLabel(/Default budget/).fill(o.budget);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/explore/);
}

export const token = (page: Page) => page.evaluate(() => localStorage.getItem("twiggy.token"));
