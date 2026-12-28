// backend/routes/agent.js  — Broker / Agent accounts
//   Admin:  create agents, list them, set a profile limit, suspend
//   Agent:  create + list + delete the profiles they manage, see a simple report
// (Editing a managed profile, photos, interests and chat all go through the normal routes using "act as".)
import express from 'express';
import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import { requireAuth } from '../utils/auth.js';
import { getEffectivePermissions, perm } from '../utils/plan.js';

dotenv.config();
const router = express.Router();
const supabaseAdmin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

const clean = (v, n = 120) => (v == null ? null : String(v).replace(/[\u0000-\u001F<>]/g, ' ').trim().slice(0, n) || null);
const calcAge = (dob) => { if (!dob) return null; const a = Math.floor((Date.now() - new Date(dob).getTime()) / 31557600000); return a > 0 && a < 120 ? a : null; };
const strongPassword = () => crypto.randomBytes(18).toString('base64url') + 'aA1';
const KYC_BUCKET = 'agent-kyc';
const KYC_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };
const ID_TYPES = ['Aadhaar', 'PAN', 'Voter ID', 'Driving licence', 'Passport'];
let kycBucketReady = false;
async function ensureKycBucket() {
  if (kycBucketReady) return;
  const { error } = await supabaseAdmin.storage.createBucket(KYC_BUCKET, { public: false, fileSizeLimit: 8 * 1024 * 1024, allowedMimeTypes: Object.keys(KYC_EXT) });
  if (error && !/already exists|duplicate/i.test(error.message || '')) throw error;
  kycBucketReady = true;
}
// next Agent ID: AG-1001, AG-1002 ...
async function nextAgentCode() {
  const { data } = await supabaseAdmin.from('users').select('agent_code').like('agent_code', 'AG-%');
  const max = (data || []).reduce((m, r) => Math.max(m, parseInt(String(r.agent_code).slice(3), 10) || 0), 1000);
  return `AG-${max + 1}`;
}

async function loadMe(req, res, next) {
  try {
    const { data } = await supabaseAdmin.from('users').select('id, role, name, agent_max_profiles, is_suspended, agent_rules, agent_status, agent_code').eq('id', req.userId).maybeSingle();
    if (!data) return res.status(403).json({ error: 'Not allowed' });
    req.me = data; next();
  } catch (e) { res.status(500).json({ error: 'Check failed' }); }
}
const needAdmin = [requireAuth, loadMe, (req, res, next) => (req.me.role === 'admin' ? next() : res.status(403).json({ error: 'Admin only' }))];
const needAgent = [requireAuth, loadMe, (req, res, next) => (['agent', 'admin'].includes(req.me.role) ? next() : res.status(403).json({ error: 'Agent only' }))];

// ---------------- ADMIN: agents ----------------
router.post('/admin/agents', needAdmin, async (req, res) => {
  const b = req.body || {};
  const email = clean(b.email, 120)?.toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Valid email required' });
  if (!b.password || String(b.password).length < 8 || !/[A-Za-z]/.test(b.password) || !/[0-9]/.test(b.password)) return res.status(400).json({ error: 'Password: 8+ characters with a letter and a number' });
  if (!clean(b.name, 60)) return res.status(400).json({ error: 'Name required' });
  const mobile = String(b.mobile || '').replace(/\D/g, '');
  if (!/^[6-9][0-9]{9}$/.test(mobile)) return res.status(400).json({ error: 'Valid 10-digit mobile required' });
  if (!clean(b.city, 60)) return res.status(400).json({ error: 'City required' });
  const { data: dup } = await supabaseAdmin.from('users').select('id').eq('mobile', mobile).eq('role', 'agent').maybeSingle();
  if (dup) return res.status(400).json({ error: 'An agent with this mobile already exists' });
  let id = null;
  try {
    const { data, error } = await supabaseAdmin.auth.admin.createUser({ email, password: String(b.password), email_confirm: true });
    if (error) throw error;
    id = data.user.id;
    const { error: dbErr } = await supabaseAdmin.from('users').upsert([{
      id, email, name: clean(b.name, 60), role: 'agent', mobile, agent_city: clean(b.city, 60), agent_business: clean(b.business, 80),
      agent_code: await nextAgentCode(), agent_status: 'pending',
      agent_max_profiles: Number.isFinite(+b.max_profiles) && +b.max_profiles > 0 ? Math.floor(+b.max_profiles) : null,
      agent_note: clean(b.note, 200), updated_at: new Date().toISOString(),
    }]);
    if (dbErr) { await supabaseAdmin.auth.admin.deleteUser(id).catch(() => {}); throw dbErr; }
    res.json({ success: true, id });
  } catch (e) { res.status(400).json({ error: e.message || 'Could not create agent' }); }
});

router.get('/admin/agents', needAdmin, async (req, res) => {
  try {
    const { data: agents } = await supabaseAdmin.from('users').select('id, name, email, mobile, is_suspended, agent_max_profiles, agent_note, created_at, agent_code, agent_status, agent_business, agent_city, agent_address, agent_id_type, agent_id_last4, agent_id_proof_path, agent_verified_at, agent_reject_reason').eq('role', 'agent').order('created_at', { ascending: false });
    const ids = (agents || []).map((a) => a.id);
    const counts = {};
    if (ids.length) {
      const { data: prof } = await supabaseAdmin.from('users').select('managed_by').in('managed_by', ids);
      (prof || []).forEach((p) => { counts[p.managed_by] = (counts[p.managed_by] || 0) + 1; });
    }
    res.json({ agents: (agents || []).map((a) => { const { agent_id_proof_path: pp, ...rest } = a; return { ...rest, has_id_proof: !!pp, profiles: counts[a.id] || 0 }; }) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.patch('/admin/agents/:id', needAdmin, async (req, res) => {
  try {
    const b = req.body || {}; const up = {};
    if ('max_profiles' in b) up.agent_max_profiles = Number.isFinite(+b.max_profiles) && +b.max_profiles > 0 ? Math.floor(+b.max_profiles) : null;
    if ('is_suspended' in b) up.is_suspended = !!b.is_suspended;
    if ('note' in b) up.agent_note = clean(b.note, 200);
    if ('agent_status' in b) {
      if (!['pending', 'verified', 'rejected'].includes(b.agent_status)) return res.status(400).json({ error: 'Invalid status' });
      up.agent_status = b.agent_status;
      up.agent_verified_at = b.agent_status === 'verified' ? new Date().toISOString() : null;
      up.agent_reject_reason = b.agent_status === 'rejected' ? clean(b.reason, 200) : null;
    }
    const { error } = await supabaseAdmin.from('users').update(up).eq('id', req.params.id).eq('role', 'agent');
    if (error) throw error;
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// admin: temporary link to look at an agent's ID proof
router.get('/admin/agents/:id/id-proof', needAdmin, async (req, res) => {
  try {
    const { data: u } = await supabaseAdmin.from('users').select('agent_id_proof_path').eq('id', req.params.id).eq('role', 'agent').maybeSingle();
    if (!u || !u.agent_id_proof_path) return res.status(404).json({ error: 'No ID proof uploaded' });
    const { data, error } = await supabaseAdmin.storage.from(KYC_BUCKET).createSignedUrl(u.agent_id_proof_path, 300);
    if (error) throw error;
    res.json({ url: data.signedUrl, pdf: u.agent_id_proof_path.endsWith('.pdf') });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ---------------- AGENT: my own details (minimum verification) ----------------
router.get('/me', needAgent, async (req, res) => {
  try {
    const { data: u } = await supabaseAdmin.from('users').select('name, mobile, email, agent_code, agent_status, agent_business, agent_city, agent_address, agent_id_type, agent_id_last4, agent_id_proof_path, agent_reject_reason').eq('id', req.userId).maybeSingle();
    if (!u) return res.status(404).json({ error: 'Not found' });
    const { agent_id_proof_path: pp, ...rest } = u;
    res.json({ me: { ...rest, has_id_proof: !!pp }, idTypes: ID_TYPES });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/me', needAgent, async (req, res) => {
  try {
    const b = req.body || {};
    const city = clean(b.city, 60);
    const idType = ID_TYPES.includes(b.id_type) ? b.id_type : null;
    const last4 = String(b.id_last4 || '').replace(/[^A-Za-z0-9]/g, '').slice(-4).toUpperCase();
    if (!city) return res.status(400).json({ error: 'City required' });
    if (!idType) return res.status(400).json({ error: 'Choose an ID type' });
    if (last4.length !== 4) return res.status(400).json({ error: 'Enter the LAST 4 characters of the ID (not the full number)' });
    const mobile = b.mobile ? String(b.mobile).replace(/\D/g, '') : null;
    if (mobile && !/^[6-9][0-9]{9}$/.test(mobile)) return res.status(400).json({ error: 'Valid 10-digit mobile required' });
    const up = { agent_city: city, agent_business: clean(b.business, 80), agent_address: clean(b.address, 200), agent_id_type: idType, agent_id_last4: last4, updated_at: new Date().toISOString() };
    if (mobile) up.mobile = mobile;
    // details changed after a rejection -> back to "pending" for admin to re-check
    if (req.me.role === 'agent' && req.me.agent_status === 'rejected') { up.agent_status = 'pending'; up.agent_reject_reason = null; }
    const { error } = await supabaseAdmin.from('users').update(up).eq('id', req.userId);
    if (error) throw error;
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/me/id-upload-url', needAgent, async (req, res) => {
  try {
    const mime = String(req.body?.mime || '').toLowerCase();
    if (!KYC_EXT[mime]) return res.status(400).json({ error: 'Upload a JPG, PNG, WEBP or PDF file' });
    await ensureKycBucket();
    const path = `${req.userId}/${Date.now()}.${KYC_EXT[mime]}`;
    const { data, error } = await supabaseAdmin.storage.from(KYC_BUCKET).createSignedUploadUrl(path);
    if (error) throw error;
    res.json({ path, token: data.token });
  } catch (e) { res.status(500).json({ error: e.message || 'Could not start upload' }); }
});

router.post('/me/id-confirm', needAgent, async (req, res) => {
  try {
    const path = String(req.body?.path || '');
    if (!path.startsWith(`${req.userId}/`) || path.includes('..')) return res.status(400).json({ error: 'Invalid file' });
    const { data: u } = await supabaseAdmin.from('users').select('agent_id_proof_path').eq('id', req.userId).maybeSingle();
    const { error } = await supabaseAdmin.from('users').update({ agent_id_proof_path: path, updated_at: new Date().toISOString() }).eq('id', req.userId);
    if (error) throw error;
    if (u?.agent_id_proof_path && u.agent_id_proof_path !== path) await supabaseAdmin.storage.from(KYC_BUCKET).remove([u.agent_id_proof_path]).catch(() => {});
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// admin: WHO really sent each message / interest from a managed profile (agent or admin)
router.get('/admin/activity', needAdmin, async (req, res) => {
  try {
    const type = req.query.type === 'interests' ? 'interests' : 'messages';
    const who = String(req.query.agent || '').trim();
    const UUIDRE = /^[0-9a-f-]{36}$/i;
    let q = supabaseAdmin.from(type).select(type === 'messages' ? 'id, sender_id, receiver_id, text, message_type, timestamp, actor_id' : 'id, sender_id, receiver_id, status, created_at, actor_id, responded_by, responded_at').or(type === 'interests' ? 'actor_id.not.is.null,responded_by.not.is.null' : 'actor_id.not.is.null')
      .order(type === 'messages' ? 'timestamp' : 'created_at', { ascending: false }).limit(100);
    if (UUIDRE.test(who)) q = type === 'interests' ? q.or(`actor_id.eq.${who},responded_by.eq.${who}`) : q.eq('actor_id', who);
    const { data: rows, error } = await q;
    if (error) throw error;
    const ids = [...new Set((rows || []).flatMap((r) => [r.sender_id, r.receiver_id, r.actor_id, r.responded_by]).filter(Boolean))];
    const { data: us } = ids.length ? await supabaseAdmin.from('users').select('id, name, role, agent_code, is_managed').in('id', ids) : { data: [] };
    const U = Object.fromEntries((us || []).map((u) => [u.id, u]));
    const nm = (u) => (u ? u.name || 'Member' : 'Deleted');
    res.json({ items: (rows || []).map((r) => {
      const answered = type === 'interests' && r.responded_by && ['accepted', 'declined'].includes(r.status);
      const a = U[answered ? r.responded_by : r.actor_id]; const sender = U[r.sender_id]; const recv = U[r.receiver_id];
      // the managed profile is whichever side is "managed"
      const mine = sender && sender.is_managed ? sender : recv; const other = mine === sender ? recv : sender;
      return {
        id: r.id, kind: type, at: r.timestamp || r.created_at, direction: sender && sender.is_managed ? 'sent' : 'received',
        by: a ? { id: a.id, name: a.role === 'admin' ? 'ADMIN · ' + nm(a) : nm(a), code: a.role === 'admin' ? 'ADMIN' : a.agent_code || null, role: a.role } : null,
        profile: nm(mine), partner: nm(other),
        text: type === 'messages' ? (r.message_type === 'image' ? '📷 Photo' : String(r.text || '').slice(0, 140)) : null,
        status: r.status ? (answered ? `${r.status} by this ${a && a.role === 'admin' ? 'admin' : 'agent'}` : r.status) : null,
      };
    }) });
  } catch (e) { res.status(400).json({ error: e.message || 'Could not load activity' }); }
});

// admin: every managed profile (who manages it)
router.get('/admin/profiles', needAdmin, async (req, res) => {
  try {
    const { data } = await supabaseAdmin.from('users').select('id, name, gender, age, community, photo_url, managed_by, created_at').eq('is_managed', true).order('created_at', { ascending: false }).limit(300);
    res.json({ profiles: data || [] });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ---------------- AGENT: own profiles ----------------
router.get('/profiles', needAgent, async (req, res) => {
  try {
    let q = supabaseAdmin.from('users').select('id, name, gender, age, dob, community, location, occupation, education, photo_url, is_verified, is_suspended, created_at').eq('is_managed', true).order('created_at', { ascending: false });
    if (req.me.role !== 'admin') q = q.eq('managed_by', req.userId);
    const { data } = await q.limit(500);
    const ids = (data || []).map((p) => p.id);
    const stats = {};
    ids.forEach((i) => { stats[i] = { received: 0, pending: 0, accepted: 0, sent: 0 }; });
    if (ids.length) {
      const [{ data: rec }, { data: snt }] = await Promise.all([
        supabaseAdmin.from('interests').select('receiver_id, status').in('receiver_id', ids),
        supabaseAdmin.from('interests').select('sender_id').in('sender_id', ids),
      ]);
      (rec || []).forEach((r) => { const s = stats[r.receiver_id]; if (!s) return; s.received++; if (r.status === 'pending') s.pending++; if (['accepted', 'matched'].includes(r.status)) s.accepted++; });
      (snt || []).forEach((r) => { if (stats[r.sender_id]) stats[r.sender_id].sent++; });
    }
    const profiles = (data || []).map((p) => ({ ...p, age: p.age || calcAge(p.dob), stats: stats[p.id] }));
    const total = profiles.reduce((a, p) => ({ received: a.received + p.stats.received, pending: a.pending + p.stats.pending, accepted: a.accepted + p.stats.accepted, sent: a.sent + p.stats.sent }), { received: 0, pending: 0, accepted: 0, sent: 0 });
    res.json({ agent: { code: req.me.agent_code || null, status: req.me.role === 'admin' ? 'verified' : (req.me.agent_status || 'pending') }, rules: req.me.agent_rules || {}, profiles, report: { profiles: profiles.length, limit: req.me.agent_max_profiles || null, ...total } });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/profiles', needAgent, async (req, res) => {
  const b = req.body || {};
  try {
    if (req.me.role !== 'admin' && (req.me.agent_rules || {}).create_profiles === false) return res.status(403).json({ error: 'Admin has turned off profile creation for your account.' });
    if (req.me.role !== 'admin' && req.me.agent_status !== 'verified') return res.status(403).json({ error: 'Your agent account is not verified yet. Fill "My details" and wait for admin approval.' });
    if (req.me.agent_max_profiles && req.me.role !== 'admin') {
      const { count } = await supabaseAdmin.from('users').select('id', { count: 'exact', head: true }).eq('managed_by', req.userId);
      if ((count || 0) >= req.me.agent_max_profiles) return res.status(403).json({ error: `Profile limit reached (${req.me.agent_max_profiles}). Ask admin to increase it.` });
    }
    if (req.me.role !== 'admin' && b.consent !== true) return res.status(400).json({ error: 'Please confirm the profile owner / family has agreed to be listed.' });
    const name = clean(b.name, 50); const gender = String(b.gender || '').toLowerCase();
    if (!name || name.length < 2) return res.status(400).json({ error: 'Name required' });
    if (!['male', 'female'].includes(gender)) return res.status(400).json({ error: 'Gender required' });
    const age = calcAge(b.dob);
    if (!b.dob || !age || age < 18) return res.status(400).json({ error: 'Valid date of birth (18+) required' });
    const mobile = b.mobile ? String(b.mobile).replace(/\D/g, '') : null;
    if (mobile && !/^[0-9]{10}$/.test(mobile)) return res.status(400).json({ error: 'Mobile must be 10 digits' });

    // no one logs in to a managed profile, so it gets a private, unusable login behind the scenes
    const email = `managed-${crypto.randomUUID()}@managed.vivaha.app`;
    const { data: au, error: ae } = await supabaseAdmin.auth.admin.createUser({ email, password: strongPassword(), email_confirm: true });
    if (ae) throw ae;
    const id = au.user.id;
    const row = {
      id, email, role: 'user', is_managed: true, managed_by: req.userId,
      profile_for: clean(b.profile_for, 30) || 'Client', name, gender, dob: b.dob, age,
      marital_status: clean(b.marital_status, 30) || 'Never Married', mother_tongue: clean(b.mother_tongue, 30) || 'Tamil',
      religion: clean(b.religion, 30) || 'Hindu', community: clean(b.community, 60), caste: clean(b.caste, 60) || clean(b.community, 60),
      location: clean(b.location, 60), education: clean(b.education, 80), occupation: clean(b.occupation, 80), income: clean(b.income, 40),
      rasi: clean(b.rasi, 30), nakshatra: clean(b.nakshatra, 30), bio: clean(b.bio, 500), mobile, custom_fields: {}, agent_consent_at: b.consent === true ? new Date().toISOString() : null, updated_at: new Date().toISOString(),
    };
    const { data, error } = await supabaseAdmin.from('users').upsert([row]).select().single();
    if (error) { await supabaseAdmin.auth.admin.deleteUser(id).catch(() => {}); throw error; }
    res.json({ profile: data });
  } catch (e) { res.status(400).json({ error: e.message || 'Could not create profile' }); }
});

router.delete('/profiles/:id', needAgent, async (req, res) => {
  try {
    if (req.me.role !== 'admin' && (req.me.agent_rules || {}).delete_profiles === false) return res.status(403).json({ error: 'Admin has turned off deleting profiles for your account.' });
    const { data: p } = await supabaseAdmin.from('users').select('id, is_managed, managed_by').eq('id', req.params.id).maybeSingle();
    if (!p || !p.is_managed || (req.me.role !== 'admin' && p.managed_by !== req.userId)) return res.status(403).json({ error: 'Not your profile' });
    await supabaseAdmin.auth.admin.deleteUser(p.id).catch(() => {});
    await supabaseAdmin.from('users').delete().eq('id', p.id);
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ---------------- ADMIN: rules, permissions & plan of one agent ----------------
const RULE_KEYS = ['create_profiles', 'edit_profiles', 'delete_profiles', 'chat', 'interests', 'search'];
// standard member permissions (same keys as the plan / "User permissions" page) the admin can switch on for an agent
const PERM_KEYS = ['can_view_paid_profiles', 'contact_access', 'see_full_photo', 'advanced_search', 'see_horoscope', 'see_income', 'see_dob', 'unlimited_chat', 'interest_to_anyone', 'see_visitors'];

router.get('/admin/agents/:id/rules', needAdmin, async (req, res) => {
  try {
    const { data: u } = await supabaseAdmin.from('users').select('agent_rules, custom_permissions').eq('id', req.params.id).eq('role', 'agent').maybeSingle();
    if (!u) return res.status(404).json({ error: 'Agent not found' });
    const { data: sub } = await supabaseAdmin.from('subscriptions').select('plan, expires_at').eq('user_id', req.params.id).eq('status', 'active').gte('expires_at', new Date().toISOString()).order('created_at', { ascending: false }).limit(1).maybeSingle();
    const { data: plans } = await supabaseAdmin.from('membership_plans').select('name, duration_days').eq('is_active', true).order('display_order', { ascending: true });
    const rules = {}; RULE_KEYS.forEach((k) => { rules[k] = (u.agent_rules || {})[k] !== false; });
    const perms = {}; PERM_KEYS.forEach((k) => { perms[k] = (u.custom_permissions || {})[k] === true; });
    res.json({ rules, perms, plan: sub || null, plans: (plans || []).filter((p) => String(p.name).toLowerCase() !== 'free') });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/admin/agents/:id/rules', needAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    const { data: u } = await supabaseAdmin.from('users').select('agent_rules, custom_permissions').eq('id', req.params.id).eq('role', 'agent').maybeSingle();
    if (!u) return res.status(404).json({ error: 'Agent not found' });
    const rules = { ...(u.agent_rules || {}) };
    RULE_KEYS.forEach((k) => { if (k in (b.rules || {})) rules[k] = !!b.rules[k]; });
    ['interest_cap', 'msg_cap'].forEach((k) => { if (k in (b.rules || {})) { const n = Math.floor(Number(b.rules[k])); if (Number.isFinite(n) && n >= 0 && n <= 5000) rules[k] = n; else delete rules[k]; } }); // daily limits per agent
    const custom = { ...(u.custom_permissions || {}) };
    PERM_KEYS.forEach((k) => { if (k in (b.perms || {})) { if (b.perms[k]) custom[k] = true; else delete custom[k]; } });
    const { error } = await supabaseAdmin.from('users').update({ agent_rules: rules, custom_permissions: custom }).eq('id', req.params.id);
    if (error) throw error;
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// admin gives a paid plan (from membership_plans) to ANY member / agent
router.post('/admin/grant-plan/:userId', needAdmin, async (req, res) => {
  try {
    const name = clean(req.body?.plan, 60);
    const { data: plan } = await supabaseAdmin.from('membership_plans').select('name, duration_days').ilike('name', String(name || '').replace(/[\\%_]/g, '\\$&')).limit(1).maybeSingle();
    if (!plan || String(plan.name).toLowerCase() === 'free') return res.status(400).json({ error: 'Plan not found' });
    const days = Math.min(3650, Math.max(1, Math.floor(+req.body?.days || plan.duration_days || 30)));
    const now = new Date(); const exp = new Date(now.getTime() + days * 86400000);
    await supabaseAdmin.from('subscriptions').update({ status: 'cancelled', updated_at: now.toISOString() }).eq('user_id', req.params.userId).eq('status', 'active');
    const { error } = await supabaseAdmin.from('subscriptions').insert([{ user_id: req.params.userId, plan: plan.name, status: 'active', amount: 0, started_at: now.toISOString(), expires_at: exp.toISOString(), payment_id: `GIFT_${Date.now()}` }]);
    if (error) throw error;
    res.json({ success: true, message: `${plan.name} given for ${days} days` });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/admin/grant-plan/:userId', needAdmin, async (req, res) => {
  try {
    await supabaseAdmin.from('subscriptions').update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('user_id', req.params.userId).eq('status', 'active');
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ---------------- AGENT: one inbox for ALL managed profiles ----------------
// Reading is done here (across every profile). Answering interests / reading + sending chat / contact requests
// use the normal routes with the "X-Act-As: <profile id>" header for just that call.
async function myProfiles(req) {
  let q = supabaseAdmin.from('users').select('id, name, gender, age, photo_url, community').eq('is_managed', true);
  if (req.me.role !== 'admin') q = q.eq('managed_by', req.userId);
  const { data } = await q.limit(500);
  return data || [];
}
const personCard = (u, { accepted, canContact }) => {
  if (!u) return null;
  const photoHidden = u.photo_privacy === 'private' || (u.photo_privacy === 'matches' && !accepted);
  const contactHidden = u.contact_privacy === 'private' || (u.contact_privacy === 'matches' && !accepted);
  return {
    id: u.id, name: u.name, age: u.age, gender: u.gender, location: u.location, community: u.community, occupation: u.occupation, education: u.education,
    is_verified: !!u.is_verified, photo_url: photoHidden ? null : u.photo_url,
    mobile: canContact && !contactHidden ? u.mobile : null,
    contact_locked: !canContact ? 'plan' : contactHidden ? 'privacy' : null,
  };
};
const PERSON_COLS = 'id, name, age, gender, location, community, occupation, education, is_verified, photo_url, photo_privacy, contact_privacy, mobile';

router.get('/inbox', needAgent, async (req, res) => {
  try {
    const profiles = await myProfiles(req);
    const ids = profiles.map((p) => p.id);
    if (!ids.length) return res.json({ profiles: [], interests: [], matches: [], contactRequests: [], unread: {}, totals: { pending: 0, unread: 0, contact: 0, matches: 0 } });
    const nameOf = Object.fromEntries(profiles.map((p) => [p.id, p]));
    const perms = req.me.role === 'admin' ? null : (await getEffectivePermissions(req.userId)).perms;
    const canContact = req.me.role === 'admin' || perm(perms.contact_access);

    const [{ data: recv }, { data: sent }, { data: cr }, { data: unreadRows }] = await Promise.all([
      supabaseAdmin.from('interests').select('id, sender_id, receiver_id, status, created_at').in('receiver_id', ids).order('created_at', { ascending: false }).limit(300),
      supabaseAdmin.from('interests').select('id, sender_id, receiver_id, status, created_at').in('sender_id', ids).eq('status', 'accepted').limit(300),
      supabaseAdmin.from('contact_requests').select('id, owner_id, requester_id, status, created_at').in('owner_id', ids).eq('status', 'pending').order('created_at', { ascending: false }).limit(100),
      supabaseAdmin.from('messages').select('receiver_id, sender_id').in('receiver_id', ids).eq('is_read', false).limit(2000),
    ]);

    const otherIds = new Set();
    (recv || []).forEach((i) => otherIds.add(i.sender_id));
    (sent || []).forEach((i) => otherIds.add(i.receiver_id));
    (cr || []).forEach((r) => otherIds.add(r.requester_id));
    const users = {};
    if (otherIds.size) {
      const { data: us } = await supabaseAdmin.from('users').select(PERSON_COLS).in('id', [...otherIds]);
      (us || []).forEach((u) => { users[u.id] = u; });
    }

    const interests = (recv || []).map((i) => ({
      id: i.id, status: i.status, created_at: i.created_at,
      profile: { id: i.receiver_id, name: nameOf[i.receiver_id]?.name, photo_url: nameOf[i.receiver_id]?.photo_url },
      sender: personCard(users[i.sender_id], { accepted: i.status === 'accepted', canContact }),
    }));

    // matches = accepted in either direction (these can chat and be phoned)
    const seen = new Set(); const matches = [];
    const addMatch = (pid, oid, at) => { const k = pid + '|' + oid; if (seen.has(k)) return; seen.add(k); matches.push({ profile: { id: pid, name: nameOf[pid]?.name, photo_url: nameOf[pid]?.photo_url }, other: personCard(users[oid], { accepted: true, canContact }), at }); };
    (recv || []).filter((i) => i.status === 'accepted').forEach((i) => addMatch(i.receiver_id, i.sender_id, i.created_at));
    (sent || []).forEach((i) => addMatch(i.sender_id, i.receiver_id, i.created_at));

    const contactRequests = (cr || []).map((r) => ({ id: r.id, created_at: r.created_at, profile: { id: r.owner_id, name: nameOf[r.owner_id]?.name }, requester: personCard(users[r.requester_id], { accepted: false, canContact: false }) }));
    const unread = {}; (unreadRows || []).forEach((m) => { const k = m.receiver_id + '|' + m.sender_id; unread[k] = (unread[k] || 0) + 1; });

    res.json({
      profiles, interests, matches, contactRequests, unread,
      totals: { pending: interests.filter((i) => i.status === 'pending').length, unread: (unreadRows || []).length, contact: contactRequests.length, matches: matches.length },
    });
  } catch (e) { console.error('agent inbox:', e.message); res.status(500).json({ error: e.message }); }
});

router.get('/conversations', needAgent, async (req, res) => {
  try {
    const profiles = await myProfiles(req);
    const ids = profiles.map((p) => p.id);
    if (!ids.length) return res.json({ conversations: [] });
    const nameOf = Object.fromEntries(profiles.map((p) => [p.id, p]));
    const idList = ids.join(',');
    const { data: msgs } = await supabaseAdmin.from('messages').select('sender_id, receiver_id, text, image_url, timestamp, is_read').or(`sender_id.in.(${idList}),receiver_id.in.(${idList})`).order('timestamp', { ascending: false }).limit(800);
    const map = new Map();
    for (const m of msgs || []) {
      const mine = ids.includes(m.sender_id) ? m.sender_id : m.receiver_id;
      const other = mine === m.sender_id ? m.receiver_id : m.sender_id;
      if (ids.includes(other)) continue; // chat between two of my own profiles: skip
      const k = mine + '|' + other;
      if (!map.has(k)) map.set(k, { profile_id: mine, other_id: other, last: m.image_url ? '📷 Photo' : m.text, at: m.timestamp, unread: 0 });
      if (m.receiver_id === mine && m.is_read === false) map.get(k).unread += 1;
    }
    const otherIds = [...new Set([...map.values()].map((c) => c.other_id))];
    const users = {};
    if (otherIds.length) { const { data: us } = await supabaseAdmin.from('users').select('id, name, photo_url, photo_privacy, age, location').in('id', otherIds); (us || []).forEach((u) => { users[u.id] = u; }); }
    const conversations = [...map.values()].map((c) => ({
      ...c, profile_name: nameOf[c.profile_id]?.name, profile_photo: nameOf[c.profile_id]?.photo_url,
      other: users[c.other_id] ? { id: c.other_id, name: users[c.other_id].name, age: users[c.other_id].age, location: users[c.other_id].location, photo_url: users[c.other_id].photo_privacy === 'private' ? null : users[c.other_id].photo_url } : { id: c.other_id, name: 'Member' },
    })).sort((a, b) => new Date(b.at) - new Date(a.at));
    res.json({ conversations });
  } catch (e) { console.error('agent conversations:', e.message); res.status(500).json({ error: e.message }); }
});

export default router;
