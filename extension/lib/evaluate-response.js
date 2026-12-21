// Keep large page-evaluate replies bounded when an agent explicitly requests
// a character cap. The default path remains byte-for-byte compatible.
export function capEvaluateReply(reply, maxChars) {
  const limit = Number(maxChars);
  if (!Number.isFinite(limit) || limit <= 0 || !reply || typeof reply !== 'object') return reply;
  const capped = Math.min(60000, Math.max(100, Math.floor(limit)));
  const isString = typeof reply.value === 'string';
  let serialized;
  try { serialized = JSON.stringify(reply.value); } catch { return reply; }
  const text = isString ? reply.value : serialized;
  if (typeof text !== 'string' || text.length <= capped) return reply;
  return {
    ...reply,
    type: 'string',
    value: text.slice(0, capped),
    truncated: true,
    original_type: reply.type || typeof reply.value,
    original_chars: text.length,
  };
}
