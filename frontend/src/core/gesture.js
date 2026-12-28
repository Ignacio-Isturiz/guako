// Gestos táctiles con el dedo: deslizar para descartar.
// Cuenta la velocidad además de la distancia (un gesto corto pero rápido también vale), cede con resistencia
// en la dirección contraria y se puede "atrapar" a mitad de la animación de regreso.
const LOCK_PX = 8 // antes de esto aún no se sabe si es un gesto o un toque
const THRESHOLD = 110 // px proyectados para descartar
const MOMENTUM_MS = 180 // cuánto sigue el elemento con la velocidad que llevaba al soltarlo

// Resistencia elástica: cada píxel extra mueve menos; nunca pasa de `limit`
export const rubber = (distance, limit = 120) => (limit * distance) / (distance + limit * 1.6)

/**
 * @param el        elemento que se arrastra
 * @param dir       1 = hacia abajo, -1 = hacia arriba
 * @param canStart  (evento) => boolean
 * @param onDismiss se llama cuando el gesto lo descarta
 */
export function swipeToDismiss(el, { dir = 1, canStart = () => true, onDismiss }) {
  let start = null
  let active = false
  let offset = 0
  let samples = []

  const place = (y, transition = 'none') => {
    offset = y
    el.style.transition = transition
    el.style.translate = y ? `0 ${y}px` : ''
  }
  const reset = () => {
    start = null
    active = false
    offset = 0
    el.style.transition = ''
    el.style.translate = ''
  }

  el.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length !== 1 || !canStart(e)) return
      const current = parseFloat(getComputedStyle(el).translate.split(' ')[1]) || 0 // si venía regresando, sigue desde ahí
      start = { x: e.touches[0].clientX, y: e.touches[0].clientY - current }
      active = current !== 0
      if (active) place(current)
      samples = []
    },
    { passive: true },
  )
  el.addEventListener(
    'touchmove',
    (e) => {
      if (!start) return
      const { clientX, clientY } = e.touches[0]
      const d = (clientY - start.y) * dir
      if (!active) {
        const dx = Math.abs(clientX - start.x)
        if (Math.max(dx, Math.abs(d)) < LOCK_PX) return
        if (d <= 0 || dx > d) return void (start = null) // va hacia otro lado: es scroll
        active = true
      }
      if (e.cancelable) e.preventDefault()
      samples.push({ t: e.timeStamp, y: clientY })
      samples = samples.slice(-5)
      place((d >= 0 ? d : -rubber(-d, 60)) * dir)
    },
    { passive: false },
  )
  const end = (e) => {
    if (!start) return
    start = null
    if (!active) return
    active = false
    const a = samples[0]
    const b = samples[samples.length - 1]
    const paused = !b || e.timeStamp - b.t > 100 // se detuvo antes de soltar: sin impulso
    const speed = paused || b.t === a.t ? 0 : ((b.y - a.y) / (b.t - a.t)) * dir
    if (e.type === 'touchend' && offset * dir > 0 && offset * dir + speed * MOMENTUM_MS > THRESHOLD) {
      place(dir * window.innerHeight, 'translate 0.32s ease-in, opacity 0.22s ease')
      onDismiss()
    } else {
      place(0, 'translate 0.4s cubic-bezier(0.34, 1.3, 0.6, 1)')
    }
  }
  el.addEventListener('touchend', end)
  el.addEventListener('touchcancel', end)
  return { reset }
}
