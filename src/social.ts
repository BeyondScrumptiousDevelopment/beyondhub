import type { Env } from './env';
import { ukParts } from './pipeline';
import { UserError } from './security';
import { pushTo } from './webpush';

export const PLATFORMS = ['Instagram', 'Instagram Story', 'TikTok', 'Facebook', 'Google Business'];
export const CATEGORIES = ['Client order', 'Behind the scenes', 'Seasonal', 'Promo', 'Tips', 'Review', 'Engagement', 'Other'];
const STATUSES = ['idea', 'planned', 'ready', 'posted', 'skipped'];

export const POST_COLUMNS = `id, title, category, platforms, status, post_date, post_time, caption, hashtags, media_links, notes,
  posted_at, posted_url, reminded_at, created_by, created_at, updated_at`;

const str = (v: unknown, max: number) => String(v ?? '').slice(0, max);

/** Checks a post from the page. Links must be https, so nothing else can be opened from the planner. */
export function postFields(b: Record<string, unknown>) {
  const title = str(b.title, 200).trim();
  if (!title) throw new UserError('Give the post a short title.');
  const date = /^\d{4}-\d{2}-\d{2}$/.test(str(b.post_date, 10)) ? str(b.post_date, 10) : '';
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(str(b.post_time, 5)) ? str(b.post_time, 5) : '';
  let status = STATUSES.includes(str(b.status, 10)) ? str(b.status, 10) : 'idea';
  // A date makes an idea a planned post; taking the date away puts it back in the ideas bank.
  if (date && status === 'idea') status = 'planned';
  if (!date && (status === 'planned' || status === 'ready')) status = 'idea';
  const links = str(b.media_links, 5000).split(/\s+/).map((l) => l.trim()).filter(Boolean);
  const bad = links.find((l) => !/^https:\/\/[^\s<>"]+$/i.test(l));
  if (bad) throw new UserError(`Links must start with https:// (check "${bad.slice(0, 60)}").`);
  const platforms = (Array.isArray(b.platforms) ? b.platforms : []).map((p) => str(p, 40)).filter((p) => PLATFORMS.includes(p));
  return {
    title,
    category: CATEGORIES.includes(str(b.category, 40)) ? str(b.category, 40) : '',
    platforms: [...new Set(platforms)].join(','),
    status,
    post_date: date,
    post_time: date ? time || '12:00' : '',
    caption: str(b.caption, 5000),
    hashtags: str(b.hashtags, 2000).trim(),
    media_links: links.slice(0, 20).join('\n'),
    notes: str(b.notes, 5000),
  };
}

const ukNow = (now: Date) => {
  const p = ukParts(now);
  return { date: p.date, time: `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}` };
};

/** Sends "time to post" notifications for posts whose time has come (once each, at most a day late). */
export async function remindDuePosts(env: Env, to: string[], now = new Date()): Promise<void> {
  const uk = ukNow(now);
  const { results } = await env.DB.prepare(
    `SELECT id, title, platforms, post_date, post_time FROM social_posts
     WHERE status IN ('planned', 'ready') AND reminded_at IS NULL AND post_date <> ''
       AND (post_date < ? OR (post_date = ? AND post_time <= ?))
       AND post_date >= date(?, '-1 day')
     ORDER BY post_date, post_time LIMIT 5`,
  ).bind(uk.date, uk.date, uk.time, uk.date).all<{ id: number; title: string; platforms: string; post_date: string; post_time: string }>();
  for (const p of results) {
    // Marked first, so a failure can't cause repeat notifications every five minutes.
    await env.DB.prepare("UPDATE social_posts SET reminded_at = datetime('now') WHERE id = ?").bind(p.id).run();
    await pushTo(env, to, {
      title: `Time to post: ${p.title}`,
      body: `${p.platforms ? p.platforms.split(',').join(', ') : 'Social media'} · tap for the caption and files`,
      url: `#/post/${p.id}`,
      tag: `post-${p.id}`,
    });
  }
}

/** Today's posts and whether the next few days are empty, for the morning summary. */
export async function socialDigest(env: Env, today: string) {
  const [todays, upcoming, used] = await Promise.all([
    env.DB.prepare(
      `SELECT id, title, platforms, post_time, status FROM social_posts
       WHERE post_date = ? AND status IN ('planned', 'ready') ORDER BY post_time`,
    ).bind(today).all<{ id: number; title: string; platforms: string; post_time: string; status: string }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS n FROM social_posts WHERE status IN ('planned', 'ready') AND post_date BETWEEN date(?, '+1 day') AND date(?, '+3 days')`,
    ).bind(today, today).first<{ n: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM social_posts WHERE status <> 'idea'").first<{ n: number }>(),
  ]);
  // Only nudge about an empty week once the planner is in use.
  return { today: todays.results, nextThreeDays: upcoming?.n ?? 0, inUse: (used?.n ?? 0) > 0 };
}
