// backend/routes/horoscope.js — Jathakam (horoscope) upload, stored in a PRIVATE bucket.
// Files go straight from the browser to Supabase through a short-lived signed upload link,
// and are shown to others only through a 10-minute signed link, after the privacy + plan checks.
import express from 'express';
import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import { requireAuth } from '../utils/auth.js';
import { getEffectivePermissions, perm } from '../utils/plan.js';
import { MATCH_STATUSES } from '../utils/privacy.js';

dotenv.config();
const router = express.Router();
const supabaseAdmin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
const BUCKET = 'horoscopes';
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };
const UUID = /^[0-9a-f-]{36}$/i;

let bucketReady = false;
async function ensureBucket() {
  if (bucketReady) return;
  const { error } = await supabaseAdmin.storage.createBucket(BUCKET, { public: false, fileSizeLimit: 5 * 1024 * 1024, allowedMimeTypes: Object.keys(EXT) });
  if (error && !/already exists|duplicate/i.test(error.message || '')) throw error;
  bucketReady = true;
}

// 1) ask for an upload link
router.post('/upload-url', requireAuth, async (req, res) => {
  try {
    const mime = String(req.body?.mime || '').toLowerCase();
    if (!EXT[mime]) return res.status(400).json({ error: 'Upload a JPG, PNG, WEBP or PDF file' });
    await ensureBucket();
    const path = `${req.userId}/${Date.now()}.${EXT[mime]}`;
    const { data, error } = await supabaseAdmin.storage.from(BUCKET).createSignedUploadUrl(path);
    if (error) throw error;
    res.json({ path, token: data.token });
  } catch (e) { res.status(500).json({ error: e.message || 'Could not start upload' }); }
});

// 2) browser finished uploading -> remember the file (and delete the old one)
router.post('/confirm', requireAuth, async (req, res) => {
  try {
    const path = String(req.body?.path || '');
    if (!path.startsWith(`${req.userId}/`) || path.includes('..')) return res.status(400).json({ error: 'Invalid file' });
    const { data: u } = await supabaseAdmin.from('users').select('horoscope_path').eq('id', req.userId).maybeSingle();
    const { error } = await supabaseAdmin.from('users').update({ horoscope_path: path, updated_at: new Date().toISOString() }).eq('id', req.userId);
    if (error) throw error;
    if (u?.horoscope_path && u.horoscope_path !== path) await supabaseAdmin.storage.from(BUCKET).remove([u.horoscope_path]).catch(() => {});
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/mine', requireAuth, async (req, res) => {
  try {
    const { data: u } = await supabaseAdmin.from('users').select('horoscope_path').eq('id', req.userId).maybeSingle();
    if (u?.horoscope_path) await supabaseAdmin.storage.from(BUCKET).remove([u.horoscope_path]).catch(() => {});
    await supabaseAdmin.from('users').update({ horoscope_path: null }).eq('id', req.userId);
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/privacy', requireAuth, async (req, res) => {
  const v = String(req.body?.privacy || '');
  if (!['everyone', 'matches', 'off'].includes(v)) return res.status(400).json({ error: 'Invalid option' });
  const { error } = await supabaseAdmin.from('users').update({ horoscope_privacy: v }).eq('id', req.userId);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ success: true });
});

// 3) look at someone's jathakam
router.get('/:userId', requireAuth, async (req, res) => {
  try {
    const id = req.params.userId;
    if (!UUID.test(id)) return res.status(400).json({ error: 'Bad id' });
    const { data: owner } = await supabaseAdmin.from('users').select('id, horoscope_path, horoscope_privacy, is_suspended').eq('id', id).maybeSingle();
    if (!owner || !owner.horoscope_path || owner.is_suspended) return res.status(404).json({ error: 'No jathakam uploaded' });
    const mine = id === req.userId;
    if (!mine) {
      const { data: me } = await supabaseAdmin.from('users').select('role').eq('id', req.userId).maybeSingle();
      if (me?.role !== 'admin') {
        const privacy = owner.horoscope_privacy || 'everyone';
        if (privacy === 'off') return res.status(403).json({ error: 'The member keeps the jathakam private', reason: 'owner_privacy' });
        if (privacy === 'matches') {
          const { data: m } = await supabaseAdmin.from('interests').select('status').or(`and(sender_id.eq.${req.userId},receiver_id.eq.${id}),and(sender_id.eq.${id},receiver_id.eq.${req.userId})`).in('status', MATCH_STATUSES).limit(1);
          if (!m || m.length === 0) return res.status(403).json({ error: 'Visible only to matched members', reason: 'owner_privacy' });
        }
        const { perms } = await getEffectivePermissions(req.userId);
        if (!perm(perms.see_horoscope)) return res.status(403).json({ error: 'Upgrade your plan to view jathakam', reason: 'plan_upgrade' });
      }
    }
    const { data, error } = await supabaseAdmin.storage.from(BUCKET).createSignedUrl(owner.horoscope_path, 600);
    if (error) throw error;
    res.json({ url: data.signedUrl, pdf: /\.pdf$/i.test(owner.horoscope_path) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

export default router;
