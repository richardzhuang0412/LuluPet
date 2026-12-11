// Which content may appear (port of ContentPolicy, Sources/LuluCore/ContentPolicy.swift).

const MODES = ["solo", "couple", "friend"];

/** Effective mode: solo when I am solo; friend when either side is a friend; else couple. Unknown partner mode follows mine. */
export function effectiveMode(myMode, partnerMode) {
  const mine = MODES.includes(myMode) ? myMode : "couple";
  const theirs = MODES.includes(partnerMode) ? partnerMode : null;
  if (mine === "solo") return "solo";
  if (mine === "friend" || theirs === "friend") return "friend";
  return "couple";
}

/** Kisses, hugs and the like (intimate stickers) may be used at all: couple and (v0.26) friend mode; solo has nobody to hug. */
export function allowsIntimate(myMode, partnerMode) {
  const m = effectiveMode(myMode, partnerMode);
  return m === "couple" || m === "friend";
}

/** Random / automatic choices (meeting pools, a merge, intimate voice lines) may include intimate content: couple only. */
export function allowsIntimateAutomatically(myMode, partnerMode) {
  return effectiveMode(myMode, partnerMode) === "couple";
}

/** v0.26 「朋友动作优先」: friend stickers listed first, intimate clips only for an intimate sticker the user sent. */
export function prefersFriendActions(myMode, partnerMode) {
  return effectiveMode(myMode, partnerMode) === "friend";
}

/** Partner's character: presence → their latest message → the seat's namesake. */
export function partnerCharacter(partnerSeat, presence, lastMessageCharacter) {
  return presence?.character ?? lastMessageCharacter ?? partnerSeat;
}
