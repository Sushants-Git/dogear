import { useEffect, useRef, useState } from 'react'
import { CheckIcon, CloseIcon, CopyIcon, ExternalIcon } from './Icons.jsx'
import { CachedImg, CachedVideo } from './CachedImg.jsx'
import { Palette } from './Palette.jsx'
import { copyImage } from '../lib/imageActions.js'
import { copyText } from '../lib/browser.js'
import { openUrl } from '../lib/browser.js'
import { stripTrailingLinks } from '../lib/format.js'

/**
 * X serves a downsized image unless asked otherwise. `name=large` is the biggest size
 * it reliably serves for every photo; other hosts are left alone.
 */
export function fullSize(url) {
  try {
    const u = new URL(url)
    if (u.hostname !== 'pbs.twimg.com') return url
    u.searchParams.set('name', 'large')
    return u.toString()
  } catch {
    return url
  }
}

/** One photo or video, as large as the window allows. ← → step, Esc or a click outside closes. */
export function Lightbox({ items, start, onClose, onNotice }) {
  const [at, setAt] = useState(Math.max(0, start))
  const item = items[at]
  const copyPictureRef = useRef(null)
  // The sharp copy fades in over the thumbnail already on screen; if X will not serve
  // the large size, the thumbnail simply stays.
  const [sharp, setSharp] = useState(false)
  const [copied, setCopied] = useState(false)
  useEffect(() => setSharp(false), [at])
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1400)
    return () => clearTimeout(t)
  }, [copied])

  useEffect(() => {
    const onKey = (e) => {
      // Enter and Space close it again, like Quick Look; O goes to the post.
      if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') onClose()
      else if (e.key === 'ArrowRight') setAt((i) => Math.min(items.length - 1, i + 1))
      else if (e.key === 'ArrowLeft') setAt((i) => Math.max(0, i - 1))
      else if (e.key === 'o') openUrl(items[at].row.url)
      else if (e.key === 'c' && (e.metaKey || e.ctrlKey) && !window.getSelection()?.toString()) copyPictureRef.current?.()
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [items, at, onClose])

  /*
   * Nothing behind it should scroll while it is open. Not by hiding overflow: that
   * takes the scrollbar away, Chrome does not keep its gutter, and the centred board
   * slides sideways by half a scrollbar. Wheel, touch and the scrolling keys are
   * stopped instead, so the scrollbar stays put and so does everything under it.
   */
  useEffect(() => {
    const stop = (e) => e.preventDefault()
    const keys = new Set(['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown'])
    const onKey = (e) => keys.has(e.key) && e.preventDefault()
    window.addEventListener('wheel', stop, { passive: false })
    window.addEventListener('touchmove', stop, { passive: false })
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('wheel', stop)
      window.removeEventListener('touchmove', stop)
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  if (!item) return null
  const { row, media } = item
  const text = stripTrailingLinks(row.text)
  const isPhoto = media.type === 'photo'
  const still = isPhoto ? fullSize(media.url) : media.poster

  const copyPicture = () =>
    copyImage(sharp || !isPhoto ? still : media.url).then(
      () => setCopied(true),
      () => onNotice('Could not copy that image.')
    )
  // The swatches show their own "Copied"; no toast needed.
  const copyColour = (text) => copyText(text)

  copyPictureRef.current = still ? copyPicture : null

  return (
    <div className="lightbox" role="dialog" aria-modal="true" onClick={onClose}>
      {/* A fixed box the size of the window: whatever loads, and whenever, nothing
          around it moves. */}
      <div className="lightbox-stage">
        {isPhoto ? (
          <>
            <CachedImg key={media.url} src={media.url} alt="" draggable={false} />
            <CachedImg
              key={still}
              src={still}
              alt={media.alt || ''}
              draggable={false}
              className={sharp ? 'is-sharp' : 'is-loading'}
              onLoad={() => setSharp(true)}
            />
          </>
        ) : (
          <CachedVideo
            key={media.url}
            src={media.url}
            poster={media.poster || undefined}
            controls
            autoPlay
            loop
            playsInline
            onClick={(e) => e.stopPropagation()}
          />
        )}
      </div>

      <div className="lightbox-bar" onClick={(e) => e.stopPropagation()}>
        <div className="lightbox-line">
          <span className="lightbox-who">
            <strong>{row.author_name || `@${row.author}`}</strong> @{row.author}
          </span>
          {text && <span className="lightbox-text">{text}</span>}
        </div>
        <div className="lightbox-line">
          {still && <Palette urls={[still]} onCopy={copyColour} />}
          <span className="lightbox-actions">
            {items.length > 1 && (
              <span className="lightbox-count">
                {at + 1} / {items.length}
              </span>
            )}
            {still && (
              <button type="button" className="lightbox-btn" onClick={copyPicture} data-tip="⌘C">
                {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
                {copied ? 'Copied' : 'Copy image'}
              </button>
            )}
            <button type="button" className="lightbox-btn" onClick={() => openUrl(row.url)} data-tip="O">
              Open on X
              <ExternalIcon size={12} />
            </button>
          </span>
        </div>
      </div>

      <button type="button" className="lightbox-close" onClick={onClose} aria-label="Close" data-tip="Esc">
        <CloseIcon size={16} />
      </button>
    </div>
  )
}
