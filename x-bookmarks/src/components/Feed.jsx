import { memo, useMemo } from 'react'
import { Post } from './Post.jsx'
import { useProgressive } from '../lib/useProgressive.js'
import { layout, ratioOf, useColumns } from '../lib/masonry.js'

const MIN_COLUMN = 330
const GAP = 14

/**
 * Roughly how tall a card will be, in px, for placing it in a column. It only has to
 * be close: an error shows up as columns ending a little unevenly, never as overlap,
 * because the browser still lays out each column for real.
 */
function estimateHeight(row, width) {
  const inner = width - 34
  const perLine = Math.max(20, inner / 7.4)
  const lines = row.text
    .split('\n')
    .reduce((n, para) => n + Math.max(1, Math.ceil(para.length / perLine)), 0)
  let h = 110 + Math.min(lines, 10) * 22 // head, footer, body clamped at ten lines

  if (row.media.length === 1) h += 12 + Math.min(280, inner * ratioOf(row.media[0]))
  else if (row.media.length > 1) h += 12 + (row.media.length > 2 ? 400 : 200)
  h += row.links.length * 70
  if (row.quoted_url) h += 30
  return h
}

/**
 * A plain list, drawn a page at a time (see useProgressive). Not virtualised:
 * virtualised cards cannot scroll into view or hold focus normally — both of which the
 * arrow keys need — and cards once drawn stay drawn.
 */
function FeedInner({ results, terms, activeKey, previews, onSelect, onRemove, onEnlarge, resetKey }) {
  const activeIndex = useMemo(() => results.findIndex((r) => r.id === activeKey), [results, activeKey])
  const [limit, sentinelRef] = useProgressive(results.length, resetKey, activeIndex)
  const [boardRef, { columns, width }] = useColumns(MIN_COLUMN, GAP)
  const cols = useMemo(
    () =>
      layout(
        results.slice(0, limit).map((row, order) => ({ row, order })),
        columns,
        ({ row }) => estimateHeight(row, width)
      ),
    [results, limit, columns, width]
  )

  if (results.length === 0) {
    return (
      <div className="feed-empty">
        <p>Nothing matches that.</p>
        <p className="hint">
          Try <code>from:swyx</code>, <code>has:media</code>, <code>after:2024-01-01</code>,
          or <code>"an exact phrase"</code>.
        </p>
      </div>
    )
  }

  return (
    <div className="feed">
      <div className="feed-inner" ref={boardRef}>
        {cols.map((col, c) => (
          <div key={c} className="feed-col">
            {col.items.map(({ row, order }) => (
              <Post
                key={row.id}
                row={row}
                order={order}
                terms={terms}
                active={row.id === activeKey}
                previews={previews}
                onSelect={onSelect}
                onRemove={onRemove}
                onEnlarge={onEnlarge}
              />
            ))}
          </div>
        ))}
      </div>
      {limit < results.length && <div ref={sentinelRef} className="feed-sentinel" />}
    </div>
  )
}

export const Feed = memo(FeedInner)
