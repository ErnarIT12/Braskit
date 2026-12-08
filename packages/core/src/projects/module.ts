import {
  Project,
  ProjectEvents,
  PROJECTS_COLLECTION as collection,
  type CollectionOp,
} from '@braskit/contracts'
import type { z } from 'zod'
import { command, type DomainModule, type ReadModel } from '../types.ts'
export const PROJECT_COMMANDS = {
  add: 'project.add',
  rename: 'project.rename',
  remove: 'project.remove',
  refresh: 'project.refresh',
  completeInspection: 'project.inspection.complete',
} as const
export const PROJECT_INSPECT_EFFECT = 'project.inspect'
const added = ProjectEvents['project.added'].data,
  rename = ProjectEvents['project.renamed'].data,
  ref = ProjectEvents['project.removed'].data,
  inspected = ProjectEvents['project.inspected'].data
const add = added.omit({ projectId: true })
export type AddProjectPayload = z.infer<typeof add>
export type CompleteInspectionPayload = z.infer<typeof inspected>
function event(type: keyof typeof ProjectEvents, data: { projectId: string }) {
  return { stream: 'project:' + data.projectId, type, data }
}
function inspection(projectId: string, path: string) {
  return {
    type: PROJECT_INSPECT_EFFECT,
    lane: 'project:' + projectId,
    payload: { projectId, path },
  }
}
const missing = { kind: 'reject', code: 'project_not_found', message: 'Project not found' } as const
function upsert(project: Project): CollectionOp[] {
  return [{ op: 'upsert', collection, entity: Project.parse(project) }]
}
function existing(read: ReadModel, id: string) {
  return Project.parse(read.get(collection, id))
}
export const projectsModule: DomainModule = {
  name: 'projects',
  events: ProjectEvents,
  commands: {
    [PROJECT_COMMANDS.add]: command(add, (input, ctx) => {
      if (ctx.read.findOne(collection, 'pathKey', input.pathKey))
        return {
          kind: 'reject',
          code: 'project_path_exists',
          message: 'Project path already exists',
        }
      const projectId = ctx.newId()
      return {
        kind: 'accept',
        events: [
          event('project.added', { ...input, projectId }),
          event('project.inspection_requested', { projectId }),
        ],
        effects: [inspection(projectId, input.path)],
        result: { projectId },
      }
    }),
    [PROJECT_COMMANDS.rename]: command(rename, (input, { read }) => {
      const project = read.get(collection, input.projectId)
      if (!project) return missing
      return {
        kind: 'accept',
        events: project.name === input.name ? [] : [event('project.renamed', input)],
      }
    }),
    [PROJECT_COMMANDS.remove]: command(ref, (input, { read }) =>
      read.get(collection, input.projectId)
        ? { kind: 'accept', events: [event('project.removed', input)] }
        : missing,
    ),
    [PROJECT_COMMANDS.refresh]: command(ref, (input, { read }) => {
      const project = read.get(collection, input.projectId)
      if (!project) return missing
      return {
        kind: 'accept',
        events: [event('project.inspection_requested', input)],
        effects: [inspection(input.projectId, Project.parse(project).path)],
      }
    }),
    [PROJECT_COMMANDS.completeInspection]: command(inspected, (input, { read }) => ({
      kind: 'accept',
      events: read.get(collection, input.projectId) ? [event('project.inspected', input)] : [],
    })),
  },
  project(row, read) {
    const time = new Date(row.occurredAt).toISOString()
    switch (row.type) {
      case 'project.added': {
        const { projectId, ...fields } = added.parse(row.data)
        return upsert({
          ...fields,
          id: projectId,
          addedAt: time,
          updatedAt: time,
          inspection: { status: 'pending', isGitRepo: false, inspectedAt: null },
        })
      }
      case 'project.removed':
        return [{ op: 'remove', collection, id: ref.parse(row.data).projectId }]
      case 'project.renamed': {
        const { projectId, name } = rename.parse(row.data)
        return upsert({ ...existing(read, projectId), name, updatedAt: time })
      }
      case 'project.inspection_requested': {
        const project = existing(read, ref.parse(row.data).projectId)
        return upsert({ ...project, inspection: { ...project.inspection, status: 'pending' } })
      }
      case 'project.inspected': {
        const { projectId, ...fields } = inspected.parse(row.data)
        return upsert({
          ...existing(read, projectId),
          inspection: { ...fields, inspectedAt: time },
        })
      }
      default:
        return []
    }
  },
}
