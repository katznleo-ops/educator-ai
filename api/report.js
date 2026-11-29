// Vercel serverless endpoint: the app reports its own crashes here so they show up in the Vercel logs.
// Only the error, where it happened in the code, and which screen was open are sent — never chat text or names.
import { ALLOWED_ORIGINS } from './_decisions.js';
import { allow } from './_limits.js';

const clip = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');

export default async function handler(req, res) {
  const origin = req.headers.origin; if (origin && ALLOWED_ORIGINS.has(origin)) res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS'); res.setHeader('Access-Control-Allow-Headers', 'Content-Type'); res.setHeader('Vary', 'Origin');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST, OPTIONS'); return res.status(405).json({ error: 'Method not allowed' }); }
  if (!allow(req, res, 'report', [{ limit: 10, windowMs: 60000 }, { limit: 100, windowMs: 86400000 }])) return;
  let body = req.body; if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = null; } }
  if (!body || typeof body !== 'object') return res.status(400).json({ error: 'Bad report' });
  console.error('[educator][client-error]', JSON.stringify({
    message: clip(body.message, 300), where: clip(body.where, 200), stack: clip(body.stack, 1500),
    view: clip(body.view, 40), version: clip(body.version, 20), browser: clip(body.browser, 120), kind: clip(body.kind, 20)
  }));
  return res.status(204).end();
}
