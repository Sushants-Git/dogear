import { useEffect } from 'react'
import { useCachedSrc } from '../lib/imageCache.js'

/** An <img> served from the image cache (see imageCache.js); otherwise a plain <img>. */
export function CachedImg({ src, alt = '', ...rest }) {
  const [ref, cached] = useCachedSrc(src)
  return <img ref={ref} src={cached} alt={alt} decoding="async" {...rest} />
}

/** A <video> whose poster comes from the image cache. The video itself streams as usual. */
export function CachedVideo({ poster, ref, onPosterReady, ...rest }) {
  const [watchRef, cachedPoster] = useCachedSrc(poster)
  useEffect(() => {
    if (cachedPoster || !poster) onPosterReady?.()
  }, [cachedPoster, poster, onPosterReady])
  const both = (el) => {
    watchRef.current = el
    if (typeof ref === 'function') ref(el)
    else if (ref) ref.current = el
  }
  return <video ref={both} poster={cachedPoster} {...rest} />
}
