import { renderTree } from '../explorer'
import { openFile } from '../tabs'
import { showPrompt, toast } from '../ui'
import { deps } from './state'

export function newFile(): void {
  void showPrompt('New file', 'Path for the new file', 'untitled.ts', 'Create').then((name) => {
    if (!name) return
    const path = name.trim()
    try {
      deps!.workspace.create(path, '')
      renderTree()
      openFile(path)
    } catch (err) {
      toast((err as Error).message, 'err')
    }
  })
}

export function newFolder(): void {
  void showPrompt('New folder', 'Path for the new folder', 'src/new-folder', 'Create').then((name) => {
    if (!name) return
    const path = name.trim()
    void deps!.workspace.createFolder(path).then(
      (where) => {
        renderTree()
        toast(`Created ${path}${where === 'disk' ? ' on disk' : ''}`, 'ok')
      },
      (err: Error) => toast(err.message, 'err'),
    )
  })
}
