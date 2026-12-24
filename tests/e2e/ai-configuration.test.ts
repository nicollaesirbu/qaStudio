import { test } from "node:test";
import { expect, type Page } from "@playwright/test";
import { withAIWorkspace } from "./support/ai-workspace";

const agents = [
  "Test Analysis",
  "Test Executor",
  "Test Automation",
  "Regression Runner",
  "Failure Analysis",
];
const model = (page: Page, agent: string) =>
  page.getByRole("combobox", { name: agent + " model", exact: true });
const effort = (page: Page, agent: string) =>
  page.getByRole("combobox", {
    name: agent + " reasoning effort",
    exact: true,
  });

async function openSettings(page: Page) {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "AI Configuration", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Save configuration", exact: true }),
  ).toBeEnabled();
}
async function save(page: Page) {
  await page
    .getByRole("button", { name: "Save configuration", exact: true })
    .click();
  await expect(page.getByRole("status")).toHaveText("AI configuration saved.");
}
async function refresh(page: Page) {
  await page.reload();
  await openSettings(page);
}
async function selection(
  page: Page,
  agent: string,
  expectedModel: string,
  expectedEffort: string,
) {
  await expect(model(page, agent)).toHaveValue(expectedModel);
  await expect(effort(page, agent)).toHaveValue(expectedEffort);
}

for (const agent of agents) {
  test(
    agent +
      " saves its model and reasoning independently and retains both after refresh",
    async () => {
      await withAIWorkspace(async (page) => {
        await openSettings(page);
        await model(page, agent).selectOption("fixture-advanced");
        await effort(page, agent).selectOption("high");
        await save(page);
        await refresh(page);
        await selection(page, agent, "fixture-advanced", "high");
        await expect(
          page.getByRole("group", { name: agent, exact: true }),
        ).toContainText("Effective selection · Fixture Advanced · high");
        await selection(page, "Global default", "", "");
        for (const other of agents.filter((a) => a !== agent))
          await selection(page, other, "", "");

        // A later edit must replace the saved values rather than retain the first save.
        await model(page, agent).selectOption("fixture-standard");
        await effort(page, agent).selectOption("medium");
        await save(page);
        await refresh(page);
        await selection(page, agent, "fixture-standard", "medium");
        for (const other of agents.filter((a) => a !== agent))
          await selection(page, other, "", "");
      });
    },
  );
}

test("all agent overrides persist together and returning to global defaults survives refresh", async () => {
  await withAIWorkspace(async (page) => {
    await openSettings(page);
    await model(page, "Global default").selectOption("fixture-standard");
    await effort(page, "Global default").selectOption("low");
    for (const [i, agent] of agents.entries()) {
      await model(page, agent).selectOption(
        i % 2 ? "fixture-standard" : "fixture-advanced",
      );
      await effort(page, agent).selectOption(i % 2 ? "medium" : "high");
    }
    await save(page);
    await refresh(page);
    await selection(page, "Global default", "fixture-standard", "low");
    for (const [i, agent] of agents.entries()) {
      await selection(
        page,
        agent,
        i % 2 ? "fixture-standard" : "fixture-advanced",
        i % 2 ? "medium" : "high",
      );
      await model(page, agent).selectOption("");
      await effort(page, agent).selectOption("");
    }
    await save(page);
    await refresh(page);
    for (const agent of agents) {
      await selection(page, agent, "", "");
      await expect(
        page.getByRole("group", { name: agent, exact: true }),
      ).toContainText("Effective selection · Fixture Standard · low");
    }
  });
});

test("an unsupported reasoning selection cannot overwrite the saved configuration", async () => {
  await withAIWorkspace(async (page) => {
    await openSettings(page);
    await model(page, "Test Analysis").selectOption("fixture-advanced");
    await effort(page, "Test Analysis").selectOption("high");
    await save(page);
    await model(page, "Test Analysis").selectOption("fixture-limited");
    await page
      .getByRole("button", { name: "Save configuration", exact: true })
      .click();
    await expect(page.getByRole("alert")).toContainText(
      "The reasoning level is unsupported",
    );
    await expect(page.getByRole("status")).toHaveCount(0);
    await refresh(page);
    await selection(page, "Test Analysis", "fixture-advanced", "high");
    await model(page, "Test Analysis").selectOption("fixture-limited");
    await effort(page, "Test Analysis").selectOption("low");
    await save(page);
    await refresh(page);
    await selection(page, "Test Analysis", "fixture-limited", "low");
  });
});
