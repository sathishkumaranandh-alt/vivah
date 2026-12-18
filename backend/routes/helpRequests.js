// backend/routes/helpRequests.js — "Need help? Call me back" from the registration page
import express from 'express';
import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import { requireAdmin } from '../utils/auth.js';

dotenv.config();
const router = express.Router();
const supabaseAdmin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
const clean = (v, n) => (v == null ? null : String(v).replace(/[\u0000-\u001F<>]/g, ' ').trim().slice(0, n) || null);

// tiny per-IP limit (public form): 5 requests / hour
const hits = new Map();
const limited = (ip) => {
  const now = Date.now(); const arr = (hits.get(ip) || []).filter((t) => now - t < 3600000);
  if (arr.length >= 5) { hits.set(ip, arr); return true; }
  arr.push(now); hits.set(ip, arr);
  if (hits.size > 5000) hits.delete(hits.keys().next().value);
  return false;
};

router.post('/', async (req, res) => {
  try {
    if (limited(req.ip)) return res.status(429).json({ error: 'Too many requests. Please try later.' });
    const mobile = String(req.body?.mobile || '').replace(/\D/g, '');
    if (!/^[6-9][0-9]{9}$/.test(mobile)) return res.status(400).json({ error: 'Valid 10-digit mobile required' });
    const { error } = await supabaseAdmin.from('help_requests').insert([{ name: clean(req.body?.name, 60), mobile, note: clean(req.body?.note, 200) }]);
    if (error) throw error;
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: 'Could not save. Please try again.' }); }
});

router.get('/admin', requireAdmin, async (req, res) => {
  try {
    const { data, error } = await supabaseAdmin.from('help_requests').select('*').order('created_at', { ascending: false }).limit(200);
    if (error) throw error;
    res.json({ requests: data || [] });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.patch('/admin/:id', requireAdmin, async (req, res) => {
  try {
    const status = req.body?.status === 'new' ? 'new' : 'done';
    const { error } = await supabaseAdmin.from('help_requests').update({ status }).eq('id', req.params.id);
    if (error) throw error;
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/admin/:id', requireAdmin, async (req, res) => {
  try { await supabaseAdmin.from('help_requests').delete().eq('id', req.params.id); res.json({ success: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

export default router;
