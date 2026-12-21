// Older Hub versions omit these flags. Only an explicit denial should disable an action.
function explicitlyDisabled(value) {
  return value === false || value === 'false';
}

function selectedAgent(data) {
  return data.agents?.find((agent) => agent.host_id === data.selectedHostId
    && agent.plugin_id === data.selectedPluginId);
}

export function supportsDraft(agent) {
  return !explicitlyDisabled(agent?.can_open_draft) && !explicitlyDisabled(agent?.capabilities?.can_open_draft);
}

export function conversationAcceptsMessages(conversation) {
  return !explicitlyDisabled(conversation?.metadata?.can_send)
    && !explicitlyDisabled(conversation?.terminal?.can_send);
}

export function canComposeForSelection(data, conversations) {
  if (!data.selectedConversationId) return supportsDraft(selectedAgent(data));
  const conversation = conversations?.find((item) => item.conversation_id === data.selectedConversationId);
  return data.detailCanSend !== false && conversationAcceptsMessages(conversation);
}

export function detailAllowsInterrupt(detail) {
  return !explicitlyDisabled(detail.run?.interruptible) && !explicitlyDisabled(detail.terminal?.can_interrupt);
}

export function canInterruptSelection(data) {
  const agent = selectedAgent(data);
  return !explicitlyDisabled(agent?.can_interrupt) && !explicitlyDisabled(agent?.capabilities?.can_interrupt)
    && !explicitlyDisabled(data.runInterruptible);
}

export function defaultConversation(conversations) {
  return conversations.find((item) => item.metadata?.session_kind === 'dot_main') || conversations[0];
}
