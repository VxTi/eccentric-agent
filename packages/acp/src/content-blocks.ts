import { fileURLToPath } from 'node:url';
import {
  RequestError,
  type ContentBlock,
  type PromptCapabilities,
} from '@agentclientprotocol/sdk';
import { isNonEmptyString } from '@vxti/typed';
import { type FilePath } from '@eccentric-agent/utils';

/** The prompt capabilities advertised at `initialize`; text and `resource_link`
 *  blocks are the baseline, nothing else is advertised, so nothing else is
 *  accepted by `session/prompt`. */
export const PROMPT_CAPABILITIES: PromptCapabilities = {};

export interface PromptContent {
  text: string;
  referencedFiles: FilePath[];
}

export function joinContentBlockText(prompt: ContentBlock[]): PromptContent {
  const texts: string[] = [];
  const referencedFiles: FilePath[] = [];

  prompt.forEach(block => {
    switch (block.type) {
      case 'text':
        texts.push(block.text);
        return;
      case 'resource_link':
        // Baseline agents MUST accept resource_link blocks; the referenced file
        // is readable by the agent itself, so a link line preserves the intent.
        texts.push(`- [${block.title ?? block.name}](${block.uri})`);
        // A local file URI is also handed to core as structured data; any
        // other scheme survives only as the markdown link line.
        pushReferencedFile(referencedFiles, block.uri);
        return;
      default:
        throw RequestError.invalidParams(
          undefined,
          `Unsupported prompt content block type: ${block.type}`
        );
    }
  });

  return {
    text: texts.filter(text => isNonEmptyString(text)).join('\n'),
    referencedFiles,
  };
}

function pushReferencedFile(referencedFiles: FilePath[], uri: string): void {
  if (!uri.startsWith('file://')) return;

  try {
    referencedFiles.push(fileURLToPath(uri));
  } catch {
    // A malformed file URI still keeps its markdown link line.
  }
}
