export type WorkbenchSender = Readonly<{
  contents: object
  frame: object
  mainFrame: object
  documentEpoch: object
  url: string
  focused: boolean
}>

export type RequestResult = 'opened' | 'declined' | 'unavailable' | 'busy'

export type Binding = Readonly<{
  contents: object
  frame: object
  mainFrame: object
  documentEpoch: object
  projectRevision: object
  canonicalUrl: string
}>
