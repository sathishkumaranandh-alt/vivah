// backend/utils/actAs.js
// Lets an AGENT (or admin) work "as" one of the profiles they manage.
// The browser sends  X-Act-As: <managed profile id>  together with the agent's own login token.
// We check that the caller really owns that profile, then every route sees req.userId = that profile
// (so profile edit, photos, interests, chat... all work unchanged). Anything else -> ignored / 403.
import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
dotenv.config();

const supabaseAdmin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TTL = 30 * 1000;
const cache = new Map(); // key -> { ok, at }

async function allowed(token, actAs) {
  const key = `${token.slice(-24)}:${actAs}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.ok;
  let ok = null;
  try {
    const { data: { user }, error } = await supabaseAdmin.auth.getUser(token);
    if (!error && user) {
      const [{ data: actor }, { data: target }] = await Promise.all([
        supabaseAdmin.from('users').select('role, is_suspended, agent_rules').eq('id', user.id).maybeSingle(),
        supabaseAdmin.from('users').select('is_managed, managed_by').eq('id', actAs).maybeSingle(),
      ]);
      const fine = actor && !actor.is_suspended && target && target.is_managed === true &&
        ((actor.role === 'agent' && target.managed_by === user.id) || actor.role === 'admin');
      ok = fine ? { id: user.id, role: actor.role, rules: actor.agent_rules || {} } : null;
    }
  } catch { ok = null; }
  if (cache.size > 2000) cache.delete(cache.keys().next().value);
  cache.set(key, { ok, at: Date.now() });
  return ok;
}

export async function actAsMiddleware(req, res, next) {
  const raw = req.headers['x-act-as'];
  if (!raw) return next();
  const actAs = String(raw).trim();
  const auth = req.headers.authorization || '';
  if (!UUID.test(actAs) || !auth.startsWith('Bearer ')) return res.status(400).json({ error: 'Bad act-as request' });
  const actor = await allowed(auth.replace('Bearer ', '').trim(), actAs);
  if (!actor) return res.status(403).json({ error: 'You cannot act as this profile' });
  req.actorId = actor.id;
  req.actorRole = actor.role;
  req.actorRules = actor.rules || {};
  // 🔒 admin-set rules for this agent (admins are never limited)
  if (actor.role !== 'admin') {
    const r = actor.rules || {}; const m = req.method; const url = req.path || '';
    const write = m !== 'GET' && m !== 'HEAD' && m !== 'OPTIONS';
    const deny = (what) => res.status(403).json({ error: `Admin has turned off "${what}" for your agent account.` });
    if (write && url.startsWith('/messages') && r.chat === false) return deny('chat');
    if (write && url.startsWith('/interests') && r.interests === false) return deny('interests');
    if (write && (url.startsWith('/profile') || url.startsWith('/photos')) && !url.startsWith('/profile/search') && r.edit === false) return deny('edit profiles');
    if (url.startsWith('/profile/search') && r.search === false) return deny('search');
  }
  // requireAuth later tries to set req.userId = <agent>. This getter/setter keeps it on the managed profile.
  Object.defineProperty(req, 'userId', { get: () => actAs, set: () => {}, configurable: true, enumerable: true });
  next();
}
