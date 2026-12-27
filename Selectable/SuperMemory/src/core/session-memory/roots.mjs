// Anchor all writable memory roots to this installation. A JSON value or
// chat message cannot nominate a different drive, a sibling or the code tree.
import { lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const packageDir = resolve(fileURLToPath(new URL('../../../', import.meta.url)))
const deployed = basename(packageDir) === 'SuperMemory' && basename(dirname(packageDir)) === 'Selectable'
export const project = deployed ? dirname(dirname(packageDir)) : packageDir

function canonical(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  return !!stat?.isDirectory() && !stat.isSymbolicLink() && realpathSync.native(path) === path
}

// The launcher may use an isolated child of the installation as its host.
// Existing ancestors must be real directories. Only the resident allocator
// may ask for a missing leaf. It checks again after creating the directory.
export function insideInstallation(path, kind = 'directory') {
  if (!deployed || typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path ||
      dirname(project) === project) return false
  if (process.platform === 'win32' && (!/^[a-z]:\\/iu.test(project) || !/^[a-z]:\\/iu.test(path))) return false
  if (!canonical(project)) return false
  const local = relative(project, path)
  if (!local) return kind === 'project' && path === project
  if (isAbsolute(local)) return false
  const parts = local.split(sep)
  const reserved = ['selectable', 'node_modules', '.git', 'src', 'basic', 'shared']
  if (kind === 'project') reserved.push('supermemory')
  if (parts.some(part => reserved.includes(part.toLowerCase()))) return false
  let dir = project
  for (const part of parts) {
    if (!part || part === '..' || part === '.' ||
        (process.platform === 'win32' && (/[:<>"|?*]/u.test(part) || /[. ]$/u.test(part)))) return false
    dir = join(dir, part)
    const st = lstatSync(dir, { throwIfNoEntry: false })
    if (!st) {
      if (kind !== 'allocate') return false
    } else if (!st.isDirectory() || st.isSymbolicLink() || realpathSync.native(dir) !== dir) return false
  }
  return dir === path
}
