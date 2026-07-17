const NOTICE_ATTR = 'data-read2me-notice'
const NOTICE_MS = 4000

/** Show a short on-page notice; replaces any existing Read2Me notice. */
export function showNotice(message: string): void {
  document.querySelector(`[${NOTICE_ATTR}]`)?.remove()

  const el = document.createElement('div')
  el.setAttribute(NOTICE_ATTR, '')
  el.textContent = message
  el.setAttribute(
    'style',
    [
      'position:fixed',
      'bottom:24px',
      'left:50%',
      'transform:translateX(-50%)',
      'z-index:2147483647',
      'max-width:min(420px,calc(100vw - 32px))',
      'padding:10px 14px',
      'border-radius:8px',
      'background:#1a1a1a',
      'color:#f5f5f5',
      'font:13px/1.4 system-ui,sans-serif',
      'box-shadow:0 4px 16px rgba(0,0,0,.28)',
    ].join(';'),
  )
  document.documentElement.appendChild(el)

  window.setTimeout(() => {
    el.remove()
  }, NOTICE_MS)
}
