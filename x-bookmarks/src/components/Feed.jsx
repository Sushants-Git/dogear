import { memo, useEffect, useMemo, useRef } from 'react'
import { Post } from './Post.jsx'
import { useProgressive } from '../lib/useProgressive.js'

/**
 * A plain list, drawn a page at a time (see useProgressive). Not virtualised:
 * virtualised cards cannot scroll into view or hold focus normally — both of which the
 * arrow keys need — and cards once drawn stay drawn.
 */
function FeedInner({ results, terms, activeId, previews, onSelect, onRemove, scrollRef, resetKey }) {
  const activeRef = useRef(null)
  const activeIndex = useMemo(() => results.findIndex((r) => r.id === activeId), [results, activeId])
  const [limit, sentinelRef] = useProgressive(results.length, resetKey, activeIndex)

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'nearest' })
  }, [activeId])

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
    <div className="feed" ref={scrollRef}>
      <div className="feed-inner">
        {results.slice(0, limit).map((row) => (
          <Post
            key={row.id}
            row={row}
            terms={terms}
            active={row.id === activeId}
            previews={previews}
            cardRef={row.id === activeId ? activeRef : null}
            onSelect={onSelect}
            onRemove={onRemove}
          />
        ))}
      </div>
      {limit < results.length && <div ref={sentinelRef} className="feed-sentinel" />}
    </div>
  )
}

export const Feed = memo(FeedInner)
