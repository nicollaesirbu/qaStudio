import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { expect } from "@playwright/test";
import { withAIWorkspace } from "./support/ai-workspace";

test("CSV analysis saves cases, fills the story panel, downloads Excel CSV and recovers from invalid output", async () => {
  await withAIWorkspace(
    async (page) => {
      await page
        .getByRole("button", { name: "FL-901 Test Analysis", exact: true })
        .click();
      const format = page.getByRole("combobox", { name: "Test case format" });
      const composer = page.getByRole("textbox", {
        name: "Ask Test Analysis about FL-901",
      });
      const send = page.getByRole("button", { name: "Send message" });
      await composer.fill("Generate test cases");
      await expect(format).toHaveValue("");
      await expect(send).toBeDisabled();
      await format.selectOption("flow");
      await expect(
        page.getByText("Flow test-case saving is not available yet.", {
          exact: false,
        }),
      ).toBeVisible();
      await expect(send).toBeDisabled();
      await format.selectOption("csv");
      await composer.fill("malformed response please");
      await send.click();
      await expect(
        page.getByText("The agent returned invalid test cases.", {
          exact: false,
        }),
      ).toBeVisible({ timeout: 20000 });
      await expect(
        page.getByRole("button", { name: "All tests (0)", exact: true }),
      ).toBeVisible();
      await composer.fill("Generate test cases");
      await send.click();
      await expect(
        page.getByRole("button", { name: "All tests (2)", exact: true }),
      ).toBeVisible({ timeout: 20000 });
      await expect(
        page.getByRole("button", {
          name: "Needs clarification (1)",
          exact: true,
        }),
      ).toBeVisible();
      await page
        .getByRole("button", {
          name: 'Open "linked", specification',
          exact: false,
        })
        .click();
      await expect(
        page.getByText("The correct specification opens", { exact: false }),
      ).toBeVisible();
      const downloadPromise = page.waitForEvent("download");
      await page.getByRole("link", { name: "Download CSV" }).click();
      const download = await downloadPromise;
      expect(download.suggestedFilename()).toBe("FL-901_test_cases.csv");
      const csv = await readFile((await download.path())!, "utf8");
      expect(csv).toContain('"Open ""linked"", specification"');
      expect(csv).toContain("2. The correct specification opens");
      expect(csv).toContain('"Not run"');
      expect(csv).not.toContain("Passed");
      await page.reload();
      await page
        .getByRole("button", { name: "FL-901 Test Analysis", exact: true })
        .click();
      await expect(format).toHaveValue("csv");
      await expect(
        page.getByRole("button", { name: "All tests (2)", exact: true }),
      ).toBeVisible();
      // Identical provider output is not appended again.
      await composer.fill("Generate test cases again");
      await send.click();
      await expect(
        page.getByText("Saved 0 new local test case(s).", { exact: false }),
      ).toBeVisible({ timeout: 20000 });
      await expect(
        page.getByRole("button", { name: "All tests (2)", exact: true }),
      ).toBeVisible();
      await page
        .getByRole("button", { name: "FL-902 Test Analysis", exact: true })
        .click();
      await expect(
        page.getByRole("button", { name: "All tests (0)", exact: true }),
      ).toBeVisible();
      await expect(format).toHaveValue("");
      await expect(
        page.getByRole("link", { name: "Download CSV" }),
      ).toHaveCount(0);
    },
    {
      analysis: true,
      setup: async (client) => {
        for (const id of ["FL-901", "FL-902"])
          await client.query(
            "INSERT INTO sources(id,project,user_id,title,body,revision) VALUES($1,'FL','owner','Specification access','A task links to its specification.','fixture-v1')",
            [id],
          );
      },
    },
  );
});
