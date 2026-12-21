/**
 * Local-only visibility state for the annotation cards / pin labels / region
 * shapes on the canvas. Folding is a view preference, never project data: it
 * lives in localStorage, keyed by project id + item id, so it survives reloads,
 * drawing switches and re-entering a project on this device.
 *
 * First visit has no record → nothing folded → every card is expanded (the
 * legacy behaviour). Every localStorage access is guarded; if storage is
 * blocked the fold controls still work for the current page session.
 */
export const FOLD_STORAGE_KEY = 'tushuo.annotations.folded.v1'

type FoldMap = Record<string, string[]>

function readMap(): FoldMap {
  try {
    const raw = window.localStorage.getItem(FOLD_STORAGE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const map: FoldMap = {}
    for (const [projectId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(value)) continue
      map[projectId] = value.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
    }
    return map
  } catch {
    return {}
  }
}

/** Folded item ids for a project. Unknown / unreadable storage → empty (all expanded). */
export function readFoldedIds(projectId: string): string[] {
  if (!projectId) return []
  return readMap()[projectId] ?? []
}

/** Persist folded item ids for a project. Passing an empty list removes the key. */
export function writeFoldedIds(projectId: string, ids: Iterable<string>): void {
  if (!projectId) return
  try {
    const list = [...new Set(ids)].filter((id) => typeof id === 'string' && id.length > 0)
    const map = readMap()
    if (list.length) map[projectId] = list
    else delete map[projectId]
    if (Object.keys(map).length === 0) window.localStorage.removeItem(FOLD_STORAGE_KEY)
    else window.localStorage.setItem(FOLD_STORAGE_KEY, JSON.stringify(map))
  } catch {
    /* private mode / blocked storage: folding still works for this page view */
  }
}
