/** Composite translucent ancestor backgrounds over the browser canvas. */
export function isDarkBackground(element: Element): boolean {
  const view = element.ownerDocument.defaultView
  if (!view) return false
  const rgb = [0, 0, 0]
  let remaining = 1
  for (let el: Element | null = element; el && remaining > 0; el = el.parentElement) {
    const color = view.getComputedStyle(el).backgroundColor
    if (!color?.startsWith('rgb')) continue
    const [r, g, b, alpha = 1] = color.match(/[\d.]+/g)?.map(Number) ?? []
    if (b === undefined) continue
    rgb[0] += r * alpha * remaining
    rgb[1] += g * alpha * remaining
    rgb[2] += b * alpha * remaining
    remaining *= 1 - alpha
  }
  const [r, g, b] = rgb.map(channel => {
    const value = channel / 255 + remaining
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.35
}

export function createSurface(doc: Document, name: string, layer: number): ShadowRoot {
  const host = doc.createElement('div')
  host.dataset.read2meUi = name
  host.style.cssText = `all:initial;position:fixed;z-index:${layer};direction:ltr;`
  return host.attachShadow({ mode: 'open' })
}
