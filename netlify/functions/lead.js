// Netlify function: POST /.netlify/functions/lead
// Receives the RTM calculator lead form, then (1) emails the lead to the owner and
// (2) adds the person to a Resend contact list (segment) for the drip campaign.
// Env vars: RESEND_API_KEY, LEAD_NOTIFY_TO, LEAD_FROM, RESEND_SEGMENT_ID (optional), APOLLO_API_KEY (optional), APOLLO_LABEL (optional), ALLOWED_ORIGINS (optional)
'use strict';

const RESEND = 'https://api.resend.com';
const DEFAULT_ORIGINS = ['https://calculator.activesos.com'];
const hits = new Map(); // per-instance rate limit: ip -> [timestamps]

const json = (code, obj) => ({
  statusCode: code,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  body: JSON.stringify(obj),
});
const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function rateLimited(ip) {
  const now = Date.now(), win = 10 * 60 * 1000;
  const list = (hits.get(ip) || []).filter((t) => now - t < win);
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 500) hits.clear();
  return list.length > 6;
}

async function resend(path, method, body) {
  const res = await fetch(RESEND + path, {
    method,
    headers: { Authorization: 'Bearer ' + process.env.RESEND_API_KEY, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch (e) { /* empty body */ }
  return { ok: res.ok, status: res.status, data };
}

async function notifyOwner(lead) {
  const rows = [
    ['Name', lead.name], ['Email', lead.email], ['Phone', lead.phone],
    ['Campaign', lead.utm_campaign || '(none)'], ['Source / medium', [lead.utm_source, lead.utm_medium].filter(Boolean).join(' / ') || '(none)'],
    ['Content / term', [lead.utm_content, lead.utm_term].filter(Boolean).join(' / ') || '(none)'],
    ['Page', lead.page], ['Referrer', lead.referrer || '(none)'], ['Submitted', lead.consent_at],
  ];
  const html = '<table style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:14px">' +
    rows.map(([k, v]) => '<tr><td style="padding:4px 12px 4px 0;color:#4A5568"><b>' + esc(k) + '</b></td><td style="padding:4px 0">' + esc(v) + '</td></tr>').join('') +
    '</table><p style="font-family:Arial,sans-serif;font-size:12px;color:#4A5568;margin-top:16px"><b>Consent shown at signup:</b><br>' + esc(lead.consent_text) + '</p>';
  const text = rows.map(([k, v]) => k + ': ' + v).join('\n') + '\n\nConsent shown at signup:\n' + lead.consent_text;
  const r = await resend('/emails', 'POST', {
    from: process.env.LEAD_FROM,
    to: [process.env.LEAD_NOTIFY_TO],
    reply_to: lead.email,
    subject: clean('New RTM calculator lead: ' + lead.name, 120),
    html, text,
  });
  if (!r.ok) throw new Error('notify failed ' + r.status);
}

async function addToList(lead) {
  const parts = lead.name.split(/\s+/);
  const first = parts.shift() || '';
  const last = parts.join(' ');
  const props = {
    lead_phone: lead.phone, lead_source: 'rtm-calculator',
    utm_source: lead.utm_source || null, utm_medium: lead.utm_medium || null, utm_campaign: lead.utm_campaign || null,
    consent_at: lead.consent_at,
  };
  // Create. Never send "unsubscribed" on update, so a prior opt-out is never undone.
  let r = await resend('/contacts', 'POST', { email: lead.email, first_name: first, last_name: last, unsubscribed: false, properties: props });
  let id = r.data && r.data.id;
  if (!r.ok) {
    const u = await resend('/contacts/' + encodeURIComponent(lead.email), 'PATCH', { first_name: first, last_name: last, properties: props });
    if (!u.ok) throw new Error('contact failed ' + r.status + '/' + u.status);
    id = (u.data && u.data.id) || encodeURIComponent(lead.email);
  }
  if (process.env.RESEND_SEGMENT_ID) {
    const s = await resend('/contacts/' + id + '/segments/' + process.env.RESEND_SEGMENT_ID, 'POST');
    if (!s.ok) throw new Error('segment failed ' + s.status);
  }
}

// Optional: add the lead to an Apollo list (a "label"). Needs APOLLO_API_KEY (a master API key).
async function addToApollo(lead) {
  if (!process.env.APOLLO_API_KEY) return;
  const parts = lead.name.split(/\s+/);
  const first = parts.shift() || '';
  const last = parts.join(' ');
  const r = await fetch('https://api.apollo.io/api/v1/contacts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.APOLLO_API_KEY },
    body: JSON.stringify({
      first_name: first, last_name: last, email: lead.email, direct_phone: lead.phone,
      label_names: [process.env.APOLLO_LABEL || 'RTM Calculator Leads'], run_dedupe: true,
    }),
  });
  if (!r.ok) throw new Error('apollo failed ' + r.status);
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { ok: false, error: 'method' });
  const h = event.headers || {};
  const allowed = (process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',') : DEFAULT_ORIGINS).map((x) => x.trim());
  const origin = h.origin || h.Origin || '';
  if (origin && !allowed.includes(origin) && !/^http:\/\/localhost(:\d+)?$/.test(origin)) return json(403, { ok: false, error: 'origin' });
  if (!process.env.RESEND_API_KEY || !process.env.LEAD_NOTIFY_TO || !process.env.LEAD_FROM) return json(500, { ok: false, error: 'config' });
  if ((event.body || '').length > 10000) return json(413, { ok: false, error: 'size' });

  let b;
  try { b = JSON.parse(event.body || '{}'); } catch (e) { return json(400, { ok: false, error: 'json' }); }

  if (b.website) return json(200, { ok: true }); // honeypot: bots get a fake success, nothing is stored

  const ip = h['x-nf-client-connection-ip'] || h['x-forwarded-for'] || 'unknown';
  if (rateLimited(ip)) return json(429, { ok: false, error: 'rate' });

  const name = clean(b.name, 100);
  const email = clean(b.email, 200).toLowerCase();
  const digits = String(b.phone || '').replace(/\D/g, '');
  const phone10 = digits.length === 11 && digits[0] === '1' ? digits.slice(1) : digits;
  if (name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || phone10.length !== 10 || b.consent !== true) {
    return json(400, { ok: false, error: 'invalid' });
  }

  const lead = {
    name, email, phone: '+1' + phone10,
    consent_text: clean(b.consent_text, 1200), consent_at: new Date().toISOString(),
    utm_source: clean(b.utm_source, 120), utm_medium: clean(b.utm_medium, 120), utm_campaign: clean(b.utm_campaign, 120),
    utm_content: clean(b.utm_content, 120), utm_term: clean(b.utm_term, 120),
    page: clean(b.page, 200), referrer: clean(b.referrer, 300),
  };

  const [n, c, a] = await Promise.allSettled([notifyOwner(lead), addToList(lead), addToApollo(lead)]);
  if (a.status === 'rejected') console.error('lead apollo error:', a.reason && a.reason.message);
  if (n.status === 'rejected') console.error('lead notify error:', n.reason && n.reason.message);
  if (c.status === 'rejected') console.error('lead contact error:', c.reason && c.reason.message);
  // Fail only if the lead was saved nowhere, so the visitor can retry and no lead is lost silently.
  if (n.status === 'rejected' && c.status === 'rejected' && a.status === 'rejected') return json(502, { ok: false, error: 'upstream' });
  return json(200, { ok: true });
};
