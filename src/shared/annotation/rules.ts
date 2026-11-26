import type { AnnotationProject, AppliedRule, CodeScreen, NodeBinding, RuleOverride, RuleSelector } from './types.js'

export function rulesForBinding(project: AnnotationProject, binding: NodeBinding): AppliedRule[] {
  const screen = project.screens.find((item) => item.id === binding.screenId) ?? null
  const chosen = new Set(binding.selectedRuleIds ?? [])
  return project.rules
    .filter((rule) => chosen.has(rule.id) || selectorMatches(rule.selector, binding, screen))
    .map((rule) => {
      const override = findOverride(binding.ruleOverrides, rule.id) ?? (screen ? findOverride(screen.ruleOverrides, rule.id) : undefined)
      if (override?.mode === 'disable') return { rule, status: 'disable' as const, effect: rule.effect }
      if (override?.mode === 'override' && override.effect) return { rule, status: 'override' as const, effect: override.effect }
      return { rule, status: 'inherit' as const, effect: rule.effect }
    })
}

export function selectorMatches(selector: RuleSelector, binding: NodeBinding, screen: CodeScreen | null): boolean {
  if (selector.kind === 'tag') return binding.tag === selector.tag || fieldName(binding.path) === selector.tag
  if (selector.kind === 'path') return binding.path === selector.path || fieldName(binding.path) === fieldName(selector.path)
  if (selector.kind === 'format') return binding.tag === selector.format || fieldName(binding.path) === selector.format
  if (selector.kind === 'role') return binding.role === selector.role
  if (selector.kind === 'screen') return screen?.id === selector.screenId
  return binding.id === selector.bindingId
}

function fieldName(path: string | undefined): string | undefined {
  return path?.split('.').at(-1)?.replace(/\[\]$/, '')
}

function findOverride(overrides: RuleOverride[], ruleId: string): RuleOverride | undefined {
  return overrides.find((override) => override.ruleId === ruleId)
}

export function activeRules(applied: AppliedRule[]): AppliedRule[] {
  return applied.filter((rule) => rule.status !== 'disable')
}
