export const SCENES = ["inbox", "tracker", "companies", "preferences"] as const;
export type SceneName = (typeof SCENES)[number];
