import type { CompileInput } from '../annotation/compile.js'
import type { ClarificationQuestion, PlanModel, ProjectGap, QuestionOption } from './types.js'

export function questionsFor(gaps: ProjectGap[], input: CompileInput, model: PlanModel): ClarificationQuestion[] {
  return gaps.filter((gap) => gap.needsUser && !gap.accepted && (gap.severity === 'critical' || gap.severity === 'high')).map((gap) => questionFor(gap, input, model))
}

export function blockingQuestion(questions: ClarificationQuestion[], answered: ReadonlySet<string>): ClarificationQuestion | null {
  return questions.find((question) => question.mandatory && !answered.has(question.id)) ?? null
}

function questionFor(gap: ProjectGap, input: CompileInput, model: PlanModel): ClarificationQuestion {
  const screen = gap.screenIds[0] ? input.project.screens.find((item) => item.id === gap.screenIds[0]) : undefined
  const operation = gap.operationIds[0] ? model.apis.operations.find((item) => item.id === gap.operationIds[0]) : undefined
  const evidence = [
    screen?.name ?? '',
    screen ? input.design?.nodes[screen.frames[0]?.nodeId ?? '']?.text || input.design?.nodes[screen.frames[0]?.nodeId ?? '']?.name || '' : '',
    operation ? `${operation.method} ${operation.path}` : ''
  ].filter(Boolean)
  const base = {
    id: `q-${gap.id}`,
    description: evidence.join(' · '),
    why: gap.impact,
    gapIds: [gap.id],
    requirementIds: gap.requirementIds,
    screenIds: gap.screenIds,
    severity: gap.severity,
    mandatory: gap.severity === 'critical'
  }
  if (gap.unknownKind === 'route') {
    return {
      ...base,
      title: screen ? `What route should ${screen.name} use?` : 'What route should this screen use?',
      type: 'text',
      options: [],
      recommendation: '/login'
    }
  }
  if (gap.unknownKind === 'schema') {
    return {
      ...base,
      title: operation ? `How should the response of ${operation.method} ${operation.path} be treated?` : 'How should this response be treated?',
      type: 'single',
      options: choice('Keep the response undocumented', 'The collection does not describe the response yet.'),
      recommendation: 'undocumented',
      mandatory: false
    }
  }
  if (gap.unknownKind === 'auth') {
    return {
      ...base,
      title: operation ? `What should the plan assume for ${operation.method} ${operation.path}?` : 'What should the plan assume for authentication?',
      why: 'The collection does not name an auth profile. The plan will not invent one.',
      type: 'single',
      options: [
        { id: 'undocumented', label: 'Leave authentication undocumented', recommended: true },
        { id: 'bearer', label: 'Assume a bearer token sent by the client' },
        { id: 'cookie', label: 'Assume a cookie session' }
      ],
      recommendation: 'undocumented',
      mandatory: false
    }
  }
  return {
    ...base,
    title: gap.description,
    type: 'text',
    options: []
  }
}

function choice(recommended: string, other: string): QuestionOption[] {
  return [
    { id: 'undocumented', label: recommended, recommended: true },
    { id: 'describe', label: other }
  ]
}
