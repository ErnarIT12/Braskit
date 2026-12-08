import { z } from 'zod'
import { defineCollectionTopic } from './collections.ts'
import { defineDomainCommand } from './commands.ts'
export const ProjectId = z.uuid()
export const ProjectName = z.string().trim().min(1).max(120)
export const InspectionStatus = z.enum(['pending', 'ok', 'missing', 'not_directory', 'error'])
export type InspectionStatus = z.infer<typeof InspectionStatus>
const path = z.string().min(1).max(4096)
const message = z.string().max(500).optional()
export const Project = z.object({
  id: ProjectId,
  name: ProjectName,
  path,
  pathKey: path,
  addedAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  inspection: z.object({
    status: InspectionStatus,
    isGitRepo: z.boolean(),
    inspectedAt: z.iso.datetime().nullable(),
    message,
  }),
})
export type Project = z.infer<typeof Project>
export const PROJECTS_COLLECTION = 'projects'
export const projectsTopic = defineCollectionTopic({
  name: 'projects',
  scope: 'read',
  collection: PROJECTS_COLLECTION,
  entity: Project,
})
const projectRef = z.object({ projectId: ProjectId })
const namedProject = projectRef.extend({ name: ProjectName })
export const addProject = defineDomainCommand({
  name: 'project.add',
  scope: 'write',
  input: z.object({ path, name: ProjectName.optional() }),
  result: projectRef,
})
export const renameProject = defineDomainCommand({
  name: 'project.rename',
  scope: 'write',
  input: namedProject,
})
export const removeProject = defineDomainCommand({
  name: 'project.remove',
  scope: 'write',
  input: projectRef,
})
export const refreshProject = defineDomainCommand({
  name: 'project.refresh',
  scope: 'write',
  input: projectRef,
})
export const ProjectRejection = z.enum([
  'project_path_exists',
  'project_not_found',
  'not_absolute',
  'not_found',
  'not_directory',
  'not_accessible',
])
export type ProjectRejection = z.infer<typeof ProjectRejection>
export const ProjectEvents = {
  'project.added': { version: 1, data: namedProject.extend({ path, pathKey: path }) },
  'project.renamed': { version: 1, data: namedProject },
  'project.removed': { version: 1, data: projectRef },
  'project.inspection_requested': { version: 1, data: projectRef },
  'project.inspected': {
    version: 1,
    data: projectRef.extend({
      status: InspectionStatus.exclude(['pending']),
      isGitRepo: z.boolean(),
      message,
    }),
  },
} as const
