import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HOME_MARKER_FILE } from './home.ts'

// A temporary home that is already prepared, so that startServer runs no Windows tools.
// The caller removes it, usually together with the rest of its temporary directories.
export async function preparedHome(parent = tmpdir()): Promise<string> {
  const home = await mkdtemp(join(parent, 'braskit-'))
  await writeFile(join(home, HOME_MARKER_FILE), '')
  return home
}
