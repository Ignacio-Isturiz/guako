import './conversacion.css'
import logo from '@/shared/assets/brand/guako-logo.png'
import { t } from '@/core/i18n.js'
import { navigate } from '@/core/router.js'
import { haptic } from '@/core/native.js'
import { TEMPLATES, TOPICS } from '@/features/app/data/seed.js'
import { createConversation, settings, setSetting } from '@/features/app/data/store.js'
import { speak, stopSpeaking } from '@/features/app/services/tts.js'
import { confirmDialog } from '@/features/app/components/confirm-dialog/confirm-dialog.js'
import { readSetup, clearSetup } from '@/features/app/data/setup.js'
import { icon } from '@/features/app/components/icon/icon.js'
import { esc } from '@/features/app/utils/html.js'
import { celebrate } from '@/features/app/components/celebrate/celebrate.js'
import { toast } from '@/features/app/components/toast/toast.js'
import { registerActivity } from '@/features/app/data/streak.js'
import { explain, gloss } from '@/features/app/utils/explain.js'
import { DEMO_MODE } from '@/features/app/data/config.js'
import { errorText } from '@/features/app/data/sessions-api.js'
import { createLiveSession } from './live-session.js'
import { flagButton, openFlagReply } from '@/features/app/components/flag-reply/flag-reply.js'
import { clearSession } from '@/features/auth/index.js'
import en from '@/features/app/i18n/en.js'

// El icono que acompaña a cada expresión de Guako
const MOOD = { idle: 'mic', listening: 'ear', thinking: 'bulb', speaking: 'volume', correcting: 'pencil', celebrating: 'star' }
const MIN_HOLD = 450 // ms mínimos manteniendo la barra para que cuente como "hablé"

// Errores tras los que no tiene sentido seguir intentando hablar en esta sesión
const FATAL = new Set(['unauthorized', 'session_not_found', 'session_ended', 'daily_limit_reached', 'unsafe_scene', 'terms_required', 'micUnsupported'])
// Errores del micrófono que se arreglan volviendo a pedirlo desde un toque (iOS lo exige tras un rechazo)
const MIC_ERRORS = new Set(['micDenied', 'micDeniedIos', 'noMic'])

// El tutor trabaja en inglés: el tema se manda en inglés aunque la interfaz esté en español
const apiTopic = (s) => (s.topicId === 'custom' ? s.custom.trim() : en.topics[s.topicId].name).slice(0, 200)

const topicText = (s) => (s.topicId === 'custom' ? s.custom.trim() : t(`app.topics.${s.topicId}.name`))

// 4. Conversación: se habla manteniendo presionada la barra espaciadora
export default {
  head: () => ({ eyebrow: '', title: t('app.talk.end') }),
  render() {
    const s = readSetup()
    if (!s || !s.topicId) return ''
    return `
    <section class="talk" id="talk" data-state="idle">
      <header class="talk__top">
        <button class="talk__exit" type="button" id="exitBtn">${icon('back', 20)}<span>${t('app.talk.exit')}</span></button>
        <div class="talk__chips">
          <span class="chip chip--glass">${esc(topicText(s))}</span>
          <span class="chip chip--glass">${esc(s.level)}</span>
          ${!DEMO_MODE && s.role?.trim() ? `<span class="chip chip--glass talk__role" title="${t('app.talk.role')}">${esc(s.role.trim())}</span>` : ''}
          <span class="chip chip--glass" title="${t('app.talk.timer')}">${icon('clock', 16)}<span id="timer">0:00</span></span>
        </div>
        <button class="talk__sound" type="button" id="soundBtn"></button>
      </header>

      <div class="talk__body">
        <div class="talk__stage">
          <div class="avatar">
            <div class="avatar__waves" aria-hidden="true"><i></i><i></i><i></i></div>
            <img class="avatar__mascot" src="${logo}" alt="Guako" width="190" height="190" />
            <span class="avatar__mood" id="mood" aria-hidden="true"></span>
            <div class="confetti" id="confetti" aria-hidden="true"></div>
          </div>
          <p class="talk__state" id="stateLabel" aria-live="polite"></p>
          <div class="talk__line" id="line" aria-live="polite"></div>
          <div class="talk__fix" id="fix" hidden></div>
        </div>
        <aside class="talk__log" aria-label="${t('app.review.title')}">
          <ol id="log"></ol>
          ${DEMO_MODE ? `<p class="talk__demo">${icon('shield', 14)}<span>${t('app.talk.demo')}</span></p>` : ''}
        </aside>
      </div>

      <footer class="talk__bottom">
        <button class="btn btn--glass" type="button" id="repeatBtn">${icon('repeat', 18)}${t('app.talk.repeat')}</button>
        <button class="talk__key" type="button" id="keyBtn" aria-label="${t('app.talk.hold')}">
          <span class="key">SPACE</span><span id="keyText">${t('app.talk.hold')}</span>
        </button>
        <button class="btn btn--glass" type="button" id="endBtn">${icon('stop', 18)}${t('app.talk.end')}</button>
      </footer>

      <div class="talk__finishing" id="finishing" hidden><span>${icon('spinner', 28)}</span><strong>${t('app.talk.finishing')}</strong></div>
    </section>`
  },

  init(root, _p, scope) {
    const setup = readSetup()
    if (!setup || !setup.topicId) {
      toast(t('app.talk.noTopic'))
      navigate('/app/preparar', { replace: true })
      return
    }
    const tpl = setup.topicId === 'custom' ? 'daily' : TOPICS.find((x) => x.id === setup.topicId).template
    const turns = TEMPLATES[tpl].turns // Guako, tú, Guako, tú, ...

    const $ = (id) => root.querySelector(id)
    const talk = $('#talk')
    const label = $('#stateLabel')
    const mood = $('#mood')
    const line = $('#line')
    const fix = $('#fix')
    const log = $('#log')
    const keyBtn = $('#keyBtn')
    const keyText = $('#keyText')
    const touch = matchMedia('(hover: none)').matches
    const wait = (ms) => new Promise((r) => scope.after(r, ms))

    let state = 'idle'
    let busy = true
    let finished = false
    let pos = 0
    let userTurns = 0
    let lastGuako = ''
    let heldAt = 0
    let dead = false // error sin remedio en esta sesión: la barra se desactiva
    // Conversación real (con backend); en modo demo es null y todo sigue como antes
    const live = DEMO_MODE ? null : createLiveSession({ level: setup.level, topic: apiTopic(setup), role: (setup.role || '').trim().slice(0, 200) })

    const setState = (s) => {
      state = s
      talk.dataset.state = s
      label.textContent = t(`app.talk.states.${s}`)
      mood.innerHTML = icon(MOOD[s], 22)
    }
    const setKey = (down = false) => {
      keyBtn.classList.toggle('is-down', down)
      keyBtn.disabled = dead || (busy && !down)
      keyText.textContent = down ? t('app.talk.releasing') : touch ? t('app.talk.holdTouch') : t('app.talk.hold')
    }
    const addLog = (who, turn) => {
      const li = document.createElement('li')
      li.className = `tbubble tbubble--${who}`
      // Las respuestas reales de Guako se pueden reportar (requisito de las tiendas para apps con IA)
      const flag = who === 'guako' && live && turn.turnNumber != null ? flagButton(turn.turnNumber) : ''
      li.innerHTML = `<small>${who === 'guako' ? t('app.talk.guako') : t('app.talk.you')}</small><p>${esc(turn.text)}</p>${flag}`
      log.appendChild(li)
      log.scrollTop = log.scrollHeight
    }
    const showLine = (turn) => {
      line.innerHTML = `<p class="talk__en">${esc(turn.text)}</p><p class="talk__gloss">${gloss(turn.gloss)}</p>`
    }
    const confetti = () => {
      const box = $('#confetti')
      const colors = ['#ffc700', '#e8201a', '#0a7cff', '#fff6e0', '#1aa05a']
      box.innerHTML = Array.from({ length: 18 }, (_, i) => {
        const c = colors[i % colors.length]
        return `<i style="left:${10 + ((i * 53) % 80)}%;background:${c};animation-delay:${(i % 6) * 0.08}s;--r:${(i * 47) % 360}deg"></i>`
      }).join('')
      scope.after(() => (box.innerHTML = ''), 2000)
    }

    const guakoSay = async (turn) => {
      setState('speaking')
      showLine(turn)
      addLog('guako', turn)
      lastGuako = turn.text
      await speak(turn.text)
      if (!finished) setState('idle')
    }

    const showError = (err) => {
      line.innerHTML = `<p class="talk__err" role="alert">${esc(errorText(err))}</p>`
      toast(errorText(err))
      if (err.code === 'unauthorized') clearSession() // la cookie venció: la app vuelve a pedir el ingreso
      if (FATAL.has(err.code)) dead = true
      if (MIC_ERRORS.has(err.code)) addReconnect(t('app.talk.enableMic'))
    }
    const addReconnect = (label) =>
      line.insertAdjacentHTML('beforeend', `<button class="btn btn--glass" type="button" id="reconnect">${icon('mic', 18)}${label}</button>`)

    // Conversación real: envía el audio, espera la respuesta del tutor y la reproduce
    const processLive = async () => {
      busy = true
      setKey()
      setState('thinking')
      try {
        const turn = await live.sendRecording()
        if (finished) return
        if (turn) {
          userTurns++
          addLog('user', { text: turn.userText })
          addLog('guako', turn)
          line.innerHTML = `<p class="talk__said"><small>${t('app.talk.youSaid')}</small> ${esc(turn.userText)}</p><p class="talk__en">${esc(turn.text)}</p>`
          lastGuako = turn.text
          if (settings().sound) {
            setState('speaking')
            await live.play()
          }
        }
        if (!finished) setState('idle')
      } catch (err) {
        if (finished) return
        setState('idle')
        showError(err)
      }
      busy = false
      setKey()
    }

    // Después de que el usuario suelta la barra: Guako "piensa", responde y sigue
    const processUser = async () => {
      busy = true
      setKey()
      setState('thinking')
      await wait(1300)
      const u = turns[pos]
      userTurns++
      addLog('user', u)
      pos++
      if (u.notes.length) {
        const n = u.notes[0]
        setState('correcting')
        fix.hidden = false
        fix.innerHTML = `<strong>${t('app.talk.better')}</strong> <s>${esc(n.frag)}</s> → <b>${esc(n.better)}</b><span>${explain(n.why)}</span>`
        await wait(3000)
        fix.hidden = true
      } else {
        setState('celebrating')
        confetti()
        await wait(1500)
      }
      if (pos < turns.length) {
        await guakoSay(turns[pos])
        pos++
        if (pos >= turns.length) {
          // última frase de Guako: despedida y cierre
          setState('celebrating')
          confetti()
          await wait(2400)
          return finish()
        }
      }
      busy = false
      setKey()
    }

    const start = () => {
      if (busy || finished || state === 'listening') return
      heldAt = Date.now()
      haptic('Medium') // en el teléfono se siente que empezó a escuchar
      live?.startRecording()
      setState('listening')
      setKey(true)
    }
    const release = () => {
      if (state !== 'listening') return
      haptic('Light')
      setKey(false)
      if (Date.now() - heldAt < MIN_HOLD) {
        live?.cancelRecording()
        setState('idle')
        toast(t('app.talk.tooShort'))
        return
      }
      live ? processLive() : processUser()
    }

    // Cierre de la conversación: celebración sobre el informe, que se va preparando detrás
    const celebrateEnd = (s) =>
      celebrate({
        title: t('app.celebrate.title'),
        text: s.recoveredToday ? t('app.home.streakSaved', { n: s.recoveriesLeft }) : t('app.celebrate.text'),
        button: t('app.celebrate.button'),
      })

    const finish = async () => {
      if (finished) return
      finished = true
      stopSpeaking()
      if (live) {
        live.stopPlayback()
        $('#finishing').hidden = false
        try {
          await live.end()
        } catch (err) {
          // No se pudo cerrar la sesión: se puede reintentar
          finished = false
          $('#finishing').hidden = true
          return showError(err)
        }
        clearSetup()
        if (userTurns === 0) return navigate('/app/inicio') // sin turnos no hay informe
        const s = await registerActivity()
        navigate(`/app/informe/${live.id}`)
        celebrateEnd(s)
        return
      }
      if (userTurns === 0) {
        clearSetup()
        return navigate('/app/inicio')
      }
      $('#finishing').hidden = false
      await wait(900)
      const id = createConversation({
        templateId: tpl,
        topicId: setup.topicId,
        topicLabel: setup.topicId === 'custom' ? setup.custom.trim() : '',
        level: setup.level,
        turns: userTurns,
      })
      clearSetup()
      // Terminar una conversación es la acción clave del día: suma a la racha
      const s = await registerActivity()
      navigate(`/app/informe/${id}`)
      celebrateEnd(s)
    }

    const askEnd = async () => {
      const ok = await confirmDialog({
        title: t('app.talk.endTitle'),
        text: t('app.talk.endText'),
        yes: t('app.talk.endYes'),
        no: t('app.talk.endNo'),
      })
      if (ok) finish()
    }

    // Teclado: barra espaciadora (se ignora si hay un diálogo abierto)
    const modalOpen = () => document.documentElement.classList.contains('is-locked')
    scope.listen(window, 'keydown', (e) => {
      if (e.code !== 'Space' || modalOpen()) return
      e.preventDefault()
      if (!e.repeat) start()
    })
    scope.listen(window, 'keyup', (e) => {
      if (e.code !== 'Space' || modalOpen()) return
      e.preventDefault() // evita que la barra "pulse" un botón con el foco al soltarla
      release()
    })
    scope.listen(window, 'blur', () => {
      if (state === 'listening') {
        live?.cancelRecording()
        setKey(false)
        setState('idle')
      }
    })
    // Ratón / pantalla táctil: mantener presionado el botón
    scope.listen(keyBtn, 'pointerdown', (e) => {
      e.preventDefault()
      keyBtn.setPointerCapture?.(e.pointerId)
      start()
    })
    // iPhone: sin esto, mantener presionado abre la selección de texto o el menú y corta la grabación
    scope.listen(keyBtn, 'touchstart', (e) => e.preventDefault(), { passive: false })
    scope.listen(keyBtn, 'contextmenu', (e) => e.preventDefault())
    scope.listen(keyBtn, 'pointerup', release)
    scope.listen(keyBtn, 'pointercancel', release)

    scope.listen($('#repeatBtn'), 'click', async () => {
      if (busy || !lastGuako) return
      busy = true
      setKey()
      setState('speaking')
      await (live ? live.play() : speak(lastGuako, { rate: 0.85 }))
      setState('idle')
      busy = false
      setKey()
    })
    scope.listen($('#endBtn'), 'click', askEnd)
    scope.listen(log, 'click', (e) => {
      const flag = e.target.closest('[data-flag]')
      if (flag && live?.id) openFlagReply({ sessionId: live.id, turnNumber: Number(flag.dataset.flag) })
    })
    scope.listen($('#exitBtn'), 'click', askEnd)

    const sound = $('#soundBtn')
    const paintSound = () => {
      const on = settings().sound
      sound.innerHTML = icon(on ? 'volume' : 'mute', 22)
      sound.setAttribute('aria-label', on ? t('app.talk.soundOn') : t('app.talk.soundOff'))
      sound.setAttribute('aria-pressed', String(on))
    }
    scope.listen(sound, 'click', () => {
      setSetting('sound', !settings().sound)
      if (!settings().sound) stopSpeaking()
      paintSound()
      toast(settings().sound ? t('app.talk.soundOn') : t('app.talk.soundOff'))
    })
    paintSound()

    // Cronómetro
    const t0 = Date.now()
    const timer = $('#timer')
    scope.every(() => {
      const s = Math.floor((Date.now() - t0) / 1000)
      timer.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
    }, 1000)

    // Conversación real: el micrófono y la sesión se abren al entrar y Guako abre la escena
    if (live) {
      // Al salir (otra pantalla, cambio de idioma) la sesión se termina; al cerrar la pestaña también
      scope.onCleanup(() => {
        live.dispose()
        live.end().catch(() => {})
      })
      scope.listen(window, 'pagehide', () => live.end({ keepalive: true }).catch(() => {}))
      setState('idle')
      setKey()
      line.innerHTML = `<p class="talk__en">${t('app.talk.liveHint')}</p>`
      // Guako abre la escena en el papel elegido. Si falla, se puede reintentar o hablar primero.
      const runOpening = async () => {
        busy = true
        setKey()
        setState('thinking')
        try {
          const first = await live.opening()
          if (finished) return
          addLog('guako', first)
          line.innerHTML = `<p class="talk__en">${esc(first.text)}</p>`
          lastGuako = first.text
          if (settings().sound) {
            setState('speaking')
            await live.play()
          }
        } catch (err) {
          if (finished) return
          showError(err)
          if (!FATAL.has(err.code)) {
            line.insertAdjacentHTML('beforeend', `<button class="btn btn--glass" type="button" id="retryOpening">${t('app.report.live.retry')}</button>`)
          }
        }
        if (finished) return
        setState('idle')
        busy = false
        setKey()
      }
      scope.listen(line, 'click', (e) => {
        if (e.target.closest('#reconnect')) return connect()
        if (busy || !e.target.closest('#retryOpening')) return
        runOpening()
      })
      // Abre el micrófono y la sesión. Desde el botón corre dentro del toque, que es lo que iOS pide.
      let connecting = false
      const connect = async () => {
        if (connecting || finished) return
        connecting = true
        busy = true
        setKey()
        try {
          if (!(await live.open())) return
          if (!lastGuako && !userTurns) return await runOpening()
          line.innerHTML = `<p class="talk__en">${esc(lastGuako)}</p>`
          setState('idle')
          busy = false
          setKey()
        } catch (err) {
          if (finished) return
          setState('idle')
          showError(err)
          if (!FATAL.has(err.code) && !MIC_ERRORS.has(err.code)) addReconnect(t('app.report.live.retry'))
          setKey()
        } finally {
          connecting = false
        }
      }
      connect()
      return
    }

    // Empieza Guako (modo demo)
    ;(async () => {
      setState('idle')
      setKey()
      await wait(600)
      await guakoSay(turns[0])
      pos = 1
      busy = false
      setKey()
    })()
  },
}
