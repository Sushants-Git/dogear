// Isolated-world content script: parses the tapped timeline JSON, drives the
// auto-scroll that makes x.com page through every bookmark, and persists
// results to chrome.storage.local.

const STORE_KEY = 'xbe_bookmarks';

const state = {
  tweets: new Map(),   // id -> normalized tweet
  seen: new Set(),     // ids this run has walked past, new or already stored
  running: false,
  status: 'idle',
  lastResponseAt: 0,
  responses: 0,
  hydrated: false,
};

/* ------------------------------------------------------------------ store */

let saveTimer = null;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 800);
}
/*
 * Merge into what is stored rather than overwrite it. Every x.com tab runs this script
 * with its own copy of the library, read when the tab loaded; writing that copy back
 * whole let a tab left open since before a bigger scrape roll the library back to its
 * smaller, older self.
 */
let saving = Promise.resolve();
function save() {
  saving = saving.catch(() => {}).then(async () => {
    const got = await chrome.storage.local.get(STORE_KEY);
    const obj = got[STORE_KEY] || {};
    for (const [id, t] of state.tweets) {
      const stored = obj[id];
      // Never let a page-read stand-in replace a full row another tab saved.
      if (stored && stored.data_source !== 'page' && t.data_source === 'page') {
        state.tweets.set(id, stored);
        continue;
      }
      obj[id] = t;
    }
    for (const [id, t] of Object.entries(obj)) if (!state.tweets.has(id)) state.tweets.set(id, t);
    await chrome.storage.local.set({ [STORE_KEY]: obj });
  });
  return saving;
}
async function hydrate() {
  if (state.hydrated) return;
  const got = await chrome.storage.local.get(STORE_KEY);
  const obj = got[STORE_KEY] || {};
  for (const [id, t] of Object.entries(obj)) state.tweets.set(id, t);
  state.hydrated = true;
}
hydrate();

/* ----------------------------------------------------------------- parsing */

// Walk any object shape looking for timeline entries. X reshuffles its response
// schema regularly, so we key off `entryId` rather than a fixed path.
const { walkEntries, findTweetResult, normalize } = globalThis.XBEPosts;

function findPosts(node, out = [], depth = 0) {
  if (!node || typeof node !== 'object' || depth > 25) return out;
  if (Array.isArray(node)) {
    for (const v of node) findPosts(v, out, depth + 1);
    return out;
  }
  if (typeof node.rest_id === 'string' && (
    (node.legacy && typeof node.legacy.full_text === 'string') ||
    (node.details && typeof node.details.full_text === 'string'))) {
    out.push(node);
    return out; // a quoted post inside it is not a bookmark of its own
  }
  for (const k in node) findPosts(node[k], out, depth + 1);
  return out;
}

function ingest(json) {
  state.responses++;
  state.lastResponseAt = Date.now();

  if (json && Array.isArray(json.errors) && json.errors.length && !json.data) {
    state.status = 'X returned an error (likely rate limited) — pausing';
    return { added: 0, rateLimited: true };
  }

  const entries = [];
  walkEntries(json, entries);
  // No `entryId` timeline in the response: X reshaped it. Fall back to any post-shaped
  // object (a rest_id with legacy text), in document order, which is still the order
  // the timeline shows them in.
  if (!entries.length) {
    for (const result of findPosts(json)) {
      entries.push({ entryId: `tweet-${result.rest_id}`, content: { tweet_results: { result } } });
    }
    if (entries.length) console.info('[Dogear] response had no timeline entries; read', entries.length, 'posts by shape');
  }
  let added = 0;

  for (const entry of entries) {
    // Skip cursors and ads by name rather than requiring a `tweet-` prefix: X has
    // renamed entry ids before, and a stricter test silently reads nothing.
    if (/^(cursor|promoted)/i.test(entry.entryId)) continue;
    const result = findTweetResult(entry.content);
    if (!result) continue;
    const tweet = normalize(result, typeof entry.sortIndex === 'string' ? entry.sortIndex : null);
    if (!tweet) continue;
    state.seen.add(tweet.id);
    const seen = state.tweets.get(tweet.id);
    if (seen && seen.data_source === 'page') {
      // A row read off the page is a stand-in; the real one replaces it whole.
      state.tweets.set(tweet.id, { ...tweet, sort_index: tweet.sort_index || seen.sort_index });
      scheduleSave();
      continue;
    }
    if (seen) {
      // Re-seeing a bookmark is normal -- the timeline refetches its first page. Take
      // the chance to fill in anything an older scrape did not know to capture, which
      // is what lets a field added later reach rows collected before it existed.
      let filled = false;
      for (const field of ['sort_index', 'avatar']) {
        if (!seen[field] && tweet[field]) {
          seen[field] = tweet[field];
          filled = true;
        }
      }
      if (filled) scheduleSave();
      continue;
    }
    state.tweets.set(tweet.id, tweet);
    added++;
  }

  if (added) scheduleSave();
  return { added, rateLimited: false };
}

window.addEventListener('message', (e) => {
  if (e.source !== window) return;
  const d = e.data;
  if (!d || d.__xbe !== 'timeline' || !/bookmark/i.test(`${d.op || ''} ${d.url || ''}`)) return;
  const res = ingest(d.json);
  console.info('[Dogear] read', d.op || d.url.split('?')[0],
    `: ${res.added} new, ${state.tweets.size} in library`, res.rateLimited ? '(X returned an error)' : '');
  if (state.running) {
    state.status = res.rateLimited
      ? 'Rate limited — waiting it out'
      : `Collected ${state.tweets.size} bookmarks`;
  }
});

/* -------------------------------------------------------------- scrolling */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function atBottom() {
  const el = document.scrollingElement || document.documentElement;
  return el.scrollTop + el.clientHeight >= el.scrollHeight - 200;
}

/*
 * X moved bookmarks into a History page, where they are one tab of two, and kept the
 * old path working as a redirect. Match both: the old URL is still what links and
 * muscle memory point at. Being on the Likes tab is harmless -- inject.js only taps
 * the bookmark timeline queries, so nothing else can end up in the library.
 */
function onBookmarksPage() {
  return /^\/i\/(bookmarks|history)/.test(location.pathname);
}

/*
 * The scraper only sees what x.com fetches, and x.com fetches the head of the timeline
 * once, when the page loads. Scrolling down pages backwards through older bookmarks,
 * so on a tab that has been open a while, anything bookmarked since it loaded sits
 * above the part X ever asked for, and a scrape walks right past it. So a scrape on a
 * page that is not freshly loaded reloads it first and starts again once it is back.
 * The reload also re-reads the library, so this tab is not working from a stale copy.
 */
const PAGE_LOADED_AT = Date.now();
const FRESH_MS = 8000;
const AUTOSTART_KEY = 'xbe_autostart';

function reloadAndStart() {
  try {
    sessionStorage.setItem(AUTOSTART_KEY, String(Date.now()));
  } catch (_) {
    return false;
  }
  state.running = true;
  state.status = 'Reloading to pick up your newest bookmarks…';
  location.reload();
  return true;
}

function takeAutostart() {
  try {
    const at = Number(sessionStorage.getItem(AUTOSTART_KEY));
    sessionStorage.removeItem(AUTOSTART_KEY);
    return at && Date.now() - at < 60_000;
  } catch (_) {
    return false;
  }
}

if (takeAutostart()) {
  // Give X a moment to mount the timeline and request its first page.
  setTimeout(() => {
    if (!state.running) runScrape({ fresh: true });
  }, 1500);
}

/* ------------------------------------------------------- reading the page */

/*
 * The network tap is the good path: it gets full rows with X's sort_index. But it
 * depends on X fetching from somewhere inject.js can see in a shape posts.js can parse,
 * and when X changes either, new bookmarks simply stop arriving. So the head of the
 * timeline, where new bookmarks are, is also read straight off the rendered posts. A
 * row read this way is marked `data_source: 'page'` and is replaced whole the moment
 * the network gives the real one.
 */
const permalinkOf = (time) => time.closest('a[href*="/status/"]');

/*
 * A post's own timestamp link. The old app wrapped a <time datetime> in it; the Relay
 * rebuild (Dec 2026) renders a bare <a id="…-time" href="/user/status/id">13h</a>
 * with no <time> and no data-testid anywhere.
 */
const STAMP = 'a[href*="/status/"] time, a[id$="-time"][href*="/status/"]';
const POST_BOX = 'article, [role="article"]';

/*
 * Each post on the page, paired with its own timestamp. X's <article> when it still
 * renders them; otherwise the list rows: the children of the smallest element holding
 * every timestamp. Either way the first timestamp in a post is its own, and any later
 * one belongs to a post it quotes.
 */
function postsOnPage() {
  const scope = document.querySelector('main') || document.body;
  const stamps = [...scope.querySelectorAll(STAMP)];
  const posts = new Map();
  if (!stamps.length) return posts;

  let root = null;
  if (!stamps[0].closest(POST_BOX)) {
    root = stamps[0].parentElement;
    while (root && !stamps.every((t) => root.contains(t))) root = root.parentElement;
  }
  for (const time of stamps) {
    let box = time.closest(POST_BOX);
    if (!box && root) {
      box = time;
      while (box.parentElement && box.parentElement !== root) box = box.parentElement;
      if (stamps.length === 1) box = root;
    }
    // A quoted post rendered as a box of its own sits inside its parent's: skip it.
    if (box && !posts.has(box) && ![...posts.keys()].some((b) => b.contains(box))) posts.set(box, time);
  }
  return posts;
}

const pick = (root, selectors) => {
  for (const sel of selectors) {
    const hit = root.querySelector(sel);
    if (hit) return hit;
  }
  return null;
};

/** Post ids are snowflakes: the top bits are milliseconds since Twitter's epoch. */
const timeFromId = (id) => {
  try {
    return new Date(Number((BigInt(id) >> 22n) + 1288834974657n)).toISOString();
  } catch (_) {
    return null;
  }
};

function readArticle(article, time = article.querySelector(STAMP)) {
  if (!time) return null;
  const href = permalinkOf(time)?.getAttribute('href') || '';
  const m = href.match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/);
  if (!m) return null;
  const [, author, id] = m;

  /*
   * The rebuild gives each part of a post an id sharing one prefix with its timestamp
   * link: <prefix>-time, -author, -text, -attachments, -counts. Looking parts up by
   * that prefix keeps a quoted post's text or avatar from being taken for this one's.
   * The old app's test ids remain as a fallback.
   */
  const prefix = /-time$/.test(time.id || '') ? time.id.slice(0, -5) : null;
  const part = (name) => (prefix ? document.getElementById(`${prefix}-${name}`) : null);
  const attachments = part('attachments');

  const media = [];
  for (const img of article.querySelectorAll('img[src*="pbs.twimg.com/media"], [data-testid="tweetPhoto"] img')) {
    // Photos inside a quoted post belong to it; keep only this one's.
    const quoteCard = img.closest('[role="link"]');
    if (quoteCard && article.contains(quoteCard) && quoteCard.querySelector('a[href*="/status/"]:not([href*="/status/' + id + '"])')) continue;
    const link = img.closest('a[href*="/status/"]');
    if (link && !link.getAttribute('href').includes(`/status/${id}`)) continue;
    const src = img.currentSrc || img.src;
    if (/^https:\/\//.test(src || '')) media.push({ type: 'photo', url: src });
  }
  // A video's file is a blob: stream the page cannot hand over. Keep its poster frame;
  // the full row, with the mp4, comes from the network once X fetches it.
  for (const v of article.querySelectorAll('video[poster], img[src*="video_thumb"]')) {
    if (v.closest('[role="link"]') && attachments && v.closest('[role="link"]').querySelector(`a[href*="/status/"]:not([href*="/status/${id}"])`)) continue;
    const poster = v.poster || v.src;
    if (/^https:\/\//.test(poster || '') && !media.some((m) => m.url === poster)) {
      media.push({ type: 'photo', url: poster, video: true });
    }
  }

  const textNode = part('text') || pick(article, ['[data-testid="tweetText"]', 'div[lang]']);
  const linkOf = (a) => a.title && /^https?:/.test(a.title) ? a.title : a.href;
  const links = [
    ...(textNode ? textNode.querySelectorAll('a[href]') : []),
    ...(attachments ? attachments.querySelectorAll('a[href^="https://t.co"]') : []),
  ].map(linkOf).filter((u) => /^https?:/.test(u) && !/^https?:\/\/(x|twitter)\.com\//.test(u));

  const nameNode = (part('author') && part('author').querySelector('a div[dir="auto"]')) ||
    pick(article, ['[data-testid="User-Name"] a span']);
  const avatarImg = article.querySelector(`a[href="/${author}"] img[src*="profile_images"]`) ||
    pick(article, ['[data-testid="Tweet-User-Avatar"] img']);
  const avatarRaw = avatarImg?.src || null;
  const avatar = avatarRaw ? avatarRaw.replace(/_normal(\.[a-z]+)$/i, '_400x400$1') : null;

  // The rebuild puts the counts in one label, "32 replies, 50 reposts, 2137 likes, …",
  // leaving out any that are zero. Quotes are not in it at all.
  const countsNode = part('counts') || pick(article, ['[role="group"][aria-label*="like"]']);
  const countLabel = countsNode?.getAttribute('aria-label');
  const count = (word) => {
    if (countLabel == null) return null;
    const hit = countLabel.match(new RegExp(`([\\d,]+)\\s+${word}`, 'i'));
    return hit ? Number(hit[1].replace(/,/g, '')) : 0;
  };

  const quoteLink = attachments &&
    attachments.querySelector(`[role="link"] a[href*="/status/"]:not([href*="/status/${id}"])`);
  const quoted = quoteLink && quoteLink.getAttribute('href').match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/);

  return {
    id,
    sort_index: null,
    url: `https://x.com/${author}/status/${id}`,
    author,
    author_name: nameNode?.textContent || author,
    avatar,
    created_at: (time.getAttribute && time.getAttribute('datetime')) || timeFromId(id),
    text: textNode?.innerText || textNode?.textContent || '',
    lang: textNode?.closest('[lang]')?.getAttribute('lang') || null,
    replies: count('repl'),
    reposts: count('repost'),
    likes: count('like'),
    quotes: null,
    bookmarks: count('bookmark'),
    media,
    links,
    is_quote: !!quoted,
    quoted_url: quoted ? `https://x.com/${quoted[1]}/status/${quoted[2]}` : null,
    data_source: 'page',
    scraped_at: new Date().toISOString(),
  };
}

/** Reads what is rendered now; returns the ids in on-screen order. */
function readVisible() {
  const ids = [];
  for (const [container, time] of postsOnPage()) {
    const row = readArticle(container, time);
    if (!row) continue;
    ids.push(row.id);
    state.seen.add(row.id);
    if (!state.tweets.has(row.id)) {
      state.tweets.set(row.id, row);
      console.info('[Dogear] read off the page:', row.url);
    }
  }
  return ids;
}

/*
 * Walk down from the top a screen at a time, reading as it goes, until a run of rows
 * the library already had properly shows we are past everything new. A screen at a time
 * because X only renders the posts near the viewport; the jump-to-bottom loop below
 * would skip straight past them.
 */
async function readHead() {
  const order = [];
  let known = 0;
  let still = 0;
  while (state.running && known < 15 && still < 4) {
    for (const id of readVisible()) {
      if (order.includes(id)) continue;
      order.push(id);
      const row = state.tweets.get(id);
      known = row && row.data_source !== 'page' ? known + 1 : 0;
    }
    state.status = `Collected ${state.tweets.size} bookmarks`;
    const el = document.scrollingElement || document.documentElement;
    const before = el.scrollTop;
    el.scrollTop = before + el.clientHeight * 0.8;
    await sleep(700);
    still = el.scrollTop === before ? still + 1 : 0;
  }
  placeInOrder(order);
  scheduleSave();
}

/*
 * The library sorts "Saved" by X's sort_index, which a page row does not have. Give
 * each one a key just above the nearest real one below it on the page, so a new
 * bookmark lands where it sits on X: at the top. sort_index compares as a big integer.
 */
function placeInOrder(order) {
  const idx = (id) => {
    const r = state.tweets.get(id);
    return r && r.data_source !== 'page' && /^\d+$/.test(r.sort_index || '') ? BigInt(r.sort_index) : null;
  };
  for (let i = 0; i < order.length; i++) {
    const row = state.tweets.get(order[i]);
    if (!row || row.data_source !== 'page') continue;
    let key = null;
    for (let j = i + 1; j < order.length && key === null; j++) {
      const below = idx(order[j]);
      if (below !== null) key = below + BigInt(j - i);
    }
    for (let j = i - 1; j >= 0 && key === null; j--) {
      const above = idx(order[j]);
      if (above !== null) key = above - BigInt(i - j);
    }
    if (key === null) key = BigInt(Date.now()) * 1000n - BigInt(i);
    row.sort_index = String(key);
  }
}

async function runScrape({ fresh = false } = {}) {
  await hydrate();

  if (!onBookmarksPage()) {
    state.status = 'Open your bookmarks — x.com/i/history — first';
    state.running = false;
    return;
  }

  if (!fresh && Date.now() - PAGE_LOADED_AT > FRESH_MS && reloadAndStart()) return;

  state.running = true;
  state.status = 'Starting…';

  // Progress is rows walked past, not rows newly added. A second scrape over a library
  // that already has everything adds nothing, and counting additions would read that as
  // "no more bookmarks" and stop a few screens in -- which is exactly the run that
  // backfills sort_index onto rows collected before it was captured.
  state.seen.clear();
  let lastSeen = 0;
  let stagnantTicks = 0;

  // Nudge the timeline into loading its first page.
  window.scrollTo(0, 0);
  await sleep(1200);

  await readHead();

  while (state.running) {
    const el = document.scrollingElement || document.documentElement;
    el.scrollTop = el.scrollHeight;
    await sleep(1400);

    if (state.seen.size > lastSeen) {
      lastSeen = state.seen.size;
      stagnantTicks = 0;
      state.status = `Collected ${state.tweets.size} bookmarks`;
    } else {
      stagnantTicks++;
      // Virtualized lists sometimes need a jiggle to re-fire their loader.
      if (stagnantTicks % 3 === 0) {
        el.scrollTop = el.scrollHeight - el.clientHeight * 2;
        await sleep(400);
      }
      state.status = `Collected ${state.tweets.size} bookmarks — checking for more (${stagnantTicks}/12)`;
    }

    // ~17s of the timeline showing us nothing further, at the bottom, means we're done.
    if (stagnantTicks >= 12 && atBottom()) break;
    if (stagnantTicks >= 25) break;
  }

  save();
  state.running = false;
  state.status = `Done — ${state.tweets.size} bookmarks collected`;
}

/* --------------------------------------------------------------- in-page UI */

/*
 * One bar across the top of the bookmarks page, in both states: idle, with the button
 * that starts a scrape, and running, saying plainly what is happening to your browser.
 *
 * Full width and at the top because a scrape takes over the tab and scrolls it for
 * minutes. A small control in a corner does not explain why the page is moving on its
 * own; something across the top does, and has room for the count and the way out.
 *
 * All of it lives in a shadow root: x.com's stylesheet is not going to leave a bare
 * <button> alone, and nothing here should leak out either.
 */

const HOST_ID = 'xbe-scrape-host';

/*
 * The dog: an eight frame gallop, 58x32 a frame, laid out as one horizontal strip and
 * inlined as a data URI. It is here rather than in a file because a content script
 * reaching its own packaged images means declaring web_accessible_resources, which
 * hands every page on x.com a url it can fetch — a lot of surface for 2KB of dog.
 */
const DOG_STRIP = 'data:image/png;base64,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';
const DOG_W = 58;
const DOG_H = 32;
const DOG_FRAMES = 8;

const CSS = `
  :host { all: initial; }

  .bar {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    z-index: 2147483000;
    display: flex;
    align-items: center;
    gap: 10px;
    height: 48px;
    padding: 0 16px;
    color: var(--ink);
    background: var(--ground);
    border-bottom: 1px solid var(--edge);
    box-shadow: 0 2px 16px rgba(0, 0, 0, 0.14);
    font: 500 13.5px/1 -apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif;
    animation: drop 220ms cubic-bezier(0.2, 0.8, 0.2, 1);
  }

  .count, .hint { color: var(--quiet); font-weight: 400; }
  /* Mono for the figure, as everywhere else — the bundled face is not available to a
     page on x.com, so this takes whatever the system has. */
  .count {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12.5px;
    font-variant-numeric: tabular-nums;
  }
  .hint { margin-left: auto; }

  button {
    flex: none;
    margin: 0;
    padding: 7px 14px;
    font: inherit;
    font-size: 12.5px;
    color: var(--ink);
    background: transparent;
    border: 1px solid var(--edge);
    border-radius: 9999px;
    cursor: pointer;
    transition: border-color 120ms ease, background 120ms ease;
  }
  button:hover { border-color: var(--ink); }
  button:focus-visible { outline: 2px solid #1d9bf0; outline-offset: 2px; }

  .dot {
    width: 7px;
    height: 7px;
    flex: none;
    border-radius: 50%;
    background: var(--quiet);
  }
  .is-running .dot { background: #1d9bf0; animation: pulse 1.4s ease-in-out infinite; }

  /* The dog gets its own stretch of bar, so it never runs through the text. */
  .track {
    position: relative;
    flex: 1;
    min-width: 80px;
    height: ${DOG_H}px;
    overflow: hidden;
  }
  .dog {
    position: absolute;
    bottom: 0;
    left: 0;
    width: ${DOG_W}px;
    height: ${DOG_H}px;
    background-image: url(${DOG_STRIP});
    background-repeat: no-repeat;
    /* Drawn at 1:1. Pixel art at any other scale is a smear or a lie. */
    background-size: ${DOG_W * DOG_FRAMES}px ${DOG_H}px;
    image-rendering: pixelated;
    animation: gallop 0.66s steps(${DOG_FRAMES}) infinite, lap 7s linear infinite;
  }

  @media (max-width: 720px) { .hint { display: none } .count { margin-left: auto } }
  @media (max-width: 520px) { .track { display: none } }

  @keyframes pulse { 0%, 100% { opacity: 1 } 50% { opacity: 0.3 } }
  @keyframes drop { from { transform: translateY(-100%) } to { transform: none } }
  @keyframes gallop { to { background-position: -${DOG_W * DOG_FRAMES}px 0 } }

  /*
   * Right to left, because that is the way the dog faces — sent the other way it
   * moonwalks.
   *
   * This animates 'left' rather than a transform on purpose: a percentage in
   * translateX resolves against the element's own width, so the dog would cover 58px
   * of a bar however wide the bar happened to be. A percentage in 'left' resolves
   * against the track, which is the thing it is meant to be running the length of.
   */
  @keyframes lap {
    from { left: 100% }
    to { left: -${DOG_W}px }
  }

  @media (prefers-reduced-motion: reduce) {
    .dot, .dog, .bar { animation: none }
    .dog { background-position: 0 0 }
  }
`;

const THEMES = {
  light: { ground: '#ffffff', ink: '#171717', quiet: '#9e9e9e', edge: '#e8e8e8' },
  dark: { ground: '#16181c', ink: '#e7e9ea', quiet: '#71767b', edge: '#2f3336' },
};

/** X ships three themes and does not say which is on, so read it off the page. */
function pageTheme() {
  const bg = getComputedStyle(document.body).backgroundColor || '';
  const [r, g, b] = (bg.match(/\d+/g) || ['255', '255', '255']).map(Number);
  return 0.299 * r + 0.587 * g + 0.114 * b < 128 ? THEMES.dark : THEMES.light;
}

let ui = null;

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

function mount() {
  const host = document.createElement('div');
  host.id = HOST_ID;
  const root = host.attachShadow({ mode: 'open' });

  // A constructed sheet rather than a <style> element: x.com sets a style-src policy,
  // and CSSOM is out of its reach where an injected tag might not be.
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(CSS);
  root.adoptedStyleSheets = [sheet];

  const bar = el('div', 'bar');
  const label = el('span', 'label');
  const count = el('span', 'count');
  const hint = el('span', 'hint');
  const action = el('button');
  action.type = 'button';
  action.addEventListener('click', () => (state.running ? halt() : runScrape()));

  const track = el('span', 'track');
  track.append(el('span', 'dog'));

  bar.append(el('span', 'dot'), label, count, track, hint, action);
  root.append(bar);
  document.body.append(host);

  ui = { host, bar, label, count, hint, action, track };
}

function render() {
  for (const [name, value] of Object.entries(pageTheme())) {
    ui.host.style.setProperty(`--${name}`, value);
  }

  const total = state.tweets.size;
  ui.bar.classList.toggle('is-running', state.running);
  ui.track.hidden = !state.running;

  if (state.running) {
    ui.label.textContent = 'Scraping your X bookmarks';
    ui.count.textContent = total ? `· ${total.toLocaleString()} collected` : '';
    ui.hint.textContent = 'Keep this tab in front. It scrolls on its own';
    ui.action.textContent = 'Stop';
    return;
  }

  ui.label.textContent = 'Dogear';
  ui.count.textContent = total ? `· ${total.toLocaleString()} saved` : '';
  ui.hint.textContent = '';
  ui.action.textContent = 'Scrape bookmarks';
}

/*
 * x.com is a single page app, so there is no load event to hang this off — leaving and
 * coming back to the bookmarks page is a URL change and nothing else. Polling the path
 * is a string compare a couple of times a second, which is cheaper than watching the
 * DOM of a timeline that rewrites itself constantly.
 */
function syncUI() {
  if (!document.body) return;

  if (!onBookmarksPage()) {
    if (ui) ui.host.remove();
    ui = null;
    return;
  }

  if (!ui || !ui.host.isConnected) mount();
  render();
}

setInterval(syncUI, 600);

/* --------------------------------------------------------------- messaging */

function halt() {
  state.running = false;
  state.status = `Stopped — ${state.tweets.size} bookmarks collected`;
  save();
}

chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
  if (msg.type === 'status') {
    respond({
      running: state.running,
      status: state.status,
      count: state.tweets.size,
      onPage: onBookmarksPage(),
    });
  } else if (msg.type === 'start') {
    if (!state.running) runScrape();
    respond({ ok: true });
  } else if (msg.type === 'stop') {
    halt();
    respond({ ok: true });
  } else if (msg.type === 'clear') {
    state.tweets.clear();
    state.status = 'Cleared';
    chrome.storage.local.remove(STORE_KEY);
    respond({ ok: true });
  }
  return true;
});
