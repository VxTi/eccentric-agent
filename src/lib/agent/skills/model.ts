import * as z from 'zod';

export enum SkillInclusion {
  ALWAYS = 'always',
  AUTO = 'auto',
}

/**
 * See  [Specification](https://agentskills.io/specification)
 *
 * @example
 * A skill file starts with a YAML front-matter header followed by its content:
 *
 * ```yaml
 * ---
 * name: <skill name>
 * description: ...
 * inclusion: <skill inclusion>
 * ---
 * <content>
 * ...
 * ```
 */
export const FrontMatterSchema = z.object({
  name: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9][a-z-]*[a-z0-9]$/, {
      error:
        'Skill name must start and end with a letter or number and can only contain letters, numbers, and hyphens.',
    }),
  description: z.string().min(1).max(1024),
  license: z.optional(z.string()),
  compatibility: z.optional(z.string().min(1).max(500)),
  metadata: z.optional(z.record(z.string(), z.string())),
  inclusion: z.enum(SkillInclusion).default(SkillInclusion.AUTO),
});

export type SkillName = string & {};

export type AgentSkill = z.infer<typeof FrontMatterSchema> & {
  name: SkillName;
  content: string;
  path: string;
  /** Directory of a directory-format skill; absent for flat file-format skills. */
  rootPath?: string;
  /** Files bundled with a directory-format skill, relative to `rootPath`. */
  bundledFiles?: string[];
};

export interface StatefulAgentSkill extends AgentSkill {
  active?: boolean;
}

export function isAlwaysIncluded(skill: AgentSkill): boolean {
  return skill.inclusion === SkillInclusion.ALWAYS;
}

export function isActiveSkill(skill: StatefulAgentSkill): boolean {
  return skill.active ?? isAlwaysIncluded(skill);
}

export type StatefulSkillMap = Map<SkillName, StatefulAgentSkill>;
