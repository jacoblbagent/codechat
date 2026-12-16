/* ── Context payload ──────────────────────────────────────────
   Builds the context blocks (active file, @-mentioned files, pinned
   selections, editor selection) that are appended to a user message
   before it is sent to the model. */

import type { AgentToolResult } from '../agent'
import { COMMANDS } from './constants'
import { langFromPath, mentionedPaths, normRef } from './helpers'
import type { ChatAttachment, ChatContext, CtxSegment } from './types'

export interface ContextPayloadDeps {
  getContext: () => ChatContext
  fileExists: (path: string) => boolean
  runAgentTool: (name: string, argsJson: string) => Promise<AgentToolResult>
  maxContextChars: () => number
}

export interface ContextPayload {
  blocks: string[]
  segs: CtxSegment[]
  truncated: boolean
}

export function createContextPayload(deps: ContextPayloadDeps) {
  async function build(session: { pinned: ChatAttachment[] }, rawText: string): Promise<ContextPayload> {
    const context = deps.getContext()
    const language = context.language || 'plaintext'
    const blocks: string[] = []
    const segs: CtxSegment[] = []

    if (context.path) {
      const full = context.content
      const truncated = full.length > deps.maxContextChars()
      const content = truncated ? full.slice(0, deps.maxContextChars()) : full
      blocks.push('', '---', `Active file: \`${context.path}\` (${language})`, '```' + language, content, '```')
      if (truncated) {
        blocks.push(`\n(Note: the file was truncated to ${deps.maxContextChars()} characters.)`)
      }
      segs.push({ kind: 'file', label: context.path.split('/').pop()!, chars: content.length, truncated })
    }

    for (const path of mentionedPaths(rawText, deps.fileExists)) {
      if (context.path && normRef(context.path) === path) {
        continue
      }
      const toolResult = await deps.runAgentTool('read_file', JSON.stringify({ path }))
      if (!toolResult.ok) {
        blocks.push('', '---', `Referenced file: \`${path}\` — could not be read: ${toolResult.output}`)
        continue
      }
      blocks.push('', '---', `Referenced file: \`${path}\``, '```' + langFromPath(path), toolResult.output, '```')
      segs.push({ kind: 'file', label: path.split('/').pop()!, chars: toolResult.output.length })
    }

    const pinned = session.pinned
    if (pinned.length) {
      for (const attachment of pinned) {
        blocks.push('', `Selected code from \`${attachment.where}\`:`, '```' + (attachment.language || language), attachment.code, '```')
        segs.push({
          kind: 'pinned',
          label: attachment.where,
          chars: attachment.code.length,
        })
      }
    }
    else {
      const code = context.selection.trim()
      if (code) {
        blocks.push('', 'Selected text:', '```' + language, code, '```')
        const selLines = context.selectionLines
          ? context.selectionLines.end - context.selectionLines.start + 1
          : code.split('\n').length
        segs.push({
          kind: 'selection',
          label: `${selLines} line${selLines === 1 ? '' : 's'}`,
          chars: code.length,
        })
      }
    }

    return { blocks, segs, truncated: segs.some((seg) => seg.truncated) }
  }

  async function buildUserContent(session: { pinned: ChatAttachment[] }, rawText: string): Promise<{ wire: string; contextChars: number; truncated: boolean }> {
    const text = rawText.trim()
    const matchedCommand = Object.entries(COMMANDS).find(([command]) => text === command || text.startsWith(`${command} `))
    const instruction = matchedCommand
      ? text.length > matchedCommand[0].length
        ? `${matchedCommand[1]}\n\nAdditional request: ${text.slice(matchedCommand[0].length).trim()}`
        : matchedCommand[1]
      : text

    const payload = await build(session, text)
    return {
      wire: [instruction, ...payload.blocks].join('\n'),
      contextChars: payload.segs.reduce((total, seg) => total + seg.chars, 0),
      truncated: payload.truncated,
    }
  }

  return { build, buildUserContent }
}

export type ContextPayloadBuilder = ReturnType<typeof createContextPayload>
