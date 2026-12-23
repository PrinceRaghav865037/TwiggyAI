import { expect, test } from "@playwright/test";
import { register } from "./helpers";

test.use({ viewport: { width: 390, height: 844 } });

test("mobile: navigation drawer and cart drawer work, no horizontal overflow", async ({ page }) => {
  await register(page, {});
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(overflow).toBe(false);
  await page.getByLabel("Open menu").click();
  await expect(page.getByRole("link", { name: "Order History" })).toBeVisible();
  await page.getByRole("link", { name: "Profile" }).click();
  await expect(page).toHaveURL(/\/profile/);
  await page.getByLabel(/Open cart/).click();
  await expect(page.locator("text=Your cart is empty >> visible=true")).toBeVisible();
});
