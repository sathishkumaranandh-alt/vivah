// routes/publicStats.js — GET /public-stats  (public, no login)
// Real counts for the Home page stats bar when Admin turns "Use Live Data" ON.
// Only totals are returned (no personal data). Cached for 5 minutes.
import express from 'express';
import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';

dotenv.config();
const router = express.Router();
const supabaseAdmin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

let cache = { at: 0, data: null };

router.get('/', async (req, res) => {
  try {
    if (cache.data && Date.now() - cache.at < 5 * 60 * 1000) return res.json(cache.data);

    const [m, v, st] = await Promise.all([
      supabaseAdmin.from('users').select('id', { count: 'exact', head: true }).not('is_suspended', 'is', true),
      supabaseAdmin.from('users').select('id', { count: 'exact', head: true }).not('is_suspended', 'is', true).eq('is_verified', true),
      supabaseAdmin.from('success_stories').select('id', { count: 'exact', head: true }).eq('is_approved', true),
    ]);
    if (m.error) throw m.error;
    const members = m.count || 0;
    const verifiedCount = v.error ? 0 : v.count || 0;
    const storyCount = st.error ? 0 : st.count || 0;
    const data = { members, verified: verifiedCount, stories: storyCount };
    cache = { at: Date.now(), data };
    res.json(data);
  } catch (err) {
    console.error('public-stats error:', err.message);
    res.status(500).json({ error: 'Could not load stats' });
  }
});

export default router;
