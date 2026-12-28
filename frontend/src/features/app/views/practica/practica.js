import './practica.css'
import { t } from '@/core/i18n.js'
import { hapticResult } from '@/core/native.js'
import { shake } from '@/core/motion.js'
import { practiceItems, practiceStats, practiceMark, practiceRestore } from '@/features/app/data/store.js'
import { speak, canSpeak } from '@/features/app/services/tts.js'
import { icon } from '@/features/app/components/icon/icon.js'
import { esc } from '@/features/app/utils/html.js'
import { explain } from '@/features/app/utils/explain.js'
import { emptyState, talkButton } from '@/features/app/components/empty-state/empty-state.js'
import { toast } from '@/features/app/components/toast/toast.js'

// Accesos de la práctica rápida del Inicio: /app/practica?modo=escucha|palabras|frases
const TAB_OF = { escucha: 'listen', palabras: 'words', frases: 'phrases' }
const TABS = ['all', 'words', 'phrases', 'listen']
const OPTIONS = 3

// Opciones de "Escucha y elige": la correcta y otras del mismo tipo, siempre en el mismo orden para cada elemento
function listenOptions(items, cur) {
  const same = items.filter((i) => i.type === cur.type && i.id !== cur.id)
  const at = items.indexOf(cur)
  const others = Array.from({ length: Math.min(OPTIONS - 1, same.length) }, (_, k) => same[(at + k * 2 + 1) % same.length])
  const options = [...new Set(others)]
  options.splice(at % (options.length + 1), 0, cur)
  return options
}

// 9. Práctica: escuchar y repetir las palabras y frases de los informes, o escuchar y elegir (listening)
export default {
  head: () => ({ eyebrow: t('app.practice.eyebrow'), title: t('app.practice.title') }),
  render: () => `
    <section class="card pex ${location.search ? 'pex--after' : ''}">
      <div>
        <h2 class="card__title">${t('app.exercises.cardTitle')}</h2>
        <p class="card__sub">${t('app.exercises.cardText')}</p>
      </div>
      <button class="btn btn--primary" type="button" data-nav="/app/ejercicios">${t('app.exercises.cardBtn')}</button>
    </section>
    <div class="practice" id="practice"></div>`,

  init(root, _p, scope) {
    const items = practiceItems()
    const host = root.querySelector('#practice')
    if (!items.length) {
      host.innerHTML = emptyState({ art: 'pena', text: t('app.practice.empty'), action: talkButton() })
      return
    }

    let tab = TAB_OF[new URLSearchParams(location.search).get('modo')] || 'all'
    let selected = ''
    let picked = '' // opción elegida en "Escucha y elige"
    const done = (id) => (practiceStats()[id]?.ok || 0) >= 1
    const visible = () => items.filter((i) => tab === 'all' || tab === 'listen' || (tab === 'words' ? i.type === 'word' : i.type === 'phrase'))

    const nextPending = (from) => {
      const list = visible()
      const start = Math.max(0, list.findIndex((i) => i.id === from))
      for (let k = 1; k <= list.length; k++) {
        const cand = list[(start + k) % list.length]
        if (!done(cand.id)) return cand.id
      }
      return list[(start + 1) % list.length].id
    }

    const sayButtons = () => `
      <div class="pcard__listen">
        <button class="btn btn--navy" type="button" data-say="1">${icon('volume', 20)}${t('app.practice.listen')}</button>
        <button class="btn btn--outline" type="button" data-say="slow">${t('app.practice.slow')}</button>
      </div>
      ${canSpeak ? '' : `<p class="card__sub">${t('app.practice.noSpeech')}</p>`}`

    // Listening: el texto no se ve hasta contestar
    const listenCard = (cur) => {
      const right = picked === cur.id
      const state = (o) => (!picked ? '' : o.id === cur.id ? 'is-right' : o.id === picked ? 'is-wrong' : '')
      return `
        <section class="card pcard">
          <h2 class="card__title">${t('app.practice.listenTitle')}</h2>
          ${sayButtons()}
          <div class="pcard__options" role="group" aria-label="${t('app.practice.listenTitle')}">
            ${listenOptions(items, cur)
              .map((o) => `<button type="button" class="pcard__option ${state(o)}" data-choose="${esc(o.id)}" ${picked ? 'disabled' : ''}>${esc(o.text)}</button>`)
              .join('')}
          </div>
          <p class="pcard__hint" role="status">${picked ? t(right ? 'app.practice.listenRight' : 'app.practice.listenWrong') : ''}</p>
          ${picked ? `<button class="btn btn--primary" type="button" data-following>${t('app.practice.next')}</button>` : ''}
        </section>`
    }

    const paint = () => {
      const list = visible()
      if (!list.find((i) => i.id === selected)) selected = (list.find((i) => !done(i.id)) || list[0]).id
      const cur = items.find((i) => i.id === selected)
      const total = items.length
      const doneN = items.filter((i) => done(i.id)).length
      const stats = practiceStats()[cur.id]

      host.innerHTML = `
        <div class="seg" role="group">
          ${TABS.map((k) => `<button type="button" data-tab="${k}" class="${tab === k ? 'is-on' : ''}">${t(`app.practice.tabs.${k}`)}</button>`).join('')}
        </div>
        <aside class="card plist">
          <div class="pprogress">
            <div class="meter-bar" aria-hidden="true"><i style="width:${(doneN / total) * 100}%"></i></div>
            <small>${t('app.practice.progress', { done: doneN, total })}</small>
          </div>
          <ul>
            ${list
              .map(
                (i) => `<li><button type="button" class="pitem ${i.id === selected ? 'is-on' : ''}" data-pick="${esc(i.id)}">
                  <span class="pitem__dot ${done(i.id) ? 'is-done' : ''}">${done(i.id) ? icon('check', 14) : ''}</span>
                  <span class="pitem__text">${tab === 'listen' && !done(i.id) ? '• • •' : esc(i.text)}</span>
                  <small>${t(i.type === 'word' ? 'app.practice.word' : 'app.practice.phrase')}</small>
                </button></li>`,
              )
              .join('')}
          </ul>
        </aside>

        ${
          tab === 'listen'
            ? listenCard(cur)
            : `<section class="card pcard">
          <span class="chip chip--sm">${t(cur.type === 'word' ? 'app.practice.word' : 'app.practice.phrase')}</span>
          <h2 class="pcard__text ${cur.type === 'phrase' ? 'is-phrase' : ''}">${esc(cur.text)}</h2>
          ${cur.ipa ? `<p class="ipa ipa--lg">${esc(cur.ipa)}</p>` : ''}
          ${cur.tip ? `<p class="pcard__note"><b>${t('app.practice.tip')}:</b> ${explain(cur.tip)}</p>` : ''}
          ${
            cur.said
              ? `<p class="pcard__note"><b>${t('app.practice.said')}:</b> <s>${esc(cur.said)}</s><br /><b>${t('app.practice.why')}:</b> ${explain(cur.why)}</p>`
              : ''
          }
          ${sayButtons()}
          <p class="pcard__hint">${t('app.practice.hint')}</p>
          <div class="pcard__mark">
            <button class="btn btn--ok" type="button" data-mark="ok">${icon('check', 20)}${t('app.practice.good')}</button>
            <button class="btn btn--outline" type="button" data-mark="again">${icon('repeat', 18)}${t('app.practice.again')}</button>
          </div>
          ${stats?.ok >= 1 ? `<p class="pcard__done">${icon('star', 16)}${t('app.practice.mastered')} · ${stats.ok}×</p>` : ''}
        </section>`
        }`
    }

    scope.listen(host, 'click', (e) => {
      const tabBtn = e.target.closest('[data-tab]')
      if (tabBtn) {
        tab = tabBtn.dataset.tab
        picked = ''
        return paint()
      }
      const pick = e.target.closest('[data-pick]')
      if (pick) {
        selected = pick.dataset.pick
        picked = ''
        return paint()
      }
      const say = e.target.closest('[data-say]')
      if (say) {
        const cur = items.find((i) => i.id === selected)
        if (!canSpeak) toast(t('app.practice.noSpeech'))
        else speak(cur.text, { force: true, rate: say.dataset.say === 'slow' ? 0.6 : 0.95 })
        return
      }
      const choice = e.target.closest('[data-choose]')
      if (choice) {
        picked = choice.dataset.choose
        const ok = picked === selected
        practiceMark(selected, ok)
        paint()
        hapticResult(ok)
        if (!ok) shake(host.querySelector('.pcard__option.is-wrong'))
        return
      }
      if (e.target.closest('[data-following]')) {
        picked = ''
        selected = nextPending(selected)
        paint()
        const cur = items.find((i) => i.id === selected)
        if (canSpeak) speak(cur.text, { force: true, rate: 0.95 })
        return
      }
      const mark = e.target.closest('[data-mark]')
      if (mark) {
        const id = selected
        const before = practiceStats()[id] && { ...practiceStats()[id] }
        const ok = mark.dataset.mark === 'ok'
        practiceMark(id, ok)
        if (ok) selected = nextPending(id)
        paint()
        if (!ok) return
        // Marcar cambia de palabra sola: se avisa y se puede deshacer
        toast(t('app.practice.marked'), {
          action: {
            label: t('app.undo'),
            onClick: () => {
              practiceRestore(id, before)
              if (!host.isConnected) return
              selected = id
              paint()
            },
          },
        })
      }
    })
    paint()
  },
}
