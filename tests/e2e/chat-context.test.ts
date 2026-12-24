import { test } from "node:test";
import { expect } from "@playwright/test";
import { withAIWorkspace } from "./support/ai-workspace";

test("expanded story uses the viewport and Clear Context starts fresh with only the selected story's saved data", async () => {
  await withAIWorkspace(
    async (page) => {
      const stage = page.getByRole("button", {
        name: "FL-901 Test Analysis",
        exact: true,
      });
      const clear = page.getByRole("button", { name: "Clear Context" });
      const composer = page.getByRole("textbox", {
        name: "Ask Test Analysis about FL-901",
      });
      const exchange = page.locator(".exchange");
      const format = page.getByRole("combobox", { name: "Test case format" });
      await stage.click();
      await expect(exchange).toContainText("old-marker");
      await expect(clear).toBeInViewport({ ratio: 1 });
      await expect(composer).toBeInViewport({ ratio: 1 });
      await expect
        .poll(() => exchange.evaluate((el) => el.clientHeight))
        .toBeGreaterThan(550);
      await expect
        .poll(() =>
          exchange.evaluate((el) => el.scrollHeight > el.clientHeight),
        )
        .toBe(true);
      await format.selectOption("csv");
      await composer.fill("Check conversation");
      await composer.press("Enter");
      await expect(exchange).toContainText(
        "Earlier markers: 2. Current story attached: true",
        { timeout: 20000 },
      );
      await expect(
        page.getByRole("button", { name: "All tests (2)" }),
      ).toBeVisible();
      await composer.fill("Unsent note");
      await page.route(
        "**/messages/clear",
        (route) =>
          route.fulfill({
            status: 409,
            json: { error: "Conversation changed. Try again." },
          }),
        { times: 1 },
      );
      await clear.click();
      await expect(page.getByRole("alert")).toHaveText(
        "Conversation changed. Try again.",
      );
      await expect(composer).toHaveValue("Unsent note");
      await expect(exchange).toContainText("old-marker");
      await clear.click();
      await expect(exchange).toContainText("Ask about FL-901");
      await expect(composer).toHaveValue("");
      await expect(composer).toBeFocused();
      await expect(clear).toBeDisabled();
      await page.reload();
      await stage.click();
      await expect(format).toHaveValue("csv");
      await expect(exchange).not.toContainText("old-marker");
      await expect(
        page.getByRole("button", { name: "All tests (2)" }),
      ).toBeVisible();
      await composer.fill("Check conversation");
      await composer.press("Enter");
      await expect(exchange).toContainText(
        "Earlier markers: 0. Current story attached: true",
        { timeout: 20000 },
      );
      await expect(exchange).toContainText("Saved 0 new local test case(s).");
      await page
        .getByRole("button", { name: "FL-901 Test Executor", exact: true })
        .click();
      await expect(exchange).toContainText("Other stage");
      await page.setViewportSize({ width: 390, height: 844 });
      await stage.click();
      await expect(exchange).toContainText("Earlier markers: 0.");
      await expect(clear).toBeInViewport({ ratio: 1 });
      await expect(composer).toBeInViewport({ ratio: 1 });
      await expect
        .poll(() => exchange.evaluate((el) => el.clientHeight))
        .toBeGreaterThan(420);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(390);
    },
    {
      analysis: true,
      setup: async (client) => {
        await client.query(
          "INSERT INTO sources(id,project,user_id,title,body,revision) VALUES('FL-901','FL','owner','Specification access','A task links to its specification.','fixture-v1')",
        );
        await client.query(`INSERT INTO messages(user_id,project,agent,story_id,role,body) VALUES
        ('owner','FL','analysis','FL-901','user','old-marker question'),
        ('owner','FL','analysis','FL-901','assistant','old-marker answer ' || repeat('Long reply. ',500)),
        ('owner','FL','executor','FL-901','user','Other stage')`);
      },
    },
  );
});

test("clearing a general conversation detaches its source, persists and keeps story chat separate", async () => {
  await withAIWorkspace(
    async (page) => {
      const general = page.getByRole("button", {
        name: "Test Analysis",
        exact: true,
      });
      await general.click();
      const source = page.getByRole("combobox", {
        name: "Attach a Flow source",
      });
      const transcript = page.locator(".conversation");
      await expect(transcript).toContainText("General note");
      await source.selectOption("FL-901");
      await page
        .getByRole("textbox", { name: "Message", exact: true })
        .fill("Draft");
      await page.getByRole("button", { name: "Clear Context" }).click();
      await expect(source).toHaveValue("");
      await expect(
        page.getByRole("textbox", { name: "Message", exact: true }),
      ).toHaveValue("");
      await expect(transcript).toContainText("Start with a requirement");
      await page.reload();
      await page
        .getByRole("button", { name: "FL-901 Test Analysis", exact: true })
        .click();
      await expect(page.locator(".exchange")).toContainText("Story note");
      await general.click();
      await expect(source.getByRole("option", { name: /FL-901/ })).toHaveCount(
        1,
      );
      await expect(transcript).not.toContainText("General note");
    },
    {
      setup: async (client) => {
        await client.query(
          "INSERT INTO sources(id,project,user_id,title,body,revision) VALUES('FL-901','FL','owner','Specification access','Test','fixture-v1')",
        );
        await client.query(`INSERT INTO messages(user_id,project,agent,story_id,role,body) VALUES
      ('owner','FL','analysis',NULL,'user','General note'),
      ('owner','FL','analysis','FL-901','user','Story note')`);
      },
    },
  );
});
