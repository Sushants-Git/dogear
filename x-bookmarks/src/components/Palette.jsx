import { useEffect, useState } from 'react'
import { load } from '../lib/imageCache.js'
import { paletteOf } from '../lib/palette.js'
import { CheckIcon } from './Icons.jsx'

/**
 * Swatches for one image or several. Click one to copy its hex; "Copy all" copies the
 * set, space-separated, which pastes cleanly into Figma, CSS or a note.
 */
export function Palette({ urls, onCopy, count = 6 }) {
  const [colours, setColours] = useState(null)
  const [copied, setCopied] = useState(null)
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(null), 1400)
    return () => clearTimeout(t)
  }, [copied])
  const copy = (text, what) => Promise.resolve(onCopy(text, what)).then(() => setCopied(what))
  const key = urls.join('|')

  useEffect(() => {
    let live = true
    setColours(null)
    Promise.all(urls.map((u) => load(u).catch(() => null)))
      .then((blobs) => paletteOf(blobs.filter(Boolean), count))
      .then((c) => live && setColours(c))
      .catch(() => live && setColours([]))
    return () => {
      live = false
    }
    // `key` stands in for `urls`, which is a fresh array on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, count])

  if (colours === null) {
    return (
      <span className="palette" aria-busy="true">
        {Array.from({ length: count }, (_, i) => (
          <span key={i} className="swatch swatch-blank" />
        ))}
      </span>
    )
  }
  if (!colours.length) return null

  return (
    <span className="palette">
      {colours.map((c) => (
        <button
          key={c}
          type="button"
          className={`swatch${copied === c ? ' is-copied' : ''}`}
          style={{ background: c }}
          data-tip={copied === c ? 'Copied' : c}
          aria-label={`Copy ${c}`}
          onClick={() => copy(c, c)}
        >
          {copied === c && <CheckIcon size={11} />}
        </button>
      ))}
      <button type="button" className="palette-all" onClick={() => copy(colours.join(' '), 'palette')}>
        {copied === 'palette' ? 'Copied' : 'Copy all'}
      </button>
    </span>
  )
}
