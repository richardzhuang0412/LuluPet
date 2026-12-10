// Which existing clip a pet in the 客厅 plays for a room action (no new art). Only the member's own outfit's base
// actions (idle / happy / react / sleep / quiet), its fidgets and the clips it names itself (`named`: drawn in that
// outfit, tasks/lessons.md 2026-12-01) — never couple clips, never intimate ones. Pure: takes the manifest.

const has = (o, k) => o && Object.prototype.hasOwnProperty.call(o, k);

/** The outfit id to draw: `wanted` if the manifest has it, else the character's default. */
export function lookOf(manifest, character, outfit) {
  const ch = manifest?.characters?.[character === "lumei" ? "lumei" : "lulu"];
  if (!ch) return null;
  return has(ch.outfits, outfit) ? outfit : ch.order[0];
}

/** Clip meta for `action`, with the fallbacks below; always some clip if the outfit has an idle. */
export function clipFor(manifest, character, outfit, action) {
  const c = character === "lumei" ? "lumei" : "lulu";
  const o = manifest?.characters?.[c]?.outfits?.[lookOf(manifest, c, outfit)];
  if (!o) return null;
  const clip = (hash) => (hash && manifest.clips[hash]) || null;
  const a = (name) => clip(o.actions?.[name]);
  const named = (re) => {
    for (const [name, hash] of Object.entries(o.named ?? {})) if (re.test(name)) return clip(hash);
    return null;
  };
  const idle = a("idle");
  switch (action) {
    case "idle": case "walk": return idle;
    case "drag": return a("react") ?? idle;
    case "happy": case "jump": return a("happy") ?? a("react") ?? idle;
    case "wave": return named(/wave/) ?? a("react") ?? a("happy") ?? idle;
    case "react": return a("react") ?? idle;
    case "sleep": return a("sleep") ?? a("quiet") ?? idle;
    case "quiet": case "dnd": return a("quiet") ?? idle;
    case "focus": return named(/^tool_F01$/) ?? a("quiet") ?? idle;
    default: return a(action) ?? idle;
  }
}

/**
 * A member's rest pose (docs/group-protocol.md §4a, same as the Mac): "dnd" = the quiet clip held still; "focus" =
 * the outfit's reading clip (噜噜 classic tool_F01) looping, else the quiet still; "away" = the sleep clip looping,
 * else the quiet still; anything else = idle. Returns {clip, still}.
 */
export function restClip(manifest, character, outfit, rest) {
  const c = character === "lumei" ? "lumei" : "lulu";
  const o = manifest?.characters?.[c]?.outfits?.[lookOf(manifest, c, outfit)];
  if (!o) return { clip: null, still: false };
  const clip = (hash) => (hash && manifest.clips[hash]) || null;
  const quietStill = { clip: clip(o.actions?.quiet) ?? clip(o.actions?.idle), still: true };
  if (rest === "dnd") return quietStill;
  if (rest === "focus") { const f = clip(o.named?.tool_F01); return f ? { clip: f, still: false } : quietStill; }
  if (rest === "away") { const s = clip(o.actions?.sleep); return s ? { clip: s, still: false } : quietStill; }
  return { clip: clip(o.actions?.idle), still: false };
}

/** Height of the outfit's idle source frame: every clip is drawn at src[1] / this × the idle display height. */
export function idleHeightOf(manifest, character, outfit) {
  const idle = clipFor(manifest, character, outfit, "idle");
  return idle?.src?.[1] || idle?.h || 200;
}

/** The outfit's fidgets (idle variety, played now and then). */
export function fidgetsOf(manifest, character, outfit) {
  const c = character === "lumei" ? "lumei" : "lulu";
  const o = manifest?.characters?.[c]?.outfits?.[lookOf(manifest, c, outfit)];
  return (o?.fidgets ?? []).map((h) => manifest.clips[h]).filter(Boolean);
}

/** Emote bar: action token (on the wire) → the emoji bubble shown over the sender's pet. Shared with the Mac. */
export const EMOTES = Object.freeze([
  { emote: "happy", emoji: "🎉", label: "开心" },
  { emote: "wave", emoji: "👋", label: "打招呼" },
  { emote: "react", emoji: "😆", label: "哈哈" },
  { emote: "quiet", emoji: "🤫", label: "嘘" },
  { emote: "sleep", emoji: "💤", label: "困了" },
]);
export const emoteEmoji = (emote) => EMOTES.find((e) => e.emote === emote)?.emoji ?? "✨";
