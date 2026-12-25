import fontUrl from '@fontsource/barlow/files/barlow-latin-600-normal.woff2?url'

/**
 * The single caption renderer. The live preview and the exporter both call drawCaption
 * at the video's native resolution, so what you see is exactly what gets burned in.
 */
export type CaptionStyle = {
  /** Text height as a percentage of the video's shorter side. */
  size: number
  /** Distance of the caption's bottom edge from the bottom, as a percentage of height. */
  offset: number
  color: string
  background: 'box' | 'outline'
}

export const DEFAULT_STYLE: CaptionStyle = { size: 5.5, offset: 6, color: '#ffffff', background: 'box' }

const FAMILY = 'Subline Caption'
type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

/** Registers the caption font in the current scope; works in both windows and workers. */
export async function loadCaptionFont() {
  const face = await new FontFace(FAMILY, `url(${new URL(fontUrl, self.location.href).href})`).load()
  const fonts = (self as unknown as { fonts?: FontFaceSet }).fonts ?? document.fonts
  fonts.add(face)
}

function wrapLine(ctx: Context, text: string, maxWidth: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const candidate = line ? `${line} ${word}` : word
    if (line && ctx.measureText(candidate).width > maxWidth) {
      lines.push(line)
      line = word
    } else {
      line = candidate
    }
  }
  if (line) lines.push(line)
  return lines
}

/** Wraps to the fewest lines, then narrows the measure so the lines come out balanced. */
function wrapBalanced(ctx: Context, text: string, maxWidth: number): string[] {
  const lines = wrapLine(ctx, text, maxWidth)
  if (lines.length < 2) return lines
  let low = maxWidth / 2
  let high = maxWidth
  for (let i = 0; i < 7; i++) {
    const mid = (low + high) / 2
    if (wrapLine(ctx, text, mid).length > lines.length) low = mid
    else high = mid
  }
  return wrapLine(ctx, text, high)
}

export function drawCaption(ctx: Context, width: number, height: number, text: string, style: CaptionStyle) {
  if (!text.trim()) return
  const size = (Math.min(width, height) * style.size) / 100
  const lineHeight = size * 1.28
  ctx.save()
  ctx.font = `600 ${size}px "${FAMILY}", sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.lineJoin = 'round'

  const lines = text.split('\n').flatMap((l) => wrapBalanced(ctx, l, width * 0.86))
  const padX = size * 0.4
  const padY = size * 0.16
  const bottom = height - (height * style.offset) / 100 - padY
  const top = bottom - lines.length * lineHeight

  if (style.background === 'box') {
    const widest = Math.max(...lines.map((l) => ctx.measureText(l).width))
    ctx.fillStyle = 'rgba(0, 0, 0, 0.72)'
    ctx.beginPath()
    ctx.roundRect((width - widest) / 2 - padX, top - padY, widest + padX * 2, bottom - top + padY * 2, size * 0.18)
    ctx.fill()
  }
  lines.forEach((line, i) => {
    const y = top + lineHeight * (i + 0.5) + size * 0.04
    if (style.background === 'outline') {
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)'
      ctx.lineWidth = size * 0.17
      ctx.strokeText(line, width / 2, y)
    }
    ctx.fillStyle = style.color
    ctx.fillText(line, width / 2, y)
  })
  ctx.restore()
}
