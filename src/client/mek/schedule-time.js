export function ruleTime(when, locale) {
  const zh = locale.startsWith('zh')
  // Older rules with an explicit empty zone were registered by selectorOf in UTC.
  const zone = when.timeZone === '' ? 'UTC' : when.timeZone ?? 'Asia/Shanghai'
  if (when.kind === 'every' && Number(when.minutes) > 0) return zh ? `每 ${when.minutes} 分钟` : `Every ${when.minutes} min`
  if (!['daily', 'weekly', 'at'].includes(when.kind)) return zh ? '自定义周期' : 'Custom recurrence'
  if (when.kind === 'at') return occurrence(when.at, zone, locale)
  const days = [...new Set(Array.isArray(when.weekdays) ? when.weekdays.map(Number) : [])].filter(day => Number.isInteger(day) && day >= 1 && day <= 7).sort()
  const names = days.map(day => new Date(Date.UTC(2024, 0, day)).toLocaleDateString(locale, { weekday: 'short', timeZone: 'UTC' }))
  const pattern = when.kind === 'weekly' ? names.join(zh ? '、' : ', ') || (zh ? '每周' : 'Weekly') : zh ? '每天' : 'Daily'
  return [pattern, when.time, zone].filter(Boolean).join(' ')
}

export function occurrence(time, zone, locale, local = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  if (zone === '') zone = 'UTC'
  const date = new Date(time)
  if (!Number.isFinite(date.getTime())) return '—'
  const show = timeZone => date.toLocaleString(locale, { timeZone, dateStyle: 'short', timeStyle: 'short' }) + ' ' + timeZone
  const here = show(local)
  if (!zone || zone === local) return here
  try { return show(zone) + ' · ' + here } catch { return here }
}
