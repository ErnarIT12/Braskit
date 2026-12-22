import { createContext } from 'react'
import type { createSketchBoards } from './model.ts'

export const SketchBoardsContext = createContext<ReturnType<typeof createSketchBoards> | null>(null)
