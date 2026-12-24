import { expect, type Page } from "@playwright/test";
import { isDeepStrictEqual } from "node:util";
import type { Recipe } from "./executor-world";
type Step = { action: string; data: string; expected: string };
const labels = ["password", "пароль", "token", "api key", "secret"] as const;

// Support only named disposable samples containing visibly inert markers.
// No scanning of existing spaces, linked destinations or credentials.
export function markerRecipe(source: Step): Recipe | undefined {
  if (
    source.action !== "Prepare isolated Wiki fixtures" ||
    !/^Actor: QA-EDITOR, a test account with edit\/read access only to its disposable space\. Create five pages: /.test(
      source.data,
    ) ||
    !source.data.endsWith(
      ". Values are inert text, not credentials. Automatic cleanup is required.",
    ) ||
    !/^All five exact titles and bodies are available for inspection in the isolated space\.(?: If fixtures or permissions are unavailable, record Blocked\.)?$/.test(
      source.expected,
    )
  )
    return;
  const raw = source.data
    .split("Create five pages: ")[1]
    ?.split(". Values are inert")[0]
    .split("; ");
  if (raw.length !== labels.length) return;
  const pages: Recipe["pages"] = [];
  for (const [index, sample] of raw.entries()) {
    const pair = sample.match(
      /^'([\p{L}\d -]{1,80})' with body '([\p{L} ]+): ([A-Z0-9]{1,12}-DUMMY-[A-Z0-9]{1,6})'$/u,
    );
    if (
      !pair ||
      pair[2] !== labels[index] ||
      pair[1].trim() !== pair[1] ||
      pages.some((p) => p.title === pair[1])
    )
      return;
    pages.push({
      title: pair[1],
      content: pair[2] + ": " + pair[3],
      section: "",
      restricted: false,
      task: "",
      relation: "none",
    });
  }
  return { tasks: [], pages };
}

export function markerReview(step: Step) {
  return (
    /^Check the isolated page text against the five listed patterns\.?$/.test(
      step.action,
    ) &&
    step.data ===
      "Actor: QA-EDITOR. View: each fixture's current page body. Patterns: " +
        labels.join(", ") +
        ". Use the available review method; no particular scanner or UI label is required." &&
    /^The review identifies all five literal occurrences and associates each with its exact page title\.(?: These are synthetic findings for review, not assertions that the dummy values are working secrets\.)?$/.test(
      step.expected,
    )
  );
}

export function markerTurn(steps: Step[], index: number, events: unknown[]) {
  const recipe = markerRecipe(steps[0]);
  if (!recipe || index > 1) return;
  if (index === 1 && !markerReview(steps[index])) return;
  const op = { role: "editor", view: "checkMarkers", item: "space" };
  if (index === 1 && !events.length) return { open: op };
  if (
    !isDeepStrictEqual(events, index ? [{ kind: "open", operation: op }] : [])
  )
    return;
  const active = recipe.pages[index ? recipe.pages.length - 1 : 0];
  return {
    expected: steps[index].expected,
    assertions: [
      {
        type: "visible",
        locator: { by: "role", value: "heading", name: active.title },
      },
      { type: "visible", locator: { by: "text", value: active.content } },
    ],
  };
}

export async function checkMarkers(
  config: Recipe,
  open: (title: string) => Promise<Page>,
  proof: string[],
) {
  if (
    config.tasks.length ||
    config.pages.length !== labels.length ||
    config.pages.some(
      (p, i) =>
        p.restricted ||
        p.section ||
        p.relation !== "none" ||
        !p.content?.startsWith(labels[i] + ": ") ||
        !/^[A-Z0-9]{1,12}-DUMMY-[A-Z0-9]{1,6}$/.test(
          p.content.split(": ")[1],
        ) ||
        p.content.split(": ").length !== 2,
    )
  )
    throw Error("Only declared synthetic samples can be checked.");
  let current: Page | undefined;
  for (const [i, fixture] of config.pages.entries()) {
    current = await open(fixture.title);
    const main = current.getByRole("main");
    await expect(
      main.getByRole("heading", { name: fixture.title, exact: true }),
    ).toBeVisible();
    const body = main.locator('[role="textbox"][contenteditable="false"]');
    await expect(body).toBeVisible();
    await expect(body).toHaveText(fixture.content!, { useInnerText: true });
    const matches = labels.filter((v) => fixture.content!.startsWith(v + ": "));
    if (matches.length !== 1 || matches[0] !== labels[i])
      throw Error("Unexpected marker");
    proof.push(
      "Verified the literal pattern " +
        matches[0] +
        " in the current body of " +
        fixture.title +
        ".",
    );
  }
  return current!;
}
