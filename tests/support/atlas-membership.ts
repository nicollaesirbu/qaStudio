import {
  AtlasApi,
  AtlasFixtures,
  encodeField,
} from "../../server/atlas-fixtures";

// Simulate the Firestore boundary, with independent write and read copies so
// mutations are only observed in the verified server response.
export function membershipTarget(
  change: (fields: Record<string, any>) => void,
) {
  const owner = new AtlasApi("fixture-owner-uid", "fixture"),
    reader = new AtlasApi("fixture-reader-uid", "fixture");
  const checks: string[] = [],
    records = new Map<string, Record<string, any>>(),
    writes: string[] = [],
    checkpoints: string[] = [];
  const atlas = new AtlasFixtures(
    owner,
    reader,
    async () => {
      checkpoints.push(JSON.stringify({ checks, atlas: atlas.spaces }));
    },
    checks,
  );
  owner.create = async (kind, id, fields) => {
    writes.push(kind);
    records.set(kind + "/" + id, structuredClone(fields));
  };
  owner.read = async (kind, id) => {
    const record = records.get(kind + "/" + id);
    if (!record) return { status: 404, data: {} };
    const fields = encodeField(record).mapValue.fields;
    if (kind === "spaces") change(fields);
    return { status: 200, data: { fields } };
  };
  reader.read = async (kind, id) => {
    const page = records.get(kind + "/" + id);
    const space = records.get("spaces/" + page?.spaceId);
    return {
      status: space?.memberIds.includes(reader.uid) ? 200 : 403,
      data: {},
    };
  };
  owner.pageIds = async () => [];
  owner.remove = async (space) => {
    await owner.verifySpace(space);
    records.delete("spaces/" + space.id);
    for (const page of space.pages) records.delete("pages/" + page.id);
  };
  return { checks, records, writes, atlas, checkpoints };
}
