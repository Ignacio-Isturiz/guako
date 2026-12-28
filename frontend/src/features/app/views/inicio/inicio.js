import './inicio.css'
import logo from '@/shared/assets/brand/guako-logo.png'
import { t } from '@/core/i18n.js'
import { getSession } from '@/features/auth/index.js'
import { conversations, practiceItems } from '@/features/app/data/store.js'
import { ring } from '@/features/app/components/ring/ring.js'
import { icon } from '@/features/app/components/icon/icon.js'
import { streakCard, watchStreakCard } from '@/features/app/components/streak-card/streak-card.js'
import { esc } from '@/features/app/utils/html.js'
import { roleArt as art, guakoArt } from '@/shared/assets/illustrations/index.js'
import { topicName, fmtDate, greeting, firstName } from '@/features/app/utils/format.js'
import { tone } from '@/features/app/utils/scores.js'
import { DEMO_MODE } from '@/features/app/data/config.js'
import { loadHistory } from '@/features/app/data/history.js'

const RING_COLOR = { high: '#1aa05a', mid: '#f0a500', low: '#e8201a' }

// Fotos de Guako de la tarjeta principal (móvil)
const PHOTOS = ['viajes', 'entrevistador', 'mesero', 'vida-diaria']

// Práctica rápida: cada acceso abre un tipo de práctica distinto
const QUICK = [
  { id: 'listening', art: 'ritmo', path: '/app/practica?modo=escucha' },
  { id: 'pronunciation', art: 'pronunciacion', path: '/app/practica?modo=palabras' },
  { id: 'phrases', art: 'entender', path: '/app/practica?modo=frases' },
  { id: 'mistakes', art: 'gramatica', path: '/app/ejercicios' },
]

// Mini gráfica de los últimos puntajes generales
function sparkline(list) {
  const pts = [...list].reverse().slice(-8).map((c) => c.overall).filter((v) => v != null)
  if (pts.length < 2) return ''
  const W = 220
  const H = 64
  const min = Math.min(...pts) - 4
  const max = Math.max(...pts) + 4
  const xy = pts.map((v, i) => [(i / (pts.length - 1)) * W, H - ((v - min) / (max - min)) * H])
  const d = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ')
  const [lx, ly] = xy[xy.length - 1]
  return `<svg class="spark" viewBox="-6 -6 ${W + 12} ${H + 12}" aria-hidden="true">
    <path d="${d} L${W} ${H} L0 ${H} Z" fill="url(#sg)" opacity=".5"/>
    <defs><linearGradient id="sg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#0a7cff" stop-opacity=".35"/><stop offset="1" stop-color="#0a7cff" stop-opacity="0"/></linearGradient></defs>
    <path d="${d}" fill="none" stroke="#0a7cff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="${lx}" cy="${ly}" r="5.5" fill="#0a7cff" stroke="#fff" stroke-width="3"/></svg>`
}

// Última conversación: undefined = cargando, null = aún no hay ninguna
function lastCard(c) {
  const wrap = (html, cls = '') => `
    <article class="card last ${cls}" id="lastCard">
      <h2 class="card__eyebrow">${t('app.home.lastTitle')}</h2>
      ${html}
    </article>`
  if (c === undefined) {
    return wrap(`
      <div class="last__row" aria-hidden="true">
        <span class="skel last__skel"></span>
        <div class="last__info"><span class="skel" style="width:55%;height:20px"></span><span class="skel" style="width:80%;height:14px;margin-top:10px"></span></div>
      </div>`)
  }
  if (!c) {
    return wrap(`
      <button class="last__row last__row--empty" type="button" data-nav="/app/preparar">
        <span class="thumb"><img src="${logo}" alt="" width="72" height="72" /></span>
        <span class="last__info">${t('app.home.lastEmpty')}</span>
        ${icon('next', 20)}
      </button>`)
  }
  const path = c.ended === false ? `/app/revision/${c.id}` : `/app/informe/${c.id}` // sin terminar no hay informe
  return wrap(`
      <div class="last__row">
        <div class="thumb"><img src="${art(c.art)}" alt="" width="120" height="120" /></div>
        <div class="last__info">
          <h3><a class="last__link" href="${path}" data-nav="${path}">${esc(topicName(c))}</a></h3>
          <p>${fmtDate(c.date)} · ${t('app.list.min', { n: c.durationMin })} · <span class="chip chip--sm">${c.level}</span></p>
        </div>
        ${c.overall != null ? ring(c.overall, { size: 64, stroke: 7, color: RING_COLOR[tone(c.overall)] }) : `<span class="last__go">${icon('next', 20)}</span>`}
      </div>
      <div class="last__actions">
        ${c.ended === false ? '' : `<button class="btn btn--navy" type="button" data-nav="/app/informe/${c.id}">${t('app.home.report')}</button>`}
        <button class="btn btn--outline" type="button" data-nav="/app/revision/${c.id}">${t('app.home.review')}</button>
      </div>`)
}

const quickCard = (q) => `
  <a class="quick__item quick__item--${q.id}" href="${q.path}" data-nav="${q.path}">
    <img src="${guakoArt(q.art)}" alt="" width="160" height="160" />
    <span>${t(`app.home.quick.${q.id}`)}</span>
  </a>`

// 2. Inicio. En móvil: hablar, última conversación y práctica rápida (la racha va en la barra superior y en Perfil).
// En escritorio se suman la racha, el progreso y lo que hay para practicar.
export default {
  refresh: true,
  head: () => ({ eyebrow: greeting(), title: firstName(getSession()?.name) }),
  init(root, _params, scope) {
    watchStreakCard(root, scope)
    if (DEMO_MODE) return
    // Con backend, la última conversación y la gráfica llegan del historial real
    let gone = false
    scope.onCleanup(() => (gone = true))
    const paint = (list) => {
      if (gone) return
      root.querySelector('#lastCard').outerHTML = lastCard(list[0] || null)
      root.querySelector('#sparkBox').innerHTML = sparkline(list) || '<div class="spark spark--empty"></div>'
    }
    const load = () =>
      loadHistory()
        .then(paint)
        .catch((err) => {
          console.warn('No se pudo cargar el historial', err)
          const row = root.querySelector('#lastCard .last__row')
          if (gone || !row) return
          row.outerHTML = `
            <button class="last__row last__row--empty" type="button" data-reload>
              <span class="thumb"><img src="${guakoArt('miedo')}" alt="" width="72" height="72" /></span>
              <span class="last__info" role="alert">${t('app.home.lastError')}</span>
              ${icon('repeat', 20)}
            </button>`
        })
    scope.listen(root, 'click', (e) => {
      if (!e.target.closest('[data-reload]')) return
      root.querySelector('#lastCard').outerHTML = lastCard(undefined)
      load()
    })
    load()
  },
  render() {
    const name = firstName(getSession()?.name)
    const list = DEMO_MODE ? conversations() : [] // con backend se llena al cargar el historial
    const words = practiceItems().length
    return `
      <section class="hero-card" aria-labelledby="homeHero">
        <div class="hero-card__copy">
          <h2 id="homeHero">${t('app.home.heroTitle')}</h2>
          <p>${t('app.home.heroText')}</p>
          <button class="btn btn--primary btn--lg hero-card__btn" type="button" data-nav="/app/preparar">${icon('mic', 22)}<span>${t('app.home.heroBtn')}</span></button>
        </div>
        <div class="hero-card__photos" aria-hidden="true">
          ${PHOTOS.map((p) => `<img src="${art(p)}" alt="" width="90" height="90" />`).join('')}
        </div>
        <div class="hero-card__art" aria-hidden="true">
          <span class="hero-card__bubble">${esc(t('app.home.bubble', { name }))}</span>
          <img class="hero-card__mascot" src="${logo}" alt="" width="200" height="200" />
          <img class="hero-card__sticker s1" src="${art('viajes')}" alt="" width="90" height="90" />
          <img class="hero-card__sticker s2" src="${art('mesero')}" alt="" width="90" height="90" />
        </div>
      </section>

      <div class="grid grid--home">
        ${lastCard(DEMO_MODE ? list[0] || null : undefined)}
        <div class="home-extra">${streakCard()}</div>
      </div>

      <section aria-labelledby="quickTitle">
        <h2 class="card__eyebrow" id="quickTitle">${t('app.home.quickTitle')}</h2>
        <div class="quick stagger">${QUICK.map(quickCard).join('')}</div>
      </section>

      <div class="grid grid--home home-extra">
        <article class="card mini">
          <h2 class="card__eyebrow">${t('app.home.progressTitle')}</h2>
          <div id="sparkBox">${sparkline(list) || `<div class="spark spark--empty"></div>`}</div>
          <p>${t('app.home.progressText')}</p>
          <button class="btn btn--outline btn--sm" type="button" data-nav="/app/progreso">${t('app.home.progressBtn')}</button>
        </article>
        <article class="card mini">
          <h2 class="card__eyebrow">${t('app.home.practiceTitle')}</h2>
          <div class="mini__big">${icon('ear', 34)}<strong>${words}</strong></div>
          <p>${t('app.home.practiceText', { n: words })}</p>
          <button class="btn btn--outline btn--sm" type="button" data-nav="/app/practica">${t('app.home.practiceBtn')}</button>
        </article>
      </div>`
  },
}
