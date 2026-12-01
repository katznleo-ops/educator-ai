// Per-visitor rate limits for EduCator's API (files starting with "_" are not deployed as endpoints).
// Counts live in the function instance's memory, so they are a first line of defense against scripts
// hammering the API, not an exact quota: Vercel may run several instances. Pair with a Google Cloud
// budget alert and, if needed, a Vercel Firewall rate-limit rule.
const buckets = new Map();
let lastSweep = Date.now();

export function clientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || String(req.headers['x-real-ip'] || '') || req.socket?.remoteAddress || 'unknown';
}

// rules: [{ limit, windowMs, per }] where per is 'device' (a random ID the browser sends, combined with the
// network address) or 'ip' (everyone behind one address, e.g. a whole school; so its limits are higher).
// Returns true when allowed; otherwise sends 429 and returns false.
export function allow(req, res, name, rules, device = '') {
  const now = Date.now(), ip = clientIp(req);
  const dev = typeof device === 'string' && /^[a-z0-9-]{8,40}$/i.test(device) ? device : '';
  if (now - lastSweep > 60000) { for (const [k, v] of buckets) if (v.reset < now) buckets.delete(k); lastSweep = now; }
  for (const { limit, windowMs, per = 'ip' } of rules) {
    const who = per === 'device' ? `${ip}#${dev || 'none'}` : ip;
    const key = `${name}|${per}|${windowMs}|${who}`;
    let b = buckets.get(key);
    if (!b || b.reset < now) { b = { count: 0, reset: now + windowMs }; buckets.set(key, b); }
    b.count += 1;
    if (b.count > limit) {
      const wait = Math.max(1, Math.ceil((b.reset - now) / 1000));
      res.setHeader('Retry-After', String(wait));
      const msg = name === 'chat-daily'
        ? `You’ve used all ${limit} chat messages for today. Notebooks, plans, quizzes, and review still work, and chat resets tomorrow.`
        : windowMs >= 3600000
        ? 'You’ve reached today’s limit for EduCator. Please come back tomorrow.'
        : `You’re going a bit fast. Please wait ${wait < 60 ? `${wait} seconds` : 'a minute'} and try again.`;
      if (b.count === limit + 1) console.warn('[educator] rate limit', name, windowMs, ip.replace(/\d+$/, 'x'));
      res.status(429).json({ error: msg, rateLimited: true, ...(name === 'chat-daily' ? { chatLimit: true } : {}) });
      return false;
    }
  }
  return true;
}
