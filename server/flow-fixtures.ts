import { setTimeout as wait } from "node:timers/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { qaAccounts } from "./headless-target";

const exec = promisify(execFile);
const cli = async (...args: string[]) => {
  const { stdout } = await exec(
    process.env.FLOW_EXECUTABLE || join(homedir(), ".local", "bin", "flow"),
    [...args, "--project-id", "intra-hub-dev", "--json"],
    { timeout: 25000, maxBuffer: 8e6 },
  );
  return JSON.parse(stdout);
};
export type Inventory = {
  key: string;
  name: string;
  issues: Record<string, string>;
  titles: Record<string, string>;
  metadata: Record<
    string,
    { type: "task"; title: string; status: string | null; url: string }
  >;
  attempted: boolean;
  cleanup: string;
};
export function ownedProject(
  project: any,
  ledger: Inventory,
  uid: string,
  trash = false,
) {
  return (
    !!uid &&
    project?.key === ledger.key &&
    project.name === ledger.name &&
    project.leadUid === uid &&
    (!trash || (!!project.deletedAt && project.deletedBy === uid))
  );
}
export class ProjectFixture {
  readonly id = randomUUID();
  readonly ledger: Inventory = {
    key: "QS" + this.id.replaceAll("-", "").slice(0, 8).toUpperCase(),
    name: "QA Studio " + this.id,
    issues: {},
    titles: {},
    metadata: {},
    attempted: false,
    cleanup: "No writes",
  };
  private uid = "";
  stage = "Verify Flow connection";
  constructor(
    private save: () => Promise<void>,
    private run = cli,
    private accounts = qaAccounts,
    private expectedUid: () => string | undefined = () =>
      process.env.FLOW_OWNER_UID,
  ) {}
  private async project() {
    return (await this.run("project", "list")).find(
      (p: any) => p.key === this.ledger.key,
    );
  }
  private async verify() {
    const me = await this.run("whoami");
    if (!this.expectedUid() || me.uid !== this.expectedUid())
      throw Error("Flow identity mismatch");
    this.uid = me.uid;
  }
  async provision(
    aliases: string[],
    signal: AbortSignal,
    taskTitles: Record<string, string> = {},
  ) {
    if (
      Object.entries(taskTitles).some(
        ([alias, title]) =>
          !aliases.includes(alias) ||
          !title.trim() ||
          title.trim() !== title ||
          title.length > 120 ||
          /^-|[<>@\r\n\0]/.test(title),
      )
    )
      throw Error("Invalid task title");
    await this.verify();
    const { key, name } = this.ledger;
    if (this.ledger.attempted || (await this.project()))
      throw Error("Project collision");
    const config = await this.accounts();
    const users = await this.run("user", "list");
    const actors = [config.QA_A_LOGIN, config.DEV_B_LOGIN].map(
      (mail) => mail && users.find((u: any) => u.email === mail)?.uid,
    );
    if (!actors.every(Boolean) || new Set([...actors, this.uid]).size !== 3)
      throw Error("Distinct QA accounts required");
    const write = async (...args: string[]) => {
      signal.throwIfAborted();
      return this.run(...args);
    };
    this.stage = "Create isolated Flow project";
    this.ledger.attempted = true;
    this.ledger.cleanup = "Pending";
    await this.save();
    // A transport error can follow a committed creation. Reconcile the
    // generated identity without ever submitting a second creation.
    let uncertain: unknown;
    try {
      await write(
        "project",
        "create",
        key,
        name,
        "--preset",
        "basic",
        "--board",
        "scrum",
      );
    } catch (error) {
      uncertain = error;
    }
    this.stage = "Read back the new Flow project and owner";
    for (let attempt = 0; attempt < 3; attempt++) {
      signal.throwIfAborted();
      const row = await this.project().catch(() => undefined);
      if (row) {
        if (row.deletedAt || !ownedProject(row, this.ledger, this.uid))
          throw uncertain ?? Error("Owner mismatch");
        break;
      }
      if (attempt === 2) throw uncertain ?? Error("Project not visible");
      await wait(250 * (attempt + 1), undefined, { signal });
    }
    this.stage = "Verify Flow editor and reader membership";
    for (const uid of actors)
      await write("project", "members", key, "add", uid);
    await write("project", "role", key, actors[0], "admin");
    const members = await this.run("project", "members", key, "list");
    if (!actors.every((uid) => members.members.includes(uid)))
      throw Error("Missing member");
    this.stage = "Create and read back isolated Flow tasks";
    for (const alias of aliases) {
      const title = taskTitles[alias] ?? alias + " · " + key;
      this.ledger.titles[alias] = title;
      await this.save();
      const row = await write(
        "issue",
        "create",
        "--project",
        key,
        "--type",
        "task",
        "--title",
        title,
      );
      if (!new RegExp("^" + key + "-[0-9]+$").test(row.key))
        throw Error("Unexpected key");
      this.ledger.issues[alias] = row.key;
      await this.save();
      const read = await this.run("issue", "show", row.key);
      if (
        read.key !== row.key ||
        read.title !== title ||
        read.projectKey !== key ||
        read.type !== "task"
      )
        throw Error("Task verification failed");
      this.ledger.metadata[alias] = {
        type: read.type,
        title: read.title,
        status: typeof read.status === "string" ? read.status : null,
        url: "https://intra-hub-dev.web.app/browse/" + read.key,
      };
      await this.save();
    }
  }
  async binding() {
    const project = await this.project();
    if (!ownedProject(project, this.ledger, this.uid))
      throw Error("Ownership lost");
    return project.wikiSpaceId;
  }
  async cleanup() {
    const { key, attempted } = this.ledger;
    if (!attempted) return;
    this.ledger.cleanup = "Unverified";
    try {
      await this.verify();
      const current = await this.project();
      if (current) {
        if (!ownedProject(current, this.ledger, this.uid))
          throw Error("Ownership mismatch");
        const items = await this.run(
          "issue",
          "list",
          "--project",
          key,
          "--limit",
          "1000",
        );
        if (
          items.some(
            (row: any) =>
              row.projectKey !== key ||
              !Object.entries(this.ledger.issues).some(
                ([alias, issueKey]) =>
                  issueKey === row.key &&
                  this.ledger.titles[alias] === row.title,
              ),
          )
        )
          throw Error("Unexpected data");
        if (!current.deletedAt)
          await this.run("project", "delete", key, "--yes");
        if (!ownedProject(await this.project(), this.ledger, this.uid, true))
          throw Error("Trash mismatch");
        await this.run("project", "delete", key, "--permanent", "--yes");
      }
      if (
        (await this.project()) ||
        (await this.run("issue", "list", "--project", key, "--limit", "1000"))
          .length
      )
        throw Error("Project retained");
      this.ledger.cleanup = "Verified absent";
    } finally {
      await this.save();
    }
  }
}
