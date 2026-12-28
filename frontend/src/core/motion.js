// Movimiento compartido (Web Animations). Todo respeta "reducir movimiento" y se puede interrumpir:
// repetir una animación cancela la anterior del mismo elemento.
export const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

const running = new WeakMap()

export function play(el, frames, options) {
  if (!el || reducedMotion()) return
  running.get(el)?.cancel()
  running.set(el, el.animate(frames, options))
}

// Error exagerado: se sacude como un patrón de desbloqueo incorrecto
export const shake = (el) =>
  play(el, { translate: ['0', '-12px', '11px', '-8px', '6px', '-3px', '0'] }, { duration: 460, easing: 'ease-out' })

// Algo cambió: salta para que no pase desapercibido
export const bump = (el) =>
  play(el, { scale: ['1', '1.28', '0.92', '1.06', '1'] }, { duration: 560, easing: 'ease-out' })

// Aplastar y estirar
export const squash = (el) =>
  play(el, { scale: ['1 1', '1.24 0.78', '0.88 1.16', '1.06 0.96', '1 1'] }, { duration: 520, easing: 'ease-out' })
