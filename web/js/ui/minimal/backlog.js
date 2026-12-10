// 极简模式: what a backlog (messages that arrived while this page was closed) should still pop up.
// My answers in it — from this or another device — settle TA's reminders first, so switching to 极简 or
// reloading never re-raises a 喝水 / 动动 that was already answered.

/** Adds my answers (`ackOf`) to `answered`; returns TA's messages that still deserve a notification. */
export function settleBacklog(all, me, answered, keyOf) {
  for (const m of all) if (m && m.from === me && typeof m.ackOf === "string") answered.add(m.ackOf);
  return all.filter((m) => m && m.from !== me && !(m.kind === "remind" && !m.ackOf && answered.has(keyOf(m))));
}
