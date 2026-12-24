import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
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
  secondRole?: "viewer" | "editor";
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
    return { page, api: new AtlasApi(user.uid, user.token, email) };
  } finally {
    context.off("dialog", dialog);
  }
}
export class AtlasApi {
  #token: string;
  #login?: string;
  constructor(
    readonly uid: string,
    token: string,
    login?: string,
  ) {
    this.#token = token;
    this.#login = login?.toLowerCase();
  }
  matchesAuthor(displayed: string) {
    return !!this.#login && this.#login === displayed.trim().toLowerCase();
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
    return f;
  }
  async pageIds(spaceId: string) {
    const result = await this.request(root + ":runQuery", {
      structuredQuery: {
        from: [{ collectionId: "pages" }],
        where: {
          fieldFilter: {
            field: { fieldPath: "spaceId" },
            op: "EQUAL",
            value: encodeField(spaceId),
          },
        },
        limit: 2,
      },
    });
    if (
      result.status !== 200 ||
      !Array.isArray(result.data) ||
      result.data.some((r) => r.error || (!r.document?.name && !r.readTime))
    )
      throw Error("Cannot verify the empty space");
    return result.data.filter((r) => r.document).map((r) => r.document.name);
  }
  private async taskPagePairs(
    spaceId: string,
    match: { pageId: string } | { issueKey: string },
  ) {
    const fields = { spaceId, ...match };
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
      r.data.some((row) => row.error || (!row.document && !row.readTime))
    )
      throw Error("Unable to verify page links");
    return r.data
      .filter((row) => row.document)
      .map((row) => {
        const f = row.document.fields;
        if (
          Object.entries(fields).some(
            ([field, value]) => f[field]?.stringValue !== value,
          ) ||
          !f.pageId?.stringValue ||
          !f.issueKey?.stringValue ||
          !f.source?.stringValue
        )
          throw Error("The relationship is outside the verified query");
        return {
          pageId: f.pageId.stringValue as string,
          key: f.issueKey.stringValue as string,
          source: f.source.stringValue as string,
        };
      });
  }
  async relationships(spaceId: string, pageId: string) {
    return (await this.taskPagePairs(spaceId, { pageId })).map(
      ({ key, source }) => ({ key, source }),
    );
  }
  async pagesForTask(spaceId: string, issueKey: string) {
    return (await this.taskPagePairs(spaceId, { issueKey })).map(
      ({ pageId, source }) => ({ pageId, source }),
    );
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

// Check the authoritative readback before creating any pages or using the
// space. Deletion keeps its independent key/name/creator ownership check so
// even a rejected provision can be cleaned up.
function membershipProblem(fields: Fields, roles: Record<string, string>) {
  const ids = Object.keys(roles);
  const members = fields.memberIds?.arrayValue?.values;
  if (
    !Array.isArray(members) ||
    members.length !== ids.length ||
    !ids.every((id) =>
      members.some((value) => isDeepStrictEqual(value, encodeField(id))),
    ) ||
    !isDeepStrictEqual(fields.memberIds, { arrayValue: { values: members } })
  )
    return "memberIds do not match the exact QA identities";
  if (!isDeepStrictEqual(fields.roles, encodeField(roles)))
    return "roles do not match the exact QA identities and permissions";
  // Empty Firestore maps and arrays may omit their fields/values keys.
  for (const [field, value] of Object.entries(fields)) {
    if (!/watch|subscrib|follower/i.test(field)) continue;
    if (
      ![
        encodeField([]),
        encodeField({}),
        { arrayValue: {} },
        { mapValue: {} },
      ].some((empty) => isDeepStrictEqual(value, empty))
    )
      return "a nonempty or unrecognized watcher field is present";
  }
}

export class AtlasFixtures {
  readonly spaces: Space[] = [];
  stage = "Verify Atlas sessions";
  constructor(
    private editor: AtlasApi,
    private reader: AtlasApi,
    private save: () => Promise<void>,
    private checks: string[] = [],
  ) {}
  async prepare(
    pages: WikiPage[],
    signal: AbortSignal,
    options: { emptySpace?: boolean; secondEditor?: boolean } = {},
  ) {
    if (this.editor.uid === this.reader.uid)
      throw Error("Duplicate identities");
    if (options.emptySpace && pages.length)
      throw Error("An empty space cannot have pre-seeded pages");
    for (const restricted of [false, true]) {
      const selected = pages.filter((p) => p.restricted === restricted);
      if (!selected.length && (restricted || !options.emptySpace)) continue;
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
      if (!restricted) {
        space.secondRole = options.secondEditor ? "editor" : "viewer";
        roles[this.reader.uid] = space.secondRole;
      }
      await this.editor.create("spaces", id, {
        key,
        name,
        description: "QA Studio temporary space",
        memberIds: Object.keys(roles),
        roles: { ...roles },
        archived: false,
        createdBy: uid,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      this.stage =
        "Verify Atlas ownership, exact QA membership, roles and watcher fields";
      const fields = await this.editor.verifySpace(space);
      const problem = membershipProblem(fields, roles);
      if (problem) {
        this.checks.push(
          "Atlas membership verification failed for " +
            key +
            ". " +
            problem +
            ".",
        );
        await this.save();
        throw Error("Atlas isolation check failed: " + problem);
      }
      this.checks.push(
        "QA-only membership verified for Atlas space " +
          key +
          ". Exact memberIds and roles match " +
          (restricted
            ? "the admin alone"
            : "the admin and " + space.secondRole) +
          ". No populated watcher fields on the space record.",
      );
      await this.save();
      if (options.emptySpace && (await this.editor.pageIds(id)).length)
        throw Error("The space already contains pages");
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
  async registerCreatedPage(id: string, title: string) {
    const space = this.spaces[0];
    if (
      !space?.secondRole ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(id) ||
      this.spaces.some((s) =>
        s.pages.some((p) => p.id === id || p.title === title),
      )
    )
      throw Error("Unknown or duplicate page");
    await this.editor.verifySpace(space);
    const { status, data } = await this.editor.read("pages", id);
    const f = data.fields;
    if (
      status !== 200 ||
      f?.spaceId?.stringValue !== space.id ||
      f?.title?.stringValue !== title ||
      f?.createdBy?.stringValue !== this.editor.uid ||
      f?.archived?.booleanValue !== false
    )
      throw Error("New page does not belong to the test space");
    space.pages.push({ id, title, section: "", restricted: false });
    await this.save();
    await this.verifyAccess(id);
  }
  matchesAuthor(role: Role, displayed: string) {
    return (role === "reader" ? this.reader : this.editor).matchesAuthor(
      displayed,
    );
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
  async publishedVersion(id: string) {
    const space = this.spaces.find((s) => s.pages.some((p) => p.id === id));
    if (!space) throw Error("Unknown page");
    const page = await this.editor.read("pages", id);
    const n = Number(page.data.fields?.bodyVersion?.integerValue);
    if (
      page.status !== 200 ||
      page.data.fields?.spaceId?.stringValue !== space.id ||
      !Number.isSafeInteger(n) ||
      n < 0
    )
      throw Error("Published revision unavailable");
    return n;
  }
  async links(id: string) {
    const space = this.spaces.find((s) => s.pages.some((p) => p.id === id));
    if (!space) throw Error("Unknown page");
    const links = await this.editor.relationships(space.id, id);
    space.pages.find((p) => p.id === id)!.links = links;
    return links;
  }
  async pagesForTask(id: string, key: string) {
    const space = this.spaces.find((s) => s.pages.some((p) => p.id === id));
    if (!space || !/^[A-Z][A-Z0-9]+-[0-9]+$/.test(key))
      throw Error("Unknown task or space");
    return this.editor.pagesForTask(space.id, key);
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
