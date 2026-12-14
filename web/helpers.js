export function safeLink(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}
export function feedQuery({source, query, limit = 20} = {}) {
  const params = new URLSearchParams();
  if (source) params.set('source', source);
  if (query) params.set('query', query);
  params.set('limit', String(limit));
  return params.toString();
}
export function sessionBusy() {
  let active;
  return {
    begin(generation) {
      if (active?.generation === generation) return null;
      active = {generation};
      return active;
    },
    finish(token) {
      if (token !== active) return false;
      active = undefined;
      return true;
    }
  };
}
