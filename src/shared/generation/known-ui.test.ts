import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { evaluateChecks } from './checks.ts'
import { knownUiSources } from './known-ui.ts'
import type { GenerationTask, ProjectSpec, SpecScreen } from './types.ts'

const FILE = 'src/components/screens/Screen02Screen.tsx'
const STYLE = 'src/components/screens/Screen02Screen.css'

describe('knownUiSources', () => {
  it('writes the labels, marker, fill, region, and route the screen check requires', () => {
    const spec = specFor(['Welcome back, John', 'Say "hi"', 'use {name}'])
    spec.screens[0]!.frames = [{ nodeId: 'frame', role: 'default', featureName: 'default', name: 'Frame', text: null, bounds: null, fontSize: null, fill: '#081028' }]
    spec.screens[0]!.regions = [{ className: 'region-dashboard-v1', name: 'Dashboard v1', kind: 'section', fill: null, layout: null, texts: [] }]
    spec.screens[0]!.actions = [{ id: 'go', name: 'Open', event: 'click', call: null, onSuccess: ['navigate /dashboard'], onFailure: [] }]
    const sources = knownUiSources(layoutTask(), spec)
    const files = new Map(sources.map((source) => [source.path, source.contents]))
    const failed = evaluateChecks(layoutTask(), spec, files, 0).find((check) => !check.passed)
    assert.equal(failed, undefined, failed?.detail)
    const navigate = layoutTask()
    navigate.checks = ['screen-02-navigate']
    navigate.files = [FILE]
    const route = evaluateChecks(navigate, spec, files, 0).find((check) => !check.passed)
    assert.equal(route, undefined, route?.detail)
    assert.equal(files.has(STYLE), true)
  })

  it('writes the form fields, the error frame, and a component file', () => {
    const spec = specFor([])
    spec.screens[0]!.fields = [
      { nodeId: '2:2', name: 'email', label: 'Email', path: 'email', required: true, format: 'email' },
      { nodeId: '2:3', name: 'password', label: 'Password', path: 'password', required: true, format: null }
    ]
    const form = taskOf('screen-02-form', ['screen-02-fields'], ['src/components/screens/Screen02Form.tsx'])
    const error = taskOf('screen-02-error-frame', ['screen-02-error-frame'], ['src/components/screens/Screen02Error.tsx'])
    const component = taskOf('component-button', ['component-file'], ['src/components/ui/Button.tsx'])
    component.screenId = null
    const formFiles = new Map(knownUiSources(form, spec).map((source) => [source.path, source.contents]))
    const errorFiles = new Map(knownUiSources(error, spec).map((source) => [source.path, source.contents]))
    const componentFiles = new Map(knownUiSources(component, spec).map((source) => [source.path, source.contents]))
    assert.equal(evaluateChecks(form, spec, formFiles, 0).every((check) => check.passed), true)
    assert.equal(evaluateChecks(error, spec, errorFiles, 0).every((check) => check.passed), true)
    assert.equal(evaluateChecks(component, spec, componentFiles, 0).every((check) => check.passed), true)
  })
})

function layoutTask(): GenerationTask {
  return taskOf('screen-02-screen', ['screen-02-layout'], [FILE, STYLE])
}

function taskOf(id: string, checks: string[], files: string[]): GenerationTask {
  return {
    id,
    title: id,
    kind: 'ui',
    phase: 'screen',
    dependsOn: [],
    screenId: 'screen-02',
    operationIds: [],
    files,
    checks,
    requirementIds: [],
    acceptanceCriteria: []
  }
}

function specFor(labels: string[]): ProjectSpec {
  const screen: SpecScreen = {
    id: 'screen-02',
    name: 'screen-02',
    route: '/route-02',
    frames: [],
    fields: [],
    queries: [],
    actions: [],
    visibleText: labels.map((text) => ({ text, path: null }))
  }
  return { schemaVersion: 1, fileKey: 'file', revision: 1, screens: [screen], operations: [], gaps: [] }
}
