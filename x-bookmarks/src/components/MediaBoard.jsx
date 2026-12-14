import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { ExternalIcon, PlayIcon } from './Icons.jsx'
import { openUrl } from '../lib/browser.js'
import { useProgressive } from '../lib/useProgressive.js'

const MIN_COLUMN = 220
const GAP = 10

/** Columns that fit the board's width; one observer for the whole board. */
function useColumns(ref) {
  const [columns, setColumns] = useState(3)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width
      setColumns(Math.max(1, Math.floor((width + GAP) / (MIN_COLUMN + GAP))))
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
  return columns
}

/**
 * Masonry by hand: each tile drops into the shortest column, using the size X reported
 * for the media. Unlike CSS columns, drawing more tiles only adds to the bottom — the
 * ones you are looking at never jump. Rows scraped before sizes were kept count as
 * square, which is a guess but a stable one.
 */
function layout(tiles, columns) {
  const cols = Array.from({ length: columns }, () => ({ height: 0, tiles: [] }))
  for (const tile of tiles) {
    const { width, height } = tile.media
    const ratio = width && height ? Math.min(2.5, Math.max(0.4, height / width)) : 1
    const shortest = cols.reduce((a, b) => (b.height < a.height ? b : a))
    shortest.tiles.push({ ...tile, ratio })
    shortest.height += ratio
  }
  return cols
}

const Tile = memo(function Tile({ tile, active, onSelect }) {
  const { row, media, ratio } = tile
  const [dead, setDead] = useState(false)
  const videoRef = useRef(null)
  const isVideo = media.type !== 'photo'

  if (dead) return null

  // Videos sit still until you point at one, then play muted — a board full of
  // autoplaying clips is both noise and a lot of bandwidth.
  const play = () => videoRef.current?.play().catch(() => {})
  const pause = () => videoRef.current?.pause()

  return (
    <figure
      className={`tile${active ? ' is-active' : ''}`}
      style={{ aspectRatio: `1 / ${ratio}` }}
      onMouseDown={() => onSelect(row.id)}
      onMouseEnter={isVideo ? play : undefined}
      onMouseLeave={isVideo ? pause : undefined}
      onDoubleClick={() => openUrl(row.url)}
    >
      {isVideo ? (
        <video
          ref={videoRef}
          src={media.url}
          poster={media.poster || undefined}
          preload={media.poster ? 'none' : 'metadata'}
          muted
          loop
          playsInline
          onError={() => setDead(true)}
        />
      ) : (
        <img src={media.url} alt={media.alt || ''} loading="lazy" decoding="async" onError={() => setDead(true)} />
      )}

      {isVideo && (
        <span className="tile-badge">
          <PlayIcon size={12} />
        </span>
      )}

      <figcaption className="tile-caption">
        <span className="tile-who">@{row.author}</span>
        <button
          type="button"
          className="tile-open"
          title={row.url}
          onClick={(e) => {
            e.stopPropagation()
            openUrl(row.url)
          }}
        >
          Open
          <ExternalIcon size={12} />
        </button>
      </figcaption>
    </figure>
  )
})

/** Every photo and video in the results, as a board. A post with four images is four tiles. */
function MediaBoardInner({ results, activeId, onSelect, resetKey }) {
  const boardRef = useRef(null)
  const columns = useColumns(boardRef)
  const activeIndex = useMemo(() => results.findIndex((r) => r.id === activeId), [results, activeId])
  const [limit, sentinelRef] = useProgressive(results.length, resetKey, activeIndex)

  const cols = useMemo(() => {
    const tiles = results
      .slice(0, limit)
      .flatMap((row) => row.media.map((media, i) => ({ key: `${row.id}:${i}`, row, media })))
    return layout(tiles, columns)
  }, [results, limit, columns])

  // Keep the selected post in view as the arrow keys move it.
  useEffect(() => {
    boardRef.current?.querySelector('.tile.is-active')?.scrollIntoView({ block: 'nearest' })
  }, [activeId])

  if (results.length === 0) {
    return (
      <div className="feed-empty">
        <p>No photos or videos match that.</p>
      </div>
    )
  }

  return (
    <div className="feed">
      <div className="board" ref={boardRef}>
        {cols.map((col, c) => (
          <div key={c} className="board-col">
            {col.tiles.map((tile) => (
              <Tile key={tile.key} tile={tile} active={tile.row.id === activeId} onSelect={onSelect} />
            ))}
          </div>
        ))}
      </div>
      {limit < results.length && <div ref={sentinelRef} className="feed-sentinel" />}
    </div>
  )
}

export const MediaBoard = memo(MediaBoardInner)
