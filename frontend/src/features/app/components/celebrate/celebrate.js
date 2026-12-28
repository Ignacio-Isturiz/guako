import './celebrate.css'
import { createModal } from '@/shared/components/modal/modal.js'
import { guakoArt } from '@/shared/assets/illustrations/index.js'
import { hapticResult } from '@/core/native.js'
import { t } from '@/core/i18n.js'
import { icon } from '@/features/app/components/icon/icon.js'
import { streak } from '@/features/app/data/streak.js'
import { esc } from '@/features/app/utils/html.js'

// Cierre memorable (regla del pico y el final): Guako en el podio, confeti y la racha del día.
const COLORS = ['#ffc700', '#e8201a', '#0a7cff', '#1aa05a']

export const confetti = () =>
  `<span class="party" aria-hidden="true">${Array.from(
    { length: 26 },
    (_, i) => `<i style="--x:${(i * 41) % 100}%;--c:${COLORS[i % 4]};--d:${(i % 7) * 70}ms;--r:${(i * 97) % 540}deg;--s:${((i * 29) % 60) - 30}px"></i>`,
  ).join('')}</span>`

let modal = null

export function celebrate({ title, text, button }) {
  if (!modal) {
    modal = createModal({ className: 'modal--party' })
    modal.labelledBy('partyTitle')
  }
  const s = streak()
  modal.body.innerHTML = `
    ${confetti()}
    <img class="party__art" src="${guakoArt('seguridad')}" alt="" width="190" height="190" />
    <h2 class="modal__title" id="partyTitle">${esc(title)}</h2>
    <p class="modal__sub">${esc(text)}</p>
    ${s.count ? `<p class="party__streak">${icon('flame', 26)}<strong>${s.count}</strong> ${esc(t(s.count === 1 ? 'app.celebrate.day' : 'app.celebrate.days'))}</p>` : ''}
    <button class="btn btn--primary btn--block" type="button" data-close>${esc(button)}</button>`
  modal.open()
  modal.body.querySelector('.btn').focus()
  hapticResult(true)
}
