/**
 * 轻量时间感知辅助函数：支持确定性测试时钟（HAKIMEM_NOW_MS）与自然中文时长格式。
 */

import { formatLocalTime } from './db.mjs'
import { fillTemplate, keyedValue } from './prompts.mjs'

const MS_PER_MINUTE = 60_000

/**
 * 获取当前毫秒时间戳（测试可通过 HAKIMEM_NOW_MS 注入固定时钟）。
 */
export function nowMs(env = process.env) {
  const raw = env?.HAKIMEM_NOW_MS
  if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
    const num = Number(raw)
    if (Number.isSafeInteger(num) && num > 0) return num
  }
  return Date.now()
}

/**
 * 检查是否通过环境变量显式禁用了时间感知提示。
 */
export function isTimeSenseDisabled(env = process.env) {
  const flag = String(env?.HAKIMEM_DISABLE_TIME_SENSE ?? '').trim().toLowerCase()
  return flag === '1' || flag === 'true'
}

/**
 * 将毫秒时长格式化为 1–2 个有效单位（向下取整到分钟）。
 */
export function formatDurationSpan(ms, lang = 'zh') {
  const totalMinutes = Math.floor(Math.max(0, ms) / MS_PER_MINUTE)
  const days = Math.floor(totalMinutes / 1440)
  const hours = Math.floor((totalMinutes % 1440) / 60)
  const minutes = totalMinutes % 60

  const lbl = (key, params) => fillTemplate(keyedValue('labels', key, lang), params)

  if (days > 0) {
    return hours > 0
      ? lbl('time.span.daysHours', { d: days, h: hours })
      : lbl('time.span.days', { d: days })
  }
  if (hours > 0) {
    return minutes > 0
      ? lbl('time.span.hoursMinutes', { h: hours, m: minutes })
      : lbl('time.span.hours', { h: hours })
  }
  if (minutes > 0) {
    return lbl('time.span.minutes', { m: minutes })
  }
  return lbl('time.span.lessThanMinute')
}

/**
 * 将历史时间戳格式化为相对当前时间的描述（如“刚刚”“2 天前”）。
 */
export function formatAgoSpan(ms, now = nowMs(), lang = 'zh') {
  const diff = Math.max(0, now - ms)
  if (diff < MS_PER_MINUTE) return keyedValue('labels', 'time.justNow', lang)
  const span = formatDurationSpan(diff, lang)
  return fillTemplate(keyedValue('labels', 'time.ago', lang), { span })
}

/**
 * 紧凑格式化时间点：同一天仅显示 HH:MM，跨天显示 YYYY-MM-DD HH:MM。
 */
export function formatMomentCompact(ms, now = nowMs()) {
  const full = formatLocalTime(ms)
  if (!full) return ''
  const nowFull = formatLocalTime(now)
  if (nowFull && full.slice(0, 10) === nowFull.slice(0, 10)) {
    return full.slice(11)
  }
  return full
}
