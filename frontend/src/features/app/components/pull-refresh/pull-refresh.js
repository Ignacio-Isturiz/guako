import './pull-refresh.css'
import { rubber } from '@/core/gesture.js'
import { haptic } from '@/core/native.js'
import { icon } from '@/features/app/components/icon/icon.js'

// Jalar para actualizar (solo táctil). Efecto elástico: mientras más se jala, más cuesta.
const TRIGGER = 62 // px ya con resistencia
const LIMIT = 130
const MIN_SPIN_MS = 500 // que se alcance a ver que sí actualizó

// `canPull()` decide si la pantalla actual se puede actualizar; `onRefresh()` devuelve una promesa.
export function initPullRefresh(host, { canPull, onRefresh }) {
  const badge = document.createElement('div')
  badge.className = 'pull'
  badge.setAttribute('aria-hidden', 'true')
  badge.innerHTML = icon('repeat', 22)
  host.append(badge)

  let start = null
  let pulled = 0
  let busy = false

  const place = (y) => {
    pulled = y
    badge.style.setProperty('--y', `${y}px`)
    badge.style.setProperty('--show', Math.min(1, y / 20))
    badge.style.setProperty('--turn', `${y * 4}deg`)
    badge.classList.toggle('is-ready', y >= TRIGGER)
  }

  const onStart = (e) => {
    start = null
    if (busy || e.touches.length !== 1 || window.scrollY > 0 || !canPull()) return
    if (document.documentElement.classList.contains('is-locked') || e.target.closest('.tabbar')) return
    start = { x: e.touches[0].clientX, y: e.touches[0].clientY }
  }
  const onMove = (e) => {
    if (!start) return
    const dy = e.touches[0].clientY - start.y
    const dx = Math.abs(e.touches[0].clientX - start.x)
    if (!pulled && (dy < 8 || dx > dy)) {
      if (dy < -4 || dx > 8) start = null
      return
    }
    if (e.cancelable) e.preventDefault()
    badge.classList.add('is-dragging')
    const before = pulled >= TRIGGER
    place(Math.max(0, rubber(Math.max(0, dy), LIMIT)))
    if (!before && pulled >= TRIGGER) haptic('Light')
  }
  const onEnd = async (e) => {
    if (!start) return
    start = null
    badge.classList.remove('is-dragging')
    if (e.type === 'touchcancel' || pulled < TRIGGER) return place(0)
    busy = true
    place(TRIGGER)
    badge.classList.add('is-busy')
    try {
      await Promise.all([onRefresh(), new Promise((r) => setTimeout(r, MIN_SPIN_MS))])
    } finally {
      busy = false
      badge.classList.remove('is-busy')
      place(0)
    }
  }
  host.addEventListener('touchstart', onStart, { passive: true })
  host.addEventListener('touchmove', onMove, { passive: false })
  host.addEventListener('touchend', onEnd)
  host.addEventListener('touchcancel', onEnd)
}
