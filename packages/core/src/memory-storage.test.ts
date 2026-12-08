import { test } from 'vitest'
import { createMemoryStorage } from './memory-storage.ts'
import { storageContractCases } from './storage-contract.ts'
test.each(storageContractCases)('$name', ({ run }) => run(createMemoryStorage()))
