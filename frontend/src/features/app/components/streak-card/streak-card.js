import './streak-card.css'
import { t } from '@/core/i18n.js'
import { streak } from '@/features/app/data/streak.js'
import { icon } from '@/features/app/components/icon/icon.js'
import { fmtWeekday } from '@/features/app/utils/format.js'

// Tarjeta de la racha con la semana (Inicio en escritorio y Perfil)
export function streakCard() {
  const s = streak()
  const label = s.count === 0 ? t('app.home.streakNone') : s.count === 1 ? t('app.home.streakOne') : t('app.home.streakMany', { n: s.count })
  const note =
    s.status === 'done'
      ? t('app.home.streakToday')
      : s.status === 'recoverable'
        ? t('app.home.streakRecover', { n: s.recoveriesLeft })
        : s.status === 'pending'
          ? t('app.home.streakKeep')
          : t('app.home.streakStart')
  return `
    <article class="card streak ${s.status === 'recoverable' ? 'is-risk' : ''}" id="streakCard">
      <h2 class="card__eyebrow">${t('app.home.streakTitle')}</h2>
      <div class="streak__big ${s.count ? 'is-on' : ''}">${icon('flame', 44)}<strong>${s.count}</strong></div>
      <p class="streak__text"><b>${label}</b><br />${note}</p>
      <p class="streak__lives">${icon('flame', 14)}${t('app.home.streakLives', { n: s.recoveriesLeft, max: s.recoveriesMax })}</p>
      <div class="week" aria-hidden="true">
        ${s.week
          .map(
            (d) => `<span class="week__day ${d.done ? 'is-done' : ''} ${d.recovered ? 'is-saved' : ''} ${d.isToday ? 'is-today' : ''}">
              <i>${d.done ? icon('check', 14) : ''}</i><small>${fmtWeekday(d.date)}</small></span>`,
          )
          .join('')}
      </div>
    </article>`
}

// Cuando llega el estado del servidor se repinta solo esta tarjeta
export function watchStreakCard(root, scope) {
  scope.listen(window, 'streakchange', () => {
    const card = root.querySelector('#streakCard')
    if (card) card.outerHTML = streakCard()
  })
}
