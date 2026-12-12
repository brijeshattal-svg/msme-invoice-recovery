import { expect, test } from "@playwright/test";
import { setup } from "./helpers";

// Security review of 12 Dec 2026: the Content-Security-Policy must be sent and must not break any page.
test.describe("security headers and CSP", () => {
  test("every page sends the CSP and raises no violation or script error", async ({ page }) => {
    await setup(page);
    const problems: string[] = [];
    page.on("console", (m) => {
      if (/content security policy|refused to/i.test(m.text())) problems.push(m.text());
    });
    page.on("pageerror", (e) => problems.push(e.message));
    for (const path of ["/", "/check", "/toolkit", "/blockers", "/priorities", "/cash", "/reports", "/privacy", "/account"]) {
      const res = await page.goto(path);
      const csp = res!.headers()["content-security-policy"] ?? "";
      expect(csp, path).toContain("frame-ancestors 'none'");
      expect(csp, path).toContain("object-src 'none'");
      await page.waitForLoadState("networkidle");
    }
    expect(problems).toEqual([]);
  });

  test("injected markup in a typed question is shown as plain text and runs nothing", async ({ page }) => {
    await setup(page);
    await page.route("**/api/chat", (r) => r.fulfill({ json: { answer: "<img src=x onerror=window.__pwned=1> hello", status: "answered", sources: [] } }));
    await page.goto("/check");
    const launcher = page.getByRole("button", { name: "Ask FortyFive" });
    test.skip((await launcher.count()) === 0, "chat keys not set on this server");
    await launcher.click();
    await page.getByLabel("Your question").fill("<script>window.__pwned=1</script>");
    await page.getByLabel("Your question").press("Enter");
    await expect(page.getByText("<img src=x onerror=window.__pwned=1> hello")).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
    expect(await page.locator("#chat-panel img").count()).toBe(0);
  });
});
