import { randomUUID } from "node:crypto";
import type { Page } from "playwright";
import { flowDev, qaAccounts } from "./headless-target";

export const atlasOrigin = "https://ap-wiki-dev.web.app";
const root =
  "https://firestore.googleapis.com/v1/projects/ap-wiki-dev/databases/(default)/documents";
export type Role = "editor" | "reader";
export type WikiPage = {
  title: string;
  section: string;
  restricted: boolean;
  content?: string;
};
type Space = {
  id: string;
  name: string;
  key: string;
  pages: {
    id: string;
    title: string;
    section: string;
    restricted: boolean;
    access?: { editor: number; reader: number };
    links?: { key: string; source: string }[];
  }[];
  cleanup: string;
};
type Fields = Record<string, any>;
export function encodeField(value: unknown): any {
  if (value === null) return { nullValue: null };
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "number" && Number.isSafeInteger(value))
    return { integerValue: String(value) };
  if (typeof value === "boolean") return { booleanValue: value };
  if (Array.isArray(value))
    return { arrayValue: { values: value.map(encodeField) } };
  if (typeof value === "object" && value)
    return {
      mapValue: {
        fields: Object.fromEntries(
          Object.entries(value).map(([key, v]) => [key, encodeField(v)]),
        ),
      },
    };
  throw Error("Invalid fixture data");
}
export async function signInAtlas(flow: Page, role: Role) {
  if (new URL(flow.url()).origin !== new URL(flowDev).origin)
    throw Error("Not Flow Dev");
  const config = await qaAccounts(),
    email = config[role === "editor" ? "QA_A_LOGIN" : "DEV_B_LOGIN"];
  if (!email) throw Error("Missing Atlas account");
  const context = flow.context();
  await flow.getByRole("button", { name: "Apps", exact: true }).click();
  const link = flow.getByRole("menuitem", { name: "Atlas", exact: true });
  if ((await link.getAttribute("href")) !== atlasOrigin + "/wiki")
    throw Error("Unexpected Atlas destination");
  const dialog = async (d: import("playwright").Dialog) => {
    const accept =
      d.type() === "confirm" &&
      d
        .page()
        ?.url()
        .startsWith(atlasOrigin + "/") &&
      d
        .message()
        .toLowerCase()
        .startsWith(
          "sign in as " + email.toLowerCase() + " via a link from flow?",
        );
    await (accept ? d.accept() : d.dismiss()).catch(() => {});
  };
  context.on("dialog", dialog);
  try {
    const [page] = await Promise.all([
      context.waitForEvent("page", { timeout: 15000 }),
      link.click(),
    ]);
    await page
      .getByRole("button", { name: "Account menu", exact: true })
      .waitFor({ timeout: 22000 });
    if (new URL(page.url()).origin !== atlasOrigin)
      throw Error("Unexpected Atlas origin");
    // Keep Firebase session material in memory. It never enters an observation or a plan.
    const user = await page.evaluate(
      ({ email, origin }) =>
        new Promise<{ uid: string; token: string }>((resolve, reject) => {
          if (location.origin !== origin) return reject();
          const request = indexedDB.open("firebaseLocalStorageDb");
          request.onerror = () => reject();
          request.onsuccess = () => {
            const db = request.result;
            const users = db
              .transaction("firebaseLocalStorage")
              .objectStore("firebaseLocalStorage")
              .getAll();
            users.onerror = () => {
              db.close();
              reject();
            };
            users.onsuccess = () => {
              db.close();
              const auth = users.result
                .map((r) => r.value)
                .find((v) => v?.email?.toLowerCase() === email.toLowerCase());
              if (!auth?.uid || !auth.stsTokenManager?.accessToken)
                return reject();
              resolve({
                uid: auth.uid,
                token: auth.stsTokenManager.accessToken,
              });
            };
          };
        }),
      { email, origin: atlasOrigin },
    );
    return { page, api: new AtlasApi(user.uid, user.token) };
  } finally {
    context.off("dialog", dialog);
  }
}
export class AtlasApi {
  #token: string;
  constructor(
    readonly uid: string,
    token: string,
  ) {
    this.#token = token;
  }
  private async request(url: string, body?: unknown, method = "POST") {
    const res = await fetch(url, {
      method: body === undefined ? "GET" : method,
      headers: {
        Authorization: "Bearer " + this.#token,
        "Content-Type": "application/json",
      },
      redirect: "error",
      signal: AbortSignal.timeout(20000),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = (await res.json()) as any;
    return { status: res.status, data };
  }
  private path(kind: "spaces" | "pages", id: string) {
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw Error("Invalid Atlas path");
    return root + "/" + kind + "/" + id;
  }
  async create(kind: "spaces" | "pages", id: string, fields: Fields) {
    const r = await this.request(
      this.path(kind, id) + "?currentDocument.exists=false",
      { fields: encodeField(fields).mapValue.fields },
      "PATCH",
    );
    if (r.status !== 200) throw Error("Atlas write failed");
  }
  async read(kind: "spaces" | "pages", id: string) {
    return this.request(this.path(kind, id));
  }
  async verifySpace(space: Space) {
    const read = await this.read("spaces", space.id);
    const f = read.data.fields;
    if (
      read.status !== 200 ||
      f?.createdBy?.stringValue !== this.uid ||
      f?.key?.stringValue !== space.key ||
      f?.name?.stringValue !== space.name
    )
      throw Error("Atlas ownership mismatch");
  }
  async relationships(spaceId: string, pageId: string) {
    const fields = { spaceId, pageId };
    const filters = Object.entries(fields).map(([fieldPath, value]) => ({
      fieldFilter: {
        field: { fieldPath },
        op: "EQUAL",
        value: encodeField(value),
      },
    }));
    const r = await this.request(root + ":runQuery", {
      structuredQuery: {
        from: [{ collectionId: "taskPageLinks" }],
        where: { compositeFilter: { op: "AND", filters } },
      },
    });
    if (
      r.status !== 200 ||
      !Array.isArray(r.data) ||
      r.data.some((row) => row.error)
    )
      throw Error("Unable to verify page links");
    return r.data
      .filter((row) => row.document)
      .map((row) => ({
        key: row.document.fields.issueKey.stringValue,
        source: row.document.fields.source.stringValue,
      }));
  }
  async memberSpaces() {
    const r = await this.request(root + ":runQuery", {
      structuredQuery: {
        from: [{ collectionId: "spaces" }],
        where: {
          fieldFilter: {
            field: { fieldPath: "memberIds" },
            op: "ARRAY_CONTAINS",
            value: encodeField(this.uid),
          },
        },
      },
    });
    if (
      r.status !== 200 ||
      !Array.isArray(r.data) ||
      r.data.some((row) => row.error)
    )
      throw Error("Space inventory unavailable");
    return r.data.map((row) => row.document?.name).filter(Boolean);
  }
  async remove(space: Space) {
    await this.verifySpace(space);
    const r = await this.request(
      "https://us-central1-ap-wiki-dev.cloudfunctions.net/deleteSpace",
      { data: { spaceId: space.id } },
    );
    if (
      r.status !== 200 ||
      r.data.error ||
      (await this.memberSpaces()).some((p) => p.endsWith("/" + space.id))
    )
      throw Error("Space cleanup unverified");
  }
}

export class AtlasFixtures {
  readonly spaces: Space[] = [];
  stage = "Verify Atlas sessions";
  constructor(
    private editor: AtlasApi,
    private reader: AtlasApi,
    private save: () => Promise<void>,
  ) {}
  async prepare(pages: WikiPage[], signal: AbortSignal) {
    if (this.editor.uid === this.reader.uid)
      throw Error("Duplicate identities");
    for (const restricted of [false, true]) {
      const selected = pages.filter((p) => p.restricted === restricted);
      if (!selected.length) continue;
      signal.throwIfAborted();
      this.stage = "Prepare isolated Atlas space";
      const id = randomUUID(),
        key = "QS" + id.slice(0, 8).toUpperCase(),
        name = "QA Studio " + id;
      const space: Space = { id, key, name, pages: [], cleanup: "Pending" };
      this.spaces.push(space);
      await this.save();
      const uid = this.editor.uid,
        roles: Record<string, string> = { [uid]: "admin" };
      if (!restricted) roles[this.reader.uid] = "viewer";
      await this.editor.create("spaces", id, {
        key,
        name,
        description: "QA Studio temporary space",
        memberIds: Object.keys(roles),
        roles,
        archived: false,
        createdBy: uid,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      await this.editor.verifySpace(space);
      const parents = new Map<string, string>();
      const create = async (
        title: string,
        parentId: string | null,
        section: string,
      ) => {
        signal.throwIfAborted();
        this.stage = "Create and verify Atlas pages and reader permissions";
        const pageId = randomUUID();
        space.pages.push({ id: pageId, title, section, restricted });
        await this.save();
        await this.editor.create("pages", pageId, {
          spaceId: id,
          parentId,
          title,
          slug: "qa-" + pageId,
          order: space.pages.length,
          archived: false,
          bodyVersion: 0,
          createdBy: uid,
          updatedBy: uid,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        });
        const [owner, reader] = await Promise.all([
          this.editor.read("pages", pageId),
          this.reader.read("pages", pageId),
        ]);
        const f = owner.data.fields;
        if (
          owner.status !== 200 ||
          f?.spaceId?.stringValue !== id ||
          f?.title?.stringValue !== title ||
          f?.bodyVersion?.integerValue !== "0" ||
          (f.parentId?.stringValue ?? null) !== parentId ||
          reader.status !== (restricted ? 403 : 200)
        )
          throw Error("Atlas read-back mismatch");
        space.pages.find((p) => p.id === pageId)!.access = {
          editor: owner.status,
          reader: reader.status,
        };
        return pageId;
      };
      for (const page of selected) {
        if (page.section && !parents.has(page.section))
          parents.set(page.section, await create(page.section, null, ""));
        await create(
          page.title,
          parents.get(page.section) ?? null,
          page.section,
        );
      }
    }
  }
  async verifyAccess(id: string) {
    const space = this.spaces.find((s) => s.pages.some((p) => p.id === id));
    const page = space?.pages.find((p) => p.id === id);
    if (!space || !page) throw Error("Unknown page");
    const [editor, reader] = await Promise.all([
      this.editor.read("pages", id),
      this.reader.read("pages", id),
    ]);
    if (
      editor.status !== 200 ||
      editor.data.fields?.spaceId?.stringValue !== space.id ||
      editor.data.fields?.title?.stringValue !== page.title ||
      reader.status !== (page.restricted ? 403 : 200)
    )
      throw Error("Access changed");
    page.access = { editor: editor.status, reader: reader.status };
    return page.access;
  }
  async links(id: string) {
    const space = this.spaces.find((s) => s.pages.some((p) => p.id === id));
    if (!space) throw Error("Unknown page");
    const links = await this.editor.relationships(space.id, id);
    space.pages.find((p) => p.id === id)!.links = links;
    return links;
  }
  async cleanup() {
    let saved = true;
    for (const space of this.spaces) {
      try {
        await this.editor.remove(space);
        space.cleanup = "Verified absent";
      } catch {
        space.cleanup = "Unverified";
      }
      await this.save().catch(() => {
        saved = false;
      });
    }
    if (!saved || this.spaces.some((s) => s.cleanup !== "Verified absent"))
      throw Error("Atlas cleanup incomplete");
  }
}
