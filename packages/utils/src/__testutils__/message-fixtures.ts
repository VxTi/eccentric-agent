import { MessageType, type ToolCallMessage } from '../types/messages';

export function toolMessage(
  id: string,
  toolCallId: string,
  extra: Partial<ToolCallMessage> = {}
): ToolCallMessage {
  return {
    id,
    type: MessageType.TOOL_CALL,
    content: id,
    toolCallId,
    ...extra,
  };
}
