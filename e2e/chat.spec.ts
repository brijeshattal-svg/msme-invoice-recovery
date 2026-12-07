import { expect, test } from "@playwright/test";
import { noHorizontalScroll, setup } from "./helpers";

// The help chat. /api/chat and its feedback route are faked, so no test spends Pinecone or Gemini
// quota. The launcher only exists when the server has PINECONE_API_KEY and GEMINI_API_KEY.
test.describe("Ask FortyFive help chat", () => {
  test.beforeEach(async ({ page }) => {
    await setup(page);
    await page.route("**/api/chat/feedback", (r) => r.fulfill({ json: { ok: true } }));
  });

  test("ask, see a sourced answer, give feedback, close with Escape", async ({ page }) => {
    await page.route("**/api/chat", (r) =>
      r.fulfill({
        json: {
          answer: "As we understand it, TDS your client deducts and deposits against your PAN counts as paid.",
          status: "answered",
          sources: ["Does TDS count as paid?"],
        },
      }),
    );
    await page.goto("/check");
    const launcher = page.getByRole("button", { name: "Ask FortyFive" });
    test.skip((await launcher.count()) === 0, "chat keys not set on this server");

    await launcher.click();
    const panel = page.getByRole("dialog", { name: "Ask FortyFive" });
    await expect(panel).toBeVisible();
    await expect(panel.getByText("Not legal advice")).toBeVisible();
    await expect(page.getByLabel("Your question")).toBeFocused();
    await noHorizontalScroll(page);

    await panel.getByRole("button", { name: "Does TDS count as paid?" }).click();
    await expect(panel.getByText(/counts as paid/)).toBeVisible();
    await expect(panel.getByText(/From FortyFive help: Does TDS count as paid\?/)).toBeVisible();

    await panel.getByRole("button", { name: "Helpful", exact: true }).click();
    await expect(panel.getByText("Thanks for the feedback.")).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(launcher).toBeFocused();
  });

  test("calculation questions point to Quick Check; failures point to the team", async ({ page }) => {
    let n = 0;
    await page.route("**/api/chat", (r) =>
      ++n === 1
        ? r.fulfill({ json: { answer: "Quick Check works this out exactly.", status: "use_quick_check", sources: [] } })
        : r.fulfill({ status: 429, json: { error: "rate_limited" } }),
    );
    await page.goto("/");
    const launcher = page.getByRole("button", { name: "Ask FortyFive" });
    test.skip((await launcher.count()) === 0, "chat keys not set on this server");
    await launcher.click();
    const input = page.getByLabel("Your question");
    await input.fill("How much interest on 2 lakh?");
    await input.press("Enter");
    await expect(page.getByRole("link", { name: "Open Quick Check" })).toBeVisible();
    await input.fill("And another?");
    await page.getByRole("dialog", { name: "Ask FortyFive" }).getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText(/a lot of questions/)).toBeVisible();
    await expect(page.getByRole("link", { name: "Contact the team" })).toBeVisible();
  });
});
