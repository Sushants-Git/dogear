// Shared timeline parsing in the isolated content-script world.
(() => {
function walkEntries(node, out, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 12) return;
  if (Array.isArray(node)) {
    for (const v of node) walkEntries(v, out, depth + 1);
    return;
  }
  // `entryId` in the old API, `entry_id` since X's Relay rebuild (Dec 2026).
  if (typeof (node.entryId ?? node.entry_id) === 'string' && node.content) {
    if (node.entryId === undefined) node.entryId = node.entry_id;
    if (node.sortIndex === undefined && node.sort_index !== undefined) node.sortIndex = node.sort_index;
    out.push(node);
    return; // entry contents are handled by findTweetResult
  }
  for (const k in node) walkEntries(node[k], out, depth + 1);
}

// First `tweet_results.result` found inside an entry is the bookmarked post;
// anything deeper (quoted/retweeted posts) hangs off that one.
function findTweetResult(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 10) return null;
  if (node.tweet_results && node.tweet_results.result) return node.tweet_results.result;
  if (Array.isArray(node)) {
    for (const v of node) {
      const hit = findTweetResult(v, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  for (const k in node) {
    const hit = findTweetResult(node[k], depth + 1);
    if (hit) return hit;
  }
  return null;
}

function normalize(result, sortIndex = null) {
  let t = result;
  if (t.__typename === 'TweetWithVisibilityResults' && t.tweet) t = t.tweet;
  /*
   * Since X's Relay rebuild (Dec 2026) `legacy` is a stub: text and date moved to
   * `details`, counts to `counts`, media to `media_entities2`, links to `url_entities`.
   * Read the new places first and fall back to the old ones.
   */
  const legacy = t.legacy || {};
  const details = t.details || {};
  const counts = t.counts || {};
  if (!t.legacy && !t.details) return null;

  const id = t.rest_id || legacy.id_str;
  if (!id) return null;

  const user = (t.core && t.core.user_results && t.core.user_results.result) || {};
  const uLegacy = user.legacy || {};
  const uCore = user.core || {};
  const screenName = uCore.screen_name || uLegacy.screen_name || 'i';
  const name = uCore.name || uLegacy.name || '';

  /*
   * X hands back the 48px `_normal` crop of an avatar. The same path serves bigger
   * ones, so ask for 400x400: at any size worth showing, the small one is visibly soft
   * on a retina screen. The suffix is swapped rather than stripped — the bare path is
   * the original upload, which can be several megabytes.
   */
  const avatarRaw =
    (user.avatar && user.avatar.image_url) || uLegacy.profile_image_url_https || null;
  const avatar = avatarRaw ? avatarRaw.replace(/_normal(\.[a-z]+)$/i, '_400x400$1') : null;

  // Long posts live under note_tweet; legacy.full_text is truncated for those.
  const note =
    t.note_tweet &&
    t.note_tweet.note_tweet_results &&
    t.note_tweet.note_tweet_results.result;
  const text = (note && note.text) || details.full_text || legacy.full_text || '';

  const createdAt = typeof details.created_at_ms === 'number'
    ? new Date(details.created_at_ms).toISOString()
    : legacy.created_at || null;

  const mediaList = (Array.isArray(t.media_entities2) && t.media_entities2.length && t.media_entities2) ||
    (legacy.extended_entities && legacy.extended_entities.media) ||
    (legacy.entities && legacy.entities.media && legacy.entities.media.some((m) => m.media_url_https) && legacy.entities.media) ||
    [];
  const media = mediaList.map((m) => {
    let src = m.media_url_https;
    const variants = (m.video_info && m.video_info.variants) || m.variants ||
      (m.media_info && m.media_info.variants);
    if (Array.isArray(variants)) {
      const best = variants
        .filter((v) => (v.content_type || v.contentType) === 'video/mp4')
        .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
      if (best) src = best.url;
    }
    return {
      type: m.type, url: src,
      alt: m.ext_alt_text || m.alt_text || '',
      width: m.original_info?.width ?? null,
      height: m.original_info?.height ?? null,
      poster: m.type !== 'photo' ? m.media_url_https : null,
    };
  });

  const links = ((Array.isArray(t.url_entities) && t.url_entities) || (legacy.entities && legacy.entities.urls) || [])
    .map((u) => u.expanded_url)
    .filter(Boolean);

  const quotedRef = t.quoted_status_result || t.quoted_tweet_results || t.quoted_post_results;
  const quoted = quotedRef && quotedRef.result;

  return {
    id,
    // X's own position key for this entry. The bookmark timeline is ordered by when
    // you bookmarked, not when the post was written, and this is the only thing in
    // the response that carries that order -- nothing on the post itself does.
    sort_index: sortIndex,
    url: `https://x.com/${screenName}/status/${id}`,
    author: screenName,
    author_name: name,
    avatar,
    created_at: createdAt,
    text,
    lang: legacy.lang || details.lang || null,
    replies: counts.reply_count ?? legacy.reply_count ?? null,
    reposts: counts.retweet_count ?? legacy.retweet_count ?? null,
    likes: counts.favorite_count ?? legacy.favorite_count ?? null,
    quotes: counts.quote_count ?? legacy.quote_count ?? null,
    bookmarks: counts.bookmark_count ?? legacy.bookmark_count ?? null,
    media,
    links,
    is_quote: !!quoted,
    quoted_url: quoted ? (normalize(quoted) || {}).url || null : null,
    scraped_at: new Date().toISOString(),
  };
}

globalThis.XBEPosts = { walkEntries, findTweetResult, normalize };
})();
