export const teamProjects = ["FL", "JM3"] as const;
export const features = {
  execute: "Run browser tests",
  automate: "Generate, validate and commit automation",
  regress: "Run web regression",
  mobile: "Prepare builds, publish Remote content and reset devices",
};
export type Feature = keyof typeof features;
export type Grant = {
  role: "none" | "viewer" | "tester" | "lead";
  permissions: Feature[];
};
export type Grants = Record<(typeof teamProjects)[number], Grant>;
export function initialGrants(): Grants {
  return {
    FL: { role: "tester", permissions: [] },
    JM3: { role: "tester", permissions: [] },
  };
}
export function eligibleFeature(
  feature: Feature,
  role: Grant["role"],
  project: string,
) {
  if (role !== "lead" && role !== "tester") return false;
  return feature === "mobile"
    ? role === "lead" && project === "JM3"
    : feature === "regress"
      ? role === "lead"
      : true;
}
