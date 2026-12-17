import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CheckIcon, ExternalIcon, PlayIcon } from './Icons.jsx'
import { CachedImg, CachedVideo } from './CachedImg.jsx'
import { openUrl } from '../lib/browser.js'
import { useProgressive } from '../lib/useProgressive.js'
import { layout, ratioOf, useColumns } from '../lib/masonry.js'

const MIN_COLUMN = 220
const GAP = 10
const RETRIES = 2

const Tile = memo(function Tile({ tile, active, picked, onSelect, ctl }) {
  const { row, media } = tile
  const [dead, setDead] = useState(false)
  const [loaded, setLoaded] = useState(false)
  // A failed image gets a couple more goes before its tile is dropped: on a flaky
  // connection most failures are the network, not the image.
  const [attempt, setAttempt] = useState(0)
  const videoRef = useRef(null)
  const isVideo = media.type !== 'photo'
  const onLoad = useCallback(() => setLoaded(true), [])

  const onError = () => {
    if (attempt >= RETRIES) return setDead(true)
    setTimeout(() => setAttempt((n) => n + 1), 1000 * (attempt + 1))
  }

  if (dead) return null

  // Videos sit still until you point at one, then play muted — a board full of
  // autoplaying clips is both noise and a lot of bandwidth.
  const play = () => videoRef.current?.play().catch(() => {})
  const pause = () => videoRef.current?.pause()

  return (
    <figure
      data-nav={tile.key}
      data-order={tile.order}
      className={`tile${active ? ' is-active' : ''}${picked ? ' is-picked' : ''}${loaded ? '' : ' is-loading'}`}
      style={{ aspectRatio: `1 / ${ratioOf(media)}` }}
      onPointerDown={(e) => {
        onSelect(tile.key)
        ctl.down(e, tile, picked)
      }}
      onPointerEnter={(e) => {
        ctl.over(tile)
        if (isVideo && e.pointerType === 'mouse') play()
      }}
      onPointerLeave={isVideo ? pause : undefined}
      onClick={() => ctl.click(tile)}
      // On a Mac, Ctrl-click is a right click. Here it picks, so no menu on top of it.
      onContextMenu={(e) => e.ctrlKey && e.preventDefault()}
    >
      {isVideo ? (
        <CachedVideo
          key={attempt}
          ref={videoRef}
          onPosterReady={onLoad}
          src={media.url}
          poster={media.poster || undefined}
          preload={media.poster ? 'none' : 'metadata'}
          muted
          loop
          playsInline
          onError={onError}
        />
      ) : (
        <CachedImg
          key={attempt}
          src={media.url}
          alt={media.alt || ''}
          draggable={false}
          onLoad={onLoad}
          onError={onError}
        />
      )}

      <span className="tile-check" data-check aria-hidden="true">
        <CheckIcon size={12} />
      </span>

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
          onPointerDown={(e) => e.stopPropagation()}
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

/**
 * Picking, built for speed:
 * - drag a box from anywhere on the board, tile or gap, to pick everything it touches
 * - the circle, or ⌘/Ctrl-click, picks one tile; drag on from there to paint more
 * - Shift-click picks the whole run from the last tile you picked
 * - once anything is picked, a plain click picks too
 * A plain click with nothing picked opens the image large.
 */
function usePicking(tiles, picked, onPick, onEnlarge) {
  const latest = useRef({})
  latest.current = { tiles, picked, onPick, onEnlarge }
  const paint = useRef(null) // { on } while painting from a circle
  const anchor = useRef(null)
  const swallowClick = useRef(false)

  // The click that ends a drag lands wherever the pointer was let go, often not on a
  // tile at all, so it is not left armed to swallow your next real click.
  const disarmSoon = () => setTimeout(() => (swallowClick.current = false), 0)

  useEffect(() => {
    const up = () => {
      if (paint.current) disarmSoon()
      paint.current = null
    }
    window.addEventListener('pointerup', up)
    return () => window.removeEventListener('pointerup', up)
  }, [])

  return useMemo(
    () => ({
      /** On a tile. Handles the circle, ⌘ and Shift; anything else falls to `boardDown`. */
      down(e, tile, isPicked) {
        if (e.button !== 0) return
        const { tiles, onPick } = latest.current
        const onCircle = e.target.closest('[data-check]')
        if (!(onCircle || e.metaKey || e.ctrlKey || e.shiftKey)) return
        e.preventDefault() // also tells boardDown this press is taken
        swallowClick.current = true

        if (e.shiftKey && anchor.current) {
          const from = tiles.find((t) => t.key === anchor.current)?.order ?? tile.order
          const [lo, hi] = from < tile.order ? [from, tile.order] : [tile.order, from]
          onPick(tiles.filter((t) => t.order >= lo && t.order <= hi).map((t) => t.key), true)
          disarmSoon()
        } else {
          const on = !isPicked
          onPick([tile.key], on)
          paint.current = { on }
        }
        anchor.current = tile.key
      },

      over(tile) {
        if (!paint.current) return
        latest.current.onPick([tile.key], paint.current.on)
        anchor.current = tile.key
      },

      click(tile) {
        if (swallowClick.current) {
          swallowClick.current = false
          return
        }
        const { tiles, picked, onPick, onEnlarge } = latest.current
        anchor.current = tile.key
        if (picked.size) onPick([tile.key])
        else onEnlarge({ items: tiles, at: tiles.findIndex((t) => t.key === tile.key) })
      },

      /**
       * The selection box. Nothing happens until the pointer has moved a few pixels, so
       * a click is still a click. The box is drawn in page coordinates and the page
       * scrolls when you hold near the top or bottom edge, so a pick can run past one
       * screenful. What you had picked before the drag stays picked.
       */
      boardDown(e) {
        if (e.button !== 0 || e.defaultPrevented || e.pointerType === 'touch') return
        if (e.target.closest('button, a, video[controls]')) return
        e.preventDefault() // no text selection or native image drag

        const { onPick, picked } = latest.current
        const before = new Set(picked)
        const start = { x: e.clientX + scrollX, y: e.clientY + scrollY }
        let pointer = { x: e.clientX, y: e.clientY }
        let added = new Set()
        let box = null
        let frame = 0

        const update = () => {
          const x = pointer.x + scrollX
          const y = pointer.y + scrollY
          const l = Math.min(start.x, x)
          const t = Math.min(start.y, y)
          const r = Math.max(start.x, x)
          const b = Math.max(start.y, y)
          Object.assign(box.style, { left: `${l}px`, top: `${t}px`, width: `${r - l}px`, height: `${b - t}px` })

          const hits = new Set()
          for (const el of document.querySelectorAll('.tile[data-nav]')) {
            const rc = el.getBoundingClientRect()
            const top = rc.top + scrollY
            const left = rc.left + scrollX
            if (left < r && left + rc.width > l && top < b && top + rc.height > t) hits.add(el.dataset.nav)
          }
          const now = new Set([...hits].filter((k) => !before.has(k)))
          const on = [...now].filter((k) => !added.has(k))
          const off = [...added].filter((k) => !now.has(k))
          if (on.length) onPick(on, true)
          if (off.length) onPick(off, false)
          added = now
        }

        const tick = () => {
          const top = (document.querySelector('.top')?.getBoundingClientRect().bottom ?? 0) + 40
          const bottom = window.innerHeight - 40
          if (pointer.y < top) window.scrollBy(0, -Math.min(28, (top - pointer.y) / 2 + 4))
          else if (pointer.y > bottom) window.scrollBy(0, Math.min(28, (pointer.y - bottom) / 2 + 4))
          update()
          frame = requestAnimationFrame(tick)
        }

        // A click on bare board — a gap, the margins, the space below — lets go of
        // everything picked, the way a click on the desktop deselects files.
        const onBare = !e.target.closest('.tile')

        const move = (ev) => {
          pointer = { x: ev.clientX, y: ev.clientY }
          if (!box && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) > 6) {
            box = document.createElement('div')
            box.className = 'marquee'
            document.body.append(box)
            document.documentElement.classList.add('is-marquee')
            swallowClick.current = true
            frame = requestAnimationFrame(tick)
          }
        }

        const up = () => {
          window.removeEventListener('pointermove', move)
          cancelAnimationFrame(frame)
          if (box) {
            // Hits are counted once a frame; a quick drag can end before the first one,
            // so count where it ended before taking the box away.
            update()
            box.remove()
            document.documentElement.classList.remove('is-marquee')
            disarmSoon()
          } else if (onBare && latest.current.picked.size) {
            latest.current.onPick([...latest.current.picked], false)
          }
        }

        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', up, { once: true })
      },
    }),
    []
  )
}

/** Every photo and video in the results, flattened: a post with four images is four tiles. */
export function tilesOf(rows) {
  return rows.flatMap((row) => row.media.map((media, index) => ({ key: `${row.id}:${index}`, row, media, index })))
}

/** Every photo and video in the results, as a board. */
function MediaBoardInner({ results, activeKey, picked, onSelect, onEnlarge, onPick, resetKey }) {
  const [boardRef, { columns }] = useColumns(MIN_COLUMN, GAP)
  const activeIndex = useMemo(
    () => results.findIndex((r) => activeKey?.startsWith(`${r.id}:`)),
    [results, activeKey]
  )
  const [limit, sentinelRef] = useProgressive(results.length, resetKey, activeIndex)

  const tiles = useMemo(() => tilesOf(results.slice(0, limit)).map((t, order) => ({ ...t, order })), [results, limit])
  const cols = useMemo(() => layout(tiles, columns, (t) => ratioOf(t.media)), [tiles, columns])
  const picking = picked.size > 0
  // Enlarging opens on the board's own order, so ← and → walk every tile drawn.
  const ctl = usePicking(tiles, picked, onPick, onEnlarge)

  if (results.length === 0) {
    return (
      <div className="feed-empty">
        <p>No photos or videos match that.</p>
      </div>
    )
  }

  return (
    <div className="feed" onPointerDown={ctl.boardDown}>
      <div className={`board${picking ? ' is-picking' : ''}`} ref={boardRef}>
        {cols.map((col, c) => (
          <div key={c} className="board-col">
            {col.items.map((tile) => (
              <Tile
                key={tile.key}
                tile={tile}
                active={tile.key === activeKey}
                picked={picked.has(tile.key)}
                onSelect={onSelect}
                ctl={ctl}
              />
            ))}
          </div>
        ))}
      </div>
      {limit < results.length && <div ref={sentinelRef} className="feed-sentinel" />}
    </div>
  )
}

export const MediaBoard = memo(MediaBoardInner)
