import type { PresetId, StoryInput } from "./types.ts";

const m = (rows: [number, string][]) => rows.map(([value, milestone]) => ({ value, milestone }));

export interface Preset extends StoryInput { seedSlug: string; blurb: string }

/** 100% fictional people and places. Any resemblance is a coincidence. */
export const PRESETS: Record<PresetId, Preset> = {
  "indie-maker": {
    presetId: "indie-maker",
    seedSlug: "mina-2026",
    title: "Solo Dev Shipping 2026",
    alias: "Mina Chen",
    category: "Indie software",
    unit: "releases",
    blurb: "A solo developer's year of shipping, from a quiet v1 to a first $1k MRR month.",
    months: m([
      [2, "Sketched the app on a train ride"],
      [3, "Private beta with 40 friends"],
      [5, "v1 launch day"],
      [4, "Fixed the sync bug everyone hit"],
      [7, "Show HN surge"],
      [6, "First paying customer"],
      [3, "Took a real vacation"],
      [4, "Rewrote onboarding"],
      [6, "First $1k MRR month"],
      [8, "Plugin API ships"],
      [5, "Conference lightning talk"],
      [4, "Year-end changelog post"],
    ]),
  },
  bookstore: {
    presetId: "bookstore",
    seedSlug: "cedar-page-2026",
    title: "Cedar & Page Books · 2026",
    alias: "Cedar & Page Books",
    category: "Neighborhood bookstore",
    unit: "books sold",
    blurb: "A corner bookstore's year: a slow winter, a big Indie Bookstore Day and a holiday rush.",
    months: m([
      [1180, "Quiet January, cozy reading club"],
      [1240, "Valentine blind-date-with-a-book table"],
      [1410, "Spring poetry nights"],
      [1985, "Indie Bookstore Day line around the block"],
      [1520, "Graduation gift rush"],
      [1460, "Summer reading kickoff"],
      [1390, "Beach-read pop-up"],
      [1650, "Back-to-school week"],
      [1720, "Autumn author series begins"],
      [1880, "Spooky-stories window"],
      [2210, "Small Business Saturday"],
      [2940, "Holiday rush and gift wrapping"],
    ]),
  },
  runner: {
    presetId: "runner",
    seedSlug: "devon-miles-2026",
    title: "2026 Miles",
    alias: "Devon Brooks",
    category: "Marathon training",
    unit: "miles",
    blurb: "A runner's year: base-building winter, a summer heat block and a sub-3:30 October marathon PR.",
    months: m([
      [96, "Base-building winter"],
      [104, "Snowy long runs"],
      [128, "First 20-miler of the year"],
      [118, "Spring half marathon"],
      [142, "Track Tuesdays"],
      [151, "Summer heat block"],
      [166, "Hill repeats every Thursday"],
      [182, "Peak training month"],
      [158, "Taper begins"],
      [121, "Sub-3:30 October marathon PR"],
      [64, "Recovery jogs"],
      [88, "Holiday turkey trot"],
    ]),
  },
};

export const PRESET_IDS = Object.keys(PRESETS) as PresetId[];

export function getPreset(id: string): Preset | null {
  return Object.prototype.hasOwnProperty.call(PRESETS, id) ? PRESETS[id as PresetId] : null;
}

/** A plain StoryInput copy of a preset (no extra fields). */
export function presetStory(id: PresetId): StoryInput {
  const p = PRESETS[id];
  return { presetId: p.presetId, title: p.title, alias: p.alias, category: p.category, unit: p.unit, months: p.months.map((x) => ({ ...x })) };
}
