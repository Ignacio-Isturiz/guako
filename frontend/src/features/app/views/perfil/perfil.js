import './perfil.css'
import { t } from '@/core/i18n.js'
import { getSession } from '@/features/auth/index.js'
import { conversations } from '@/features/app/data/store.js'
import { streak } from '@/features/app/data/streak.js'
import { DEMO_MODE } from '@/features/app/data/config.js'
import { loadHistory } from '@/features/app/data/history.js'
import { icon } from '@/features/app/components/icon/icon.js'
import { streakCard, watchStreakCard } from '@/features/app/components/streak-card/streak-card.js'
import { esc } from '@/features/app/utils/html.js'

const stat = (id, value) => `<div class="card me__stat"><strong id="${id}">${value}</strong><small>${t(`app.profile.${id}`)}</small></div>`

const row = (path, name, ic) => `
  <a class="me__row" href="${path}" data-nav="${path}">
    <span class="me__ic">${icon(ic, 20)}</span>
    <span><strong>${t(`app.profile.${name}`)}</strong><small>${t(`app.profile.${name}Hint`)}</small></span>
    ${icon('next', 18)}
  </a>`

const totals = (list) => ({ talks: list.length, minutes: list.reduce((n, c) => n + c.durationMin, 0) })

// Perfil: quién eres, tu racha y los accesos a progreso, ajustes y cerrar sesión
export default {
  refresh: true,
  head: () => ({ eyebrow: t('app.profile.eyebrow'), title: t('app.profile.title') }),
  render() {
    const user = getSession() || {}
    const sum = DEMO_MODE ? totals(conversations()) : { talks: '–', minutes: '–' }
    return `
      <section class="card me__who">
        <span class="me__avatar" aria-hidden="true">${esc((user.name?.trim()[0] || '?').toUpperCase())}</span>
        <div><h2>${esc(user.name || '')}</h2><p>${esc(user.email || '')}</p></div>
      </section>
      <div class="me__stats">${stat('talks', sum.talks)}${stat('minutes', sum.minutes)}${stat('best', streak().best)}</div>
      ${streakCard()}
      <nav class="card me__menu">
        ${row('/app/progreso', 'progress', 'chart')}
        ${row('/app/ajustes', 'settings', 'gear')}
      </nav>
      <button class="btn btn--outline me__logout" type="button" data-action="app-logout">${icon('logout', 18)}${t('app.nav.logout')}</button>`
  },
  init(root, _p, scope) {
    watchStreakCard(root, scope)
    scope.listen(window, 'streakchange', () => (root.querySelector('#best').textContent = streak().best))
    if (DEMO_MODE) return
    let gone = false
    scope.onCleanup(() => (gone = true))
    loadHistory()
      .then((list) => {
        if (gone) return
        const sum = totals(list)
        root.querySelector('#talks').textContent = sum.talks
        root.querySelector('#minutes').textContent = sum.minutes
      })
      .catch((err) => console.warn('No se pudo cargar el historial', err)) // se queda el guion
  },
}
