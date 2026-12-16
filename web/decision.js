// 同一份判定逻辑用于事件分发与页面预览。ID 均为字符串。
export function permits(policy, group, sender) {
  if (!policy || !policy.enabled) return true
  const overrides=policy.overrides
  if (!group) return overrides["p:"+sender] ?? policy.private
  return overrides["m:"+group+":"+sender] ?? overrides["g:"+group] ?? policy.group
}
