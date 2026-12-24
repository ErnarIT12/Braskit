export const IPC = {
  connection: 'braskit:connection',
  storageGet: 'braskit:storage:get',
  storageSet: 'braskit:storage:set',
  pickFolder: 'braskit:dialog:pick-folder',
  githubRead: 'braskit:github:public-page',
  githubChecks: 'braskit:github:public-checks',
  githubCancel: 'braskit:github:cancel-page',
  githubClear: 'braskit:github:clear',
} as const

export const GITHUB_DOCUMENT = 'braskit:github:document'
export const GITHUB_PACKAGED_ARG = '--braskit-public-github'
