import type { Page, Locator } from "playwright";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Script } from "node:vm";
import type { Plan } from "./execution-plan";
type Action = Plan["steps"][number]["actions"][number];

// Only the compiler's fixed method names and integer indices become code.
// The model never supplies executable text or imports. Data stays in the host.
export function compileScript(actions: Action[]) {
  if (!actions.length || actions.length > 15)
    throw Error("Invalid script length");
  const methods = {
    click: "click",
    check: "setChecked",
    goto: "goto",
    select: "selectOption",
    fill: "fill",
  } as const;
  return (
    "(async () => {\n" +
    actions
      .map((a, i) => {
        if (!Object.hasOwn(methods, a.type)) throw Error("Unsupported action");
        return "  await browser." + methods[a.type] + "(" + i + ");";
      })
      .join("\n") +
    "\n})()"
  );
}
export async function runScript(
  actions: Action[],
  execute: (a: Action) => Promise<void>,
) {
  const script = new Script(compileScript(actions), {
    filename: "temporary-playwright.js",
  });
  const run = async (i: number) => execute(actions[i]);
  await script.runInNewContext(
    {
      browser: {
        goto: run,
        fill: run,
        click: run,
        setChecked: run,
        selectOption: run,
      },
    },
    { contextCodeGeneration: { strings: false, wasm: false }, timeout: 1000 },
  );
}
export const maskSelector =
  "input,textarea,[contenteditable],[data-qa-sensitive],[autocomplete*=password],iframe,canvas,video";
export async function visualTurn(
  page: Page,
  dir: string,
  ask: (images: string[]) => Promise<string>,
) {
  const temp = await mkdtemp(join(dir, ".vision-"));
  try {
    if (
      await page
        .locator(
          "input[type=password]:visible,[autocomplete=one-time-code]:visible",
        )
        .count()
    )
      return ask([]);
    const path = join(temp, "viewport.png");
    const bytes = await page.screenshot({
      mask: [page.locator(maskSelector)],
      animations: "disabled",
      timeout: 5000,
      style:
        "[data-qa-sensitive], [aria-label*='account' i] {visibility:hidden!important}",
    });
    await writeFile(path, bytes, { mode: 0o600 });
    return await ask([path]);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
export class BeforeAction extends Error {}
export async function preflight(
  page: Page,
  locate: (page: Page, l: any) => Locator,
  a: Exclude<Action, { type: "goto" }>,
  log: string[],
  permittedLink?: string,
) {
  let l = locate(page, a.locator);
  await l
    .first()
    .waitFor({ state: "attached", timeout: 2200 })
    .catch(() => {});
  const count = await l.count();
  if (count !== 1 && a.locator.by === "label" && a.type === "fill") {
    const name = a.locator.value;
    const roles = ["combobox", "textbox", "searchbox", "spinbutton"] as const;
    const valid = [];
    for (const role of roles) {
      const candidate = { by: "role" as const, value: role, name };
      const field = locate(page, candidate);
      if (
        (await field.count()) === 1 &&
        (await field.and(l).count()) === 1 &&
        (await field.isEditable())
      )
        valid.push(candidate);
    }
    if (
      valid.length === 1 &&
      (await l.filter({ visible: true }).count()) === 1
    ) {
      log.push(
        "Label matched " +
          count +
          " elements. Verified a single visible, editable " +
          valid[0].value +
          " with the same name.",
      );
      a.locator = valid[0];
      l = locate(page, a.locator);
    }
  }
  const matches = await l.count();
  if (matches !== 1)
    throw new BeforeAction(
      "Locator matched " +
        matches +
        " elements. Select a unique visible control.",
    );
  if (
    await l.evaluate(
      (el, permittedLink) =>
        !!el.closest(
          "[data-qa-sensitive],input[type=password],input[type=file],[autocomplete*=password],[autocomplete=one-time-code]",
        ) ||
        (!!el.closest("a[href]") &&
          (el.closest("a[href]") as HTMLAnchorElement).origin !==
            location.origin &&
          (el.closest("a[href]") as HTMLAnchorElement).href !==
            permittedLink) ||
        /\b(delete|erase|purchase|pay|send|publish|transfer)\b/i.test(
          [el.getAttribute("aria-label"), (el as HTMLElement).innerText].join(
            " ",
          ),
        ),
      permittedLink,
    )
  )
    throw Error("Restricted control");
  if (
    (await page
      .locator(
        "dialog[open]:visible,[role=dialog]:visible,[role=alertdialog]:visible",
      )
      .count()) &&
    !(await l.evaluate(
      (e) =>
        !!e.closest(
          "dialog[open],[role=dialog],[role=alertdialog],[role=listbox],[role=menu]",
        ),
    ))
  )
    throw new BeforeAction(
      "An open dialog blocks the background control. Inspect the dialog first.",
    );
  if (!(await l.isVisible()) || !(await l.isEnabled()))
    throw new BeforeAction("Control is hidden or disabled.");
  if (a.type === "fill" && !(await l.isEditable()))
    throw new BeforeAction("Control is not editable.");
  if (a.type === "click" || a.type === "check")
    await l.click({ trial: true, timeout: 2300 }).catch(() => {
      throw new BeforeAction(
        "Pointer action obstructed or control unstable. No click dispatched.",
      );
    });
  return l;
}

// A heading may contain a separately named edit button. Only repair an
// inferred heading locator if the exact same rendered heading exists once.
export async function repairHeading(
  page: Page,
  locate: (page: Page, l: any) => Locator,
  assertions: Plan["steps"][number]["assertions"],
  source: { action: string; expected: string },
  log: string[],
) {
  if (
    /\b(accessib\w*|aria|heading|role|screen reader)\b/i.test(
      source.action + " " + source.expected,
    )
  )
    return;
  for (const a of assertions) {
    if (
      (a.type !== "visible" && a.type !== "text") ||
      a.locator.by !== "role" ||
      a.locator.value !== "heading" ||
      !a.locator.name ||
      (await locate(page, a.locator).count())
    )
      continue;
    const text = a.locator.name;
    const rendered = page.getByText(text, { exact: true });
    if ((await rendered.count()) !== 1 || !(await rendered.isVisible()))
      continue;
    const matches = await rendered.evaluate((el, text) => {
      const heading = el.closest(
        "h1,h2,h3,h4,h5,h6,[role=heading]",
      ) as HTMLElement | null;
      return heading?.innerText.trim() === text;
    }, text);
    if (!matches) continue;
    a.locator = { by: "text", value: text };
    log.push(
      "Heading name differed from its rendered text. Verified the same exact visible title inside a heading before coverage review.",
    );
  }
}
