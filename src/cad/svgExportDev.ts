import { AcSvgRenderer } from '@mlightcad/cad-svg-plugin'
import { AcApSvgConvertor } from '@mlightcad/cad-svg-plugin'

/** Dev-only helper: export the currently loaded model-space database to vector SVG. */
export async function exportSvg(manager: any): Promise<string> {
  AcSvgRenderer.prepareExport()
  const db = manager.curDocument.database
  const entities = db.tables.blockTable.modelSpace.newIterator()
  const renderer = new AcSvgRenderer()
  new AcApSvgConvertor().configureRenderer(renderer, manager.context)
  const roots: any[] = []
  let n = 0
  for (const entity of entities) {
    const drawable = entity.worldDraw(renderer)
    if (drawable) roots.push(drawable)
    n += 1
    if (n % 200 === 0) await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return await renderer.exportAsync(roots)
}
