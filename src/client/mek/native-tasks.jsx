import { createSource } from '../sources.js'
import { createBoardCards } from './timeline-history.js'

export function createNativeTasks(ctx) {
  const availability = createSource(null)
  ctx.inject(['sidebarRight', 'sidebarRightTabs', 'workspaces'], scope => {
    const { sidebarRight, sidebarRightTabs, workspaces } = scope
    if (!sidebarRight.mounted || !sidebarRightTabs.subscribe) return
    let cancel = () => {}
    const openTimeline = sessionId => {
      cancel()
      let frame
      const mounted = sidebarRight.mounted
      const stop = mounted.subscribe(reveal)
      const timeout = setTimeout(() => cancel(), 5000)
      cancel = () => { stop(); clearTimeout(timeout); cancelAnimationFrame(frame) }
      function reveal() {
        if (mounted.getSnapshot() !== sessionId || frame !== undefined) return
        frame = requestAnimationFrame(() => {
          cancel()
          if (mounted.getSnapshot() === sessionId && sidebarRightTabs.get('timeline')) sidebarRight.openTab('timeline')
        })
      }
      ctx.uiWorkspace.openSession(sessionId)
      ctx.layout.selectPanel(null)
      reveal()
    }
    const support = {
      openTimeline,
      useCards: createBoardCards(scope.sessions ?? ctx.sessions),
      subscribeArchives: listener => workspaces.list.subscribe(listener),
      getArchives: () => workspaces.list.getSnapshot().archivedSessionIds,
    }
    const update = () => {
      const enabled = Boolean(sidebarRightTabs.get('timeline'))
      if (!enabled) cancel()
      availability.set(enabled ? support : null)
    }
    const stop = sidebarRightTabs.subscribe(update)
    update()
    return () => { cancel(); stop(); availability.set(null) }
  })
  return availability
}
