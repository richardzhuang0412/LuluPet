// v0.25 「放个屁」 gas puff (port of GasPuff in Sources/LuluCore/GasPuff.swift — keep the numbers the same): when 噜噜's
// fart clip starts in a prank meeting (the moment its bound sound 「噗～」 plays), a few soft pale yellow-green cartoon puffs
// come out from behind his bottom, grow, wobble up and over towards the pet he farted at and fade; two little wavy stink
// lines rise with them. Only for a clip whose bound sound is in SOUND_KEYS (never 噜妹's stomp, a click / poke / fidget,
// nor the 客厅). Geometry in the sprite's own units: h = the displayed clip height, y up from the sprite's bottom.

export const SOUND_KEYS = Object.freeze(["fart"]);

/** Whether a prank clip that just started, with bound sound `sound`, lets out gas. */
export const emits = (sound) => typeof sound === "string" && SOUND_KEYS.includes(sound);

/** The rear, as fractions of the sprite: beside his seat, on the side of the pet he farts at. */
export const REAR_X = 0.34;
export const REAR_Y = 0.11;

/** The puffs' start point; `sprite` = {x, y, w, h} (y up), `towardRight` = the other pet stands to the right. */
export function anchor(sprite, towardRight) {
  return { x: sprite.x + sprite.w / 2 + (towardRight ? 1 : -1) * sprite.w * REAR_X, y: sprite.y + sprite.h * REAR_Y };
}

// [delay s, duration s, start dx, dy, end dx, dy, wobble, start size, end size]; × h, dx / wobble × side.
const PUFFS = [
  [0.00, 1.45, 0.00, 0.00, 0.32, 0.42, 0.035, 0.24, 0.55],
  [0.09, 1.55, 0.03, -0.02, 0.54, 0.60, -0.040, 0.21, 0.48],
  [0.18, 1.65, 0.01, 0.02, 0.22, 0.78, 0.045, 0.19, 0.43],
  [0.28, 1.55, 0.04, 0.00, 0.64, 0.90, -0.035, 0.16, 0.36],
];
const LINES = [
  [0.20, 1.30, 0.10, 0.16, 0.18, 0.52, 0.020, 0.07, 0.07],
  [0.34, 1.25, 0.24, 0.10, 0.34, 0.44, -0.020, 0.06, 0.06],
];

function particles(table, h, towardRight) {
  const s = towardRight ? 1 : -1;
  return table.map(([delay, duration, sx, sy, ex, ey, wob, s0, s1]) => ({
    delay, duration, start: { x: s * sx * h, y: sy * h }, end: { x: s * ex * h, y: ey * h }, wobble: s * wob * h,
    startSize: s0 * h, endSize: s1 * h,
  }));
}

/** The cartoon puffs for a clip displayed `h` px tall. */
export const puffs = (h, towardRight) => particles(PUFFS, h, towardRight);
/** The wavy stink lines (size = their height). */
export const stinkLines = (h, towardRight) => particles(LINES, h, towardRight);
/** Opacity keyframes of a puff (fractions of its duration). */
export const OPACITY = Object.freeze({ values: [0, 0.92, 0.8, 0], times: [0, 0.06, 0.6, 1] });

/** The 💨: pops out with the first puff at his rear, grows quickly, drifts with the gas and fades with it (size = its box). */
export const DASH_EMOJI = "💨";
export const dash = (h, towardRight) => particles([[0.00, 1.40, 0.10, 0.03, 0.42, 0.40, 0.02, 0.10, 0.30]], h, towardRight)[0];
/** Scale keyframes of the 💨 (fractions of its end size / duration): full size fast, then swells a little. */
export const dashScale = (grow) => ({ values: [grow, 1, 1.08], times: [0, 0.15, 1] });
export const DASH_OPACITY = Object.freeze({ values: [0, 1, 0.85, 0], times: [0, 0.05, 0.55, 1] });
/** Mirror the glyph so its cloud points away from him, towards the other pet (`glyphPointsRight`: this platform's 💨
 *  blows to the right, as Apple's does). */
export const mirrorDash = (towardRight, glyphPointsRight = true) => towardRight !== glyphPointsRight;
/** Which way a rendered 💨 blows, from its alpha (RGBA rows, `w` wide): the cloud is the heavy end, the trails thin. */
export function glyphPointsRight(rgba, w) {
  let m = 0, sx = 0;
  for (let i = 3; i < rgba.length; i += 4) { const a = rgba[i]; m += a; sx += a * (((i - 3) / 4) % w); }
  return m === 0 ? true : sx / m >= (w - 1) / 2;
}
/** The cloud's lobes in a 100 × 80 box (x, y up, r): outline first, then fill, so only the outer edge shows. */
export const LOBES = Object.freeze([[28, 34, 20], [50, 46, 25], [72, 34, 19], [50, 26, 21]]);

/** Everything is gone this long (s) after the clip starts. */
export const TOTAL = Math.max(...[...PUFFS, ...LINES].map((t) => t[0] + t[1]), dash(1, true).duration);
