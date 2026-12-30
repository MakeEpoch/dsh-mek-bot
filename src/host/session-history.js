// DSH replaced the Session controller's page method with events.
export function readSessionHistory(controller, request, signal) {
  if (typeof controller.events === 'function') return controller.events(request, signal)
  return controller.page(request, signal)
}
