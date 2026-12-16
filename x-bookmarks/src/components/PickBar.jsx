import { useEffect, useState } from 'react'
import { CheckIcon, CloseIcon, CopyIcon, DownloadIcon } from './Icons.jsx'
import { Palette } from './Palette.jsx'

/**
 * What you can do with several images at once. It floats at the bottom rather than
 * pushing the board down, so picking a tile never moves the tile you just picked.
 * Its buttons report on themselves ("Copied", "Saving…") instead of a toast, which
 * would land in the same spot and cover the bar.
 */
export function PickBar({ tiles, onCopy, onDownload, onCopyColour, onClear }) {
  const [done, setDone] = useState(null) // 'copy' | 'save' | 'failed'
  useEffect(() => {
    if (!done) return
    const t = setTimeout(() => setDone(null), 1600)
    return () => clearTimeout(t)
  }, [done])

  const stills = tiles.map((t) => (t.media.type === 'photo' ? t.media.url : t.media.poster)).filter(Boolean)
  const run = (what, fn) => () =>
    Promise.resolve(fn()).then(
      () => setDone(what),
      () => setDone('failed')
    )

  return (
    <div className="pickbar" role="toolbar" aria-label="Selected images">
      <span className="pickbar-count">{tiles.length} selected</span>
      {stills.length > 0 && <Palette urls={stills.slice(0, 24)} onCopy={onCopyColour} />}
      <span className="pickbar-actions">
        <button
          type="button"
          className="pickbar-btn"
          onClick={run('copy', onCopy)}
          data-tip="⌘C · pastes as images in Docs, Notion, Figma"
        >
          {done === 'copy' ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
          {done === 'copy' ? 'Copied' : done === 'failed' ? 'Failed' : 'Copy'}
        </button>
        <button type="button" className="pickbar-btn" onClick={run('save', onDownload)}>
          {done === 'save' ? <CheckIcon size={13} /> : <DownloadIcon size={13} />}
          {done === 'save' ? 'Saved' : 'Download'}
        </button>
        <button type="button" className="pickbar-close" onClick={onClear} aria-label="Clear selection" data-tip="Esc">
          <CloseIcon size={13} />
        </button>
      </span>
    </div>
  )
}
