/** Grab a representative frame from a local video for printing and thumbnail use. */
export async function extractVideoPoster(file: File): Promise<string | undefined> {
  const url = URL.createObjectURL(file)
  const video = document.createElement('video')
  video.preload = 'auto'
  video.muted = true
  video.playsInline = true
  video.src = url

  const cleanup = () => {
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('video timeout')), 7000)
      video.onloadeddata = () => {
        window.clearTimeout(timer)
        resolve()
      }
      video.onerror = () => {
        window.clearTimeout(timer)
        reject(new Error('video load failed'))
      }
    })
    const duration = Number.isFinite(video.duration) ? video.duration : 0
    const target = duration > 1.2 ? Math.min(0.6, duration / 3) : 0
    if (target > 0.01) {
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 1500)
        video.onseeked = () => {
          window.clearTimeout(timer)
          resolve()
        }
        video.currentTime = target
      })
    }
    const w = video.videoWidth || 1280
    const h = video.videoHeight || 720
    const maxW = 640
    const scale = Math.min(1, maxW / w)
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(2, Math.round(w * scale))
    canvas.height = Math.max(2, Math.round(h * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return undefined
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
    const poster = canvas.toDataURL('image/jpeg', 0.78)
    return poster.length <= 900_000 ? poster : undefined
  } catch {
    return undefined
  } finally {
    cleanup()
  }
}
