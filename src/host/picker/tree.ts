import { joinPath } from '../../lib/paths'
import { hostDirectoryHandle, hostFileHandle, hostPaths, hostTree, rememberHostPath } from '../bridge/host-fs'
import { rememberRecentHostFolder } from './recent-folders'
import type { HostWorkspace } from '../bridge/types'

export async function loadHostTree(workspace: HostWorkspace, path: string, addRoot = false): Promise<{ opened: number; skipped: number }> {
  const ws = workspace
  const tree = await hostTree(path)
  const files = tree.files.map((file) => ({
    path: file.path,
    content: file.content,
    binary: file.binary,
    handle: hostFileHandle(joinPath(tree.root, file.path)),
  }))
  const result = addRoot
    ? ws.addRealFiles(tree.name, tree.root, hostDirectoryHandle(tree.root), files, tree.skipped)
    : ws.openRealFiles(tree.name, hostDirectoryHandle(tree.root), files, tree.skipped, tree.root)
  for (const skippedDir of tree.skippedDirs ?? []) {
    try {
      const skippedTree = await hostPaths(joinPath(tree.root, skippedDir))
      if (!skippedTree.files.length) continue
      ws.addLazyFiles(
        `${result.rootName}/${skippedDir}/`,
        skippedTree.files.map((wsFile) => ({
          path: wsFile.path,
          binary: wsFile.binary,
          handle: hostFileHandle(joinPath(joinPath(tree.root, skippedDir), wsFile.path)),
        })),
      )
    } catch {
    }
  }
  rememberHostPath(tree.root)
  rememberRecentHostFolder(tree.root)
  return result
}
