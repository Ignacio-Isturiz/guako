// Esqueletos de carga (estilos en styles/motion.css): muestran la forma de lo que viene.
const bar = (w, h = 14) => `<span class="skel" style="width:${w};height:${h}px"></span>`

export const skeletonRow = () => `
  <div class="conv" aria-hidden="true">
    <span class="skel" style="width:64px;height:64px;flex:none"></span>
    <div class="conv__info" style="display:grid;gap:10px">${bar('60%', 18)}${bar('85%')}</div>
  </div>`

export const skeletonCard = (lines = 3) => `
  <div class="card" aria-hidden="true" style="display:grid;gap:14px">
    ${bar('45%', 22)}${Array.from({ length: lines }, (_, i) => bar(`${95 - i * 12}%`)).join('')}
  </div>`

// Lo que oye un lector de pantalla mientras carga
export const loadingLabel = (text) => `<span class="sr-only" role="status">${text}</span>`
