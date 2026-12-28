import './empty-state.css'
import { t } from '@/core/i18n.js'
import { guakoArt } from '@/shared/assets/illustrations/index.js'
import { icon } from '@/features/app/components/icon/icon.js'
import { esc } from '@/features/app/utils/html.js'

// Pantalla vacía o con error: ilustración, qué pasa y un botón para resolverlo.
// `action` es el HTML del botón (opcional).
export const emptyState = ({ art = 'entender', text, action = '', alert = false }) => `
  <div class="card empty state">
    <img class="state__art" src="${guakoArt(art)}" alt="" width="150" height="150" />
    <p ${alert ? 'role="alert"' : ''}>${esc(text)}</p>
    ${action}
  </div>`

export const errorState = (text, attr = 'data-retry') =>
  emptyState({
    art: 'miedo',
    text,
    alert: true,
    action: `<button class="btn btn--primary" type="button" ${attr}>${icon('repeat', 18)}${t('app.report.live.retry')}</button>`,
  })

export const talkButton = (label = t('app.nav.start')) =>
  `<button class="btn btn--primary" type="button" data-nav="/app/preparar">${icon('mic', 18)}${label}</button>`
