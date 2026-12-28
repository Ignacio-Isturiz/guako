// Micrófono con MediaRecorder para hablar manteniendo presionado (push-to-talk).
// `openMic()` pide el permiso una sola vez; después start()/stop() graban cada turno.
//
// iPhone necesita cuidados aparte:
// - iOS apaga o silencia el micrófono por su cuenta (llamada, Siri, pantalla bloqueada, cambio de app).
//   El stream sigue ahí pero graba vacío: antes de cada turno se revisa y, si murió, se vuelve a pedir.
// - Safari reciente dice que sabe grabar WebM; su formato fiable es MP4, así que en iOS va primero.
// - La sesión de audio se fija en "grabar y reproducir": si no, reproducir la voz de Guako puede cortar la captura.
import { ApiError } from '@/features/app/data/sessions-api.js'

// iPadOS se presenta como Mac, pero con pantalla táctil
export const isIOS =
  /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)

// Formatos que el backend acepta; se usa el primero que el navegador sepa grabar
const WEBM_FIRST = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']
const MIME_TYPES = isIOS ? ['audio/mp4', ...WEBM_FIRST] : WEBM_FIRST

const extensionOf = (mime) => (mime.includes('mp4') ? 'mp4' : mime.includes('ogg') ? 'ogg' : 'webm')

function setAudioSession(type) {
  try {
    if (navigator.audioSession) navigator.audioSession.type = type
  } catch {
    /* navegador sin Audio Session: no pasa nada */
  }
}

async function requestStream() {
  setAudioSession('play-and-record')
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: true })
  } catch (e) {
    setAudioSession('auto')
    const denied = e?.name === 'NotAllowedError' || e?.name === 'SecurityError'
    throw new ApiError(denied ? (isIOS ? 'micDeniedIos' : 'micDenied') : 'noMic')
  }
}

const stopTracks = (stream) => stream.getTracks().forEach((track) => track.stop())
const isAlive = (stream) => stream.getAudioTracks().some((t) => t.readyState === 'live' && !t.muted)

export async function openMic() {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new ApiError('micUnsupported')
  let stream = await requestStream()
  const mimeType = MIME_TYPES.find((m) => MediaRecorder.isTypeSupported?.(m))
  let recorder = null
  let chunks = []
  let starting = Promise.resolve() // se cumple cuando el turno actual ya está grabando
  let turn = 0 // cambia al cancelar o cerrar: un arranque que llegue tarde se ignora
  let stale = false // el último turno salió vacío: se pide otro stream aunque este parezca vivo
  let closed = false

  const begin = () => {
    const mine = []
    chunks = mine
    recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
    recorder.ondataavailable = (e) => e.data.size && mine.push(e.data)
    recorder.start()
  }

  const reopenAndBegin = async (id) => {
    stopTracks(stream) // iOS solo admite una captura a la vez
    const fresh = await requestStream()
    if (closed) {
      setAudioSession('auto')
      return stopTracks(fresh)
    }
    stream = fresh
    stale = false
    if (id === turn) begin()
  }

  return {
    // Empieza a grabar. Si iOS apagó el micrófono, lo reabre primero; el fallo (si lo hay) sale en stop().
    start() {
      const id = ++turn
      recorder = null
      if (!stale && isAlive(stream)) {
        try {
          begin()
          starting = Promise.resolve()
          return
        } catch {
          recorder = null // el stream no sirve: se intenta con uno nuevo
        }
      }
      starting = reopenAndBegin(id)
      starting.catch(() => {})
    },
    // Termina la grabación y devuelve { blob, ext } (o null si no había nada grabando)
    async stop() {
      try {
        await starting
      } catch (e) {
        stale = true
        throw e instanceof ApiError ? e : new ApiError('noMic')
      }
      const rec = recorder
      if (!rec) return null
      const parts = chunks
      // Si iOS cortó la captura a mitad del turno, la grabadora ya está detenida: se usa lo que alcanzó a grabar
      if (rec.state !== 'inactive') {
        await new Promise((resolve) => {
          rec.onstop = resolve
          rec.stop()
        })
      }
      recorder = null
      const type = rec.mimeType || mimeType || 'audio/webm'
      const blob = new Blob(parts, { type })
      if (!blob.size) {
        stale = true
        throw new ApiError('audio_empty')
      }
      return { blob, ext: extensionOf(type) }
    },
    // Descarta lo grabado (soltó muy pronto o la ventana perdió el foco)
    cancel() {
      turn++
      if (recorder && recorder.state !== 'inactive') {
        recorder.onstop = null
        recorder.stop()
      }
      recorder = null
      chunks = []
    },
    // Apaga el micrófono (se ve en el navegador como "grabando" hasta que se cierra)
    close() {
      closed = true
      turn++
      stopTracks(stream)
      setAudioSession('auto')
    },
  }
}
