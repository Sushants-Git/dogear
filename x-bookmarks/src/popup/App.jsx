import { useEffect, useState } from 'react'
import { loadRows, onRowsChanged } from '../lib/store.js'
import { exportRows } from '../lib/export.js'
import { scrapeNow, scrapeStatus, stopScrape } from '../lib/browser.js'
import { BookmarkIcon, StopIcon, XIcon } from '../components/Icons.jsx'

/**
 * Two jobs: get to the library, and fill it. Until there is something in the library,
 * filling it is the main button; after that, reading it is.
 */
export function App() {
  const [rows, setRows] = useState([])
  const [status, setStatus] = useState(null)

  useEffect(() => {
    loadRows().then(setRows)
    return onRowsChanged(setRows)
  }, [])

  useEffect(() => {
    const tick = () => scrapeStatus().then(setStatus)
    tick()
    const timer = setInterval(tick, 700)
    return () => clearInterval(timer)
  }, [])

  const openLibrary = () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('viewer.html') })
    window.close()
  }

  const running = Boolean(status?.running)
  const empty = rows.length === 0

  const library = (
    <button
      type="button"
      className={empty ? 'btn-quiet popup-wide' : 'btn popup-wide'}
      onClick={openLibrary}
    >
      <BookmarkIcon size={15} />
      Open library
    </button>
  )

  const scrape = running ? (
    <button type="button" className="btn-quiet popup-wide" onClick={stopScrape}>
      <StopIcon size={15} />
      Stop scraping
    </button>
  ) : (
    <button
      type="button"
      className={empty ? 'btn popup-wide' : 'btn-quiet popup-wide'}
      onClick={scrapeNow}
      title="Opens your bookmarks on X and collects them. New ones are added; nothing is lost."
    >
      <XIcon size={14} />
      {empty ? 'Scrape bookmarks' : 'Scrape new bookmarks'}
    </button>
  )

  return (
    <div className="popup">
      <div className="popup-count">
        <span className="popup-number">{rows.length.toLocaleString()}</span>
        <span className="popup-label">{rows.length === 1 ? 'bookmark' : 'bookmarks'}</span>
        {running && <span className="popup-live" title="Scraping" />}
      </div>

      {running ? (
        <p className="popup-status" role="status">
          {status.status}
          <span className="popup-hint">Keep the X tab in front while it runs.</span>
        </p>
      ) : (
        empty && (
          <p className="popup-status">
            Nothing here yet. Scraping opens your bookmarks on X and copies them into this browser.
          </p>
        )
      )}

      {empty ? (
        <>
          {scrape}
          {library}
        </>
      ) : (
        <>
          {library}
          {scrape}
        </>
      )}

      {!empty && (
        <div className="popup-exports">
          <span className="popup-exports-label">Export</span>
          {['json', 'csv', 'md'].map((format) => (
            <button key={format} type="button" className="popup-export" onClick={() => exportRows(rows, format)}>
              {format.toUpperCase()}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
