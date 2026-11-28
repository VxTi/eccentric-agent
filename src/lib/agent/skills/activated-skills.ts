import { isNotNil, type Nullable } from '@vxti/typed';
import type { ModelMessage, ToolModelMessage, ToolResultPart } from 'ai';
import * as z from 'zod';
import type { SkillName } from './model';

export const USE_SKILL_TOOL = 'use_skill';

/** Skills whose body was delivered by a successful `use_skill` result. */
export function getActivatedSkillsFromMessages(
  messages: readonly ModelMessage[]
): SkillName[] {
  return messages
    .filter((message): message is ToolModelMessage => message.role === 'tool')
    .flatMap(message => message.content)
    .filter(
      (part): part is ToolResultPart =>
        part.type === 'tool-result' && part.toolName === USE_SKILL_TOOL
    )
    .map(getActivatedSkillFromToolPart)
    .filter((skill): skill is SkillName => isNotNil(skill));
}

const activatedSkillSchema = z.looseObject({
  data: z.looseObject({
    skill: z.string<SkillName>(),
  }),
});

function getActivatedSkillFromToolPart(
  part: ToolResultPart
): Nullable<SkillName> {
  if (part.output.type !== 'json') return undefined;

  const result = activatedSkillSchema.safeParse(part.output.value);

  return result.data?.data.skill;
}
