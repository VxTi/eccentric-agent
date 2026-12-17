import { type ContentBlock } from '@agentclientprotocol/sdk';
import { isNonEmptyString } from '@vxti/typed';

export function joinContentBlockText(prompt: ContentBlock[]): string {
  return prompt
    .map(contentBlockText)
    .filter(text => isNonEmptyString(text))
    .join('\n');
}

function contentBlockText(block: ContentBlock): string | undefined {
  switch (block.type) {
    case 'text':
      return block.text;
    case 'resource_link':
      // Baseline agents MUST accept resource_link blocks; the referenced file
      // is readable by the agent itself, so a link line preserves the intent.
      return `- [${block.title ?? block.name}](${block.uri})`;
    default:
      return undefined;
  }
}
