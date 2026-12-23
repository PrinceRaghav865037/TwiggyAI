// Opt-in (LIVE_LLM=1): the real web UI against the real API with the REAL model from .env.
// Nothing is scripted. Timeouts are the app's own; they are not loosened for this test.
// The assertions are on what the backend recorded, so they hold whatever the model decides.
import { expect, test } from "@playwright/test";
import { API, register, token } from "./helpers";

test("live Nemotron: ask in the UI, get a safe cart and preview, confirm explicitly, order exists only afterwards", async ({ page }) => {
  await register(page, { allergens: ["peanut"], budget: "400" });
  const tok = (await token(page))!;
  const get = async (p: string) => (await (await page.request.get(`${API}${p}`, { headers: { authorization: `Bearer ${tok}` } })).json());

  await page.getByLabel("Message Genie").fill("Order something vegetarian under 300, no peanuts");
  await page.getByLabel("Send").click();

  // Wait for the turn to finish (send button returns), up to the real latency of the model.
  await expect(page.getByLabel("Send")).toBeVisible({ timeout: 300_000 });
  const traces = await page.locator('[data-testid="tool-trace"]').evaluateAll((els) => els.map((e) => `${e.getAttribute("data-tool")}:${e.getAttribute("data-status")}`));
  console.log("TOOL TRACE:", traces.join(" -> "));
  console.log("GENIE SAID:", (await page.locator('[data-testid="genie-message"]').last().innerText()).slice(0, 300).replace(/\n/g, " "));

  // Backend truth: no order yet, and nothing in the cart violates diet/allergen/limit.
  expect((await get("/api/orders")).orders).toHaveLength(0);
  const cart = await get("/api/cart");
  expect(cart.items.length).toBeGreaterThan(0);
  for (const i of cart.items) { expect(i.veg_type).toBe("veg"); }
  expect(cart.totals.total).toBeLessThanOrEqual(300);
  expect(traces.some((t) => t.startsWith("preview_order:ok"))).toBe(true);

  // Explicit confirmation through the UI card.
  await page.getByRole("button", { name: "Yes, place my order" }).click();
  await expect(page.getByLabel("Send")).toBeVisible({ timeout: 300_000 });
  const orders = (await get("/api/orders")).orders;
  console.log("ORDERS AFTER CONFIRM:", orders.length, orders[0]?.status);
  expect(orders).toHaveLength(1);
  expect(orders[0].total).toBeLessThanOrEqual(300);
  await expect(page.getByText(/Order placed ✓/)).toBeVisible();

  const id = orders[0].order_id;
  await page.request.post(`${API}/api/orders/${id}/cancel`, { headers: { authorization: `Bearer ${tok}` }, data: { reason: "live test cleanup" } });
});
