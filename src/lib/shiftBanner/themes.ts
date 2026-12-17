// 確定シフトの告知バナー：背景のテーマ（10種類）と、飾りを置く場所。
// 飾りの場所は出力の大きさ（HP 1774×887・スクエア 1080×1080）の px で決め、人物（左）と文字（右）を避けて四隅・下に寄せる。
import type { BandColors, BaseStyle, BlossomPalette, BowColors, GemStyle, RosePalette, SatinColors } from "./deco.ts";
import type { BannerSize } from "./layout.ts";

type Pt = [number, number];

export interface TextColors {
  name: { fill: string | [string, string]; stroke: string; glow: string };
  romaji: { fill: string; glow: string };
  band: BandColors;
  bow: BowColors;
  pill: { top: string; mid: string; bottom: string; border: string; ring: string; inner: string; text: string; accent: string; glow: string };
  tag: { fill: string; glow: string };
}

export interface BannerTheme {
  id: string;
  label: string;
  base: BaseStyle;
  bokeh: number;
  bokehTint: string;
  glitter: number;
  glitterColor?: string;
  flowers: { kind: "rose"; main: RosePalette; accent: RosePalette } | { kind: "blossom"; main: BlossomPalette; accent: BlossomPalette } | { kind: "hearts"; colors: string[] };
  satin: SatinColors | null;
  beads: "pearl" | "gold" | "silver" | null;
  gem: GemStyle | null;
  petals: RosePalette | null;
  extras: ("snow" | "ornaments" | "confetti")[];
  sparkle: { color: string; glow: string };
  text: TextColors;
}

// ---------- 色 ----------
const ROSE = {
  pink: { deep: "#bf6b78", base: "#e5a1aa", light: "#f6d0d1", rim: "#fff2ef", shadow: "rgba(130,45,62,.34)", core: "#a2505e" },
  red: { deep: "#3a0309", base: "#8c0a1e", light: "#c11b31", rim: "#ec6576", shadow: "rgba(25,0,4,.6)", core: "#2a0206" },
  deepRed: { deep: "#220105", base: "#64051a", light: "#9a0f27", rim: "#d24459", shadow: "rgba(10,0,2,.7)", core: "#160003" },
  ivory: { deep: "#cfae9e", base: "#efdcd2", light: "#fbf3ee", rim: "#ffffff", shadow: "rgba(120,80,60,.3)", core: "#b08b7a" },
  blush: { deep: "#d891a0", base: "#f3c4cd", light: "#fde6ea", rim: "#ffffff", shadow: "rgba(140,60,80,.28)", core: "#c27586" },
  lavender: { deep: "#8c63a8", base: "#c4a3dc", light: "#e9daf4", rim: "#fbf6ff", shadow: "rgba(70,30,100,.32)", core: "#6d4588" },
  purple: { deep: "#3c1950", base: "#6e3a8e", light: "#9c64bd", rim: "#d4b0ea", shadow: "rgba(30,5,45,.55)", core: "#2a0f38" },
  iceWhite: { deep: "#7f9cc4", base: "#c9daf0", light: "#eef5fd", rim: "#ffffff", shadow: "rgba(40,70,120,.3)", core: "#5d7aa6" },
  blue: { deep: "#1d3a6b", base: "#3f6aa8", light: "#7ea6dc", rim: "#cfe2fa", shadow: "rgba(10,25,60,.5)", core: "#132a52" },
  sakuraPetal: { deep: "#f2a7bd", base: "#fbd3df", light: "#fff2f6", rim: "#ffffff", shadow: "rgba(200,90,130,.3)", core: "#e98aa6" },
} satisfies Record<string, RosePalette>;

const WINE_BAND: BandColors = {
  top: "#c62c4e", mid: "#a31b3f", low: "#801231", bottom: "#5c0b23",
  tail: ["#8e1736", "#6d0f29", "#4a081b"], fold: "#3a0613", line: "rgba(255,214,224,.8)", shine: "rgba(255,220,230,.13)",
};
const RED_BOW: BowColors = { light: "#e1445f", mid: "#b51b3b", dark: "#6a0b21", shine: "rgba(255,190,205,.55)", gem: "crystal" };
const GOLD_BOW: BowColors = { light: "#fff0b8", mid: "#d6a640", dark: "#7d5714", shine: "rgba(255,250,220,.7)", gem: "crystal" };
const RED_BAND: BandColors = {
  top: "#e0384f", mid: "#c41f3a", low: "#a1132d", bottom: "#7a0a1f",
  tail: ["#b51a35", "#8f0f28", "#66081c"], fold: "#4d0515", line: "rgba(243,210,122,.95)", shine: "rgba(255,230,200,.12)",
};
const GOLD_SPARK = { color: "#f6dc96", glow: "rgba(255,190,90,.85)" };

export const BANNER_THEMES: BannerTheme[] = [
  {
    id: "rose-pink",
    label: "ローズピンク",
    base: { kind: "fur", colors: ["#f8dde1", "#f3c8cf", "#e8b0bb"], fiberLight: "#fff7f9", fiberDark: "#ac6476" },
    bokeh: 40, bokehTint: "#ffecf2", glitter: 700,
    flowers: { kind: "rose", main: ROSE.pink, accent: ROSE.red },
    satin: { dark: "#1c080d", lite: "#86404c" },
    beads: "pearl", gem: "crystal", petals: ROSE.red, extras: [],
    sparkle: { color: "#ffffff", glow: "rgba(255,120,160,.85)" },
    text: {
      name: { fill: "#ffffff", stroke: "#a8284a", glow: "rgba(255,95,145,.9)" },
      romaji: { fill: "#ffffff", glow: "rgba(255,90,140,.95)" },
      band: WINE_BAND, bow: RED_BOW,
      pill: { top: "#fff8fa", mid: "#fde5eb", bottom: "#f6cad6", border: "#ffffff", ring: "#d98599", inner: "rgba(150,35,70,.45)", text: "#5a0f24", accent: "#d45a7a", glow: "rgba(255,120,160,.55)" },
      tag: { fill: "#ffffff", glow: "rgba(210,40,95,1)" },
    },
  },
  {
    id: "rouge",
    label: "ルージュ（深紅）",
    base: { kind: "fur", colors: ["#7a1226", "#520a19", "#2c040d"], fiberLight: "#c4485f", fiberDark: "#12020a", blotchLight: "#d0506a", blotchDark: "#10020a" },
    bokeh: 34, bokehTint: "#ffb0c0", glitter: 650, glitterColor: "#ffe3a0",
    flowers: { kind: "rose", main: ROSE.red, accent: ROSE.deepRed },
    satin: { dark: "#0c0306", lite: "#4a2a30", edge: "rgba(230,190,110,.55)", shine: "#e8c58a" },
    beads: "gold", gem: "gold", petals: ROSE.red, extras: [],
    sparkle: GOLD_SPARK,
    text: {
      name: { fill: ["#fff7d6", "#e2b95a"], stroke: "#4a0814", glow: "rgba(255,170,90,.6)" },
      romaji: { fill: "#f6dc96", glow: "rgba(255,150,60,.85)" },
      band: { top: "#2e0b12", mid: "#1e060c", low: "#130308", bottom: "#090104", tail: ["#3a0d16", "#220810", "#10030a"], fold: "#050102", line: "rgba(240,205,120,.9)", shine: "rgba(255,220,160,.07)" },
      bow: { ...GOLD_BOW, gem: "ruby" },
      pill: { top: "#fff6ec", mid: "#f7e4c8", bottom: "#e7c99a", border: "#fffaf0", ring: "#b88a3a", inner: "rgba(120,80,20,.45)", text: "#4a0a16", accent: "#b3123a", glow: "rgba(255,200,120,.45)" },
      tag: { fill: "#f8e2a6", glow: "rgba(255,130,50,.9)" },
    },
  },
  {
    id: "pearl-white",
    label: "パールホワイト",
    base: { kind: "fur", colors: ["#fffaf6", "#f6ece6", "#eadbd3"], fiberLight: "#ffffff", fiberDark: "#c9b3a8", blotchLight: "#ffffff", blotchDark: "#cdb4a8" },
    bokeh: 36, bokehTint: "#fff4ec", glitter: 600, glitterColor: "#fffaf0",
    flowers: { kind: "rose", main: ROSE.ivory, accent: ROSE.blush },
    satin: { dark: "#8c6c55", lite: "#f3dcc2", edge: "rgba(255,255,255,.5)", shine: "#fff6ea" },
    beads: "pearl", gem: "crystal", petals: ROSE.blush, extras: [],
    sparkle: { color: "#ffffff", glow: "rgba(214,160,140,.85)" },
    text: {
      name: { fill: "#ffffff", stroke: "#a86f58", glow: "rgba(214,150,120,.85)" },
      romaji: { fill: "#ffffff", glow: "rgba(190,125,95,.95)" },
      band: { top: "#e8b8a6", mid: "#d39a86", low: "#bb7d6a", bottom: "#965c4c", tail: ["#c88f7b", "#a96f5d", "#7f4c3e"], fold: "#6a3d31", line: "rgba(255,245,235,.9)", shine: "rgba(255,255,255,.15)" },
      bow: { light: "#fff3dc", mid: "#e0b884", dark: "#9a7046", shine: "rgba(255,255,255,.7)", gem: "crystal" },
      pill: { top: "#ffffff", mid: "#fbf4ef", bottom: "#f1e2d9", border: "#ffffff", ring: "#d6b3a2", inner: "rgba(150,100,80,.4)", text: "#6b3b2c", accent: "#c98a74", glow: "rgba(220,170,150,.5)" },
      tag: { fill: "#ffffff", glow: "rgba(160,95,70,1)" },
    },
  },
  {
    id: "noir-gold",
    label: "ノワール×ゴールド",
    base: { kind: "fur", colors: ["#2c2427", "#151012", "#050405"], fiberLight: "#5d4c50", fiberDark: "#000000", blotchLight: "#4a3a3e", blotchDark: "#000000" },
    bokeh: 30, bokehTint: "#ffd98a", glitter: 900, glitterColor: "#ffd98a",
    flowers: { kind: "rose", main: ROSE.red, accent: ROSE.deepRed },
    satin: { dark: "#050304", lite: "#3a3034", edge: "rgba(235,200,120,.6)", shine: "#e8d09a" },
    beads: "gold", gem: "gold", petals: ROSE.red, extras: [],
    sparkle: GOLD_SPARK,
    text: {
      name: { fill: ["#fff6d0", "#d9ad4c"], stroke: "#2a1d06", glow: "rgba(255,200,110,.55)" },
      romaji: { fill: "#f3d27a", glow: "rgba(255,180,70,.8)" },
      band: { ...WINE_BAND, line: "rgba(240,205,120,.95)" },
      bow: GOLD_BOW,
      pill: { top: "#2d2326", mid: "#1b1416", bottom: "#0e0a0b", border: "#e2c06c", ring: "#7d5f22", inner: "rgba(240,205,120,.55)", text: "#f5dc95", accent: "#e05a78", glow: "rgba(255,200,110,.35)" },
      tag: { fill: "#f3d27a", glow: "rgba(255,160,50,.85)" },
    },
  },
  {
    id: "lavender",
    label: "ラベンダー",
    base: { kind: "fur", colors: ["#f1e6f8", "#e2d0f0", "#ccb3e2"], fiberLight: "#fbf6ff", fiberDark: "#8f6aa8", blotchLight: "#ffffff", blotchDark: "#8f6aa8" },
    bokeh: 40, bokehTint: "#f3e6ff", glitter: 650,
    flowers: { kind: "rose", main: ROSE.lavender, accent: ROSE.purple },
    satin: { dark: "#24102f", lite: "#7d5596", shine: "#e6cff5", edge: "rgba(230,210,250,.45)" },
    beads: "silver", gem: "crystal", petals: ROSE.lavender, extras: [],
    sparkle: { color: "#ffffff", glow: "rgba(170,120,220,.85)" },
    text: {
      name: { fill: "#ffffff", stroke: "#6d3f8c", glow: "rgba(170,110,230,.9)" },
      romaji: { fill: "#ffffff", glow: "rgba(150,90,210,.95)" },
      band: { top: "#9b5fc0", mid: "#7f44a6", low: "#62308a", bottom: "#431d63", tail: ["#6e3a95", "#552a78", "#391858"], fold: "#2a1040", line: "rgba(240,225,255,.85)", shine: "rgba(255,240,255,.13)" },
      bow: { light: "#d9b4f0", mid: "#a06cc8", dark: "#5a2f80", shine: "rgba(255,240,255,.6)", gem: "crystal" },
      pill: { top: "#fdfaff", mid: "#f1e6f8", bottom: "#e2cff0", border: "#ffffff", ring: "#b48fd0", inner: "rgba(110,60,150,.45)", text: "#45205e", accent: "#9b5fc0", glow: "rgba(180,120,230,.5)" },
      tag: { fill: "#ffffff", glow: "rgba(130,60,190,1)" },
    },
  },
  {
    id: "ice-blue",
    label: "アイスブルー",
    base: { kind: "fur", colors: ["#eef6fd", "#dbe9f8", "#c3d8ef"], fiberLight: "#ffffff", fiberDark: "#6f8fb5", blotchLight: "#ffffff", blotchDark: "#6f8fb5" },
    bokeh: 40, bokehTint: "#e6f2ff", glitter: 700,
    flowers: { kind: "rose", main: ROSE.iceWhite, accent: ROSE.blue },
    satin: { dark: "#0b1a33", lite: "#4a6c9c", shine: "#d8e8ff", edge: "rgba(200,220,255,.45)" },
    beads: "silver", gem: "crystal", petals: ROSE.iceWhite, extras: ["snow"],
    sparkle: { color: "#ffffff", glow: "rgba(120,170,240,.85)" },
    text: {
      name: { fill: "#ffffff", stroke: "#355d96", glow: "rgba(110,160,240,.9)" },
      romaji: { fill: "#ffffff", glow: "rgba(90,140,230,.95)" },
      band: { top: "#4a76b8", mid: "#335d9c", low: "#24467d", bottom: "#152d55", tail: ["#345c98", "#264a80", "#17325c"], fold: "#0f2242", line: "rgba(225,238,255,.9)", shine: "rgba(240,248,255,.14)" },
      bow: { light: "#e6f0ff", mid: "#9bb8e0", dark: "#4a6a9a", shine: "rgba(255,255,255,.7)", gem: "crystal" },
      pill: { top: "#ffffff", mid: "#eef5fd", bottom: "#dbe8f7", border: "#ffffff", ring: "#9db9e0", inner: "rgba(50,90,150,.4)", text: "#1d3a6b", accent: "#4a76b8", glow: "rgba(120,170,240,.5)" },
      tag: { fill: "#ffffff", glow: "rgba(60,110,200,1)" },
    },
  },
  {
    id: "sakura",
    label: "さくら",
    base: { kind: "gradient", colors: ["#fff4f7", "#fde4eb", "#f7cfdb"], blotchLight: "#ffffff", blotchDark: "#e7a3b8" },
    bokeh: 46, bokehTint: "#ffe6ee", glitter: 500,
    flowers: {
      kind: "blossom",
      main: { petal: "#fcd9e3", edge: "#ffffff", center: "#f29bb5", stamen: "#d9577f", notch: true },
      accent: { petal: "#f7b9cc", edge: "#fde6ee", center: "#e77396", stamen: "#b8325c", notch: true },
    },
    satin: { dark: "#c8607e", lite: "#f9c9d6", shine: "#ffffff", edge: "rgba(255,255,255,.5)" },
    beads: "pearl", gem: "crystal", petals: ROSE.sakuraPetal, extras: [],
    sparkle: { color: "#ffffff", glow: "rgba(240,120,160,.8)" },
    text: {
      name: { fill: "#ffffff", stroke: "#d2577e", glow: "rgba(240,120,160,.9)" },
      romaji: { fill: "#ffffff", glow: "rgba(230,100,150,.95)" },
      band: { top: "#f27da0", mid: "#e45f88", low: "#cc4672", bottom: "#a8325a", tail: ["#e06a90", "#c84c76", "#a3335b"], fold: "#86244a", line: "rgba(255,235,242,.9)", shine: "rgba(255,255,255,.14)" },
      bow: { light: "#ffb8cc", mid: "#f0789c", dark: "#b93e66", shine: "rgba(255,255,255,.7)", gem: "crystal" },
      pill: { top: "#ffffff", mid: "#fff0f4", bottom: "#fcdde6", border: "#ffffff", ring: "#f0a3ba", inner: "rgba(200,70,110,.4)", text: "#8e2449", accent: "#e45f88", glow: "rgba(240,120,160,.5)" },
      tag: { fill: "#ffffff", glow: "rgba(220,80,130,1)" },
    },
  },
  {
    id: "shinshun",
    label: "新春（紅白×金）",
    base: { kind: "gradient", colors: ["#fffaf2", "#fbefe0", "#f2dcc4"], blotchLight: "#ffffff", blotchDark: "#d9b48a" },
    bokeh: 30, bokehTint: "#fff2d6", glitter: 800, glitterColor: "#f3d27a",
    flowers: {
      kind: "blossom",
      main: { petal: "#e0384f", edge: "#f58a99", center: "#9e1028", stamen: "#f3d27a", notch: false },
      accent: { petal: "#ffffff", edge: "#fff4f2", center: "#f1c4c4", stamen: "#d4a13a", notch: false },
    },
    satin: { dark: "#5a0614", lite: "#d6334c", shine: "#ffd0d6", edge: "rgba(240,205,120,.6)" },
    beads: "gold", gem: "gold", petals: ROSE.red, extras: [],
    sparkle: GOLD_SPARK,
    text: {
      name: { fill: ["#e0384f", "#8e0c22"], stroke: "#fff6e0", glow: "rgba(240,180,80,.75)" },
      romaji: { fill: "#b0122c", glow: "rgba(255,255,255,1)" },
      band: RED_BAND, bow: GOLD_BOW,
      pill: { top: "#ffffff", mid: "#fff8f0", bottom: "#f7e8d6", border: "#ffffff", ring: "#d6a640", inner: "rgba(170,20,45,.45)", text: "#8e0c22", accent: "#d8283f", glow: "rgba(240,190,90,.45)" },
      tag: { fill: "#b0122c", glow: "rgba(255,255,255,1)" },
    },
  },
  {
    id: "heart-pop",
    label: "ハートポップ",
    base: { kind: "gradient", colors: ["#ffe6f1", "#ffcde2", "#ffaed1"], blotchLight: "#ffffff", blotchDark: "#ff7fb2" },
    bokeh: 50, bokehTint: "#ffe0ee", glitter: 500,
    flowers: { kind: "hearts", colors: ["#ff5c9a", "#ff8fbd", "#ffffff", "#e8336f", "#ffb3d1"] },
    satin: { dark: "#e04f86", lite: "#ffd1e3", shine: "#ffffff", edge: "rgba(255,255,255,.55)" },
    beads: "pearl", gem: null, petals: null, extras: ["confetti"],
    sparkle: { color: "#ffffff", glow: "rgba(255,80,150,.8)" },
    text: {
      name: { fill: "#ffffff", stroke: "#e0337a", glow: "rgba(255,70,150,.9)" },
      romaji: { fill: "#ffffff", glow: "rgba(255,60,140,.95)" },
      band: { top: "#ff6ea8", mid: "#f2478e", low: "#d92f77", bottom: "#b01f5e", tail: ["#f2569a", "#d63b80", "#ad2664"], fold: "#8c1a50", line: "rgba(255,240,248,.9)", shine: "rgba(255,255,255,.16)" },
      bow: { light: "#ffc0dc", mid: "#ff6ea8", dark: "#c0286a", shine: "rgba(255,255,255,.75)", gem: "crystal" },
      pill: { top: "#ffffff", mid: "#fff0f7", bottom: "#ffd9eb", border: "#ffffff", ring: "#ff8fbd", inner: "rgba(220,50,120,.4)", text: "#a3134f", accent: "#ff4f93", glow: "rgba(255,100,170,.55)" },
      tag: { fill: "#ffffff", glow: "rgba(240,50,130,1)" },
    },
  },
  {
    id: "holy-night",
    label: "ホーリーナイト",
    base: { kind: "fur", colors: ["#22513c", "#163a2a", "#0a2016"], fiberLight: "#5a9878", fiberDark: "#03110a", blotchLight: "#3e7a5a", blotchDark: "#020a06" },
    bokeh: 34, bokehTint: "#fff1c8", glitter: 700, glitterColor: "#ffe7a6",
    flowers: { kind: "rose", main: ROSE.red, accent: ROSE.ivory },
    satin: { dark: "#4a0410", lite: "#c4223e", shine: "#ffc6cf", edge: "rgba(240,205,120,.55)" },
    beads: "gold", gem: "gold", petals: ROSE.red, extras: ["snow", "ornaments"],
    sparkle: GOLD_SPARK,
    text: {
      name: { fill: "#ffffff", stroke: "#9e1028", glow: "rgba(255,200,120,.75)" },
      romaji: { fill: "#f3d27a", glow: "rgba(255,170,80,.9)" },
      band: RED_BAND, bow: GOLD_BOW,
      pill: { top: "#ffffff", mid: "#fff6ee", bottom: "#f3e3d0", border: "#ffffff", ring: "#d6a640", inner: "rgba(150,20,40,.45)", text: "#7a0a1f", accent: "#c41f3a", glow: "rgba(255,200,110,.45)" },
      tag: { fill: "#ffffff", glow: "rgba(200,30,50,1)" },
    },
  },
];

export const DEFAULT_THEME_ID = "rose-pink";

export function themeById(id: string | null | undefined): BannerTheme {
  return BANNER_THEMES.find((theme) => theme.id === id) ?? BANNER_THEMES[0];
}

// ---------- 飾りを置く場所（出力の px） ----------
export interface FlowerSlot { x: number; y: number; R: number; tone: "main" | "accent"; blur?: number }
export interface SatinSlot { pts: Pt[]; W: number; twist0?: number; twists?: number; sheen?: number }
export interface DecoSlots {
  back: { flowers: FlowerSlot[]; satins: SatinSlot[]; beads: { p0: Pt; p1: Pt; sag: number; r: number }[]; gems: [number, number, number, number][]; petals: [number, number, number, number][] };
  front: { flowers: FlowerSlot[]; gems: [number, number, number, number][]; petals: [number, number, number, number][] };
  stars: [number, number, number][];
  hearts: [number, number, number, number][];
}

export const DECO_SLOTS: Record<BannerSize, DecoSlots> = {
  hp: {
    back: {
      flowers: [
        { x: 1600, y: -40, R: 125, tone: "main", blur: 1.5 },
        { x: 1755, y: 50, R: 165, tone: "main" },
        { x: 1795, y: 360, R: 125, tone: "main" },
        { x: 735, y: 285, R: 100, tone: "main", blur: 2.5 },
        { x: 25, y: 30, R: 125, tone: "main", blur: 3 },
        { x: -15, y: 590, R: 105, tone: "main", blur: 2 },
        { x: 1785, y: 890, R: 125, tone: "accent" },
        { x: 1080, y: 960, R: 95, tone: "accent", blur: 1 },
      ],
      satins: [
        { pts: [[1120, -40], [1330, 150], [1560, -60], [1820, 110]], W: 78, twist0: 0.4, twists: 2.2, sheen: 2.5 },
        { pts: [[-60, 470], [120, 600], [230, 380], [430, 520]], W: 66, twist0: 1.2, twists: 1.8, sheen: 2 },
        { pts: [[1330, 930], [1480, 720], [1640, 930], [1830, 690]], W: 70, twist0: 0.2, twists: 2, sheen: 2.2 },
        { pts: [[500, 960], [560, 820], [700, 900], [760, 760]], W: 54, twist0: 2, twists: 1.5, sheen: 2 },
      ],
      beads: [
        { p0: [-10, 320], p1: [330, 170], sag: 70, r: 8 },
        { p0: [1250, 900], p1: [1790, 770], sag: 45, r: 8.5 },
        { p0: [560, -10], p1: [800, 150], sag: 40, r: 6.5 },
      ],
      gems: [[705, 120, 34, -12], [70, 720, 44, 10], [1735, 590, 38, 15], [772, 560, 28, -8]],
      petals: [[40, 330, 24, 30], [120, 245, 19, -40], [1690, 480, 22, -20], [1150, 855, 20, 40], [1460, 845, 24, -60], [700, 650, 18, 10]],
    },
    front: {
      flowers: [
        { x: 760, y: 935, R: 135, tone: "accent" },
        { x: 905, y: 985, R: 100, tone: "accent" },
        { x: 620, y: 990, R: 95, tone: "accent", blur: 1 },
      ],
      gems: [[860, 845, 40, 10]],
      petals: [[560, 830, 22, -30], [980, 840, 18, 60]],
    },
    stars: [[730, 120, 60], [1700, 90, 70], [1660, 600, 50], [780, 780, 46], [1500, 330, 30], [60, 420, 40]],
    hearts: [[70, 170, 60, -12], [621, 101, 42, 10], [1710, 490, 40, -8], [1553, 783, 46, 10]],
  },
  square: {
    back: {
      flowers: [
        { x: 960, y: -45, R: 95, tone: "main", blur: 1.5 },
        { x: 1070, y: 40, R: 135, tone: "main" },
        { x: 1100, y: 560, R: 105, tone: "main" },
        { x: 20, y: 40, R: 110, tone: "main", blur: 3 },
        { x: -20, y: 650, R: 90, tone: "main", blur: 2 },
        { x: 1070, y: 1070, R: 110, tone: "accent" },
      ],
      satins: [
        { pts: [[600, -40], [760, 110], [900, -30], [1110, 90]], W: 62, twist0: 0.4, twists: 2, sheen: 2.4 },
        { pts: [[-50, 470], [90, 590], [180, 390], [360, 510]], W: 56, twist0: 1.2, twists: 1.8, sheen: 2 },
        { pts: [[820, 1110], [930, 950], [1020, 1100], [1120, 900]], W: 60, twist0: 0.2, twists: 1.8, sheen: 2 },
      ],
      beads: [
        { p0: [-10, 330], p1: [260, 200], sag: 55, r: 7 },
        { p0: [700, 1090], p1: [1090, 950], sag: 35, r: 7 },
      ],
      gems: [[460, 210, 28, -10], [45, 870, 38, 10], [1040, 790, 32, 15]],
      petals: [[30, 420, 20, 30], [95, 330, 16, -40], [1040, 380, 18, -20], [880, 1010, 20, 40], [470, 600, 16, 10]],
    },
    front: {
      flowers: [
        { x: 560, y: 1080, R: 120, tone: "accent" },
        { x: 700, y: 1110, R: 95, tone: "accent" },
        { x: 420, y: 1110, R: 85, tone: "accent", blur: 1 },
      ],
      gems: [[640, 990, 34, -8]],
      petals: [[360, 1000, 18, -30], [780, 990, 16, 60]],
    },
    stars: [[1020, 70, 60], [560, 520, 44], [1040, 640, 40], [520, 1010, 50], [960, 1000, 36]],
    hearts: [[58, 168, 56, -12], [448, 78, 36, 10], [1013, 203, 46, 12], [1020, 920, 40, 8]],
  },
};
