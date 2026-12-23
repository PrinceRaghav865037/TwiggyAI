import { expect, test } from "@playwright/test";
import { API, dishes, register, restaurants, token } from "./helpers";

const visible = (page: import("@playwright/test").Page, id: string) => page.locator(`[data-testid="${id}"]:visible`);

test("conversational order: ask → tool trace → cart → explicit confirm → tracking → cancel", async ({ page }) => {
  await register(page, { allergens: ["peanut"], budget: "400" });

  await page.getByLabel("Message Genie").fill("Order something vegetarian under 300");
  await page.getByLabel("Send").click();

  // Visible tool trace: the agent really called our MCP tools, in order.
  const trace = page.locator('[data-testid="tool-trace"]');
  await expect(trace.nth(0)).toHaveAttribute("data-tool", "search_restaurants");
  await expect(trace.nth(1)).toHaveAttribute("data-tool", "add_to_cart");
  await expect(trace.nth(2)).toHaveAttribute("data-tool", "preview_order");
  await expect(trace.nth(2)).toHaveAttribute("data-status", "ok");

  // The live cart panel picked up what the agent added.
  await expect(visible(page, "cart-item")).toHaveCount(1);
  await expect(page.getByText(/Shall I place it\?/)).toBeVisible();

  // Nothing is ordered yet: no order exists until the user says yes.
  const tok = await token(page);
  const before = await (await page.request.get(`${API}/api/orders`, { headers: { authorization: `Bearer ${tok}` } })).json();
  expect(before.orders).toHaveLength(0);

  // The explicit confirmation step.
  await expect(page.getByText(/Ready to order for ₹/)).toBeVisible();
  await page.getByRole("button", { name: "Yes, place my order" }).click();
  await expect(trace.filter({ has: page.locator('[data-tool="place_order"]') }).or(page.locator('[data-tool="place_order"]'))).toBeVisible();
  await expect(page.getByText(/Order placed ✓/)).toBeVisible();

  // Tracking page shows the order with the lifecycle timeline.
  await page.getByRole("link", { name: "My Orders" }).first().click();
  const card = page.locator('[data-testid="order-card"]').first();
  await expect(card).toBeVisible();
  await expect(page.getByLabel("Order progress")).toBeVisible();
  await expect(page.getByText("Order placed").first()).toBeVisible();

  // Cancellation follows the backend rule (allowed while PLACED/ACCEPTED).
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Cancel order" }).click();
  await expect(page.locator('[data-testid="order-card"][data-status="CANCELLED"]')).toBeVisible();

  // History lists it as cancelled.
  await page.getByRole("link", { name: "Order History" }).first().click();
  await expect(page.getByText("cancelled").first()).toBeVisible();
});

test("manual path: menu → add → preview → confirm modal places the order", async ({ page }) => {
  await register(page, {});
  const r = restaurants.find((x) => x.city === "Pune" && x.is_open !== false)!;
  await page.goto(`/restaurants/${r.id}`);
  await expect(page.getByRole("link", { name: r.name }).or(page.getByText(r.name)).first()).toBeVisible();
  await page.locator('[data-testid="dish-row"]').first().getByRole("button", { name: "Add" }).click();
  await expect(visible(page, "cart-item")).toHaveCount(1);

  await page.locator(".hidden.xl\\:block").getByRole("button", { name: "Preview order" }).click();
  const dialog = page.getByRole("dialog", { name: "Confirm your order" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(/Preview valid for/)).toBeVisible();
  await dialog.getByRole("button", { name: "Confirm & place order" }).click();
  await expect(page).toHaveURL(/\/orders\?focus=/);
  await expect(page.locator('[data-testid="order-card"]').first()).toBeVisible();
});

test("allergen guardrail holds in the real stack: the menu hides it and the API refuses it", async ({ page }) => {
  await register(page, { allergens: ["peanut"] });
  const pune = new Set(restaurants.filter((r) => r.city === "Pune" && r.is_open !== false).map((r) => r.id));
  const bad = dishes.find((d) => pune.has(d.restaurant_id) && d.allergens.includes("peanut") && d.veg_type === "veg")!;

  await page.goto(`/restaurants/${bad.restaurant_id}`);
  await expect(page.getByText(/dishes are hidden because they don't match your diet or allergies/)).toBeVisible();
  await expect(page.getByText(bad.name, { exact: true })).toHaveCount(0);

  const tok = await token(page);
  const res = await page.request.post(`${API}/api/cart/items`, { headers: { authorization: `Bearer ${tok}` }, data: { dish_id: bad.id, quantity: 1 } });
  expect(res.status()).toBeGreaterThanOrEqual(400);
  expect(JSON.stringify(await res.json())).toMatch(/peanut/i);
  const cart = await (await page.request.get(`${API}/api/cart`, { headers: { authorization: `Bearer ${tok}` } })).json();
  expect(cart.items).toHaveLength(0);
});

test("a premature 'place order' from the model is blocked by the safety gate", async ({ page }) => {
  await register(page, {});
  await page.getByLabel("Message Genie").fill("Yes");   // approval with nothing previewed
  await page.getByLabel("Send").click();
  await expect(page.locator('[data-testid="tool-trace"][data-tool="place_order"]')).toHaveAttribute("data-status", /blocked|error/);
  const tok = await token(page);
  const orders = await (await page.request.get(`${API}/api/orders`, { headers: { authorization: `Bearer ${tok}` } })).json();
  expect(orders.orders).toHaveLength(0);
});

test("auth: protected pages redirect to login; logout ends the session", async ({ page }) => {
  await page.goto("/orders");
  await expect(page).toHaveURL(/\/login/);
  await register(page, {});
  await page.getByRole("button", { name: "Log out" }).first().click();
  await expect(page).toHaveURL(/\/login/);
  await page.goto("/profile");
  await expect(page).toHaveURL(/\/login/);
});

test("profile edits are saved and applied", async ({ page }) => {
  await register(page, {});
  await page.getByRole("link", { name: "Profile" }).first().click();
  await page.getByLabel("shellfish", { exact: true }).check({ force: true });
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  const tok = await token(page);
  const me = await (await page.request.get(`${API}/api/me`, { headers: { authorization: `Bearer ${tok}` } })).json();
  expect(me.user.allergens).toContain("shellfish");
});
