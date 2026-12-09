import { useEffect, useMemo, useState } from 'react'

function projectCards(sessionId, view) {
  const reports = view.reports.filter(report => report.source !== 'no-activity')
  return view.trees.map(tree => {
    const tasks = tree.tasks.filter(task => task.status !== 'retired')
    const states = new Set(tasks.map(task => task.status))
    const status = states.has('active') ? 'active'
      : states.has('blocked') ? 'blocked'
        : states.has('paused') ? 'paused'
          : states.has('pending') || !tree.tasks.length ? 'pending'
            : tasks.length ? 'done' : 'retired'
    const started = tasks.some(task => task.status !== 'pending' || task.done?.[0] > 0)
    const column = status === 'done' || status === 'retired' ? 'done' : started ? 'doing' : 'todo'
    return {
      id: JSON.stringify([sessionId, tree.id]),
      sessionId,
      treeId: tree.id,
      title: tree.title,
      description: tree.description,
      status,
      column,
      tasks: tree.tasks,
      reports,
      createdAt: tree.createdAt,
      updatedAt: tree.lastTaskUpdate ?? tree.createdAt,
      reportCount: reports.length,
    }
  })
}

function watchPart(sessions, sessionId, publish) {
  const controller = new AbortController()
  const failed = () => {
    if (!controller.signal.aborted) publish({ cards: [], loading: false, unavailable: true })
  }
  let reference
  try {
    reference = sessions.retain(sessionId, { source: 'mekBotTimeline', signal: controller.signal })
  } catch {
    failed()
    return () => {}
  }
  let unsubscribe = () => {}
  void reference.ready.then(({ session }) => {
    if (controller.signal.aborted) return
    const projection = session.projections.faceOf('timeline')
    const update = () => {
      const { openState, removed } = session.getSnapshot()
      if (removed) { failed(); return }
      const view = projection.getSnapshot()
      if (view === undefined) {
        const unavailable = openState === 'error' || openState === 'open'
        publish({ cards: [], loading: !unavailable, unavailable })
        return
      }
      if (!Array.isArray(view?.trees) || !Array.isArray(view.reports)) { failed(); return }
      publish({ cards: projectCards(sessionId, view), loading: false, unavailable: view.error != null })
    }
    const stopProjection = projection.subscribe(update)
    const stopSession = session.subscribe(() => {
      if (projection.getSnapshot() === undefined || session.getSnapshot().removed) update()
    })
    unsubscribe = () => { stopProjection(); stopSession() }
    update()
  }).catch(failed)
  return () => {
    controller.abort()
    unsubscribe()
    reference.release()
  }
}

/** Read Timeline from the official DSH Session projections already owned by this conversation. */
export function createBoardCards(sessions) {
  return function useCards(ids) {
    const key = JSON.stringify([...new Set(ids)])
    const parts = useMemo(() => JSON.parse(key), [key])
    const [attempt, setAttempt] = useState(0)
    const [loaded, setLoaded] = useState()
    useEffect(() => {
      const release = parts.map(id => watchPart(sessions, id, value => {
        setLoaded(current => {
          const values = new Map(current?.parts === parts ? current.values : [])
          values.set(id, value)
          return { parts, values }
        })
      }))
      return () => { for (const stop of release) stop() }
    }, [parts, attempt])
    const values = loaded?.parts === parts ? loaded.values : undefined
    return useMemo(() => {
      const snapshots = [...values?.values() ?? []]
      return {
        cards: snapshots.flatMap(part => part.cards),
        loading: snapshots.length < parts.length || snapshots.some(part => part.loading),
        unavailable: snapshots.filter(part => part.unavailable).length,
        retry: () => setAttempt(count => count + 1),
      }
    }, [values, parts])
  }
}
