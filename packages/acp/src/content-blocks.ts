import { fileURLToPath } from 'node:url';
import { RequestError } from '@agentclientprotocol/sdk';
import { isNonEmptyString } from '@vxti/typed';
import { type FilePath } from '@eccentric-agent/utils';

/** A prompt's joined content: its text and the local files it references. */
export interface PromptContent {
  text: string;
  referencedFiles: FilePath[];
}

/** The prompt content blocks, structurally: both protocol versions'
 *  `ContentBlock` unions assign to this — the variants this agent reads are
 *  spelled out, and the open arm absorbs everything else (including v2's
 *  unknown-variant arms) for the unsupported-type rejection. */
export type AcpContentBlock =
  | { type: 'text'; text: string }
  | {
      type: 'resource_link';
      name: string;
      uri: string;
      title?: string | null;
    }
  | { type: string };

interface TextBlock {
  type: 'text';
  text: string;
}

interface ResourceLinkBlock {
  type: 'resource_link';
  name: string;
  uri: string;
  title?: string | null;
}

function isTextBlock(block: AcpContentBlock): block is TextBlock {
  return block.type === 'text';
}

function isResourceLinkBlock(
  block: AcpContentBlock
): block is ResourceLinkBlock {
  return block.type === 'resource_link';
}

export function joinContentBlockText(prompt: AcpContentBlock[]): PromptContent {
  const texts: string[] = [];
  const referencedFiles: FilePath[] = [];

  prompt.forEach(block => {
    if (isTextBlock(block)) {
      texts.push(block.text);
      return;
    }
    if (isResourceLinkBlock(block)) {
      linkLines(block, texts);
      // A local file URI is also handed to core as structured data; any
      // other scheme survives only as the markdown link line.
      pushReferencedFile(referencedFiles, block.uri);
      return;
    }
    throw RequestError.invalidParams(
      undefined,
      `Unsupported prompt content block type: ${block.type}`
    );
  });

  return {
    text: texts.filter(text => isNonEmptyString(text)).join('\n'),
    referencedFiles,
  };
}

/** Baseline agents MUST accept resource_link blocks; the referenced file is
 *  readable by the agent itself, so a link line preserves the intent. */
function linkLines(link: ResourceLinkBlock, texts: string[]): void {
  texts.push(`- [${link.title ?? link.name}](${link.uri})`);
}

function pushReferencedFile(referencedFiles: FilePath[], uri: string): void {
  if (!uri.startsWith('file://')) return;

  try {
    referencedFiles.push(fileURLToPath(uri));
  } catch {
    // A malformed file URI still keeps its markdown link line.
  }
}
