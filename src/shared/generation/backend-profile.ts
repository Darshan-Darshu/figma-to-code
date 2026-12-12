import type { ShellCommand } from './types.js'

export type BackendLanguage = 'java' | 'go' | 'nodejs' | 'python'
export type BackendFramework = 'spring-boot' | 'gin' | 'express' | 'nestjs' | 'fastapi' | 'django-rest'

export interface BackendProfile {
  language: BackendLanguage
  framework: BackendFramework
  label: string
  manifest: string
  sourcePattern: RegExp
  testPattern: RegExp
  build: ShellCommand
  test: ShellCommand
  prerequisites: string[]
}

export const BACKEND_PROFILES: readonly BackendProfile[] = [
  { language: 'java', framework: 'spring-boot', label: 'Spring Boot', manifest: 'pom.xml', sourcePattern: /\.java$/, testPattern: /(?:Test|Tests)\.java$/, build: { command: 'mvn', args: ['-B', '-DskipTests', 'package'] }, test: { command: 'mvn', args: ['-B', 'test'] }, prerequisites: ['JDK 21+', 'Maven 3.9+'] },
  { language: 'go', framework: 'gin', label: 'Gin', manifest: 'go.mod', sourcePattern: /\.go$/, testPattern: /_test\.go$/, build: { command: 'go', args: ['build', './...'] }, test: { command: 'go', args: ['test', './...'] }, prerequisites: ['Go 1.24+'] },
  { language: 'nodejs', framework: 'express', label: 'Express', manifest: 'package.json', sourcePattern: /\.ts$/, testPattern: /\.(?:test|spec)\.ts$/, build: { command: 'npm', args: ['run', 'build'] }, test: { command: 'npm', args: ['test'] }, prerequisites: ['Node.js 24+', 'npm'] },
  { language: 'nodejs', framework: 'nestjs', label: 'NestJS', manifest: 'package.json', sourcePattern: /\.ts$/, testPattern: /\.(?:test|spec)\.ts$/, build: { command: 'npm', args: ['run', 'build'] }, test: { command: 'npm', args: ['test'] }, prerequisites: ['Node.js 24+', 'npm'] },
  { language: 'python', framework: 'fastapi', label: 'FastAPI', manifest: 'pyproject.toml', sourcePattern: /\.py$/, testPattern: /(?:^|\/)test_[^/]+\.py$/, build: { command: '.venv/bin/python', args: ['-m', 'compileall', '-q', 'app'] }, test: { command: '.venv/bin/python', args: ['-m', 'pytest'] }, prerequisites: ['Python 3.12+', 'project-local .venv'] },
  { language: 'python', framework: 'django-rest', label: 'Django REST Framework', manifest: 'pyproject.toml', sourcePattern: /\.py$/, testPattern: /(?:^|\/)(?:test_[^/]+|tests)\.py$/, build: { command: '.venv/bin/python', args: ['manage.py', 'check'] }, test: { command: '.venv/bin/python', args: ['manage.py', 'test'] }, prerequisites: ['Python 3.12+', 'project-local .venv'] }
]

export function backendProfile(framework: unknown): BackendProfile | null {
  return BACKEND_PROFILES.find((profile) => profile.framework === framework) ?? null
}

export function backendSetup(profile: BackendProfile): ShellCommand[] {
  if (profile.language === 'java') return [{ command: 'mvn', args: ['-B', 'dependency:go-offline'] }]
  if (profile.language === 'go') return [{ command: 'go', args: ['mod', 'download'] }]
  if (profile.language === 'nodejs') return [{ command: 'npm', args: ['install'] }]
  return [{ command: 'python3', args: ['-m', 'venv', '.venv'] }, { command: '.venv/bin/python', args: ['-m', 'pip', 'install', '-e', '.'] }]
}

export function backendCommandAllowed(profile: BackendProfile, command: string, args: string[]): boolean {
  return [profile.build, profile.test].some((allowed) => allowed.command === command && JSON.stringify(allowed.args) === JSON.stringify(args))
}