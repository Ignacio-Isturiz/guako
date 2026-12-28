import './toast.css'
import { swipeToDismiss } from '@/core/gesture.js'

// Aviso corto que desaparece solo. Con `action: { label, onClick }` lleva un botón («Deshacer», «Ver»)
// y dura más. También se quita deslizándolo hacia abajo.
let el = null
let swipe = null
let timer = 0

const hide = () => {
  clearTimeout(timer)
  el.classList.remove('is-on')
}

export function toast(message, { action } = {}) {
  if (!el) {
    el = document.createElement('div')
    el.className = 'toast'
    el.setAttribute('role', 'status')
    document.body.appendChild(el)
    swipe = swipeToDismiss(el, { onDismiss: hide })
  }
  swipe.reset()
  const text = document.createElement('span')
  text.textContent = message
  el.replaceChildren(text)
  if (action) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'toast__action'
    btn.textContent = action.label
    btn.addEventListener('click', () => {
      hide()
      action.onClick()
    })
    el.append(btn)
  }
  el.classList.add('is-on')
  clearTimeout(timer)
  timer = setTimeout(hide, action ? 5000 : 2400)
}
