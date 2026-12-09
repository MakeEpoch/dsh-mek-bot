import * as session from '@deepseek-ai/dsh-session'

// DSH alpha.4 moved both helpers into dsh-session-store. The old package
// still supplies them on the earlier hosts that can run this component.
type SessionRecords = Pick<typeof import('@deepseek-ai/dsh-session-store'), 'appendPluginRecord' | 'pluginRecordOf'>
const legacy = session as typeof session & Partial<SessionRecords>
const records = typeof legacy.appendPluginRecord === 'function' && typeof legacy.pluginRecordOf === 'function'
  ? { appendPluginRecord: legacy.appendPluginRecord, pluginRecordOf: legacy.pluginRecordOf }
  : await import('@deepseek-ai/dsh-session-store')

export const { appendPluginRecord, pluginRecordOf } = records
