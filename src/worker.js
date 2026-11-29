/* Handles POST /api/contact. Everything else is served from static assets. */
const FROM = 'contact-form@bluefuton.com';
const MAX_BODY = 32 * 1024;

const json = (status, error) =>
  Response.json(error ? { error } : { ok: true }, { status, headers: { 'Cache-Control': 'no-store' } });

/* Read at most MAX_BODY bytes: Content-Length can be absent, so count as we go */
async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  return new Blob(chunks).text();
}

async function passesTurnstile(token, request, env) {
  if (typeof token !== 'string' || !token || token.length > 2048) return false;
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      secret: env.TURNSTILE_SECRET,
      response: token,
      remoteip: request.headers.get('CF-Connecting-IP') ?? undefined,
    }),
  });
  return (await res.json()).success === true;
}

async function contact(request, env) {
  if (request.method !== 'POST') return json(405, 'Method not allowed.');
  if (request.headers.get('Origin') !== new URL(request.url).origin) return json(403, 'Forbidden.');

  // Fail closed until everything is configured (and on previews, which have no bindings)
  if (!env.EMAIL || !env.CONTACT_TO || !env.TURNSTILE_SECRET) {
    return json(503, "The contact form isn't available right now.");
  }

  const body = await readBody(request);
  if (body === null) return json(413, 'That message is too long.');

  let data;
  try { data = JSON.parse(body); } catch { return json(400, 'Invalid request.'); }
  const field = key => (typeof data?.[key] === 'string' ? data[key].trim() : '');
  const name = field('name'), email = field('email'), message = field('message');

  if (!name || name.length > 100 || /[\x00-\x1f\x7f]/.test(name)) return json(400, 'Please enter your name.');
  if (email.length > 254 || !/^[^\s@<>,;:"]+@[^\s@<>,;:"]+\.[^\s@<>,;:"]+$/.test(email)) {
    return json(400, 'Please enter a valid email address.');
  }
  if (!message || message.length > 5000) return json(400, 'Please enter a message of up to 5,000 characters.');

  try {
    if (!await passesTurnstile(data.token, request, env)) {
      return json(403, 'The spam check failed. Please try again.');
    }
    await env.EMAIL.send({
      to: env.CONTACT_TO,
      from: FROM,
      replyTo: email,
      subject: `bluefuton.com: message from ${name}`,
      text: `From: ${name} <${email}>\n\n${message}`,
    });
  } catch (err) {
    console.error('Contact form failed', err?.code ?? err?.name);
    return json(502, "Sorry, that didn't send. Please try again later.");
  }
  return json(200);
}

export default {
  fetch(request, env) {
    return new URL(request.url).pathname === '/api/contact'
      ? contact(request, env)
      : env.ASSETS.fetch(request);
  },
};
