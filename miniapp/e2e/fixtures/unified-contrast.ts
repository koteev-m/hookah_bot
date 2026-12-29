import { expect, type Page } from '@playwright/test'

export async function expectUnifiedContrast(page: Page) {
  const values = await page.locator('#app').evaluate(root => {
    const rgb = (text: string) => (text.match(/[\d.]+/g) ?? []).map(Number)
    const lum = (c: number[]) => c.slice(0, 3).map(v => { const x = v / 255; return x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4 }).reduce((a, v, i) => a + v * [.2126, .7152, .0722][i], 0)
    const background = (el: Element | null): number[] => {
      if (!el) return [255, 255, 255]
      const c = rgb(getComputedStyle(el).backgroundColor); const alpha = c.length === 4 ? c[3] : 1
      const parent = alpha < 1 ? background(el.parentElement) : [0, 0, 0]
      return c.slice(0, 3).map((v, i) => v * alpha + parent[i] * (1 - alpha))
    }
    return [...root.querySelectorAll<HTMLElement>('h1,h2,h3,h4,p,span,strong,label,summary,button,a,td,th,input,textarea,select')]
      .filter(el => el.getClientRects().length && (el.textContent?.trim() || el.matches('input, textarea')) &&
        ([...el.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.textContent?.trim()) || el.matches('input,textarea,select')) &&
        !el.matches('input[type=checkbox], input[type=radio], input[type=file]'))
      .flatMap(el => { const style = getComputedStyle(el); const a = lum(rgb(style.color)); const b = lum(background(el)); const label = `${el.tagName}.${el.className}: ${(el.textContent || el.getAttribute('placeholder') || '').trim().slice(0, 55)}`; const values = [{
        label, ratio: (Math.max(a, b) + .05) / (Math.min(a, b) + .05), minimum: 4.5
      }]
        if (el.matches('input:not(:disabled), textarea:not(:disabled), select:not(:disabled)') && parseFloat(style.borderTopWidth)) {
          const edge = lum(rgb(style.borderTopColor)); const outside = lum(background(el.parentElement))
          values.push({ label: `${label} control boundary`, ratio: (Math.max(edge, outside) + .05) / (Math.min(edge, outside) + .05), minimum: 3 })
        }
        return values
      })
  })
  expect(values.length).toBeGreaterThan(3)
  for (const item of values) expect(item.ratio, item.label).toBeGreaterThanOrEqual(item.minimum)
}
