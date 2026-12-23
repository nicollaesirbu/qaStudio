import {
  lstat,
  realpath,
  mkdir,
  copyFile,
  stat,
  chmod,
} from "node:fs/promises";
import { resolve, relative, sep, extname, basename } from "node:path";
import { randomUUID } from "node:crypto";
export const nativeEvidenceRoot = () => resolve(".local/native-evidence");
export async function confinedFile(root: string, candidate: string) {
  const base = await realpath(root),
    full = resolve(root, candidate);
  const rel = relative(base, full);
  if (!rel || rel.startsWith("..") || rel.split(sep).some((p) => p === ".."))
    throw Error("Evidence escapes its run directory.");
  let part = base;
  for (const segment of rel.split(sep)) {
    part = resolve(part, segment);
    if ((await lstat(part)).isSymbolicLink())
      throw Error("Symlink evidence is not imported.");
  }
  if (!(await stat(full)).isFile() || (await realpath(full)) !== full)
    throw Error("Evidence must be a regular confined file.");
  return full;
}
const types: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".txt": "text/plain",
  ".log": "text/plain",
  ".json": "application/json",
  ".trx": "application/xml",
  ".xml": "application/xml",
};
export async function importNativeEvidence(
  runId: string,
  attemptId: string,
  root: string,
  candidates: { path: string; testName?: string }[],
) {
  const directory = resolve(nativeEvidenceRoot(), runId, attemptId);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const files: any[] = [],
    warnings: string[] = [];
  let bytes = 0;
  for (const item of [
    ...new Map(candidates.map((c) => [c.path, c])).values(),
  ].slice(0, 1000)) {
    try {
      const file = await confinedFile(root, item.path),
        extension = extname(file).toLowerCase(),
        type = types[extension];
      if (
        !type ||
        /(?:appium-(?:owner|session)|appsettings|remote\.env|credential|storage.state)/i.test(
          basename(file),
        )
      )
        throw Error("Unsupported/private attachment type.");
      const size = (await stat(file)).size;
      if (size > 256 * 1024 * 1024 || bytes + size > 1024 * 1024 * 1024)
        throw Error("Evidence size limit reached.");
      const id = randomUUID(),
        name = id + extension;
      await copyFile(file, resolve(directory, name));
      await chmod(resolve(directory, name), 0o600);
      bytes += size;
      files.push({
        id,
        name,
        label: basename(file),
        type,
        size,
        testName: item.testName || null,
      });
    } catch {
      warnings.push(
        "Attachment unavailable or rejected: " + basename(item.path),
      );
    }
  }
  if (candidates.length > 1000)
    warnings.push(
      "Attachment inventory exceeds 1000; review the framework's local report for remaining files.",
    );
  return { files, warnings };
}
